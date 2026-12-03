import * as THREE from 'three';
import { CITY_CONFIG, CAR_SPECS } from '../engine/state.js';
import { createCarMesh } from './carModels.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * Arcade-drift player vehicle controller with responsive steering, controlled handbrake drift,
 * nitro overdrive, visual body pitch/roll/heave, clean sliding wall collisions, and VFX hooks.
 */
export class PlayerVehicle {
  /**
   * @param {THREE.Scene} scene
   * @param {object} city
   * @param {object} particles
   * @param {object} eventBus
   * @param {string} carId
   * @param {object} effectiveStats
   */
  constructor(scene, city, particles, eventBus, carId = 'specter', effectiveStats = null) {
    this.scene = scene;
    this.city = city;
    this.particles = particles;
    this.eventBus = eventBus;

    this.carId = carId;
    this.stats = effectiveStats ? { ...effectiveStats } : { ...CAR_SPECS.specter };
    this.carRig = null;

    // Spatial & kinematic state
    const sp = city?.spawnPoint || CITY_CONFIG.SPAWN_POINT;
    this.x = sp.x;
    this.y = sp.y || 0;
    this.z = sp.z;
    this.heading = sp.heading || 0;
    this.vx = 0;
    this.vz = 0;
    this.speed = 0;
    this.vForward = 0;
    this.vLateral = 0;

    // Handling, drift, nitro & health state
    this.steerVisual = 0;
    this._steerInputSmoothed = 0;
    this.wheelSpin = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this._heaveVel = 0;
    this._bobPhase = 0;
    this.prevForwardSpeed = 0;
    this._smoothedAccel = 0;

    this.maxNitro = this.stats.nitroCapacity || 100;
    this.nitro = this.maxNitro;
    this.isNitro = false;
    this._lastNitroActive = false;
    this._nitroLocked = false;
    this._nitroGlow = 0;

    this.isDrifting = false;
    this.driftAngle = 0;
    this.driftIntensity = 0;
    this.driftScoreCurrent = 0;
    this._driftScoreFrac = 0;
    this._driftGripBlend = 0; // 0 = full grip, 1 = full drift
    this._cornerSlide = 0; // 0..1 tyre grip loss from hard cornering at high speed
    this.skidMarks = null; // optional SkidMarks, injected by main.js
    this._burnoutMarkTimer = 0;
    this._driftHoldTime = 0;
    this._wasDrifting = false;
    this.isBurnout = false;
    this._burnoutTime = 0;

    this.maxHealth = this.stats.armor || 100;
    this.health = this.maxHealth;
    this._lastVisualDamage = -1;

    this.rpm = 0.12;
    this._nightFactor = 1.0;
    this._collisionCooldown = 0;
    this._particleTimer = 0;
    this._nitroParticleTimer = 0;

    // Scratch vectors to avoid per-frame allocations
    this._tmpWorldPos = new THREE.Vector3();
    this._tmpVel = { x: 0, y: 0, z: 0 };
    this._tmpFwd = { x: 0, y: 0, z: -1 };
    this._tmpNormal = { x: 0, y: 0, z: 0 };

    this.setCar(carId, effectiveStats);
    this._syncTransform();
  }

  /**
   * Hot-swaps the 3D car model and updates effective physics & customization parameters.
   */
  setCar(carId, effectiveStats = null) {
    const resolvedId =
      typeof carId === 'string' && Object.hasOwn(CAR_SPECS, carId) ? carId : 'specter';
    this.carId = resolvedId;
    this.stats = effectiveStats ? { ...effectiveStats } : { ...CAR_SPECS[resolvedId] };

    const nitroRatio = this.maxNitro > 0 ? this.nitro / this.maxNitro : 1;
    this.maxNitro = this.stats.nitroCapacity || 100;
    this.nitro = clamp(nitroRatio * this.maxNitro, 0, this.maxNitro);

    const healthRatio = this.maxHealth > 0 ? this.health / this.maxHealth : 1;
    this.maxHealth = this.stats.armor || 100;
    this.health = clamp(healthRatio * this.maxHealth, 1, this.maxHealth);

    // Build replacement rig before removing/disposing the current rig to avoid leaving the scene car-less on failure.
    const nextRig = createCarMesh(resolvedId, {
      bodyColor: this.stats.bodyColor,
      accentColor: this.stats.accentColor,
      rimColor: this.stats.rimColor,
      finish: this.stats.finish,
      livery: this.stats.livery,
      underglow: this.stats.underglow,
      enableHeadlights: true,
    });

    if (this.carRig && this.carRig.root && this.scene) {
      this.scene.remove(this.carRig.root);
      this.carRig.dispose?.();
    }

    this.carRig = nextRig;

    if (this.scene) {
      this.scene.add(this.carRig.root);
    }

    if (typeof this.carRig.setNightFactor === 'function') {
      this.carRig.setNightFactor(this._nightFactor);
    }

    this._lastVisualDamage = -1;
    this._syncVisualDamage();
    this._syncBodyMotion();
    this._syncTransform();
  }

