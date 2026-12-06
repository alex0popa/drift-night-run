/**
 * Shared game configuration, car catalog specs, upgrade tables, and persistent GameState.
 */

export const STORAGE_KEY = 'neon_drift_night_run_v1';

export const CITY_CONFIG = Object.freeze({
  GRID_COUNT: 6,
  BLOCK_SIZE: 44,
  ROAD_WIDTH: 16,
  CELL_SIZE: 60,
  WORLD_HALF_SIZE: 188,
  SIDEWALK_HEIGHT: 0.16,
  LANE_OFFSET: 3.4,
  SPAWN_POINT: Object.freeze({ x: 0, y: 0, z: 60, heading: 0 }),
  PALETTE: Object.freeze({
    sky: 0x070b18,
    fog: 0x090f24,
    asphalt: 0x242c40,
    sidewalk: 0x3f4c68,
    cyan: 0x00f0ff,
    magenta: 0xff2a85,
    amber: 0xffb800,
    lime: 0x39ff14,
    purple: 0x9b4dff,
    policeRed: 0xff1e42,
    policeBlue: 0x1e90ff,
  }),
});

export const CAR_SPECS = Object.freeze({
  specter: Object.freeze({
    id: 'specter',
    name: 'SPECTER GT-7',
    tagline: 'Balanced Street Runner',
    description:
      'Nimble neon-trimmed street coupe built for tight downtown corners and clean drifts.',
    price: 0,
    repRequired: 0,
    bodyColor: 0x141b2d,
    accentColor: 0x00f0ff,
    // Physics base specs (units in m/s and game-tuned scalars)
    maxSpeed: 48, // ~173 km/h base
    acceleration: 26,
    handling: 1.0,
    nitroCapacity: 100,
    nitroBoost: 1.38,
    driftControl: 1.0,
    armor: 100,
  }),
  ronin: Object.freeze({
    id: 'ronin',
    name: 'RONIN K-90',
    tagline: 'Drift & Pursuit Bruiser',
    description:
      'Reinforced widebody interceptor with razor-sharp drift angle control and heavy chassis.',
    price: 1200,
    repRequired: 100,
    bodyColor: 0x1e1326,
    accentColor: 0xff2a85,
    maxSpeed: 54, // ~194 km/h base
    acceleration: 30,
    handling: 1.14,
    nitroCapacity: 115,
    nitroBoost: 1.42,
    driftControl: 1.22,
    armor: 135,
  }),
  valkyrie: Object.freeze({
    id: 'valkyrie',
    name: 'VALKYRIE X-01',
    tagline: 'Apex Cyber Hypercar',
    description:
      'Low-slung wedge hypercar engineered for blistering top speed and sustained overdrive.',
    price: 2600,
    repRequired: 250,
    bodyColor: 0x101824,
    accentColor: 0xffb800,
    maxSpeed: 62, // ~223 km/h base
    acceleration: 35,
    handling: 1.2,
    nitroCapacity: 135,
    nitroBoost: 1.48,
    driftControl: 1.12,
    armor: 115,
  }),
  kitsune: Object.freeze({
    id: 'kitsune',
    name: 'KITSUNE R-3',
    tagline: 'Featherweight Drift Hatch',
    description:
      'Short-wheelbase JDM hot hatch with a screaming rotary and an eager, playful tail.',
    price: 800,
    repRequired: 50,
    bodyColor: 0xf2f4f8,
    accentColor: 0xff2a85,
    maxSpeed: 50, // ~180 km/h base
    acceleration: 29,
    handling: 1.18,
    nitroCapacity: 105,
    nitroBoost: 1.4,
    driftControl: 1.3,
    armor: 90,
  }),
  brute: Object.freeze({
    id: 'brute',
    name: 'BRUTE V8 HELLCAT',
    tagline: 'Supercharged Muscle Ram',
    description:
      'Long-hood American muscle with brutal low-end torque and a chassis made for trading paint with cops.',
    price: 1800,
    repRequired: 150,
    bodyColor: 0x8a0f14,
    accentColor: 0xffb800,
    maxSpeed: 57, // ~205 km/h base
    acceleration: 33,
    handling: 0.98,
    nitroCapacity: 125,
    nitroBoost: 1.46,
    driftControl: 1.08,
    armor: 165,
  }),
  apex: Object.freeze({
    id: 'apex',
    name: 'APEX LM-Ω',
    tagline: 'Le Mans Prototype for the Street',
    description:
      'Road-legal endurance prototype with huge aero, ground-effect grip and a hybrid overdrive core.',
    price: 4200,
    repRequired: 450,
    bodyColor: 0x0a0d14,
    accentColor: 0x39ff14,
    maxSpeed: 68, // ~245 km/h base
    acceleration: 38,
    handling: 1.3,
    nitroCapacity: 145,
    nitroBoost: 1.5,
    driftControl: 1.05,
    armor: 110,
  }),
});

