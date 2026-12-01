import { clamp } from './roadGraph.js';

export const HEAT_LEVELS = Object.freeze({
  1: Object.freeze({
    level: 1,
    maxUnits: 2,
    minSpeed: 39,
    maxSpeed: 43,
    aggression: 0.35,
    evadeTime: 10,
    bounty: 250,
    fine: 150,
    roadblocks: false,
    spikes: false,
    roadblockCars: 0,
    roadblockCooldown: 99,
    reinforceDelay: 12,
    passiveHeatRate: 0.025,
    unitTypes: ['police'],
  }),
  2: Object.freeze({
    level: 2,
    maxUnits: 3,
    minSpeed: 42,
    maxSpeed: 46,
    aggression: 0.55,
    evadeTime: 13,
    bounty: 550,
    fine: 300,
    roadblocks: true,
    spikes: false,
    roadblockCars: 2,
    roadblockCooldown: 18,
    reinforceDelay: 11,
    passiveHeatRate: 0.021,
    unitTypes: ['police'],
  }),
  3: Object.freeze({
    level: 3,
    maxUnits: 5,
    minSpeed: 45,
    maxSpeed: 50,
    aggression: 0.75,
    evadeTime: 16,
    bounty: 1000,
    fine: 550,
    roadblocks: true,
    spikes: true,
    roadblockCars: 3,
    roadblockCooldown: 15,
    reinforceDelay: 9.5,
    passiveHeatRate: 0.017,
    unitTypes: ['police_suv', 'police', 'police_suv', 'police'],
  }),
  4: Object.freeze({
    level: 4,
    maxUnits: 6,
    minSpeed: 49,
    maxSpeed: 55,
    aggression: 0.9,
    evadeTime: 20,
    bounty: 1750,
    fine: 900,
    roadblocks: true,
    spikes: true,
    roadblockCars: 3,
    roadblockCooldown: 13,
    reinforceDelay: 8.0,
    passiveHeatRate: 0.014,
    unitTypes: ['police_muscle', 'police_suv', 'police', 'police_muscle'],
  }),
  5: Object.freeze({
    level: 5,
    maxUnits: 8,
    minSpeed: 53,
    maxSpeed: 61,
    aggression: 1.0,
    evadeTime: 25,
    bounty: 3000,
    fine: 1500,
    roadblocks: true,
    spikes: true,
    roadblockCars: 4,
    roadblockCooldown: 11,
    reinforceDelay: 6.5,
    passiveHeatRate: 0.01,
    unitTypes: ['police_suv', 'police_muscle', 'police_muscle', 'police_suv', 'police'],
  }),
});

export const UNIT_TYPE_SPECS = Object.freeze({
  police: Object.freeze({
    maxHealth: 100,
    mass: 1.0,
    speedOffset: 0,
    ramDamageMult: 1.0,
    preferredTactic: 'ram',
  }),
  police_suv: Object.freeze({
    maxHealth: 170,
    mass: 1.5,
    speedOffset: -2.0,
    ramDamageMult: 1.55,
    preferredTactic: 'heavy_ram',
  }),
  police_muscle: Object.freeze({
    maxHealth: 120,
    mass: 1.1,
    speedOffset: 3.5,
    ramDamageMult: 1.15,
    preferredTactic: 'pit',
  }),
});

const INFRACTION_HEAT = Object.freeze({
  police_hit: 0.32,
  pedestrian_hit: 0.55,
  civilian_hit: 0.35,
  speeding: 0.25,
  property: 0.16,
});

/**
 * Pure state machine for Most Wanted heat, pursuit, cooldown/evasion, and bust tracking.
 */
export class HeatSystem {
  constructor(eventBus = null) {
    this.eventBus = eventBus;

    this.freeRoamEnabled = false;
    this.inMissionPursuit = false;

    this.level = 0; // 0..5
    this.heat = 0; // 0..1 within current level
    this.status = 'clear'; // 'clear' | 'patrol' | 'pursuit' | 'cooldown' | 'busted'

    this.bustProgress = 0;
    this.evadeProgress = 0;
    this.noLosTimer = 0;
    this.unitsDisabled = 0;

    this._lastBustSent = 0;
    this._lastCooldownSent = -1;
    this._caughtEmitted = false;
    this._infractionTimers = {
      speeding: 0,
      property: 0,
      civilian_hit: 0,
      pedestrian_hit: 0,
      police_hit: 0,
    };

    this.lastKnownPlayer = { x: 0, z: 0, vx: 0, vz: 0, valid: false };
  }

