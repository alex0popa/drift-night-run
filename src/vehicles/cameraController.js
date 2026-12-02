import * as THREE from 'three';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

const CYCLE_MODES = ['chase', 'hood', 'cinematic'];
const VALID_MODES = new Set(['chase', 'hood', 'cinematic', 'orbit', 'garage']);

/**
 * Dynamic vehicle camera controller supporting chase, hood, cinematic, and menu/garage showroom modes,
 * with elastic speed lag, turn/drift look-ahead, speed/nitro dynamic FOV, and trauma-based screen shake.
 */
export class CameraController {
  /**
   * @param {THREE.PerspectiveCamera} camera
   */
  constructor(camera) {
    this.camera = camera;
    this.mode = 'chase';

    this._currentPos = new THREE.Vector3(0, 4, 68);
    this._currentLookAt = new THREE.Vector3(0, 1, 55);
    this._desiredPos = new THREE.Vector3();
    this._desiredLookAt = new THREE.Vector3();

    this._baseFov = 61;
    this._currentFov = this._baseFov;
    this._shakeTrauma = 0;
    this._shakeTime = 0;
    this._orbitAngle = 0.58;
    this._initialized = false;

    // Smoothed chase/turn dynamics (zero per-frame allocations)
    this._prevHeading = 0;
    this._hasPrevHeading = false;
    this._headingRate = 0;
    this._smoothedSwing = 0;
    this._smoothedLookSide = 0;
    this._nitroKick = 0;
    this._prevSpeedRatio = 0;
    this._accelPull = 0;
  }

  /**
   * @param {'chase'|'hood'|'cinematic'|'orbit'|'garage'} mode
   */
  setMode(mode) {
    if (!VALID_MODES.has(mode)) return;
    const prevMode = this.mode;
    this.mode = mode;

    // Entering garage from gameplay/title starts at a flattering front-3/4 hero angle
    if (mode === 'garage' && prevMode !== 'garage') {
      this._orbitAngle = 0.58;
    }
  }

  /**
   * Cycles through the 3 driving camera modes and returns the new mode string.
   */
  cycleMode() {
    const idx = CYCLE_MODES.indexOf(this.mode);
    const next = CYCLE_MODES[(idx + 1) % CYCLE_MODES.length];
    this.mode = next;
    return this.mode;
  }

  getMode() {
    return this.mode;
  }

  /**
   * Adds trauma (0..1) for impact screen shake.
   */
  addShake(intensity) {
    const amt = clamp(Number(intensity) || 0, 0, 1);
    this._shakeTrauma = clamp(this._shakeTrauma + amt * 0.85, 0, 1);
  }