export const CAR_IDS = Object.freeze(Object.keys(CAR_SPECS));

/** Paint finishes understood by createCarMesh({ finish }). */
export const PAINT_FINISHES = Object.freeze(['gloss', 'metallic', 'matte', 'pearl', 'chrome']);

/** Livery patterns understood by createCarMesh({ livery }). */
export const LIVERIES = Object.freeze(['none', 'stripes', 'racing', 'split', 'carbon']);

/** Curated swatches for the garage paint shop (numbers are 0xRRGGBB). */
export const PAINT_SWATCHES = Object.freeze({
  body: Object.freeze([
    0x141b2d, 0x0a0d14, 0xf2f4f8, 0x8a8f99, 0x8a0f14, 0xd7261e, 0xff6a00, 0xffb800, 0x39ff14,
    0x0f6b3a, 0x00b7c7, 0x1e4dd8, 0x15204f, 0x6a1fd1, 0xff2a85, 0x3b2a1e,
  ]),
  accent: Object.freeze([
    0x00f0ff, 0xff2a85, 0xffb800, 0x39ff14, 0x9b4dff, 0xff1e42, 0x1e90ff, 0xffffff,
  ]),
  rims: Object.freeze([
    0x1a1d24, 0xc9ced6, 0xd4af37, 0xff2a85, 0x00f0ff, 0xffffff, 0xd7261e, 0x39ff14,
  ]),
});

/**
 * Default customization for a car (bodyColor/accentColor fall back to CAR_SPECS).
 * Shape: { bodyColor, accentColor, rimColor, finish, livery, underglow: boolean }
 */
export function createDefaultCustomization(carId) {
  const spec = isValidCarId(carId) ? CAR_SPECS[carId] : CAR_SPECS.specter;
  return {
    bodyColor: spec.bodyColor,
    accentColor: spec.accentColor,
    rimColor: 0x1a1d24,
    finish: 'metallic',
    livery: 'none',
    underglow: true,
  };
}

function sanitizeCustomization(carId, raw) {
  const def = createDefaultCustomization(carId);
  if (!raw || typeof raw !== 'object') return def;
  const color = (v, fb) => (Number.isInteger(v) && v >= 0 && v <= 0xffffff ? v : fb);
  return {
    bodyColor: color(raw.bodyColor, def.bodyColor),
    accentColor: color(raw.accentColor, def.accentColor),
    rimColor: color(raw.rimColor, def.rimColor),
    finish: PAINT_FINISHES.includes(raw.finish) ? raw.finish : def.finish,
    livery: LIVERIES.includes(raw.livery) ? raw.livery : def.livery,
    underglow: typeof raw.underglow === 'boolean' ? raw.underglow : def.underglow,
  };
}

function createDefaultCustomizations() {
  const out = {};
  for (const id of CAR_IDS) out[id] = createDefaultCustomization(id);
  return out;
}

export const UPGRADE_MAX_LEVEL = 3;

export const UPGRADE_STATS = Object.freeze(['engine', 'handling', 'nitro', 'armor']);

export const UPGRADE_COSTS = Object.freeze({
  engine: Object.freeze([400, 850, 1500]),
  handling: Object.freeze([350, 750, 1350]),
  nitro: Object.freeze([350, 800, 1400]),
  armor: Object.freeze([300, 700, 1250]),
});

export const UPGRADE_LABELS = Object.freeze({
  engine: 'Twin-Pulse Engine',
  handling: 'Active Aero & Grip',
  nitro: 'Cryo-Nitro Cell',
  armor: 'Carbon Chassis',
});