  getLevelConfig(level = this.level) {
    return HEAT_LEVELS[clamp(Math.round(level), 1, 5)];
  }

  pickUnitType(level = this.level, index = 0) {
    const cfg = this.getLevelConfig(level);
    return cfg.unitTypes[index % cfg.unitTypes.length] || 'police';
  }

  setFreeRoamEnabled(enabled) {
    const next = Boolean(enabled);
    if (this.freeRoamEnabled === next) return;
    this.freeRoamEnabled = next;

    if (!this.inMissionPursuit) {
      if (next) {
        if (this.status === 'clear') {
          this.status = 'patrol';
        }
      } else {
        this.resetHeat();
      }
    }
  }

  setMissionPursuit(active, playerState = null) {
    this.inMissionPursuit = Boolean(active);
    this.bustProgress = 0;
    this._caughtEmitted = false;

    if (this._lastBustSent > 0 && this.eventBus) {
      this.eventBus.emit('police:bustProgress', { progress: 0 });
    }
    this._lastBustSent = 0;

    if (this.inMissionPursuit) {
      // Suspend free-roam heat during mission pursuit
      this.level = 0;
      this.heat = 0;
      this.evadeProgress = 0;
      this.noLosTimer = 0;
      this.unitsDisabled = 0;
      this.status = 'pursuit';
      if (playerState) {
        this.updateLastKnownPlayer(playerState);
      }
    } else {
      this.level = 0;
      this.heat = 0;
      this.evadeProgress = 0;
      this.noLosTimer = 0;
      this.unitsDisabled = 0;
      this.status = this.freeRoamEnabled ? 'patrol' : 'clear';
    }
  }

  resetHeat() {
    const prevLevel = this.level;
    this.level = 0;
    this.heat = 0;
    this.bustProgress = 0;
    this.evadeProgress = 0;
    this.noLosTimer = 0;
    this.unitsDisabled = 0;
    this._caughtEmitted = false;
    this._lastCooldownSent = -1;
    this.lastKnownPlayer.valid = false;

    if (!this.inMissionPursuit) {
      this.status = this.freeRoamEnabled ? 'patrol' : 'clear';
    }

    if (this.eventBus) {
      if (this._lastBustSent > 0) {
        this.eventBus.emit('police:bustProgress', { progress: 0 });
      }
      if (prevLevel > 0) {
        this.eventBus.emit('police:heatChange', { level: 0, prevLevel });
      }
    }
    this._lastBustSent = 0;
  }

  updateLastKnownPlayer(playerState) {
    if (!playerState) return;
    this.lastKnownPlayer.x = playerState.x;
    this.lastKnownPlayer.z = playerState.z;
    this.lastKnownPlayer.vx = playerState.vx || 0;
    this.lastKnownPlayer.vz = playerState.vz || 0;
    this.lastKnownPlayer.valid = true;
  }

