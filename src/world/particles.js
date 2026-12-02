/**
 * Zero-allocation pooled ParticleSystem for Neon Dusk VFX:
 * - Drift tire smoke & wheel sparks
 * - Nitro cyan-magenta plasma flames
 * - Collision spark showers (with ground bounce)
 * - Checkpoint / pickup / mission celebratory bursts
 * - Ambient Neon Dusk rain streaks wrapped around the player/camera
 */

import * as THREE from 'three';

const PARTICLE_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;

  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vAlpha = aAlpha;
    vColor = aColor;

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(-mvPosition.z, 0.8);
    gl_PointSize = clamp(aSize * (260.0 / dist), 1.5, 92.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    if (vAlpha <= 0.005) discard;

    vec2 c = gl_PointCoord - vec2(0.5);
    float r2 = dot(c, c);
    if (r2 > 0.25) discard;

    // Soft glowing core with smooth feathered halo
    float radial = 1.0 - smoothstep(0.0, 0.25, r2);
    float core = exp(-r2 * 18.0);
    float alpha = (radial * 0.65 + core * 0.35) * vAlpha;

    gl_FragColor = vec4(vColor * (1.0 + core * 0.45), alpha);
  }
`;

const TEMP_COLOR = new THREE.Color();

export class ParticleSystem {
  /**
   * @param {THREE.Scene} scene
   * @param {{ maxParticles?: number, rainCount?: number }} [options]
   */
  constructor(scene, options = {}) {
    this._scene = scene;
    this._maxParticles = options.maxParticles ?? 900;
    this._rainCount = options.rainCount ?? 260;
    this._cursor = 0;

    // Pre-allocated GPU attribute buffers
    const n = this._maxParticles;
    this._positions = new Float32Array(n * 3);
    this._colors = new Float32Array(n * 3);
    this._sizes = new Float32Array(n);
    this._alphas = new Float32Array(n);

    // Pre-allocated CPU simulation arrays (zero GC per frame)
    this._vx = new Float32Array(n);
    this._vy = new Float32Array(n);
    this._vz = new Float32Array(n);
    this._life = new Float32Array(n);
    this._maxLife = new Float32Array(n);
    this._startSize = new Float32Array(n);
    this._endSize = new Float32Array(n);
    this._startAlpha = new Float32Array(n);
    this._gravity = new Float32Array(n);
    this._drag = new Float32Array(n);
    this._bounce = new Uint8Array(n);

    // Move inactive particles far below ground
    for (let i = 0; i < n; i++) {
      this._positions[i * 3 + 1] = -9999;
    }

    this._geometry = new THREE.BufferGeometry();
    this._geometry.setAttribute('position', new THREE.BufferAttribute(this._positions, 3));
    this._geometry.setAttribute('aColor', new THREE.BufferAttribute(this._colors, 3));
    this._geometry.setAttribute('aSize', new THREE.BufferAttribute(this._sizes, 1));
    this._geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this._alphas, 1));

    this._material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this._points = new THREE.Points(this._geometry, this._material);
    this._points.name = 'NeonVFXParticles';
    this._points.frustumCulled = false;
    this._scene.add(this._points);

    // Ambient Neon Dusk Rain / Atmospheric Streaks
    this._initAmbientRain();
  }

  _initAmbientRain() {
    const count = this._rainCount;
    this._rainBoxW = 68;
    this._rainBoxH = 26;
    this._rainBoxD = 68;
    this._rainStreakLen = 1.05;

    // Each streak = 2 vertices (6 floats)
    this._rainPositions = new Float32Array(count * 6);
    this._rainColors = new Float32Array(count * 6);
    this._rainSpeeds = new Float32Array(count);
    this._rainBaseX = new Float32Array(count);
    this._rainBaseY = new Float32Array(count);
    this._rainBaseZ = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const rx = (Math.random() - 0.5) * this._rainBoxW;
      const ry = Math.random() * this._rainBoxH;
      const rz = (Math.random() - 0.5) * this._rainBoxD;
      this._rainBaseX[i] = rx;
      this._rainBaseY[i] = ry;
      this._rainBaseZ[i] = rz;
      this._rainSpeeds[i] = 17 + Math.random() * 11;

      // Subtle cyan/lavender neon tint
      const isCyan = Math.random() < 0.72;
      const r = isCyan ? 0.35 : 0.75;
      const g = isCyan ? 0.85 : 0.42;
      const b = 1.0;

      const c6 = i * 6;
      // Top vertex dimmer, bottom tip brighter
      this._rainColors[c6] = r * 0.35;
      this._rainColors[c6 + 1] = g * 0.35;
      this._rainColors[c6 + 2] = b * 0.45;
      this._rainColors[c6 + 3] = r;
      this._rainColors[c6 + 4] = g;
      this._rainColors[c6 + 5] = b;

      this._writeRainStreak(i, rx, ry, rz);
    }

    this._rainGeo = new THREE.BufferGeometry();
    this._rainGeo.setAttribute('position', new THREE.BufferAttribute(this._rainPositions, 3));
    this._rainGeo.setAttribute('color', new THREE.BufferAttribute(this._rainColors, 3));

    this._rainMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this._rainLines = new THREE.LineSegments(this._rainGeo, this._rainMat);
    this._rainLines.name = 'AmbientNeonRain';
    this._rainLines.frustumCulled = false;
    this._scene.add(this._rainLines);
  }

  _writeRainStreak(i, x, y, z) {
    const p6 = i * 6;
    const len = this._rainStreakLen;
    this._rainPositions[p6] = x + 0.14;
    this._rainPositions[p6 + 1] = y + len;
    this._rainPositions[p6 + 2] = z + 0.08;
    this._rainPositions[p6 + 3] = x;
    this._rainPositions[p6 + 4] = y;
    this._rainPositions[p6 + 5] = z;
  }

  _spawn(x, y, z, vx, vy, vz, r, g, b, life, startSize, endSize, alpha, gravity, drag, bounce = 0) {
    const idx = this._cursor;
    this._cursor = (this._cursor + 1) % this._maxParticles;

    const p3 = idx * 3;
    this._positions[p3] = x;
    this._positions[p3 + 1] = y;
    this._positions[p3 + 2] = z;

    this._colors[p3] = r;
    this._colors[p3 + 1] = g;
    this._colors[p3 + 2] = b;

    this._vx[idx] = vx;
    this._vy[idx] = vy;
    this._vz[idx] = vz;

    this._life[idx] = life;
    this._maxLife[idx] = life;
    this._startSize[idx] = startSize;
    this._endSize[idx] = endSize;
    this._startAlpha[idx] = alpha;
    this._gravity[idx] = gravity;
    this._drag[idx] = drag;
    this._bounce[idx] = bounce;

    this._sizes[idx] = startSize;
    this._alphas[idx] = alpha;
  }

  /**
   * Emits stylized drift tire smoke and occasional hot wheel sparks.
   * @param {{ x: number, y?: number, z: number }} position
   * @param {{ x?: number, y?: number, z?: number }} [velocity]
   * @param {number} [intensity]
   */
  emitDriftSmoke(position, velocity = null, intensity = 1) {
    if (!position) return;
    const clamped = Math.max(0.15, Math.min(2.0, intensity));
    const vxBase = velocity ? (velocity.x || 0) * 0.25 : 0;
    const vzBase = velocity ? (velocity.z || 0) * 0.25 : 0;
    const py = (position.y ?? 0.12) + 0.08;

    const puffCount = clamped > 0.85 ? 2 : 1;
    for (let i = 0; i < puffCount; i++) {
      const jitterX = (Math.random() - 0.5) * 0.45;
      const jitterZ = (Math.random() - 0.5) * 0.45;
      const isCyanTint = Math.random() < 0.38;

      this._spawn(
        position.x + jitterX,
        py,
        position.z + jitterZ,
        vxBase + (Math.random() - 0.5) * 2.2,
        0.55 + Math.random() * 0.9,
        vzBase + (Math.random() - 0.5) * 2.2,
        isCyanTint ? 0.35 : 0.62,
        isCyanTint ? 0.68 : 0.48,
        0.92,
        0.42 + Math.random() * 0.32,
        0.55 * clamped,
        2.15 * clamped,
        0.34 * Math.min(1.2, clamped),
        0.5, // gentle upward drift
        2.4,
        0
      );
    }

    // Occasional hot amber/cyan wheel sparks on hard drifts
    if (clamped > 0.5 && Math.random() < 0.42 * clamped) {
      const hotCyan = Math.random() < 0.25;
      this._spawn(
        position.x,
        py + 0.05,
        position.z,
        vxBase * 1.4 + (Math.random() - 0.5) * 5.0,
        1.8 + Math.random() * 2.4,
        vzBase * 1.4 + (Math.random() - 0.5) * 5.0,
        hotCyan ? 0.2 : 1.0,
        hotCyan ? 0.95 : 0.68,
        hotCyan ? 1.0 : 0.18,
        0.22 + Math.random() * 0.18,
        0.24,
        0.05,
        0.95,
        -12.0,
        1.2,
        1
      );
    }
  }

  /**
   * Emits high-energy cyan-to-magenta nitro exhaust plasma.
   * @param {{ x: number, y?: number, z: number }} position
   * @param {{ x: number, y?: number, z: number }} forward
   * @param {number} [intensity]
   */
  emitNitroFlame(position, forward = null, intensity = 1) {
    if (!position) return;
    const clamped = Math.max(0.2, Math.min(2.0, intensity));
    const fx = forward ? forward.x || 0 : 0;
    const fy = forward ? forward.y || 0 : 0;
    const fz = forward ? forward.z || -1 : -1;
    const py = position.y ?? 0.35;

    const count = clamped > 0.8 ? 3 : 2;
    for (let i = 0; i < count; i++) {
      const jetSpeed = (9.5 + Math.random() * 7.5) * clamped;
      const spread = 1.3;
      const isCore = i === 0;
      const isMagenta = !isCore && Math.random() < 0.45;

      const r = isCore ? 0.55 : isMagenta ? 1.0 : 0.0;
      const g = isCore ? 0.96 : isMagenta ? 0.18 : 0.92;
      const b = isCore ? 1.0 : isMagenta ? 0.65 : 1.0;

      this._spawn(
        position.x + (Math.random() - 0.5) * 0.16,
        py + (Math.random() - 0.5) * 0.12,
        position.z + (Math.random() - 0.5) * 0.16,
        -fx * jetSpeed + (Math.random() - 0.5) * spread,
        -fy * jetSpeed + (Math.random() - 0.3) * 0.8,
        -fz * jetSpeed + (Math.random() - 0.5) * spread,
        r,
        g,
        b,
        0.16 + Math.random() * 0.15,
        (isCore ? 0.65 : 0.52) * clamped,
        0.12,
        0.92,
        0.2,
        3.6,
        0
      );
    }
  }

  /**
   * Emits metallic collision sparks bouncing along the impact normal.
   * @param {{ x: number, y?: number, z: number }} position
   * @param {{ x?: number, y?: number, z?: number }} [normal]
   * @param {number} [count]
   */
  emitSparks(position, normal = null, count = 12) {
    if (!position) return;
    const nx = normal ? normal.x || 0 : 0;
    const ny = normal ? normal.y || 0.35 : 0.35;
    const nz = normal ? normal.z || 0 : 0;
    const py = position.y ?? 0.55;

    for (let i = 0; i < count; i++) {
      const speed = 4.5 + Math.random() * 11.0;
      const sx = nx * speed * 0.65 + (Math.random() - 0.5) * speed;
      const sy = Math.max(1.2, ny * speed * 0.5 + Math.random() * 6.5);
      const sz = nz * speed * 0.65 + (Math.random() - 0.5) * speed;

      const hotWhite = Math.random() < 0.25;
      const electricCyan = !hotWhite && Math.random() < 0.2;

      this._spawn(
        position.x + (Math.random() - 0.5) * 0.25,
        py + (Math.random() - 0.5) * 0.2,
        position.z + (Math.random() - 0.5) * 0.25,
        sx,
        sy,
        sz,
        electricCyan ? 0.2 : 1.0,
        hotWhite ? 0.96 : electricCyan ? 0.94 : 0.68,
        hotWhite ? 0.85 : electricCyan ? 1.0 : 0.14,
        0.28 + Math.random() * 0.35,
        0.32 + Math.random() * 0.18,
        0.04,
        1.0,
        -15.5,
        1.1,
        1
      );
    }
  }

  /**
   * Emits a celebratory neon burst (checkpoints, data pickups, mission completion).
   * @param {{ x: number, y?: number, z: number }} position
   * @param {number|THREE.Color} [color]
   * @param {number} [count]
   */
  emitBurst(position, color = 0x00f0ff, count = 20) {
    if (!position) return;
    TEMP_COLOR.set(color);
    const py = position.y ?? 1.1;

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.35;
      const radialSpeed = 4.0 + Math.random() * 8.5;
      const upSpeed = 2.5 + Math.random() * 6.8;

      const mixWhite = Math.random() < 0.25 ? 0.45 : 0.0;
      const r = TEMP_COLOR.r + (1 - TEMP_COLOR.r) * mixWhite;
      const g = TEMP_COLOR.g + (1 - TEMP_COLOR.g) * mixWhite;
      const b = TEMP_COLOR.b + (1 - TEMP_COLOR.b) * mixWhite;

      this._spawn(
        position.x,
        py,
        position.z,
        Math.cos(angle) * radialSpeed,
        upSpeed,
        Math.sin(angle) * radialSpeed,
        r,
        g,
        b,
        0.48 + Math.random() * 0.45,
        0.58 + Math.random() * 0.32,
        0.08,
        0.95,
        -7.2,
        1.8,
        1
      );
    }
  }

  /**
   * Updates all active pooled particles and wraps ambient neon rain around focusPosition.
   * @param {number} dt
   * @param {{ x: number, y?: number, z: number } | null} [focusPosition]
   */
  update(dt, focusPosition = null) {
    if (dt <= 0) return;
    const step = Math.min(dt, 0.05);

    // 1. Update pooled VFX particles
    const n = this._maxParticles;
    let anyActive = false;

    for (let i = 0; i < n; i++) {
      let rem = this._life[i];
      if (rem <= 0) continue;

      anyActive = true;
      rem -= step;
      this._life[i] = rem;

      const p3 = i * 3;
      if (rem <= 0) {
        this._alphas[i] = 0;
        this._sizes[i] = 0;
        this._positions[p3 + 1] = -9999;
        continue;
      }

      const dragFactor = Math.max(0, 1 - this._drag[i] * step);
      let vx = this._vx[i] * dragFactor;
      let vy = (this._vy[i] + this._gravity[i] * step) * dragFactor;
      let vz = this._vz[i] * dragFactor;

      let px = this._positions[p3] + vx * step;
      let py = this._positions[p3 + 1] + vy * step;
      let pz = this._positions[p3 + 2] + vz * step;

      if (this._bounce[i] === 1 && py < 0.06) {
        py = 0.06;
        vy = Math.abs(vy) * 0.42;
        vx *= 0.72;
        vz *= 0.72;
      }

      this._vx[i] = vx;
      this._vy[i] = vy;
      this._vz[i] = vz;
      this._positions[p3] = px;
      this._positions[p3 + 1] = py;
      this._positions[p3 + 2] = pz;

      const t = 1 - rem / this._maxLife[i];
      this._sizes[i] = this._startSize[i] + (this._endSize[i] - this._startSize[i]) * t;
      this._alphas[i] = this._startAlpha[i] * (1 - t) * (1 - t * 0.35);
    }

    if (anyActive) {
      this._geometry.attributes.position.needsUpdate = true;
      this._geometry.attributes.aColor.needsUpdate = true;
      this._geometry.attributes.aSize.needsUpdate = true;
      this._geometry.attributes.aAlpha.needsUpdate = true;
    }

    // 2. Update ambient neon rain streaks wrapped around focusPosition (skip when hidden in daylight)
    if (!this._rainLines.visible) return;
    const fx = focusPosition ? focusPosition.x : 0;
    const fz = focusPosition ? focusPosition.z : 0;
    const halfW = this._rainBoxW * 0.5;
    const halfD = this._rainBoxD * 0.5;
    const boxH = this._rainBoxH;

    for (let i = 0; i < this._rainCount; i++) {
      let y = this._rainBaseY[i] - this._rainSpeeds[i] * step;
      if (y < 0.1) {
        y += boxH;
      }
      this._rainBaseY[i] = y;

      // Wrap X and Z smoothly around focusPosition (modulo handles instant DAY -> NIGHT jumps in 1 frame)
      const boxW = this._rainBoxW;
      const boxD = this._rainBoxD;
      const dx = ((((this._rainBaseX[i] - fx + halfW) % boxW) + boxW) % boxW) - halfW;
      const dz = ((((this._rainBaseZ[i] - fz + halfD) % boxD) + boxD) % boxD) - halfD;

      const wx = fx + dx;
      const wz = fz + dz;
      this._rainBaseX[i] = wx;
      this._rainBaseZ[i] = wz;

      this._writeRainStreak(i, wx, y, wz);
    }
    this._rainGeo.attributes.position.needsUpdate = true;
  }

  /**
   * Scales ambient neon rain visibility according to day/night factor (0 = full day, 1 = full night).
   * @param {number} nightFactor
   */
  setNightFactor(nightFactor) {
    const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 1));
    this._rainMat.opacity = 0.02 + 0.2 * nf;
    this._rainLines.visible = nf > 0.04;
  }

  clear() {
    for (let i = 0; i < this._maxParticles; i++) {
      this._life[i] = 0;
      this._alphas[i] = 0;
      this._sizes[i] = 0;
      this._positions[i * 3 + 1] = -9999;
    }
    this._geometry.attributes.position.needsUpdate = true;
    this._geometry.attributes.aSize.needsUpdate = true;
    this._geometry.attributes.aAlpha.needsUpdate = true;
  }

  dispose() {
    this._scene.remove(this._points);
    this._scene.remove(this._rainLines);
    this._geometry.dispose();
    this._material.dispose();
    this._rainGeo.dispose();
    this._rainMat.dispose();
  }
}