export const TIME_MODES = Object.freeze(['auto', 'day', 'sunset', 'night']);

export const MAP_IDS = Object.freeze(['neon_city', 'ghisalba']);

export function isValidMapId(mapId) {
  return typeof mapId === 'string' && MAP_IDS.includes(mapId);
}

function createDefaultUpgrades() {
  const upgrades = {};
  for (const id of CAR_IDS) {
    upgrades[id] = { engine: 0, handling: 0, nitro: 0, armor: 0 };
  }
  return upgrades;
}

export function createDefaultState() {
  return {
    credits: 500,
    reputation: 0,
    ownedCars: ['specter'],
    selectedCar: 'specter',
    selectedMap: 'neon_city',
    upgrades: createDefaultUpgrades(),
    customization: createDefaultCustomizations(),
    completedMissions: [],
    bestTimes: {},
    settings: {
      muted: false,
      masterVolume: 0.7,
      quality: 'high',
      cameraMode: 'chase',
      timeMode: 'auto',
    },
    stats: {
      totalDriftScore: 0,
      totalDistance: 0,
      missionsCompleted: 0,
      timesBusted: 0,
      pursuitsEvaded: 0,
      maxHeatReached: 0,
    },
  };
}

/**
 * Security: strict own-property check prevents Object.prototype keys
 * (e.g. "__proto__", "constructor", "toString") from bypassing the CAR_SPECS allowlist.
 */