  stepTimers(dt) {
    const keys = Object.keys(this._infractionTimers);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (this._infractionTimers[k] > 0) {
        this._infractionTimers[k] = Math.max(0, this._infractionTimers[k] - dt);
      }
    }
  }

  /**
   * Raises heat for an infraction. Returns { escalated: boolean, startedPursuit: boolean }.
   */
  addInfraction(type, { witnessed = false, amountOverride = null, playerState = null } = {}) {
    if (this.inMissionPursuit || !this.freeRoamEnabled || this.status === 'busted') {
      return { escalated: false, startedPursuit: false };
    }

    if (type === 'speeding' || type === 'property') {
      if (this._infractionTimers[type] > 0) {
        return { escalated: false, startedPursuit: false };
      }
      this._infractionTimers[type] = type === 'speeding' ? 0.9 : 0.75;
    }

    const baseAmount = amountOverride !== null
      ? amountOverride
      : (INFRACTION_HEAT[type] ?? 0.2);

    // At level 0, witnessed crimes or hitting a cop trigger pursuit reliably
    let amount = baseAmount;
    if (this.level === 0) {
      if (type === 'police_hit') {
        amount = Math.max(amount, 1.02);
      } else if (witnessed) {
        if (type === 'pedestrian_hit' || type === 'civilian_hit') {
          amount = Math.max(amount, 1.02);
        } else if (type === 'property') {
          amount = Math.max(amount, 0.72);
        }
      }
    } else if (witnessed) {
      amount *= 1.25;
    }

    if (playerState && (witnessed || type === 'police_hit' || type === 'pedestrian_hit')) {
      this.updateLastKnownPlayer(playerState);
    }

    // In cooldown, any significant crime or witnessed infraction resumes pursuit
    if (this.status === 'cooldown' && (witnessed || type === 'police_hit' || type === 'pedestrian_hit')) {
      this.resumePursuit(playerState);
    }

    return this.addHeat(amount, playerState);
  }

  addHeat(amount, playerState = null) {
    if (this.inMissionPursuit || !this.freeRoamEnabled || this.status === 'busted') {
      return { escalated: false, startedPursuit: false };
    }
    if (amount <= 0) return { escalated: false, startedPursuit: false };

    const prevLevel = this.level;
    let total = this.heat + amount;

    while (total >= 1.0 && this.level < 5) {
      total -= 1.0;
      this.level += 1;
    }
    if (this.level >= 5) {
      this.heat = clamp(total, 0, 0.99);
    } else {
      this.heat = clamp(total, 0, 0.999);
    }

    const escalated = this.level > prevLevel;
    const startedPursuit = prevLevel === 0 && this.level >= 1;

    if (startedPursuit) {
      this.status = 'pursuit';
      this.noLosTimer = 0;
      this.evadeProgress = 0;
      this._caughtEmitted = false;
      this.bustProgress = 0;
      if (playerState) this.updateLastKnownPlayer(playerState);
    }

    if (escalated && this.eventBus) {
      this.eventBus.emit('police:heatChange', { level: this.level, prevLevel });
      if (startedPursuit) {
        this.eventBus.emit('police:pursuitStart', { level: this.level });
      }
    }

    return { escalated, startedPursuit };
  }

  resumePursuit(playerState = null) {
    if (this.status === 'pursuit' || this.status === 'busted') return;
    if (this.level <= 0 && !this.inMissionPursuit) return;
    this.status = 'pursuit';
    this.noLosTimer = 0;
    this.evadeProgress = 0;
    this._lastCooldownSent = -1;
    if (playerState) this.updateLastKnownPlayer(playerState);
    if (this.eventBus) {
      this.eventBus.emit('police:cooldown', { progress: 0 });
    }
  }

  /**
   * Advances free-roam heat decay (at level 0), cooldown/evasion, and bust logic.
   * Returns { evaded: boolean, busted: boolean }.
   */
  updatePursuitLifecycle(dt, {
    anyLOS,
    closeBustCount,
    playerSpeedKmh,
    nearestCopDist,
    playerState,
  }) {
    if (this.status === 'busted') {
      return { evaded: false, busted: false };
    }

    if (this.inMissionPursuit) {
      this._updateBust(dt, closeBustCount, playerSpeedKmh, false);
      return { evaded: false, busted: this._caughtEmitted };
    }

    if (!this.freeRoamEnabled) {
      return { evaded: false, busted: false };
    }

    // Level 0 patrol: decay residual un-triggered heat slowly
    if (this.level === 0) {
      if (this.heat > 0) {
        this.heat = Math.max(0, this.heat - 0.12 * dt);
      }
      return { evaded: false, busted: false };
    }

    const cfg = this.getLevelConfig(this.level);

    // Line-of-sight & cooldown state transitions
    if (anyLOS) {
      this.updateLastKnownPlayer(playerState);
      if (this.status === 'cooldown') {
        this.resumePursuit(playerState);
      }
      this.noLosTimer = 0;

      // Passive heat buildup while spotted during active chase
      let rate = cfg.passiveHeatRate;
      if (playerSpeedKmh > 120) rate += 0.012;
      this.addHeat(rate * dt, playerState);
    } else if (this.status === 'pursuit') {
      this.noLosTimer += dt;
      if (this.noLosTimer >= 3.0) {
        this.status = 'cooldown';
        this.evadeProgress = 0;
        this._lastCooldownSent = 0;
        if (this.eventBus) {
          this.eventBus.emit('police:cooldown', { progress: 0 });
        }
      }
    }

    // Bust logic (only while actively spotted/pursuing, not during cooldown)
    if (this.status === 'pursuit') {
      this._updateBust(dt, closeBustCount, playerSpeedKmh, true);
      if (this._caughtEmitted) {
        return { evaded: false, busted: true };
      }
    } else if (this.bustProgress > 0) {
      this._updateBust(dt, 0, playerSpeedKmh, true);
    }

    // Cooldown progress toward evasion
    if (this.status === 'cooldown') {
      const distBonus = nearestCopDist > 110 ? 1.3 : nearestCopDist > 65 ? 1.1 : 0.9;
      this.evadeProgress = clamp(this.evadeProgress + (dt * distBonus) / cfg.evadeTime, 0, 1);

      if (this.eventBus && Math.abs(this.evadeProgress - this._lastCooldownSent) >= 0.01) {
        this._lastCooldownSent = this.evadeProgress;
        this.eventBus.emit('police:cooldown', { progress: this.evadeProgress });
      }

      if (this.evadeProgress >= 1) {
        const evadedLevel = this.level;
        const bounty = cfg.bounty + this.unitsDisabled * 150;
        this.level = 0;
        this.heat = 0;
        this.evadeProgress = 0;
        this.noLosTimer = 0;
        this.unitsDisabled = 0;
        this.bustProgress = 0;
        this._lastCooldownSent = -1;
        this.status = this.freeRoamEnabled ? 'patrol' : 'clear';

        if (this.eventBus) {
          if (this._lastBustSent > 0) {
            this.eventBus.emit('police:bustProgress', { progress: 0 });
            this._lastBustSent = 0;
          }
          this.eventBus.emit('police:evaded', { level: evadedLevel, bounty });
          this.eventBus.emit('police:heatChange', { level: 0, prevLevel: evadedLevel });
        }
        return { evaded: true, busted: false };
      }
    }

    return { evaded: false, busted: false };
  }

  _updateBust(dt, closeBustCount, playerSpeedKmh, isFreeRoam) {
    const canBust = closeBustCount > 0 && playerSpeedKmh < 25;
    if (canBust) {
      const rate = Math.min(0.52, 0.34 + Math.max(0, closeBustCount - 1) * 0.07);
      this.bustProgress = clamp(this.bustProgress + rate * dt, 0, 1);
    } else {
      this.bustProgress = clamp(this.bustProgress - 0.5 * dt, 0, 1);
    }

    if (this.eventBus && (this.bustProgress > 0 || this._lastBustSent > 0)) {
      this.eventBus.emit('police:bustProgress', { progress: this.bustProgress });
      this._lastBustSent = this.bustProgress;
    }

    if (this.bustProgress >= 1 && !this._caughtEmitted) {
      this._caughtEmitted = true;
      if (isFreeRoam) {
        const bustLevel = Math.max(1, this.level);
        const fine = this.getLevelConfig(bustLevel).fine;
        this.status = 'busted';
        if (this.eventBus) {
          this.eventBus.emit('police:caught', { freeRoam: true, level: bustLevel, fine });
        }
      } else if (this.eventBus) {
        this.eventBus.emit('police:caught', {});
      }
    }
  }

  getSnapshot(unitsActive, roadblocksActive) {
    return {
      level: this.inMissionPursuit ? 0 : this.level,
      heat: this.inMissionPursuit ? 0 : this.heat,
      status: this.status,
      bustProgress: this.bustProgress,
      evadeProgress: this.evadeProgress,
      unitsActive,
      unitsDisabled: this.unitsDisabled,
      roadblocksActive,
      inMissionPursuit: this.inMissionPursuit,
    };
  }
}