  /**
   * Applies live Paint Shop customization (bodyColor, accentColor, rimColor, finish, livery, underglow)
   * without rebuilding the car rig when supported, falling back to setCar otherwise.
   */
  applyCustomization(custom) {
    if (!custom || typeof custom !== 'object') return;
    const keys = ['bodyColor', 'accentColor', 'rimColor', 'finish', 'livery', 'underglow'];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (custom[k] !== undefined) {
        this.stats[k] = custom[k];
      }
    }

    if (this.carRig && typeof this.carRig.applyCustomization === 'function') {
      this.carRig.applyCustomization(custom);
    } else {
      this.setCar(this.carId, this.stats);
    }
  }

  /**
   * Scales headlights, volumetric beams, and neon underglow for day/dusk/night cycle.
   * Brake lights remain vivid at all times of day.
   * @param {number} nightFactor - 0 (full day) to 1 (full night)
   */
  setNightFactor(nightFactor) {
    const nf = clamp(Number(nightFactor) || 0, 0, 1);
    if (Math.abs(nf - this._nightFactor) < 0.001) return;
    this._nightFactor = nf;
    if (this.carRig && typeof this.carRig.setNightFactor === 'function') {
      this.carRig.setNightFactor(nf);
    }
  }

  /**
   * Teleports vehicle to spawnPoint, zeroes velocity, refills nitro & health.
   */
  reset(spawnPoint = null) {
    const sp = spawnPoint || this.city?.spawnPoint || CITY_CONFIG.SPAWN_POINT;
    this.x = sp.x ?? 0;
    this.y = sp.y ?? 0;
    this.z = sp.z ?? 60;
    this.heading = sp.heading ?? 0;
    this.vx = 0;
    this.vz = 0;
    this.speed = 0;
    this.vForward = 0;
    this.vLateral = 0;
    this.prevForwardSpeed = 0;
    this._smoothedAccel = 0;

    this.steerVisual = 0;
    this._steerInputSmoothed = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this._heaveVel = 0;

    this.nitro = this.maxNitro;
    this.isNitro = false;
    this._lastNitroActive = false;
    this._nitroLocked = false;
    this._nitroGlow = 0;

    this.isDrifting = false;
    this.driftAngle = 0;
    this.driftIntensity = 0;
    this.driftScoreCurrent = 0;
    this._driftScoreFrac = 0;
    this._driftGripBlend = 0;
    this._cornerSlide = 0;
    this._driftHoldTime = 0;
    this._wasDrifting = false;
    this.isBurnout = false;
    this._burnoutTime = 0;

    this.health = this.maxHealth;
    this._lastVisualDamage = -1;
    this.rpm = 0.12;
    this._collisionCooldown = 0;

    if (this.carRig) {
      this.carRig.setBrakeLight(0);
      this.carRig.setNitroGlow(0);
      if (this.carRig.wheels) {
        this.carRig.wheels.fl.rotation.y = 0;
        this.carRig.wheels.fr.rotation.y = 0;
      }
      this._syncBodyMotion();
      this._syncVisualDamage();
    }
    this._syncTransform();
  }

  /**
   * Quick road recovery (e.g. pressing R) snapping to the nearest road centerline.
   */
  resetToRoad() {
    if (this.city && typeof this.city.getNearestRoadPoint === 'function') {
      const roadPt = this.city.getNearestRoadPoint(this.x, this.z);
      if (roadPt) {
        this.x = roadPt.x;
        this.y = 0;
        this.z = roadPt.z;
        this.heading = roadPt.heading ?? this.heading;
        this.vx = 0;
        this.vz = 0;
        this.speed = 0;
        this.vForward = 0;
        this.vLateral = 0;
        this.prevForwardSpeed = 0;
        this._smoothedAccel = 0;
        this._steerInputSmoothed = 0;
        this.steerVisual = 0;
        this.bodyPitch = 0;
        this.bodyRoll = 0;
        this.bodyHeave = 0;
        this._heaveVel = 0;
        this.isDrifting = false;
        this.driftAngle = 0;
        this.driftIntensity = 0;
        this.driftScoreCurrent = 0;
        this._driftScoreFrac = 0;
        this._driftGripBlend = 0;
        this._cornerSlide = 0;
        this._driftHoldTime = 0;
        if (this._wasDrifting && this.eventBus) {
          this.eventBus.emit('player:drift', { active: false, intensity: 0, scoreDelta: 0 });
        }
        this._wasDrifting = false;
        this.isBurnout = false;
        this._burnoutTime = 0;
        if (this.isNitro && this.eventBus) {
          this.eventBus.emit('player:nitro', {
            active: false,
            ratio: this.maxNitro > 0 ? this.nitro / this.maxNitro : 0,
          });
        }
        this.isNitro = false;
        this._lastNitroActive = false;
        this._nitroGlow = 0;
        this.rpm = 0.12;
        if (this.carRig) {
          this.carRig.setBrakeLight(0);
          this.carRig.setNitroGlow(0);
          if (this.carRig.wheels) {
            this.carRig.wheels.fl.rotation.y = 0;
            this.carRig.wheels.fr.rotation.y = 0;
          }
        }
        this._syncBodyMotion();
        this._syncTransform();
        return;
      }
    }
    this.reset();
  }

  /**
   * Clears armed transient input states (e.g. burnout launch kick) when leaving driving mode.
   */
  clearTransientState() {
    this.isBurnout = false;
    this._burnoutTime = 0;
  }

  /**
   * Applies an external velocity impulse (e.g. AI traffic or police bump).
   */
  applyImpulse(ix, iz, damage = 0) {
    if (!Number.isFinite(ix) || !Number.isFinite(iz)) return;
    this.vx += ix;
    this.vz += iz;
    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const rx = Math.cos(this.heading);
    const rz = -Math.sin(this.heading);
    this.vForward = this.vx * fx + this.vz * fz;
    this.vLateral = this.vx * rx + this.vz * rz;
    this.speed = Math.hypot(this.vx, this.vz);
    if (Number.isFinite(damage) && damage > 0) {
      this.health = Math.max(0, this.health - damage);
      this._syncVisualDamage();
    }
    const impulseMag = Math.hypot(ix, iz);
    if (impulseMag > 1.5) {
      this._heaveVel -= clamp(impulseMag * 0.015, 0.03, 0.16);
    }
    if (impulseMag > 2.5 && this._collisionCooldown <= 0) {
      const intensity = clamp(impulseMag / 22, 0.12, 1);
      this._collisionCooldown = 0.16;
      if (this.eventBus) {
        this.eventBus.emit('player:collision', {
          intensity,
          x: this.x,
          z: this.z,
          type: 'vehicle',
        });
      }
    }
  }

  update(dt, input, isControlEnabled = true) {
    if (!dt || dt <= 0) return;
    const clampedDt = Math.min(dt, 0.05);

    if (this._collisionCooldown > 0) {
      this._collisionCooldown = Math.max(0, this._collisionCooldown - clampedDt);
    }

    const throttle = isControlEnabled && input ? input.throttle || 0 : 0;
    const brake = isControlEnabled && input ? input.brake || 0 : 0;
    const rawSteer = isControlEnabled && input ? input.steer || 0 : 0;
    const handbrake = isControlEnabled && input ? Boolean(input.handbrake) : false;
    const nitroPressed = isControlEnabled && input ? Boolean(input.nitro) : false;

    // Progressive steering smoothing so keyboard taps feel organic and responsive
    const steerLambda = Math.abs(rawSteer) > 0.01 ? 14.5 : 20.0;
    this._steerInputSmoothed = damp(this._steerInputSmoothed, rawSteer, steerLambda, clampedDt);
    const steerInput = this._steerInputSmoothed;

    // Basis vectors (forward = -Z at heading = 0)
    let fx = -Math.sin(this.heading);
    let fz = -Math.cos(this.heading);
    let rx = Math.cos(this.heading);
    let rz = -Math.sin(this.heading);

    let vFwd = this.vx * fx + this.vz * fz;
    let vLat = this.vx * rx + this.vz * rz;
    const prevSpeed = Math.hypot(this.vx, this.vz);

    // Burnout: standing still with throttle + (brake or handbrake) spins the wheels in place
    const holdingBurnout = brake > 0 || handbrake;
    const wasBurnout = this.isBurnout;
    this.isBurnout = throttle > 0 && holdingBurnout && Math.abs(vFwd) < 2.5;

    // --- 1. Nitro Logic ---
    if (this.nitro <= 0.5) {
      this._nitroLocked = true;
    } else if (this.nitro >= 6) {
      this._nitroLocked = false;
    }

    const canNitro =
      nitroPressed &&
      !this._nitroLocked &&
      !this.isBurnout &&
      this.nitro > 0 &&
      ((throttle > 0 && vFwd >= -1.0) || vFwd > 4);
    this.isNitro = canNitro;

    if (this.isNitro) {
      const drainRate = 27; // units/sec
      this.nitro = Math.max(0, this.nitro - drainRate * clampedDt);
    } else {
      const passiveRecharge = 4.2;
      this.nitro = Math.min(this.maxNitro, this.nitro + passiveRecharge * clampedDt);
    }

    if (this.eventBus && this.isNitro !== this._lastNitroActive) {
      this._lastNitroActive = this.isNitro;
      this.eventBus.emit('player:nitro', {
        active: this.isNitro,
        ratio: this.maxNitro > 0 ? this.nitro / this.maxNitro : 0,
      });
    }

    // --- 2. Longitudinal Acceleration, Braking & Reverse ---
    const baseMaxSpeed = this.stats.maxSpeed || 48;
    const nitroBoostMult = this.stats.nitroBoost || 1.38;
    const maxSpeed = this.isNitro ? baseMaxSpeed * nitroBoostMult : baseMaxSpeed;
    const maxReverse = 16;
    const baseAccelStat = this.stats.acceleration || 26;
    const handlingStat = this.stats.handling || 1.0;
    const driftControlStat = this.stats.driftControl || 1.0;

    // Realistic-arcade acceleration curve: punchy launch (~0.9-1.4G) tapering smoothly toward top speed
    const driveAccel = baseAccelStat * 0.34;
    const speedFrac = clamp(Math.max(0, vFwd) / Math.max(maxSpeed, 1), 0, 1.2);
    const torqueCurve = clamp(1.08 - 0.72 * Math.pow(Math.min(speedFrac, 1), 1.35), 0.26, 1.08);
    const nitroAccelMult = this.isNitro ? 1.48 : 1.0;
    // Braking decoupled from driveAccel so reducing acceleration never compromises stopping power
    const brakeDecel = clamp(26 + (handlingStat - 1) * 7, 24, 38);

    if (this.isBurnout) {
      this._burnoutTime = Math.min(2.5, this._burnoutTime + clampedDt);
      vFwd = damp(vFwd, 0, 12, clampedDt);
    } else {
      // Launch kick when brake/handbrake is released with throttle still held
      if (wasBurnout && throttle > 0 && !holdingBurnout) {
        vFwd += Math.min(5, this._burnoutTime * 3);
      }
      this._burnoutTime = 0;
    }

    let isBraking = false;
    if (this.isBurnout) {
      isBraking = true;
    } else if (throttle > 0) {
      if (vFwd < -1.0) {
        vFwd += brakeDecel * clampedDt;
        if (vFwd > 0) vFwd = 0;
        isBraking = true;
      } else {
        vFwd += throttle * driveAccel * torqueCurve * nitroAccelMult * clampedDt;
      }
    }

    if (brake > 0 && !this.isBurnout) {
      if (vFwd > 1.2) {
        vFwd -= brake * brakeDecel * clampedDt;
        if (vFwd < 0) vFwd = 0;
        isBraking = true;
      } else {
        vFwd -= brake * 10.5 * clampedDt;
        isBraking = true;
      }
    }

    if (handbrake && !this.isBurnout) {
      if (vFwd > 3) {
        const hbDecel = this._driftGripBlend > 0.5 ? 3.0 : 6.5;
        vFwd -= hbDecel * clampedDt;
        isBraking = true;
      } else if (Math.abs(vFwd) > 0) {
        const hbStopDecel = 14.0;
        if (Math.abs(vFwd) <= hbStopDecel * clampedDt) {
          vFwd = 0;
        } else {
          vFwd -= Math.sign(vFwd) * hbStopDecel * clampedDt;
        }
        isBraking = true;
      }
    }

    // Continuous speed-normalized aerodynamic drag so every car & upgrade tier reaches advertised maxSpeed
    if (vFwd > 0.5) {
      const aeroDrag = driveAccel * 0.22 * speedFrac * speedFrac;
      vFwd = Math.max(0, vFwd - aeroDrag * clampedDt);
    }

    if (throttle === 0 && brake === 0 && !handbrake) {
      const coastDrag = 4.2 + Math.abs(vFwd) * 0.12;
      if (Math.abs(vFwd) <= coastDrag * clampedDt) {
        vFwd = 0;
      } else {
        vFwd -= Math.sign(vFwd) * coastDrag * clampedDt;
      }
    } else if (throttle > 0 || brake > 0) {
      if (vFwd > maxSpeed) {
        vFwd = damp(vFwd, maxSpeed, 3.8, clampedDt);
      } else if (vFwd < -maxReverse) {
        vFwd = -maxReverse;
      }
    }

    // Reconstruct world velocity BEFORE heading rotation so turning creates real lateral slip inertia
    this.vx = fx * vFwd + rx * vLat;
    this.vz = fz * vFwd + rz * vLat;

    // --- 3. Steering & Physics-Driven Controlled Arcade Drift ---
    const speedMag = Math.hypot(this.vx, this.vz);
    const speedFactor = clamp(speedMag / 7.5, 0, 1);
    const highSpeedSteerDamp = 1 - 0.3 * clamp((speedMag - 20) / 55, 0, 1);

    const slipAngle = speedMag > 3 ? Math.atan2(vLat, Math.max(Math.abs(vFwd), 0.1)) : 0;
    const absSlip = Math.abs(slipAngle);
    const wantsDrift = handbrake && vFwd > 8.0 && (Math.abs(steerInput) > 0.05 || absSlip > 0.12);
    const sustainingDrift =
      this._wasDrifting &&
      vFwd > 7.5 &&
      absSlip > 0.14 &&
      (handbrake || Math.abs(steerInput) > 0.08);

    const targetDriftBlend = wantsDrift || sustainingDrift ? 1 : 0;
    this._driftGripBlend = damp(
      this._driftGripBlend,
      targetDriftBlend,
      targetDriftBlend > this._driftGripBlend ? 12.0 : 4.5,
      clampedDt
    );

    const reverseSign = vFwd >= -0.3 ? 1 : -1;
    const baseTurnRate = 2.35 * handlingStat * highSpeedSteerDamp;
    const driftTurnBonus = 1 + this._driftGripBlend * 0.34 * driftControlStat;
    let yawRate = steerInput * baseTurnRate * driftTurnBonus * speedFactor * reverseSign;

    // Smoothly attenuate into-slide yawRate above ~20 deg slip while preserving full counter-steer authority
    if (absSlip > 0.35 && vFwd > 5 && Math.sign(steerInput) === Math.sign(slipAngle)) {
      const intoSlideScale = clamp(1 - (absSlip - 0.35) / 0.32, 0.18, 1);
      yawRate *= intoSlideScale;
    }

    // Assisted counter-steer stability: gently pulls nose back toward velocity vector on extreme slides
    if (absSlip > 0.62 && vFwd > 5) {
      const excess = absSlip - 0.62;
      yawRate -= Math.sign(slipAngle) * excess * 3.4 * driftControlStat;
    } else if (Math.abs(rawSteer) < 0.05 && absSlip > 0.08 && vFwd > 6) {
      // Gentle self-aligning caster torque on drift exit when steering is released
      yawRate -= slipAngle * 1.4 * driftControlStat * speedFactor;
    }

    this.heading += yawRate * clampedDt;

    fx = -Math.sin(this.heading);
    fz = -Math.cos(this.heading);
    rx = Math.cos(this.heading);
    rz = -Math.sin(this.heading);

    // Re-project world velocity into the NEW heading frame -> natural speed-scaled slip angle
    vFwd = this.vx * fx + this.vz * fz;
    vLat = this.vx * rx + this.vz * rz;

    // Higher driftControl improves slide smoothness/control instead of choking off drift
    const normalGrip = 19.0 * handlingStat;
    const driftGrip = clamp(2.65 - 0.25 * (driftControlStat - 1.0), 2.1, 2.75);
    const driftGripMix = normalGrip + (driftGrip - normalGrip) * this._driftGripBlend;

    // Hard cornering near top speed: tyres give up a little grip (mild slide + chirp), not a drift
    const speedLoad = clamp((speedMag / baseMaxSpeed - 0.75) / 0.25, 0, 1);
    const steerLoad = clamp((Math.abs(steerInput) - 0.55) / 0.4, 0, 1);
    const targetCornerSlide = vFwd > 8 ? speedLoad * steerLoad : 0;
    this._cornerSlide = damp(
      this._cornerSlide,
      targetCornerSlide,
      targetCornerSlide > this._cornerSlide ? 6 : 3,
      clampedDt
    );
    const effectiveGrip = driftGripMix * (1 - 0.3 * this._cornerSlide);

    // Subtle speed-scaled tail kick when initiating a handbrake drift
    if (wantsDrift && Math.abs(steerInput) > 0.08) {
      const kick = steerInput * clamp(speedMag * 0.42, 4.5, 16.0) * clampedDt;
      vLat += kick;
    }

    const prevLatAbs = Math.abs(vLat);
    vLat *= Math.exp(-effectiveGrip * clampedDt);

    // Wide emergency lateral cap to prevent uncontrollable spin-outs without fighting normal drift yaw
    const maxLat = Math.max(8.5, Math.abs(vFwd) * 0.95);
    vLat = clamp(vLat, -maxLat, maxLat);

    // Preserve arcade cornering momentum during controlled throttle drifts without exceeding maxSpeed
    if (this._driftGripBlend > 0.35 && throttle > 0 && vFwd > 8) {
      const latLost = Math.max(0, prevLatAbs - Math.abs(vLat));
      const maxDriftFwd = Math.sqrt(Math.max(0, maxSpeed * maxSpeed - vLat * vLat));
      vFwd += Math.min(latLost * 0.36, Math.max(0, maxDriftFwd - vFwd));
    }

    this.vx = fx * vFwd + rx * vLat;
    this.vz = fz * vFwd + rz * vLat;

    // --- 4. Integrate Position & Resolve Clean Sliding Collisions ---
    this.x += this.vx * clampedDt;
    this.z += this.vz * clampedDt;

    const wallImpact = this._resolveCityCollisions();

    vFwd = this.vx * fx + this.vz * fz;
    vLat = this.vx * rx + this.vz * rz;

    // --- 5. Drift Scoring, Exit Boost & Nitro Recharge ---
    const postSpeed = Math.hypot(this.vx, this.vz);
    const postSlip = postSpeed > 4 ? Math.atan2(vLat, Math.max(Math.abs(vFwd), 0.1)) : 0;
    const hardWallHit = wallImpact > 6.0;
    if (hardWallHit) {
      this._driftHoldTime = 0;
    }
    const isNowDrifting =
      !hardWallHit && postSpeed > 9.5 && Math.abs(postSlip) > 0.16 && vFwd > 5.5;

    if (isNowDrifting) {
      this.isDrifting = true;
      this.driftAngle = postSlip;
      this.driftIntensity = clamp((Math.abs(postSlip) - 0.14) / 0.55, 0.18, 1);
      this._driftHoldTime += clampedDt;

      // Framerate-independent float accumulator (fixes Math.round zeroing out at 60/120+ FPS)
      const speedMult = clamp(postSpeed / 26, 0.5, 2.2);
      this._driftScoreFrac += 240 * this.driftIntensity * speedMult * clampedDt;
      const scoreDelta = Math.floor(this._driftScoreFrac);
      if (scoreDelta > 0) {
        this._driftScoreFrac -= scoreDelta;
        this.driftScoreCurrent += scoreDelta;
      }

      if (!this.isNitro) {
        const driftNitroGain = (15 + 10 * this.driftIntensity) * clampedDt;
        this.nitro = Math.min(this.maxNitro, this.nitro + driftNitroGain);
      }

      if (this.eventBus) {
        this.eventBus.emit('player:drift', {
          active: true,
          intensity: this.driftIntensity,
          scoreDelta,
        });
      }
    } else {
      if (
        !hardWallHit &&
        this._wasDrifting &&
        this._driftHoldTime > 0.7 &&
        throttle > 0 &&
        vFwd > 12
      ) {
        const boost = Math.min(5.0, this._driftHoldTime * 2.5);
        this.vx += fx * boost;
        this.vz += fz * boost;
      }

      if (this._wasDrifting && this.eventBus) {
        this.eventBus.emit('player:drift', {
          active: false,
          intensity: 0,
          scoreDelta: 0,
        });
      }

      this.isDrifting = false;
      this.driftAngle = damp(this.driftAngle, 0, 10, clampedDt);
      this.driftIntensity = 0;
      this._driftHoldTime = 0;
      this._driftScoreFrac = 0;
      if (this.driftScoreCurrent > 0) {
        this.driftScoreCurrent = 0;
      }
    }
    this._wasDrifting = this.isDrifting;

    // Recompute final kinematics AFTER any drift exit boost so getState() and rawAccel stay exact
    this.vForward = this.vx * fx + this.vz * fz;
    this.vLateral = this.vx * rx + this.vz * rz;
    this.speed = Math.hypot(this.vx, this.vz);

    // Simulated RPM (0.12 idle .. 1.0 redline)
    const speedRatio = clamp(this.speed / Math.max(baseMaxSpeed, 1), 0, 1.45);
    const gearCycle = (speedRatio * 4.2) % 1;
    let targetRpm = clamp(
      0.14 + speedRatio * 0.45 + gearCycle * 0.32 + (this.isNitro ? 0.16 : 0) + throttle * 0.08,
      0.12,
      1.0
    );
    if (this.isBurnout) targetRpm = 0.92;
    this.rpm = damp(this.rpm, targetRpm, 10, clampedDt);

    // --- 6. Visual Rig Animation (Pitch, Roll, Suspension Bob, Wheels, Lights, Particles) ---
    const rawAccel = clamp((this.vForward - this.prevForwardSpeed) / clampedDt, -40, 40);
    this.prevForwardSpeed = this.vForward;
    this._smoothedAccel = damp(this._smoothedAccel, rawAccel, 12, clampedDt);

    const targetPitch = clamp(
      this._smoothedAccel * 0.0024 + (this.isNitro ? 0.034 : 0),
      -0.058,
      0.058
    );
    const targetRoll = clamp(
      -steerInput * clamp(this.speed / 30, 0, 1) * 0.072 - this.vLateral * 0.0048,
      -0.098,
      0.098
    );
    this.bodyPitch = damp(this.bodyPitch, targetPitch, 9.5, clampedDt);
    this.bodyRoll = damp(this.bodyRoll, targetRoll, 9.5, clampedDt);

    // Subtle suspension bob & squat/dive heave spring
    this._bobPhase += clampedDt * (5.5 + this.speed * 0.36);
    const roadRipple =
      this.speed > 1.5 ? Math.sin(this._bobPhase) * 0.005 * clamp(this.speed / 32, 0, 1) : 0;
    const heaveTarget = roadRipple - this._smoothedAccel * 0.00035;
    this._heaveVel += ((heaveTarget - this.bodyHeave) * 140 - this._heaveVel * 16) * clampedDt;
    this.bodyHeave = clamp(this.bodyHeave + this._heaveVel * clampedDt, -0.024, 0.024);

    // Speed-sensitive front wheel steer visual + counter-steer hint during drift
    const maxSteerAngle = 0.5 - 0.14 * clamp(this.speed / 55, 0, 1);
    const counterSteerHint =
      (1 - Math.abs(steerInput) * 0.55) * clamp(this.driftAngle * 0.28, -0.22, 0.22);
    const targetSteerVisual = clamp(steerInput * maxSteerAngle - counterSteerHint, -0.52, 0.52);
    this.steerVisual = damp(this.steerVisual, targetSteerVisual, 14, clampedDt);

    const wheelRadius = this.carRig?.wheelRadius || 0.35;
    this.wheelSpin -= (this.isBurnout ? 40 : this.vForward / wheelRadius) * clampedDt;

    this._nitroGlow = damp(this._nitroGlow, this.isNitro ? 1 : 0, 12, clampedDt);

    if (this.carRig) {
      this.carRig.setBrakeLight(isBraking ? 1 : 0);
      this.carRig.setNitroGlow(this._nitroGlow);
      this._syncBodyMotion();
      this._syncVisualDamage();

      const { fl, fr, rl, rr } = this.carRig.wheels;
      fl.rotation.y = this.steerVisual;
      fr.rotation.y = this.steerVisual;
      if (fl.userData.spinMesh) fl.userData.spinMesh.rotation.x = this.wheelSpin;
      if (fr.userData.spinMesh) fr.userData.spinMesh.rotation.x = this.wheelSpin;
      if (rl.userData.spinMesh) rl.userData.spinMesh.rotation.x = this.wheelSpin;
      if (rr.userData.spinMesh) rr.userData.spinMesh.rotation.x = this.wheelSpin;
    }

    this._syncTransform();
    this._emitParticles(clampedDt, fx, fz, prevSpeed);
  }

  _syncBodyMotion() {
    if (!this.carRig) return;
    if (typeof this.carRig.setBodyMotion === 'function') {
      this.carRig.setBodyMotion(this.bodyPitch, this.bodyRoll, this.bodyHeave);
    } else if (this.carRig.bodyGroup) {
      this.carRig.bodyGroup.rotation.x = this.bodyPitch;
      this.carRig.bodyGroup.rotation.z = this.bodyRoll;
      this.carRig.bodyGroup.position.y = this.bodyHeave;
    }
  }

  _syncVisualDamage() {
    if (!this.carRig || typeof this.carRig.setDamage !== 'function') return;
    const dmg = clamp(1 - this.health / Math.max(1, this.maxHealth), 0, 1);
    if (Math.abs(dmg - this._lastVisualDamage) > 0.02) {
      this._lastVisualDamage = dmg;
      this.carRig.setDamage(dmg);
    }
  }

  _resolveCityCollisions() {
    const radius = this.carRig?.dimensions?.radius || 1.65;
    let maxImpact = 0;
    let hitNormalX = 0;
    let hitNormalZ = 0;
    let hitType = 'block';

    if (this.city && typeof this.city.getCollision === 'function') {
      for (let iter = 0; iter < 3; iter++) {
        const col = this.city.getCollision(this.x, this.z, radius);
        if (!col || !col.hit) break;

        this.x += col.pushX;
        this.z += col.pushZ;

        const nx = col.normalX;
        const nz = col.normalZ;
        const vn = this.vx * nx + this.vz * nz;
        if (vn < 0) {
          const impactSpeed = -vn;
          if (impactSpeed > maxImpact) {
            maxImpact = impactSpeed;
            hitNormalX = nx;
            hitNormalZ = nz;
            hitType = col.type || 'block';
          }
          const restitution = 0.26;
          this.vx -= (1 + restitution) * vn * nx;
          this.vz -= (1 + restitution) * vn * nz;
          this.vx *= 0.9;
          this.vz *= 0.9;
        }
      }
    }

    const bound = (this.city?.mapBounds?.halfSize ?? CITY_CONFIG.WORLD_HALF_SIZE) - radius;
    if (this.x > bound) {
      this.x = bound;
      if (this.vx > 0) this.vx *= -0.25;
    } else if (this.x < -bound) {
      this.x = -bound;
      if (this.vx < 0) this.vx *= -0.25;
    }
    if (this.z > bound) {
      this.z = bound;
      if (this.vz > 0) this.vz *= -0.25;
    } else if (this.z < -bound) {
      this.z = -bound;
      if (this.vz < 0) this.vz *= -0.25;
    }

    if (maxImpact > 3.2 && this._collisionCooldown <= 0) {
      const intensity = clamp(maxImpact / 28, 0.12, 1);
      this._collisionCooldown = 0.16;
      this._heaveVel -= clamp(maxImpact * 0.012, 0.025, 0.14);

      if (maxImpact > 11) {
        const dmg = (maxImpact - 11) * 0.65;
        this.health = Math.max(0, this.health - dmg);
        this._syncVisualDamage();
      }

      if (this.particles && typeof this.particles.emitSparks === 'function') {
        this._tmpWorldPos.set(
          this.x - hitNormalX * (radius * 0.8),
          0.55,
          this.z - hitNormalZ * (radius * 0.8)
        );
        this._tmpNormal.x = hitNormalX;
        this._tmpNormal.y = 0.35;
        this._tmpNormal.z = hitNormalZ;
        this.particles.emitSparks(
          this._tmpWorldPos,
          this._tmpNormal,
          Math.round(8 + intensity * 14)
        );
      }

      if (this.eventBus) {
        this.eventBus.emit('player:collision', {
          intensity,
          x: this.x,
          z: this.z,
          type: hitType,
        });
      }
    }

    return maxImpact;
  }

  _emitSkidMarks(dt) {
    const marks = this.skidMarks;
    if (!marks || !this.carRig?.wheelPoints) return;

    const sliding = (this.isDrifting || this._cornerSlide > 0.5) && this.speed > 6;
    const { rl, rr } = this.carRig.wheelPoints;
    this._localToWorld(rl, this._tmpWorldPos);
    marks.addWheel('rl', this._tmpWorldPos.x, this._tmpWorldPos.z, sliding);
    this._localToWorld(rr, this._tmpWorldPos);
    marks.addWheel('rr', this._tmpWorldPos.x, this._tmpWorldPos.z, sliding);

    // Stationary burnout: wheels spin in place, so stamp a few overlapping patches
    if (this.isBurnout && this._burnoutTime < 1.5) {
      this._burnoutMarkTimer += dt;
      if (this._burnoutMarkTimer >= 0.25) {
        this._burnoutMarkTimer = 0;
        this._localToWorld(rl, this._tmpWorldPos);
        marks.stampAt(this._tmpWorldPos.x, this._tmpWorldPos.z, this.heading);
        this._localToWorld(rr, this._tmpWorldPos);
        marks.stampAt(this._tmpWorldPos.x, this._tmpWorldPos.z, this.heading);
      }
    } else {
      this._burnoutMarkTimer = 0;
    }
  }

  _emitParticles(dt, fx, fz) {
    this._emitSkidMarks(dt);
    if (!this.particles || !this.carRig) return;

    if (
      (this.isDrifting || this.isBurnout || this._cornerSlide > 0.35) &&
      typeof this.particles.emitDriftSmoke === 'function'
    ) {
      this._particleTimer += dt;
      if (this._particleTimer >= 0.024) {
        this._particleTimer = 0;
        this._tmpVel.x = this.vx * 0.25;
        this._tmpVel.y = 0.8;
        this._tmpVel.z = this.vz * 0.25;

        const smokeIntensity = this.isBurnout
          ? 1.1
          : this.isDrifting
            ? this.driftIntensity
            : 0.5 + 0.5 * this._cornerSlide;
        const { rl, rr } = this.carRig.wheelPoints;
        this._localToWorld(rl, this._tmpWorldPos);
        this.particles.emitDriftSmoke(this._tmpWorldPos, this._tmpVel, smokeIntensity);

        this._localToWorld(rr, this._tmpWorldPos);
        this.particles.emitDriftSmoke(this._tmpWorldPos, this._tmpVel, smokeIntensity);
      }
    }

    if (this.isNitro && typeof this.particles.emitNitroFlame === 'function') {
      this._nitroParticleTimer += dt;
      if (this._nitroParticleTimer >= 0.022) {
        this._nitroParticleTimer = 0;
        this._tmpFwd.x = fx;
        this._tmpFwd.y = 0;
        this._tmpFwd.z = fz;

        const pts = this.carRig.exhaustPoints;
        for (let i = 0; i < pts.length; i++) {
          this._localToWorld(pts[i], this._tmpWorldPos);
          this.particles.emitNitroFlame(this._tmpWorldPos, this._tmpFwd, 1.0);
        }
      }
    }
  }

  _localToWorld(localVec, outVec) {
    const cos = Math.cos(this.heading);
    const sin = Math.sin(this.heading);
    outVec.x = this.x + localVec.x * cos + localVec.z * sin;
    outVec.y = this.y + localVec.y;
    outVec.z = this.z - localVec.x * sin + localVec.z * cos;
    return outVec;
  }

  _syncTransform() {
    if (!this.carRig || !this.carRig.root) return;
    this.carRig.root.position.set(this.x, this.y, this.z);
    this.carRig.root.rotation.y = this.heading;
  }

  /**
   * Returns a read-only snapshot matching ARCHITECTURE.md Section 3.5.
   */
  getState() {
    const baseMaxSpeed = this.stats.maxSpeed || 48;
    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    return {
      x: this.x,
      y: this.y,
      z: this.z,
      heading: this.heading,
      vx: this.vx,
      vz: this.vz,
      speed: this.speed,
      speedKmh: Math.round(this.speed * 3.6),
      maxSpeedKmh: Math.round(baseMaxSpeed * 3.6),
      speedRatio: clamp(this.speed / Math.max(baseMaxSpeed, 1), 0, 1.5),
      rpm: this.rpm,
      nitro: this.nitro,
      maxNitro: this.maxNitro,
      nitroRatio: this.maxNitro > 0 ? this.nitro / this.maxNitro : 0,
      isNitro: this.isNitro,
      isDrifting: this.isDrifting,
      driftAngle: this.driftAngle,
      driftIntensity: this.driftIntensity,
      driftScoreCurrent: this.driftScoreCurrent,
      health: this.health,
      maxHealth: this.maxHealth,
      forward: { x: fx, z: fz },
      mesh: this.carRig ? this.carRig.root : null,
    };
  }

  /**
   * Applies an external world-space position offset (e.g., from roadblock collisions),
   * re-runs city collision containment so the car never clips into buildings, and syncs the rig.
   */
  applyPositionOffset(dx, dz) {
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) return;
    if (dx === 0 && dz === 0) return;
    this.x += dx;
    this.z += dz;
    this._resolveCityCollisions();
    this._syncTransform();
  }

  dispose() {
    if (this.carRig && this.carRig.root && this.scene) {
      this.scene.remove(this.carRig.root);
      this.carRig.dispose?.();
      this.carRig = null;
    }
  }
}