export function isValidCarId(carId) {
  return typeof carId === 'string' && Object.hasOwn(CAR_SPECS, carId);
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MISSION_ID_RE = /^[a-z0-9_-]{1,64}$/i;

function isSafeRecordKey(key) {
  return (
    typeof key === 'string' &&
    !FORBIDDEN_KEYS.has(key) &&
    !(key in Object.prototype) &&
    MISSION_ID_RE.test(key)
  );
}

function clampInt(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

function sanitizeLoadedState(raw) {
  const def = createDefaultState();
  if (!raw || typeof raw !== 'object') return def;

  const ownedSet = new Set(
    Array.isArray(raw.ownedCars) ? raw.ownedCars.filter((id) => isValidCarId(id)) : []
  );
  ownedSet.add('specter');

  const selectedCar =
    isValidCarId(raw.selectedCar) && ownedSet.has(raw.selectedCar) ? raw.selectedCar : 'specter';
  const selectedMap = isValidMapId(raw.selectedMap) ? raw.selectedMap : 'neon_city';

  const upgrades = createDefaultUpgrades();
  if (raw.upgrades && typeof raw.upgrades === 'object') {
    for (const id of CAR_IDS) {
      const carUp = raw.upgrades[id];
      if (carUp && typeof carUp === 'object') {
        for (const stat of UPGRADE_STATS) {
          upgrades[id][stat] = clampInt(carUp[stat], 0, UPGRADE_MAX_LEVEL, 0);
        }
      }
    }
  }

  const customization = {};
  const rawCustom =
    raw.customization && typeof raw.customization === 'object' ? raw.customization : {};
  for (const id of CAR_IDS) customization[id] = sanitizeCustomization(id, rawCustom[id]);

  const completedMissions = Array.isArray(raw.completedMissions)
    ? Array.from(new Set(raw.completedMissions.filter((m) => isSafeRecordKey(m)))).slice(0, 64)
    : [];

  // Security: reject prototype-shadowing keys and cap persisted entries from localStorage.
  const bestTimes = {};
  if (raw.bestTimes && typeof raw.bestTimes === 'object') {
    let count = 0;
    for (const [k, v] of Object.entries(raw.bestTimes)) {
      if (count >= 64) break;
      if (isSafeRecordKey(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        bestTimes[k] = v;
        count += 1;
      }
    }
  }

  const rawSettings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const validQuality = rawSettings.quality === 'medium' ? 'medium' : 'high';
  const validCam = ['chase', 'hood', 'cinematic'].includes(rawSettings.cameraMode)
    ? rawSettings.cameraMode
    : 'chase';
  const validTimeMode = TIME_MODES.includes(rawSettings.timeMode) ? rawSettings.timeMode : 'auto';
  const masterVolume =
    typeof rawSettings.masterVolume === 'number' && Number.isFinite(rawSettings.masterVolume)
      ? Math.max(0, Math.min(1, rawSettings.masterVolume))
      : def.settings.masterVolume;

  const rawStats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};

  return {
    credits: clampInt(raw.credits, 0, 9999999, def.credits),
    reputation: clampInt(raw.reputation, 0, 9999999, def.reputation),
    ownedCars: Array.from(ownedSet),
    selectedCar,
    selectedMap,
    upgrades,
    customization,
    completedMissions,
    bestTimes,
    settings: {
      muted: Boolean(rawSettings.muted),
      masterVolume,
      quality: validQuality,
      cameraMode: validCam,
      timeMode: validTimeMode,
    },
    stats: {
      totalDriftScore: clampInt(rawStats.totalDriftScore, 0, 99999999, 0),
      totalDistance: Number.isFinite(rawStats.totalDistance)
        ? Math.max(0, rawStats.totalDistance)
        : 0,
      missionsCompleted: clampInt(rawStats.missionsCompleted, 0, 999999, completedMissions.length),
      timesBusted: clampInt(rawStats.timesBusted, 0, 999999, 0),
      pursuitsEvaded: clampInt(rawStats.pursuitsEvaded, 0, 999999, 0),
      maxHeatReached: clampInt(rawStats.maxHeatReached, 0, 5, 0),
    },
  };
}

/**
 * Computes effective physics stats for a car given an upgrade map (single source of truth
 * shared by GameState and Garage UI previews).
 * @param {string} carId
 * @param {{ engine?: number, handling?: number, nitro?: number, armor?: number }} [upgrades]
 */
export function computeEffectiveCarStats(carId, upgrades = null) {
  const base = isValidCarId(carId) ? CAR_SPECS[carId] : CAR_SPECS.specter;
  const up = {
    engine: upgrades?.engine ?? 0,
    handling: upgrades?.handling ?? 0,
    nitro: upgrades?.nitro ?? 0,
    armor: upgrades?.armor ?? 0,
  };
  return {
    ...base,
    maxSpeed: base.maxSpeed * (1 + up.engine * 0.09),
    acceleration: base.acceleration * (1 + up.engine * 0.11),
    handling: base.handling * (1 + up.handling * 0.1),
    driftControl: base.driftControl * (1 + up.handling * 0.09),
    nitroCapacity: base.nitroCapacity * (1 + up.nitro * 0.18),
    nitroBoost: base.nitroBoost + up.nitro * 0.04,
    armor: base.armor * (1 + up.armor * 0.2),
    upgrades: up,
  };
}

export class GameState {
  /**
   * @param {import('./eventBus.js').EventBus} [bus]
   */
  constructor(bus = null) {
    this._bus = bus;
    this.data = this._load();
  }

  _load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      return sanitizeLoadedState(JSON.parse(raw));
    } catch (err) {
      console.warn('[GameState] Failed to load from localStorage, using defaults:', err);
      return createDefaultState();
    }
  }

  save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch (err) {
      console.warn('[GameState] Failed to persist state:', err);
    }
  }

  _notify() {
    this.save();
    if (this._bus) {
      this._bus.emit('state:change', { state: this.data });
    }
  }

  getSnapshot() {
    return this.data;
  }

  isCarOwned(carId) {
    return isValidCarId(carId) && this.data.ownedCars.includes(carId);
  }

  getUpgrades(carId) {
    if (!isValidCarId(carId) || !Object.hasOwn(this.data.upgrades, carId)) {
      return { engine: 0, handling: 0, nitro: 0, armor: 0 };
    }
    return this.data.upgrades[carId];
  }

  /**
   * Computes effective physics stats for a car including its installed upgrades.
   * @param {string} [carId]
   */
  getEffectiveCarStats(carId = this.data.selectedCar) {
    const base = isValidCarId(carId) ? CAR_SPECS[carId] : CAR_SPECS.specter;
    const up = this.getUpgrades(base.id);
    return {
      ...computeEffectiveCarStats(base.id, up),
      // Visual customization (overrides base bodyColor/accentColor):
      // bodyColor, accentColor, rimColor, finish, livery, underglow
      ...this.getCustomization(base.id),
    };
  }

  /** @returns {{ bodyColor, accentColor, rimColor, finish, livery, underglow }} */
  getCustomization(carId = this.data.selectedCar) {
    const safeId = isValidCarId(carId) ? carId : 'specter';
    if (!this.data.customization) this.data.customization = createDefaultCustomizations();
    if (!Object.hasOwn(this.data.customization, safeId)) {
      this.data.customization[safeId] = createDefaultCustomization(safeId);
    }
    return { ...this.data.customization[safeId] };
  }

  /**
   * Merges a partial customization (free of charge) and persists it.
   * Emits `garage:customize` { carId, customization }.
   */
  setCustomization(carId, partial) {
    if (!isValidCarId(carId) || !partial || typeof partial !== 'object') return null;
    const merged = sanitizeCustomization(carId, { ...this.getCustomization(carId), ...partial });
    this.data.customization[carId] = merged;
    this._notify();
    if (this._bus) this._bus.emit('garage:customize', { carId, customization: { ...merged } });
    return { ...merged };
  }

  resetCustomization(carId) {
    if (!isValidCarId(carId)) return null;
    return this.setCustomization(carId, createDefaultCustomization(carId));
  }

  /** Records highest heat level reached (0..5) and persists if increased. */
  recordMaxHeat(heatLevel) {
    const clamped = Math.max(0, Math.min(5, Math.round(Number(heatLevel) || 0)));
    const prev = this.data.stats.maxHeatReached || 0;
    if (clamped > prev) {
      this.data.stats.maxHeatReached = clamped;
      this._notify();
    }
  }

  /** Records pursuit outcomes: kind = 'busted' | 'evaded'; heatLevel 0..5. */
  recordPursuit(kind, heatLevel = 0) {
    const st = this.data.stats;
    if (kind === 'busted') st.timesBusted = (st.timesBusted || 0) + 1;
    if (kind === 'evaded') st.pursuitsEvaded = (st.pursuitsEvaded || 0) + 1;
    st.maxHeatReached = Math.max(st.maxHeatReached || 0, Math.min(5, Math.floor(heatLevel)));
    this._notify();
  }

  /** Deducts up to `amount` credits (never below 0). Returns the amount actually deducted. */
  chargeCredits(amount) {
    const fine = Math.max(0, Math.min(this.data.credits, Math.round(amount || 0)));
    if (fine > 0) {
      this.data.credits -= fine;
      this._notify();
    }
    return fine;
  }

  canBuyCar(carId) {
    if (!isValidCarId(carId)) return { ok: false, reason: 'Unknown vehicle' };
    const spec = CAR_SPECS[carId];
    if (this.isCarOwned(carId)) return { ok: false, reason: 'Already owned' };
    if (this.data.reputation < spec.repRequired) {
      return { ok: false, reason: `Requires ${spec.repRequired} REP` };
    }
    if (this.data.credits < spec.price) {
      return { ok: false, reason: `Need ${spec.price - this.data.credits} more CR` };
    }
    return { ok: true, reason: '' };
  }

  buyCar(carId) {
    const check = this.canBuyCar(carId);
    if (!check.ok) return false;
    const spec = CAR_SPECS[carId];
    this.data.credits -= spec.price;
    this.data.ownedCars.push(carId);
    this.data.selectedCar = carId;
    this._notify();
    if (this._bus) {
      this._bus.emit('garage:purchase', { carId, cost: spec.price });
      this._bus.emit('garage:select', { carId });
    }
    return true;
  }

  selectCar(carId) {
    if (!this.isCarOwned(carId)) return false;
    if (this.data.selectedCar === carId) return true;
    this.data.selectedCar = carId;
    this._notify();
    if (this._bus) {
      this._bus.emit('garage:select', { carId });
    }
    return true;
  }

  getUpgradeCost(carId, stat) {
    if (!isValidCarId(carId) || !UPGRADE_STATS.includes(stat)) return null;
    const up = this.getUpgrades(carId);
    const level = up[stat] ?? 0;
    if (level >= UPGRADE_MAX_LEVEL) return null;
    const table = UPGRADE_COSTS[stat];
    return table ? table[level] : null;
  }

  canUpgrade(carId, stat) {
    if (!isValidCarId(carId) || !this.isCarOwned(carId))
      return { ok: false, reason: 'Vehicle not owned' };
    if (!UPGRADE_STATS.includes(stat)) return { ok: false, reason: 'Invalid upgrade' };
    const cost = this.getUpgradeCost(carId, stat);
    if (cost === null) return { ok: false, reason: 'Max level' };
    if (this.data.credits < cost) {
      return { ok: false, reason: `Need ${cost - this.data.credits} more CR` };
    }
    return { ok: true, cost, reason: '' };
  }

  upgradeCar(carId, stat) {
    const check = this.canUpgrade(carId, stat);
    if (!check.ok) return false;
    this.data.credits -= check.cost;
    this.data.upgrades[carId][stat] += 1;
    const level = this.data.upgrades[carId][stat];
    this._notify();
    if (this._bus) {
      this._bus.emit('garage:upgrade', { carId, stat, level, cost: check.cost });
    }
    return true;
  }

  addRewards({ credits = 0, reputation = 0 } = {}) {
    if (credits > 0) this.data.credits += Math.round(credits);
    if (reputation > 0) this.data.reputation += Math.round(reputation);
    this._notify();
  }

  addDriftScore(points) {
    if (!points || points <= 0) return;
    this.data.stats.totalDriftScore += Math.round(points);
    // Small credit trickle from clean drifting (1 CR per 50 drift points)
    const bonusCredits = Math.floor(points / 50);
    if (bonusCredits > 0) {
      this.data.credits += bonusCredits;
    }
    this.save();
  }

  recordMissionComplete(missionId, elapsedTime) {
    if (!isSafeRecordKey(missionId)) return false;
    if (!this.data.completedMissions.includes(missionId)) {
      this.data.completedMissions.push(missionId);
    }
    this.data.stats.missionsCompleted += 1;
    const prevBest = Object.hasOwn(this.data.bestTimes, missionId)
      ? this.data.bestTimes[missionId]
      : undefined;
    let isNewBest = false;
    if (typeof elapsedTime === 'number' && Number.isFinite(elapsedTime) && elapsedTime > 0) {
      if (prevBest === undefined || elapsedTime < prevBest) {
        this.data.bestTimes[missionId] = Number(elapsedTime.toFixed(2));
        isNewBest = true;
      }
    }
    this._notify();
    return isNewBest;
  }

  /**
   * Security: allowlist-validated settings update prevents prototype pollution
   * and invalid types compared to raw Object.assign.
   */
  updateSettings(partial) {
    if (!partial || typeof partial !== 'object') return;
    const s = this.data.settings;
    if (Object.hasOwn(partial, 'muted')) s.muted = Boolean(partial.muted);
    if (
      Object.hasOwn(partial, 'masterVolume') &&
      typeof partial.masterVolume === 'number' &&
      Number.isFinite(partial.masterVolume)
    ) {
      s.masterVolume = Math.max(0, Math.min(1, partial.masterVolume));
    }
    if (
      Object.hasOwn(partial, 'quality') &&
      (partial.quality === 'high' || partial.quality === 'medium')
    ) {
      s.quality = partial.quality;
    }
    if (
      Object.hasOwn(partial, 'cameraMode') &&
      ['chase', 'hood', 'cinematic'].includes(partial.cameraMode)
    ) {
      s.cameraMode = partial.cameraMode;
    }
    if (Object.hasOwn(partial, 'timeMode') && TIME_MODES.includes(partial.timeMode)) {
      s.timeMode = partial.timeMode;
    }
    this._notify();
  }

  setTimeMode(mode) {
    const normalized = TIME_MODES.includes(mode) ? mode : 'auto';
    if (this.data.settings.timeMode === normalized) return normalized;
    this.data.settings.timeMode = normalized;
    this._notify();
    return normalized;
  }

  selectMap(mapId) {
    const normalized = isValidMapId(mapId) ? mapId : 'neon_city';
    if (this.data.selectedMap === normalized) return normalized;
    this.data.selectedMap = normalized;
    this._notify();
    return normalized;
  }

  resetSave() {
    this.data = createDefaultState();
    this._notify();
  }
}