  /**
   * Instantly snaps camera position and look target to the player car (on spawn/reset).
   */
  snapToTarget(playerState) {
    if (!playerState || !this.camera) return;

    this._prevHeading = playerState.heading ?? 0;
    this._hasPrevHeading = true;
    this._headingRate = 0;
    this._smoothedSwing = 0;
    this._smoothedLookSide = 0;
    this._nitroKick = playerState.isNitro ? 1 : 0;
    this._prevSpeedRatio = clamp(playerState.speedRatio ?? 0, 0, 1.45);
    this._accelPull = 0;

    const isOrbitLike = this.mode === 'orbit' || this.mode === 'garage';
    const targetFov = this._computeTargets(playerState, isOrbitLike, 0.016);
    this._currentPos.copy(this._desiredPos);
    this._currentLookAt.copy(this._desiredLookAt);
    this._currentFov = targetFov;
    this._shakeTrauma = 0;
    this._initialized = true;

    this.camera.position.copy(this._currentPos);
    this.camera.lookAt(this._currentLookAt);
    if (Math.abs(this.camera.fov - this._currentFov) > 0.01) {
      this.camera.fov = this._currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  _computeTargets(playerState, isMenuOrbit, dt) {
    const px = playerState.x ?? 0;
    const py = playerState.y ?? 0;
    const pz = playerState.z ?? 0;
    const heading = playerState.heading ?? 0;
    const fx = playerState.forward ? playerState.forward.x : -Math.sin(heading);
    const fz = playerState.forward ? playerState.forward.z : -Math.cos(heading);
    const rx = Math.cos(heading);
    const rz = -Math.sin(heading);

    const speedRatio = clamp(playerState.speedRatio ?? 0, 0, 1.45);
    const isNitro = Boolean(playerState.isNitro);
    const driftAngle = playerState.driftAngle ?? 0;
    const vx = playerState.vx ?? 0;
    const vz = playerState.vz ?? 0;
    const vLat = vx * rx + vz * rz;

    // Showroom / Menu Orbit modes
    if (this.mode === 'garage' || isMenuOrbit || this.mode === 'orbit') {
      const isGarage = this.mode === 'garage';
      const dist = isGarage ? 5.15 : 5.85;
      const height = isGarage ? 1.22 : 1.88;
      const angle = heading + this._orbitAngle;
      const sinA = Math.sin(angle);
      const cosA = Math.cos(angle);

      this._desiredPos.set(px + sinA * dist, py + height, pz + cosA * dist);

      // Camera horizontal right vector: (cosA, 0, -sinA)
      // Garage drawer sits on the right -> shift look target right so car frames cleanly on the left.
      // Title UI sits on the left -> shift look target left so car shines on the right.
      const frameOffset = isGarage ? 0.68 : -0.55;
      this._desiredLookAt.set(
        px + cosA * frameOffset,
        py + (isGarage ? 0.58 : 0.72),
        pz - sinA * frameOffset
      );
      return isGarage ? 46 : 54;
    }

    // Smooth yaw rate & nitro/acceleration elastic responses for driving cameras
    if (!this._hasPrevHeading) {
      this._prevHeading = heading;
      this._hasPrevHeading = true;
    }
    const dHeading = normalizeAngle(heading - this._prevHeading);
    this._prevHeading = heading;
    const rawHeadingRate = dt > 0.0001 ? clamp(dHeading / dt, -3.5, 3.5) : 0;
    this._headingRate = damp(this._headingRate, rawHeadingRate, 9.5, dt);

    const nitroTarget = isNitro ? 1 : 0;
    this._nitroKick = damp(this._nitroKick, nitroTarget, isNitro ? 8.5 : 4.2, dt);

    const speedAccel = dt > 0.0001 ? clamp((speedRatio - this._prevSpeedRatio) / dt, -2.5, 2.5) : 0;
    this._prevSpeedRatio = speedRatio;
    this._accelPull = damp(this._accelPull, clamp(speedAccel * 0.35, -0.35, 0.55), 7.5, dt);

    if (this.mode === 'hood') {
      // Crisp hood/cockpit camera with forward velocity lead & nitro FOV rush
      this._desiredPos.set(px + fx * 0.42, py + 1.18, pz + fz * 0.42);
      this._desiredLookAt.set(
        px + fx * 18 + vx * 0.14 + rx * clamp(this._headingRate * 0.9, -1.4, 1.4),
        py + 0.92,
        pz + fz * 18 + vz * 0.14 + rz * clamp(this._headingRate * 0.9, -1.4, 1.4)
      );
      return 68 + speedRatio * 11 + this._nitroKick * 8.0;
    }

    if (this.mode === 'cinematic') {
      // Low-slung dynamic quarter-chase showcasing car silhouette, rims & drift slides
      const targetBias = clamp(-driftAngle * 2.1 - this._headingRate * 0.45, -1.85, 1.85) + 1.1;
      this._smoothedSwing = damp(this._smoothedSwing, targetBias, 6.5, dt);
      const dist = 5.95 + speedRatio * 1.1 + this._nitroKick * 0.85 + this._accelPull * 0.4;
      this._desiredPos.set(
        px - fx * dist + rx * this._smoothedSwing,
        py + 1.62,
        pz - fz * dist + rz * this._smoothedSwing
      );
      this._desiredLookAt.set(px + fx * 6.8 + vx * 0.11, py + 0.82, pz + fz * 6.8 + vz * 0.11);
      return 63 + speedRatio * 12.5 + this._nitroKick * 8.5;
    }

    // Default: 'chase' — elastic pullback, turn/drift look-ahead into corners, speed FOV + nitro kick
    const targetSwing = clamp(
      -driftAngle * 2.35 - vLat * 0.075 - this._headingRate * 0.38,
      -2.35,
      2.35
    );
    const targetLookSide = clamp(
      driftAngle * 1.65 + vLat * 0.08 + this._headingRate * 1.15,
      -3.4,
      3.4
    );
    this._smoothedSwing = damp(this._smoothedSwing, targetSwing, 7.2, dt);
    this._smoothedLookSide = damp(this._smoothedLookSide, targetLookSide, 8.2, dt);

    const chaseDist = 6.75 + speedRatio * 1.25 + this._nitroKick * 1.05 + this._accelPull * 0.55;
    const chaseHeight = 2.65 + speedRatio * 0.24 - this._nitroKick * 0.12;

    this._desiredPos.set(
      px - fx * chaseDist + rx * this._smoothedSwing,
      py + chaseHeight,
      pz - fz * chaseDist + rz * this._smoothedSwing
    );

    const lookAhead = 7.6 + speedRatio * 4.8 + this._nitroKick * 1.5;
    this._desiredLookAt.set(
      px + fx * lookAhead + vx * 0.14 + rx * this._smoothedLookSide,
      py + 1.02,
      pz + fz * lookAhead + vz * 0.14 + rz * this._smoothedLookSide
    );

    return this._baseFov + speedRatio * 14.5 + this._nitroKick * 9.5;
  }

  update(dt, playerState, isMenuOrbit = false) {
    if (!this.camera || !playerState) return;
    const clampedDt = Math.min(Math.max(dt || 0.016, 0.001), 0.05);

    if (!this._initialized) {
      this.snapToTarget(playerState);
      return;
    }

    const inShowroom = this.mode === 'garage' || isMenuOrbit || this.mode === 'orbit';
    if (inShowroom) {
      const orbitRate = this.mode === 'garage' ? 0.21 : 0.22;
      this._orbitAngle += orbitRate * clampedDt;
    }

    const targetFov = this._computeTargets(playerState, isMenuOrbit, clampedDt);

    // Smoothness tuning per mode
    const isHood = !inShowroom && this.mode === 'hood';
    const posLambda = isHood ? 32 : inShowroom ? 4.2 : 7.4;
    const posYLambda = isHood ? 32 : inShowroom ? 4.8 : 9.2;
    const lookLambda = isHood ? 32 : inShowroom ? 5.6 : 13.0;

    this._currentPos.x = damp(this._currentPos.x, this._desiredPos.x, posLambda, clampedDt);
    this._currentPos.y = Math.max(
      0.62,
      damp(this._currentPos.y, this._desiredPos.y, posYLambda, clampedDt)
    );
    this._currentPos.z = damp(this._currentPos.z, this._desiredPos.z, posLambda, clampedDt);

    this._currentLookAt.x = damp(
      this._currentLookAt.x,
      this._desiredLookAt.x,
      lookLambda,
      clampedDt
    );
    this._currentLookAt.y = damp(
      this._currentLookAt.y,
      this._desiredLookAt.y,
      lookLambda,
      clampedDt
    );
    this._currentLookAt.z = damp(
      this._currentLookAt.z,
      this._desiredLookAt.z,
      lookLambda,
      clampedDt
    );

    // Dynamic FOV smoothing (faster opening on nitro kick, smooth recovery)
    const fovLambda = this._nitroKick > 0.1 ? 7.5 : 5.2;
    const nextFov = damp(this._currentFov, targetFov, fovLambda, clampedDt);
    if (Math.abs(nextFov - this._currentFov) > 0.01) {
      this._currentFov = nextFov;
      this.camera.fov = this._currentFov;
      this.camera.updateProjectionMatrix();
    }

    // Trauma-based collision shake + subtle nitro rumble
    let shakeX = 0;
    let shakeY = 0;
    const hasTrauma = this._shakeTrauma > 0.001;
    const hasNitroRumble = !inShowroom && this._nitroKick > 0.05;
    if (hasTrauma || hasNitroRumble) {
      this._shakeTime += clampedDt * 46;
      const traumaPower = hasTrauma ? this._shakeTrauma * this._shakeTrauma * 0.42 : 0;
      const nitroRumble = hasNitroRumble ? this._nitroKick * 0.016 : 0;
      const totalPower = traumaPower + nitroRumble;
      shakeX = Math.sin(this._shakeTime * 1.7) * totalPower;
      shakeY = Math.cos(this._shakeTime * 2.3) * totalPower * 0.72;
      if (hasTrauma) {
        this._shakeTrauma = Math.max(0, this._shakeTrauma - 1.85 * clampedDt);
      }
    }

    this.camera.position.set(
      this._currentPos.x + shakeX,
      Math.max(0.58, this._currentPos.y + shakeY),
      this._currentPos.z
    );
    this.camera.lookAt(this._currentLookAt);
  }
}
