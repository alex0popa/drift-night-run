import * as THREE from 'three';
import { CAR_SPECS, CITY_CONFIG, PAINT_FINISHES, LIVERIES, isValidCarId } from '../engine/state.js';

/**
 * Number of civilian traffic silhouettes supported by createCarMesh('traffic', { variant }).
 * 0: sedan, 1: coupe, 2: van, 3: hatch, 4: pickup, 5: taxi, 6: box truck
 */
export const TRAFFIC_VARIANT_COUNT = 7;

/**
 * Vehicle catalog aligned with CAR_SPECS in src/engine/state.js.
 * Dimensions & collision radii match actual sculpted chassis bounds.
 */
export const CAR_CATALOG = Object.freeze([
  Object.freeze({
    ...CAR_SPECS.specter,
    style: 'coupe',
    dimensions: Object.freeze({ width: 1.98, height: 1.2, length: 4.52, radius: 1.65 }),
  }),
  Object.freeze({
    ...CAR_SPECS.ronin,
    style: 'widebody',
    dimensions: Object.freeze({ width: 2.14, height: 1.24, length: 4.64, radius: 1.72 }),
  }),
  Object.freeze({
    ...CAR_SPECS.valkyrie,
    style: 'hypercar',
    dimensions: Object.freeze({ width: 2.08, height: 1.06, length: 4.76, radius: 1.72 }),
  }),
  Object.freeze({
    ...CAR_SPECS.kitsune,
    style: 'hothatch',
    dimensions: Object.freeze({ width: 1.98, height: 1.34, length: 4.12, radius: 1.56 }),
  }),
  Object.freeze({
    ...CAR_SPECS.brute,
    style: 'muscle',
    dimensions: Object.freeze({ width: 2.08, height: 1.28, length: 4.82, radius: 1.76 }),
  }),
  Object.freeze({
    ...CAR_SPECS.apex,
    style: 'lmp',
    dimensions: Object.freeze({ width: 2.1, height: 1.04, length: 4.92, radius: 1.78 }),
  }),
]);

// ---------------------------------------------------------------------------
// Module-level shared caches (marked userData.shared = true; never disposed)
// ---------------------------------------------------------------------------
const _geometryCache = new Map();
const _materialCache = new Map();
const _decalTextureCache = new Map();

let _sharedEnvMap = null;
let _underglowTexture = null;
let _carbonTexture = null;
let _headlightBeamGeo = null;

const DISPOSE_TEX_KEYS = [
  'map',
  'roughnessMap',
  'metalnessMap',
  'bumpMap',
  'normalMap',
  'emissiveMap',
  'alphaMap',
];

function disposeRigRoot(root) {
  if (!root || typeof root.traverse !== 'function') return;
  root.traverse((child) => {
    if (child.isMesh) {
      if (child.geometry && !child.geometry.userData?.shared) {
        child.geometry.dispose();
      }
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (!m || m.userData?.shared) continue;
          for (let k = 0; k < DISPOSE_TEX_KEYS.length; k++) {
            const tex = m[DISPOSE_TEX_KEYS[k]];
            if (tex && !tex.userData?.shared && typeof tex.dispose === 'function') {
              tex.dispose();
            }
          }
          if (typeof m.dispose === 'function') m.dispose();
        }
      }
    } else if (child.isLight && typeof child.dispose === 'function') {
      child.dispose();
    }
  });
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function parseColorInt(val, fallback) {
  if (Number.isInteger(val) && val >= 0 && val <= 0xffffff) return val;
  if (typeof val === 'string') {
    const clean = val.trim().replace(/^#/, '').replace(/^0x/i, '');
    if (/^[0-9a-fA-F]{6}$/.test(clean)) return parseInt(clean, 16);
  }
  return fallback;
}

function getCachedGeo(key, builderFn) {
  let geo = _geometryCache.get(key);
  if (!geo) {
    geo = builderFn();
    geo.userData.shared = true;
    _geometryCache.set(key, geo);
  }
  return geo;
}

function getSharedMaterial(key, builderFn) {
  let mat = _materialCache.get(key);
  if (!mat) {
    mat = builderFn();
    mat.userData.shared = true;
    _materialCache.set(key, mat);
  }
  return mat;
}

function getSharedEnvMap() {
  if (_sharedEnvMap) return _sharedEnvMap;
  if (typeof document === 'undefined') return null;

  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Sky dome upper half -> horizon neon band -> dark wet asphalt lower half
  const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
  skyGrad.addColorStop(0.0, '#091126');
  skyGrad.addColorStop(0.28, '#132248');
  skyGrad.addColorStop(0.45, '#1e3263');
  skyGrad.addColorStop(0.495, '#3b5894');
  skyGrad.addColorStop(0.515, '#19223d');
  skyGrad.addColorStop(0.65, '#0b1020');
  skyGrad.addColorStop(1.0, '#04060d');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, h);

  // Soft horizon cyan/magenta atmospheric glow bands for vibrant night clearcoat reflections
  const cyanGlow = ctx.createRadialGradient(w * 0.26, h * 0.5, 4, w * 0.26, h * 0.5, 125);
  cyanGlow.addColorStop(0, 'rgba(0, 240, 255, 0.58)');
  cyanGlow.addColorStop(0.45, 'rgba(0, 175, 235, 0.18)');
  cyanGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = cyanGlow;
  ctx.fillRect(0, 0, w, h);

  const magGlow = ctx.createRadialGradient(w * 0.74, h * 0.5, 4, w * 0.74, h * 0.5, 125);
  magGlow.addColorStop(0, 'rgba(255, 42, 133, 0.55)');
  magGlow.addColorStop(0.45, 'rgba(180, 35, 130, 0.18)');
  magGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = magGlow;
  ctx.fillRect(0, 0, w, h);

  // Crisp overhead architectural showroom light strips (key car-paint highlight ribbons)
  const strips = [
    { y: 26, hh: 12, color: 'rgba(232, 246, 255, 0.88)' },
    { y: 54, hh: 8, color: 'rgba(205, 235, 255, 0.62)' },
    { y: 84, hh: 5, color: 'rgba(255, 200, 235, 0.42)' },
  ];
  for (const s of strips) {
    const sg = ctx.createLinearGradient(0, s.y - s.hh, 0, s.y + s.hh);
    sg.addColorStop(0, 'rgba(255,255,255,0)');
    sg.addColorStop(0.5, s.color);
    sg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(24, s.y - s.hh, w - 48, s.hh * 2);
  }

  // City neon signage reflections along the horizon line
  const neonDots = [
    [46, 124, 24, 6, 'rgba(0, 240, 255, 0.75)'],
    [118, 122, 18, 5, 'rgba(255, 184, 0, 0.65)'],
    [194, 125, 30, 5, 'rgba(255, 42, 133, 0.72)'],
    [275, 121, 22, 6, 'rgba(220, 240, 255, 0.7)'],
    [348, 124, 28, 6, 'rgba(0, 240, 255, 0.7)'],
    [432, 122, 24, 5, 'rgba(255, 42, 133, 0.72)'],
  ];
  for (const [nx, ny, nw, nh, col] of neonDots) {
    ctx.fillStyle = col;
    ctx.fillRect(nx, ny, nw, nh);
  }

  _sharedEnvMap = new THREE.CanvasTexture(canvas);
  _sharedEnvMap.mapping = THREE.EquirectangularReflectionMapping;
  _sharedEnvMap.colorSpace = THREE.SRGBColorSpace;
  _sharedEnvMap.needsUpdate = true;
  _sharedEnvMap.userData.shared = true;
  return _sharedEnvMap;
}

function getUnderglowTexture() {
  if (_underglowTexture) return _underglowTexture;
  if (typeof document === 'undefined') return null;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.42, 'rgba(255,255,255,0.48)');
  grad.addColorStop(0.75, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  _underglowTexture = new THREE.CanvasTexture(canvas);
  _underglowTexture.needsUpdate = true;
  _underglowTexture.userData.shared = true;
  return _underglowTexture;
}

function getCarbonTexture() {
  if (_carbonTexture) return _carbonTexture;
  if (typeof document === 'undefined') return null;

  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#151820';
  ctx.fillRect(0, 0, size, size);

  // 2x2 diagonal twill weave pattern
  const step = 8;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const diag = ((x + y) / step) % 2 === 0;
      ctx.fillStyle = diag ? '#2c3240' : '#1b202a';
      ctx.fillRect(x, y, step - 1, step / 2);
      ctx.fillStyle = diag ? '#1a1f29' : '#282e3b';
      ctx.fillRect(x, y + step / 2, step - 1, step / 2 - 1);
    }
  }

  _carbonTexture = new THREE.CanvasTexture(canvas);
  _carbonTexture.wrapS = THREE.RepeatWrapping;
  _carbonTexture.wrapT = THREE.RepeatWrapping;
  _carbonTexture.repeat.set(7, 10);
  _carbonTexture.colorSpace = THREE.SRGBColorSpace;
  _carbonTexture.needsUpdate = true;
  _carbonTexture.userData.shared = true;
  return _carbonTexture;
}

function getDecalTexture(key, drawFn, width = 256, height = 64) {
  if (_decalTextureCache.has(key)) return _decalTextureCache.get(key);
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  drawFn(ctx, width, height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  tex.userData.shared = true;
  _decalTextureCache.set(key, tex);
  return tex;
}

function getPoliceDoorTexture(label = 'POLICE', subLabel = 'NCPD PURSUIT') {
  return getDecalTexture(
    `police:${label}:${subLabel}`,
    (ctx, w, h) => {
      ctx.fillStyle = '#e8eef7';
      ctx.fillRect(0, 0, w, h);

      // Tactical top/bottom accent stripes
      ctx.fillStyle = '#0c1322';
      ctx.fillRect(0, 0, w, 6);
      ctx.fillRect(0, h - 6, w, 6);

      ctx.fillStyle = '#1e90ff';
      ctx.fillRect(0, 6, w, 4);
      ctx.fillStyle = '#ff1e42';
      ctx.fillRect(0, h - 10, w, 4);

      // Bold POLICE stencil text
      ctx.fillStyle = '#090e1a';
      ctx.font = '900 32px "Space Grotesk", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, w * 0.5, h * 0.44);

      ctx.fillStyle = '#25447a';
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.fillText(subLabel, w * 0.5, h * 0.77);
    },
    256,
    72
  );
}

function getPoliceHoodTexture() {
  return getDecalTexture(
    'police:hoodBadge',
    (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#0d1424';
      ctx.fillRect(8, 8, w - 16, h - 16);
      ctx.strokeStyle = '#e8eef7';
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#e8eef7';
      ctx.font = '900 28px "Space Grotesk", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NCPD', w / 2, h / 2 + 1);
    },
    160,
    72
  );
}

function getTaxiCheckerTexture() {
  return getDecalTexture(
    'traffic:taxiChecker',
    (ctx, w, h) => {
      ctx.fillStyle = '#eab308';
      ctx.fillRect(0, 0, w, h);
      const cell = 16;
      for (let x = 0; x < w; x += cell) {
        const idx = Math.floor(x / cell);
        ctx.fillStyle = idx % 2 === 0 ? '#111827' : '#f8fafc';
        ctx.fillRect(x, h * 0.25, cell, h * 0.25);
        ctx.fillStyle = idx % 2 === 1 ? '#111827' : '#f8fafc';
        ctx.fillRect(x, h * 0.5, cell, h * 0.25);
      }
    },
    256,
    32
  );
}

function getTaxiSignTexture() {
  return getDecalTexture(
    'traffic:taxiSign',
    (ctx, w, h) => {
      ctx.fillStyle = '#ffb800';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#0b101b';
      ctx.font = '900 34px "Space Grotesk", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('TAXI', w / 2, h / 2 + 1);
    },
    128,
    48
  );
}

function getRacingNumberTexture(numStr) {
  return getDecalTexture(
    `raceNum:${numStr}`,
    (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      // Clean white hexagonal-style racing plate
      ctx.fillStyle = '#f3f6fc';
      ctx.beginPath();
      ctx.moveTo(14, 4);
      ctx.lineTo(w - 4, 4);
      ctx.lineTo(w - 14, h - 4);
      ctx.lineTo(4, h - 4);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = '#0c1220';
      ctx.font = '900 68px "Space Grotesk", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(numStr, w / 2, h / 2 + 3);
    },
    128,
    128
  );
}

function getHeadlightBeamGeometry() {
  if (!_headlightBeamGeo) {
    _headlightBeamGeo = new THREE.ConeGeometry(1.45, 9.5, 12, 1, true);
    _headlightBeamGeo.translate(0, -4.75, 0);
    _headlightBeamGeo.rotateX(Math.PI / 2);
    _headlightBeamGeo.userData.shared = true;
  }
  return _headlightBeamGeo;
}

// ---------------------------------------------------------------------------
// Procedural BufferGeometry Tools: Merge, Crease Normals, Lofting, Wheel Arch
// ---------------------------------------------------------------------------

/**
 * Merges an array of BufferGeometries into one non-indexed BufferGeometry
 * preserving per-vertex position, normal, and uv attributes.
 */
function mergeGeometries(geos) {
  const nonIndexed = [];
  const tempToDispose = [];
  let totalVerts = 0;

  for (let i = 0; i < geos.length; i++) {
    const src = geos[i];
    if (!src) continue;
    const g = src.index ? src.toNonIndexed() : src;
    if (src.index) tempToDispose.push(g);
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position;
    if (!pos || pos.count === 0) continue;
    totalVerts += pos.count;
    nonIndexed.push(g);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset3 = 0;
  let offset2 = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const pos = g.attributes.position.array;
    const norm = g.attributes.normal.array;
    const uv = g.attributes.uv ? g.attributes.uv.array : null;
    const count = g.attributes.position.count;

    positions.set(pos, offset3);
    normals.set(norm, offset3);
    if (uv && uv.length >= count * 2) {
      uvs.set(uv.subarray(0, count * 2), offset2);
    }
    offset3 += count * 3;
    offset2 += count * 2;
  }

  for (let i = 0; i < tempToDispose.length; i++) {
    tempToDispose[i].dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return merged;
}

function makeTransformedBox(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  if (x || y || z) g.translate(x, y, z);
  return g;
}

/**
 * Computes smooth normals across shallow angles while keeping sharp automotive body creases crisp.
 */
function applyCreaseNormals(geo, creaseAngleDeg = 40) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const posAttr = g.attributes.position;
  const pos = posAttr.array;
  const vertCount = posAttr.count;
  const triCount = Math.floor(vertCount / 3);
  const normals = new Float32Array(vertCount * 3);
  const faceNormals = new Float32Array(triCount * 3);
  const cosThresh = Math.cos((creaseAngleDeg * Math.PI) / 180);

  const buckets = new Map();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 9;
    const ax = pos[i0],
      ay = pos[i0 + 1],
      az = pos[i0 + 2];
    const bx = pos[i0 + 3],
      by = pos[i0 + 4],
      bz = pos[i0 + 5];
    const cx = pos[i0 + 6],
      cy = pos[i0 + 7],
      cz = pos[i0 + 8];

    const abx = bx - ax,
      aby = by - ay,
      abz = bz - az;
    const acx = cx - ax,
      acy = cy - ay,
      acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      ny = 1;
    }
    faceNormals[t * 3] = nx;
    faceNormals[t * 3 + 1] = ny;
    faceNormals[t * 3 + 2] = nz;

    for (let c = 0; c < 3; c++) {
      const vi = t * 3 + c;
      const vx = pos[vi * 3];
      const vy = pos[vi * 3 + 1];
      const vz = pos[vi * 3 + 2];
      const key = `${Math.round(vx * 1000)},${Math.round(vy * 1000)},${Math.round(vz * 1000)}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(t);
    }
  }

  for (let t = 0; t < triCount; t++) {
    const fnx = faceNormals[t * 3];
    const fny = faceNormals[t * 3 + 1];
    const fnz = faceNormals[t * 3 + 2];

    for (let c = 0; c < 3; c++) {
      const vi = t * 3 + c;
      const vx = pos[vi * 3];
      const vy = pos[vi * 3 + 1];
      const vz = pos[vi * 3 + 2];
      const key = `${Math.round(vx * 1000)},${Math.round(vy * 1000)},${Math.round(vz * 1000)}`;
      const list = buckets.get(key);

      let sx = 0,
        sy = 0,
        sz = 0;
      for (let k = 0; k < list.length; k++) {
        const nt = list[k];
        const onx = faceNormals[nt * 3];
        const ony = faceNormals[nt * 3 + 1];
        const onz = faceNormals[nt * 3 + 2];
        if (fnx * onx + fny * ony + fnz * onz >= cosThresh) {
          sx += onx;
          sy += ony;
          sz += onz;
        }
      }
      const slen = Math.hypot(sx, sy, sz) || 1;
      normals[vi * 3] = sx / slen;
      normals[vi * 3 + 1] = sy / slen;
      normals[vi * 3 + 2] = sz / slen;
    }
  }

  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return g;
}

/**
 * Builds a symmetric, watertight lofted BufferGeometry from Z-ordered cross-sections.
 * Each section: { z: number, half: Array<[x, y]> } ordered from bottom-center (0, yBot)
 * up the right (+X) flank to top-center (0, yTop).
 * sideFilter: 'both' | 'left' (used for asymmetric split liveries).
 */
function createLoftedHull(sections, { creaseAngle = 42, sideFilter = 'both', inflate = 0 } = {}) {
  const numSec = sections.length;
  const k = sections[0].half.length;
  const ringCount = 2 * k - 2;

  let zMin = sections[0].z;
  let zMax = sections[numSec - 1].z;
  const zSpan = Math.max(0.01, zMax - zMin);

  let maxHalfW = 0.5;
  const rings = [];
  for (let s = 0; s < numSec; s++) {
    const { z, half } = sections[s];
    const ring = new Array(ringCount);
    for (let i = 0; i < k; i++) {
      const x = half[i][0];
      const y = half[i][1];
      if (Math.abs(x) > maxHalfW) maxHalfW = Math.abs(x);
      ring[i] = [x, y, z];
    }
    for (let i = 1; i < k - 1; i++) {
      const srcIdx = k - 1 - i;
      ring[k - 1 + i] = [-half[srcIdx][0], half[srcIdx][1], z];
    }
    rings.push(ring);
  }

  const posArr = [];
  const uvArr = [];
  const pushVert = (v) => {
    posArr.push(v[0], v[1], v[2]);
    uvArr.push(0.5 + v[0] / (maxHalfW * 2), (v[2] - zMin) / zSpan);
  };
  const pushTri = (a, b, c) => {
    pushVert(a);
    pushVert(b);
    pushVert(c);
  };

  // Side quads between section s (front, smaller z) and s+1 (rear, larger z)
  for (let s = 0; s < numSec - 1; s++) {
    const rA = rings[s];
    const rB = rings[s + 1];
    for (let j = 0; j < ringCount; j++) {
      const jNext = (j + 1) % ringCount;
      // Right side indices: j in [0..k-2]; Left side indices: j in [k-1..ringCount-1]
      if (sideFilter === 'left' && j < k - 1) continue;

      const A = rA[j];
      const B = rB[j];
      const C = rB[jNext];
      const D = rA[jNext];
      pushTri(A, D, C);
      pushTri(A, C, B);
    }
  }

  // Front cap (facing -Z)
  const frontRing = rings[0];
  let fySum = 0;
  for (let j = 0; j < ringCount; j++) fySum += frontRing[j][1];
  const fCenter = [0, fySum / ringCount, frontRing[0][2]];
  for (let j = 0; j < ringCount; j++) {
    if (sideFilter === 'left' && j < k - 1) continue;
    const jNext = (j + 1) % ringCount;
    pushTri(fCenter, frontRing[jNext], frontRing[j]);
  }

  // Rear cap (facing +Z)
  const rearRing = rings[numSec - 1];
  let rySum = 0;
  for (let j = 0; j < ringCount; j++) rySum += rearRing[j][1];
  const rCenter = [0, rySum / ringCount, rearRing[0][2]];
  for (let j = 0; j < ringCount; j++) {
    if (sideFilter === 'left' && j < k - 1) continue;
    const jNext = (j + 1) % ringCount;
    pushTri(rCenter, rearRing[j], rearRing[jNext]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
  const creased = applyCreaseNormals(geo, creaseAngle);

  if (inflate !== 0) {
    const p = creased.attributes.position.array;
    const n = creased.attributes.normal.array;
    for (let i = 0; i < p.length; i++) {
      p[i] += n[i] * inflate;
    }
  }
  return creased;
}

/**
 * Builds a curved 3D wheel-arch fender flare spanning over a wheel bay.
 * sideSign = +1 (right) or -1 (left).
 */
function createWheelArchFlareGeometry({
  rInner = 0.405,
  rOuter = 0.525,
  depth = 0.17,
  angleStart = -0.14,
  angleEnd = Math.PI + 0.14,
  segments = 11,
  sideSign = 1,
}) {
  const pos = [];
  const uv = [];
  const pushTri = (a, b, c) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uv.push(0.5, 0.5, 0.5, 0.5, 0.5, 0.5);
  };

  const xFaceOut = sideSign * 0.018;
  const xFaceIn = -sideSign * depth;

  for (let i = 0; i < segments; i++) {
    const t0 = angleStart + ((angleEnd - angleStart) * i) / segments;
    const t1 = angleStart + ((angleEnd - angleStart) * (i + 1)) / segments;

    // -Z is front, +Z is rear. t=0 -> front (-Z), t=PI -> rear (+Z)
    const zIn0 = -Math.cos(t0) * rInner;
    const yIn0 = Math.sin(t0) * rInner;
    const zIn1 = -Math.cos(t1) * rInner;
    const yIn1 = Math.sin(t1) * rInner;

    const zOut0 = -Math.cos(t0) * rOuter;
    const yOut0 = Math.sin(t0) * rOuter;
    const zOut1 = -Math.cos(t1) * rOuter;
    const yOut1 = Math.sin(t1) * rOuter;

    const o0 = [xFaceOut, yOut0, zOut0];
    const o1 = [xFaceOut, yOut1, zOut1];
    const i0 = [xFaceOut, yIn0, zIn0];
    const i1 = [xFaceOut, yIn1, zIn1];

    const bo0 = [xFaceIn, yOut0, zOut0];
    const bo1 = [xFaceIn, yOut1, zOut1];
    const bi0 = [xFaceIn, yIn0, zIn0];
    const bi1 = [xFaceIn, yIn1, zIn1];

    if (sideSign > 0) {
      pushTri(i0, o0, o1);
      pushTri(i0, o1, i1);
      pushTri(o0, bo0, bo1);
      pushTri(o0, bo1, o1);
      pushTri(bi0, i0, i1);
      pushTri(bi0, i1, bi1);
    } else {
      pushTri(i0, o1, o0);
      pushTri(i0, i1, o1);
      pushTri(o0, bo1, bo0);
      pushTri(o0, o1, bo1);
      pushTri(bi0, i1, i0);
      pushTri(bi0, bi1, i1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return applyCreaseNormals(geo, 38);
}

/**
 * Samples the surface height Y at lateral distance |x| from a lofted hull section.
 */
function sampleSectionY(half, absX) {
  // Walk top surface points from center (last idx) down toward shoulder (idx 4)
  for (let i = half.length - 1; i > 0; i--) {
    const xA = half[i][0];
    const yA = half[i][1];
    const xB = half[i - 1][0];
    const yB = half[i - 1][1];
    if (absX >= Math.min(xA, xB) - 1e-4 && absX <= Math.max(xA, xB) + 1e-4) {
      const span = xB - xA;
      const t = Math.abs(span) > 1e-5 ? clamp((absX - xA) / span, 0, 1) : 0;
      return yA + (yB - yA) * t;
    }
  }
  return half[half.length - 1][1];
}

/**
 * Generates a racing stripe ribbon conforming accurately to hull/roof cross-sections.
 */
function createStripeRibbonGeometry(sections, xLeft, xRight, yLift = 0.006) {
  const pos = [];
  const uv = [];
  const absL = Math.abs(xLeft);
  const absR = Math.abs(xRight);
  const crossesCenter = xLeft < 0 && xRight > 0;

  for (let i = 0; i < sections.length - 1; i++) {
    const s0 = sections[i];
    const s1 = sections[i + 1];
    const z0 = s0.z;
    const z1 = s1.z;

    if (crossesCenter) {
      const yL0 = sampleSectionY(s0.half, absL) + yLift;
      const yC0 = sampleSectionY(s0.half, 0) + yLift;
      const yR0 = sampleSectionY(s0.half, absR) + yLift;
      const yL1 = sampleSectionY(s1.half, absL) + yLift;
      const yC1 = sampleSectionY(s1.half, 0) + yLift;
      const yR1 = sampleSectionY(s1.half, absR) + yLift;

      // Left half of stripe -> center
      pos.push(xLeft, yL0, z0, xLeft, yL1, z1, 0, yC1, z1);
      pos.push(xLeft, yL0, z0, 0, yC1, z1, 0, yC0, z0);
      uv.push(0, 0, 0, 1, 0.5, 1, 0, 0, 0.5, 1, 0.5, 0);
      // Center -> right half of stripe
      pos.push(0, yC0, z0, 0, yC1, z1, xRight, yR1, z1);
      pos.push(0, yC0, z0, xRight, yR1, z1, xRight, yR0, z0);
      uv.push(0.5, 0, 0.5, 1, 1, 1, 0.5, 0, 1, 1, 1, 0);
    } else {
      const yL0 = sampleSectionY(s0.half, absL) + yLift;
      const yR0 = sampleSectionY(s0.half, absR) + yLift;
      const yL1 = sampleSectionY(s1.half, absL) + yLift;
      const yR1 = sampleSectionY(s1.half, absR) + yLift;

      pos.push(xLeft, yL0, z0, xLeft, yL1, z1, xRight, yR1, z1);
      pos.push(xLeft, yL0, z0, xRight, yR1, z1, xRight, yR0, z0);
      uv.push(0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Detailed Multi-Spoke Wheels, Tires, Rotors, Calipers & Aero Covers
// ---------------------------------------------------------------------------

function getTireGeometry(radius = 0.35, width = 0.28) {
  const key = `wheel:tire:${radius.toFixed(3)}:${width.toFixed(3)}`;
  return getCachedGeo(key, () => {
    const hw = width * 0.5;
    const rRim = radius * 0.65;
    const rSide = radius * 0.92;
    // Lathe around Y axis, then rotateZ(PI/2) -> axis along X
    const profile = [
      new THREE.Vector2(rRim, -hw * 0.92),
      new THREE.Vector2(rSide, -hw * 1.03),
      new THREE.Vector2(radius, -hw * 0.78),
      new THREE.Vector2(radius, hw * 0.78),
      new THREE.Vector2(rSide, hw * 1.03),
      new THREE.Vector2(rRim, hw * 0.92),
      new THREE.Vector2(rRim * 0.95, hw * 0.75),
      new THREE.Vector2(rRim * 0.95, -hw * 0.75),
      new THREE.Vector2(rRim, -hw * 0.92),
    ];
    const geo = new THREE.LatheGeometry(profile, 22);
    geo.rotateZ(Math.PI / 2);
    geo.computeVertexNormals();
    return geo;
  });
}

function getRimGeometry(style = 'split5', radius = 0.35, width = 0.28, sideSign = 1) {
  const key = `wheel:rim:${style}:${radius.toFixed(3)}:${width.toFixed(3)}:${sideSign}`;
  return getCachedGeo(key, () => {
    const rRim = radius * 0.66;
    const hw = width * 0.5;
    const parts = [];

    // Outer barrel lip + inner barrel cylinder
    const barrel = new THREE.CylinderGeometry(rRim, rRim, width * 0.92, 18, 1, true);
    barrel.rotateZ(Math.PI / 2);
    parts.push(barrel);

    const outerLip = new THREE.TorusGeometry(rRim * 0.98, 0.018 * (radius / 0.35), 7, 22);
    outerLip.rotateY(Math.PI / 2);
    outerLip.translate(sideSign * hw * 0.88, 0, 0);
    parts.push(outerLip);

    // Center lock hub
    const hub = new THREE.CylinderGeometry(rRim * 0.25, rRim * 0.28, width * 0.38, 12);
    hub.rotateZ(Math.PI / 2);
    hub.translate(sideSign * hw * 0.48, 0, 0);
    parts.push(hub);

    const spokeX = sideSign * hw * 0.62;
    if (style === 'aero_cover') {
      // Le Mans aerodynamic turbofan disc with cooling slots
      const disc = new THREE.CylinderGeometry(rRim * 0.96, rRim * 0.96, 0.032, 22);
      disc.rotateZ(Math.PI / 2);
      disc.translate(sideSign * hw * 0.76, 0, 0);
      parts.push(disc);

      const vaneCount = 10;
      for (let i = 0; i < vaneCount; i++) {
        const a = (i / vaneCount) * Math.PI * 2;
        const vane = new THREE.BoxGeometry(0.025, rRim * 0.34, 0.028);
        vane.rotateX(a + 0.25);
        vane.translate(sideSign * hw * 0.84, Math.cos(a) * rRim * 0.66, Math.sin(a) * rRim * 0.66);
        parts.push(vane);
      }
    } else if (style === 'split5') {
      // 5 twin Y-spokes
      const count = 5;
      for (let i = 0; i < count; i++) {
        const baseA = (i / count) * Math.PI * 2;
        for (const offset of [-0.14, 0.14]) {
          const a = baseA + offset;
          const sp = new THREE.BoxGeometry(0.042, rRim * 0.78, 0.026);
          sp.rotateX(a);
          sp.translate(spokeX, Math.cos(a) * rRim * 0.5, Math.sin(a) * rRim * 0.5);
          parts.push(sp);
        }
      }
    } else if (style === 'jdm6') {
      // 6 chunky deep-dish JDM spokes
      const count = 6;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const sp = new THREE.BoxGeometry(0.048, rRim * 0.82, 0.042);
        sp.rotateX(a);
        sp.translate(spokeX * 0.88, Math.cos(a) * rRim * 0.48, Math.sin(a) * rRim * 0.48);
        parts.push(sp);
      }
    } else if (style === 'muscle5') {
      // 5 wide flat-spoke muscle stars
      const count = 5;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const sp = new THREE.BoxGeometry(0.048, rRim * 0.8, 0.056);
        sp.rotateX(a);
        sp.translate(spokeX, Math.cos(a) * rRim * 0.48, Math.sin(a) * rRim * 0.48);
        parts.push(sp);
      }
    } else {
      // 'traffic5' / 'steel_police' lean 5-spoke
      const count = 5;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const sp = new THREE.BoxGeometry(0.04, rRim * 0.78, 0.044);
        sp.rotateX(a);
        sp.translate(spokeX, Math.cos(a) * rRim * 0.48, Math.sin(a) * rRim * 0.48);
        parts.push(sp);
      }
    }

    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });
}

function getRotorGeometry(radius = 0.35) {
  return getCachedGeo(`wheel:rotor:${radius.toFixed(3)}`, () => {
    const g = new THREE.CylinderGeometry(radius * 0.49, radius * 0.49, 0.035, 16);
    g.rotateZ(Math.PI / 2);
    return g;
  });
}

function getCaliperGeometry(radius = 0.35) {
  return getCachedGeo(`wheel:caliper:${radius.toFixed(3)}`, () => {
    const s = radius / 0.35;
    return new THREE.BoxGeometry(0.065 * s, 0.13 * s, 0.095 * s);
  });
}

function buildWheel({
  tireMat,
  rimMat,
  rotorMat = null,
  caliperMat = null,
  rimStyle = 'split5',
  radius = 0.35,
  width = 0.28,
  sideSign = 1,
  includeBrakes = true,
  castShadow = true,
}) {
  const pivot = new THREE.Group();
  const spinMesh = new THREE.Group();
  pivot.add(spinMesh);
  pivot.userData.spinMesh = spinMesh;

  const tire = new THREE.Mesh(getTireGeometry(radius, width), tireMat);
  tire.castShadow = castShadow;
  tire.receiveShadow = true;
  spinMesh.add(tire);

  const rim = new THREE.Mesh(getRimGeometry(rimStyle, radius, width, sideSign), rimMat);
  rim.castShadow = false;
  spinMesh.add(rim);

  if (includeBrakes && rotorMat) {
    const rotor = new THREE.Mesh(getRotorGeometry(radius), rotorMat);
    rotor.position.x = sideSign * 0.015;
    spinMesh.add(rotor);

    if (caliperMat) {
      // Stationary caliper attached to steer pivot (does not rotate with rolling wheel)
      const caliper = new THREE.Mesh(getCaliperGeometry(radius), caliperMat);
      caliper.position.set(sideSign * 0.032, radius * 0.26, radius * 0.32);
      pivot.add(caliper);
    }
  }

  return pivot;
}

// ---------------------------------------------------------------------------
// Paint Finish & Material Helpers
// ---------------------------------------------------------------------------

function applyFinishToMaterial(mat, finish, colorHex, accentHex = 0x00f0ff) {
  const f = PAINT_FINISHES.includes(finish) ? finish : 'metallic';
  const prevFinish = mat.userData._finish;
  mat.color.setHex(colorHex);
  mat.envMap = getSharedEnvMap();

  if (f === 'gloss') {
    mat.metalness = 0.12;
    mat.roughness = 0.22;
    mat.clearcoat = 1.0;
    mat.clearcoatRoughness = 0.05;
    mat.iridescence = 0.0;
    mat.sheen = 0.0;
    mat.envMapIntensity = 1.0;
  } else if (f === 'matte') {
    mat.metalness = 0.16;
    mat.roughness = 0.68;
    mat.clearcoat = 0.05;
    mat.clearcoatRoughness = 0.72;
    mat.iridescence = 0.0;
    mat.sheen = 0.28;
    mat.sheenRoughness = 0.6;
    if (mat.sheenColor) mat.sheenColor.setHex(colorHex).lerp(new THREE.Color(0xffffff), 0.25);
    mat.envMapIntensity = 0.45;
  } else if (f === 'pearl') {
    mat.metalness = 0.56;
    mat.roughness = 0.2;
    mat.clearcoat = 1.0;
    mat.clearcoatRoughness = 0.05;
    mat.iridescence = 0.88;
    mat.iridescenceIOR = 1.38;
    mat.iridescenceThicknessRange = [180, 520];
    mat.sheen = 0.42;
    mat.sheenRoughness = 0.32;
    if (mat.sheenColor) mat.sheenColor.setHex(accentHex);
    mat.envMapIntensity = 1.18;
  } else if (f === 'chrome') {
    mat.metalness = 0.98;
    mat.roughness = 0.06;
    mat.clearcoat = 0.45;
    mat.clearcoatRoughness = 0.03;
    mat.iridescence = 0.0;
    mat.sheen = 0.0;
    mat.envMapIntensity = 1.65;
  } else {
    // 'metallic'
    mat.metalness = 0.78;
    mat.roughness = 0.25;
    mat.clearcoat = 0.95;
    mat.clearcoatRoughness = 0.08;
    mat.iridescence = 0.0;
    mat.sheen = 0.0;
    mat.envMapIntensity = 1.15;
  }

  // Recompile shader cleanly when feature flags (iridescence/sheen) toggle across finishes
  if (prevFinish !== undefined && prevFinish !== f) {
    mat.needsUpdate = true;
  }
  mat.userData._finish = f;
  mat.userData._baseRoughness = mat.roughness;
  mat.userData._baseClearcoat = mat.clearcoat;
}

// ---------------------------------------------------------------------------
// Headlights, Taillights, Underglow & Nitro Flames
// ---------------------------------------------------------------------------

function addHeadlights(
  bodyGroup,
  root,
  {
    xOffset,
    yPos,
    zFront,
    enableRealLight,
    color = 0xdff6ff,
    lensW = 0.38,
    lensH = 0.085,
    lensStyle = 'sleek', // 'sleek' | 'fang' | 'quad_round' | 'endurance' | 'boxy'
    yawAngle = 0.14,
  }
) {
  const headlights = [];
  const beams = [];
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: color,
    emissiveIntensity: 3.0,
    roughness: 0.08,
    metalness: 0.1,
  });

  const lensKey = `hlLens:${lensStyle}:${xOffset.toFixed(3)}:${yPos.toFixed(3)}:${zFront.toFixed(3)}:${lensW.toFixed(3)}:${lensH.toFixed(3)}:${yawAngle.toFixed(3)}`;
  const mergedLensGeo = getCachedGeo(lensKey, () => {
    const lensGeos = [];
    for (const sign of [-1, 1]) {
      if (lensStyle === 'quad_round') {
        for (const innerOff of [0, -0.17]) {
          const ring = new THREE.TorusGeometry(0.064, 0.015, 6, 14);
          ring.translate(sign * (xOffset + innerOff), yPos, zFront);
          lensGeos.push(ring);
        }
      } else if (lensStyle === 'endurance') {
        lensGeos.push(
          makeTransformedBox(
            0.065,
            0.17,
            0.12,
            sign * xOffset,
            yPos,
            zFront,
            -0.25,
            sign * -0.06,
            0
          )
        );
        lensGeos.push(
          makeTransformedBox(
            0.18,
            0.032,
            0.09,
            sign * (xOffset - 0.05),
            yPos + 0.08,
            zFront + 0.02,
            0,
            sign * -0.1,
            0
          )
        );
      } else if (lensStyle === 'fang') {
        lensGeos.push(
          makeTransformedBox(
            lensW,
            lensH * 0.8,
            0.09,
            sign * xOffset,
            yPos,
            zFront,
            0,
            sign * -yawAngle,
            sign * 0.08
          )
        );
        lensGeos.push(
          makeTransformedBox(
            0.045,
            0.16,
            0.08,
            sign * (xOffset + lensW * 0.42),
            yPos - 0.09,
            zFront + 0.02,
            0,
            sign * -0.1,
            0
          )
        );
      } else if (lensStyle === 'boxy') {
        lensGeos.push(
          makeTransformedBox(
            lensW,
            0.045,
            0.07,
            sign * xOffset,
            yPos + 0.035,
            zFront,
            0,
            sign * -0.06,
            0
          )
        );
        lensGeos.push(
          makeTransformedBox(
            lensW * 0.86,
            0.035,
            0.07,
            sign * xOffset,
            yPos - 0.035,
            zFront,
            0,
            sign * -0.06,
            0
          )
        );
      } else {
        lensGeos.push(
          makeTransformedBox(
            lensW,
            lensH,
            0.085,
            sign * xOffset,
            yPos,
            zFront,
            0,
            sign * -yawAngle,
            sign * 0.06
          )
        );
      }
    }
    const merged = mergeGeometries(lensGeos);
    for (let i = 0; i < lensGeos.length; i++) lensGeos[i].dispose();
    return merged;
  });

  const lensMesh = new THREE.Mesh(mergedLensGeo, lensMat);
  bodyGroup.add(lensMesh);

  const baseBeamOpacity = enableRealLight ? 0.11 : 0.055;
  const beamMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: baseBeamOpacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const beamKey = `hlBeams:${xOffset.toFixed(3)}:${yPos.toFixed(3)}:${zFront.toFixed(3)}:${enableRealLight ? 1 : 0}`;
  const mergedBeamGeo = getCachedGeo(beamKey, () => {
    const base = getHeadlightBeamGeometry();
    const sx = enableRealLight ? 0.92 : 0.55;
    const sy = enableRealLight ? 0.55 : 0.34;
    const sz = enableRealLight ? 1.15 : 0.65;
    const parts = [];
    for (const sign of [-1, 1]) {
      const g = base.clone();
      g.scale(sx, sy, sz);
      g.rotateX(-0.06);
      g.translate(sign * xOffset, yPos - 0.03, zFront - 0.04);
      parts.push(g);
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });
  const beamMesh = new THREE.Mesh(mergedBeamGeo, beamMat);
  bodyGroup.add(beamMesh);
  beams.push(beamMesh);

  let spot = null;
  if (enableRealLight) {
    spot = new THREE.SpotLight(color, 40, 52, Math.PI / 4.2, 0.58, 1.4);
    spot.position.set(0, yPos + 0.14, zFront - 0.1);
    spot.castShadow = false;
    const target = new THREE.Object3D();
    target.position.set(0, 0, zFront - 22);
    root.add(target);
    spot.target = target;
    bodyGroup.add(spot);
    headlights.push(spot);
  }

  return {
    headlights,
    spot,
    lensMesh,
    lensMat,
    beamMat,
    beams,
    baseBeamOpacity,
    baseSpotIntensity: 40,
  };
}

function applyHeadlightNightFactor(hlRig, nightFactor, minLensEmissive = 0.45) {
  const nf = clamp(nightFactor, 0, 1);
  const nfSq = nf * nf;
  hlRig.lensMat.emissiveIntensity = minLensEmissive + (3.0 - minLensEmissive) * nf;

  const showBeams = nf > 0.06;
  hlRig.beamMat.opacity = showBeams ? hlRig.baseBeamOpacity * nfSq : 0;
  for (let i = 0; i < hlRig.beams.length; i++) {
    hlRig.beams[i].visible = showBeams;
  }

  if (hlRig.spot) {
    hlRig.spot.intensity = showBeams ? hlRig.baseSpotIntensity * Math.pow(nf, 1.35) : 0;
    hlRig.spot.visible = showBeams;
  }
}

function addSignatureTaillights(bodyGroup, { width, yPos, zRear, style = 'bar' }) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x33050e,
    emissive: 0xff1638,
    emissiveIntensity: 1.4,
    roughness: 0.12,
    metalness: 0.2,
  });

  const tailKey = `tail:${style}:${width.toFixed(3)}:${yPos.toFixed(3)}:${zRear.toFixed(3)}`;
  const mergedGeo = getCachedGeo(tailKey, () => {
    const parts = [];
    if (style === 'quad_blades') {
      for (const sx of [-1, 1]) {
        parts.push(
          makeTransformedBox(
            width * 0.34,
            0.055,
            0.08,
            sx * width * 0.29,
            yPos + 0.025,
            zRear,
            0,
            sx * 0.12,
            sx * -0.05
          )
        );
        parts.push(
          makeTransformedBox(
            width * 0.26,
            0.036,
            0.08,
            sx * width * 0.32,
            yPos - 0.045,
            zRear,
            0,
            sx * 0.12,
            sx * -0.05
          )
        );
        parts.push(makeTransformedBox(0.06, 0.09, 0.24, sx * (width * 0.48), yPos, zRear - 0.11));
      }
    } else if (style === 'muscle_loop') {
      parts.push(makeTransformedBox(width * 0.92, 0.036, 0.075, 0, yPos + 0.055, zRear));
      parts.push(makeTransformedBox(width * 0.92, 0.036, 0.075, 0, yPos - 0.055, zRear));
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.05, 0.145, 0.075, sx * width * 0.46, yPos, zRear));
      }
    } else if (style === 'lmp_blade') {
      parts.push(makeTransformedBox(width * 0.96, 0.042, 0.075, 0, yPos, zRear));
      parts.push(makeTransformedBox(0.06, 0.12, 0.08, 0, yPos - 0.17, zRear + 0.02));
    } else if (style === 'hatch_pixels') {
      const segs = 6;
      const segW = (width * 0.86) / segs;
      for (let i = 0; i < segs; i++) {
        const cx = -width * 0.43 + segW * (i + 0.5);
        parts.push(makeTransformedBox(segW * 0.78, 0.085, 0.07, cx, yPos, zRear));
      }
    } else {
      parts.push(makeTransformedBox(width * 0.92, 0.075, 0.075, 0, yPos, zRear));
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.07, 0.075, 0.24, sx * (width * 0.47), yPos, zRear - 0.1));
      }
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const tailMesh = new THREE.Mesh(mergedGeo, mat);
  bodyGroup.add(tailMesh);
  return { mat, meshes: [tailMesh] };
}

function createUnderglow(parent, width, length, color) {
  const mat = new THREE.MeshBasicMaterial({
    map: getUnderglowTexture(),
    color,
    transparent: true,
    opacity: 0.65,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const geo = getCachedGeo(`underglow:${width.toFixed(2)}:${length.toFixed(2)}`, () => {
    const g = new THREE.PlaneGeometry(width * 1.48, length * 1.2);
    g.rotateX(-Math.PI / 2);
    return g;
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.042;
  parent.add(mesh);
  return mesh;
}

function createNitroFlames(parent, exhaustPoints, accentColor) {
  const flames = [];
  const outerGeo = getCachedGeo('nitro:outer', () => {
    const g = new THREE.ConeGeometry(0.135, 1.38, 10, 1, true);
    g.translate(0, 0.69, 0);
    g.rotateX(Math.PI / 2);
    return g;
  });
  const innerGeo = getCachedGeo('nitro:inner', () => {
    const g = new THREE.ConeGeometry(0.07, 0.92, 8, 1, true);
    g.translate(0, 0.46, 0);
    g.rotateX(Math.PI / 2);
    return g;
  });

  for (const pt of exhaustPoints) {
    const group = new THREE.Group();
    group.position.copy(pt);
    group.visible = false;

    const outerMat = new THREE.MeshBasicMaterial({
      color: accentColor,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xe6ffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    group.add(new THREE.Mesh(outerGeo, outerMat), new THREE.Mesh(innerGeo, innerMat));
    parent.add(group);
    flames.push({ group, outerMat, innerMat });
  }
  return flames;
}

// ---------------------------------------------------------------------------
// 6 Player Car Blueprints (Sculpted Hulls, Cabins, Aero & Livery Anchors)
// ---------------------------------------------------------------------------

/**
 * Generates hull cross-sections with recessed wheel-bay lower sills so tires + arches
 * sit cleanly inside sculpted fender openings without clipping.
 */
function buildSculptedSections(p) {
  const hw = p.width * 0.5;
  const zF = p.zFront;
  const zR = p.zRear;
  const wzF = p.wheelZFront;
  const wzR = p.wheelZRear;
  const wr = p.wheelRadius;
  const bayHalf = wr + 0.09;
  const innerBayX = p.wheelX - 0.19; // safely inside inner tire face
  const archClearY = wr * 2 + 0.02; // clears top of tire cleanly

  // Helper returning 7-point half-section [x, y] from bottom-center to top-center
  const sec = (
    z,
    wFloor,
    yBot,
    wLower,
    yLower,
    wWaist,
    yWaist,
    wShoulder,
    yShoulder,
    wDeck,
    yDeck,
    yCenter
  ) => ({
    z,
    half: [
      [0, yBot],
      [wFloor, yBot],
      [wLower, yLower],
      [wWaist, yWaist],
      [wShoulder, yShoulder],
      [wDeck, yDeck],
      [0, yCenter],
    ],
  });

  const nH = p.noseHeight;
  const hH = p.hoodHeight;
  const sH = p.shoulderHeight;
  const rH = p.rearDeckHeight;
  const tH = p.tailBottom;
  const fTaper = p.noseTaper ?? 0.76;
  const rTaper = p.tailTaper ?? 0.88;
  const waistTuck = p.waistTuck ?? 0.93;
  const pontoonDip = p.pontoonDip ?? 0.0; // >0 lowers center hood relative to front fender peaks (Valkyrie/Apex)

  return [
    // Front nose tip
    sec(
      zF,
      hw * fTaper * 0.78,
      0.21,
      hw * fTaper,
      0.24,
      hw * (fTaper + 0.04),
      nH * 0.78,
      hw * (fTaper + 0.05),
      nH,
      hw * 0.56,
      nH + 0.03,
      nH + 0.04 - pontoonDip * 0.4
    ),
    // Front bumper / splitter transition
    sec(
      zF + 0.28,
      hw * 0.84,
      0.2,
      hw * 0.92,
      0.24,
      hw * 0.95,
      nH * 0.92,
      hw * 0.94,
      nH + 0.12,
      hw * 0.66,
      nH + 0.13,
      nH + 0.15 - pontoonDip * 0.7
    ),
    // Just ahead of front wheel well
    sec(
      wzF - bayHalf - 0.06,
      hw * 0.86,
      0.2,
      hw * 0.95,
      0.25,
      hw * 0.97,
      sH * 0.74,
      hw * 0.96,
      sH * 0.92,
      hw * 0.68,
      hH - 0.03,
      hH - pontoonDip
    ),
    // Front wheel well front edge (lower tucked inside wheel)
    sec(
      wzF - bayHalf + 0.04,
      innerBayX * 0.92,
      0.21,
      innerBayX,
      0.34,
      innerBayX + 0.03,
      archClearY,
      hw * 0.97,
      sH * 0.96,
      hw * 0.68,
      hH,
      hH + 0.02 - pontoonDip
    ),
    // Front wheel center
    sec(
      wzF,
      innerBayX * 0.92,
      0.21,
      innerBayX,
      0.36,
      innerBayX + 0.04,
      archClearY + 0.02,
      hw * 0.98,
      sH * 0.98,
      hw * 0.68,
      hH + 0.02,
      hH + 0.04 - pontoonDip
    ),
    // Front wheel well rear edge
    sec(
      wzF + bayHalf - 0.04,
      innerBayX * 0.92,
      0.21,
      innerBayX,
      0.34,
      innerBayX + 0.03,
      archClearY,
      hw * 0.96,
      sH * 0.98,
      hw * 0.68,
      hH + 0.04,
      hH + 0.06 - pontoonDip * 0.6
    ),
    // Just behind front wheel well -> cowl / door front
    sec(
      wzF + bayHalf + 0.12,
      hw * 0.86,
      0.2,
      hw * 0.93,
      0.25,
      hw * 0.95 * waistTuck,
      sH * 0.76,
      hw * 0.95,
      sH,
      hw * 0.7,
      hH + 0.06,
      hH + 0.07
    ),
    // Mid-door sculpted waist
    sec(
      (wzF + wzR) * 0.5,
      hw * 0.85,
      0.2,
      hw * 0.92 * waistTuck,
      0.25,
      hw * 0.94 * waistTuck,
      sH * 0.78,
      hw * 0.95,
      sH + 0.02,
      hw * 0.72,
      sH + 0.04,
      sH + 0.05
    ),
    // Just ahead of rear wheel well (haunch flare begins)
    sec(
      wzR - bayHalf - 0.12,
      hw * 0.87,
      0.2,
      hw * 0.95,
      0.26,
      hw * 0.97,
      sH * 0.8,
      hw * 0.98,
      sH + 0.05,
      hw * 0.72,
      rH - 0.02,
      rH
    ),
    // Rear wheel well front edge
    sec(
      wzR - bayHalf + 0.04,
      innerBayX * 0.92,
      0.21,
      innerBayX,
      0.36,
      innerBayX + 0.03,
      archClearY + 0.02,
      hw * 1.0,
      sH + 0.07,
      hw * 0.72,
      rH,
      rH + 0.02
    ),
    // Rear wheel center
    sec(
      wzR,
      innerBayX * 0.92,
      0.21,
      innerBayX,
      0.38,
      innerBayX + 0.04,
      archClearY + 0.03,
      hw * 1.0,
      sH + 0.08,
      hw * 0.72,
      rH + 0.01,
      rH + 0.03
    ),
    // Rear wheel well rear edge
    sec(
      wzR + bayHalf - 0.04,
      innerBayX * 0.92,
      0.21,
      innerBayX,
      0.36,
      innerBayX + 0.03,
      archClearY + 0.02,
      hw * 0.98,
      sH + 0.07,
      hw * 0.7,
      rH + 0.01,
      rH + 0.03
    ),
    // Rear quarter behind wheel
    sec(
      wzR + bayHalf + 0.1,
      hw * 0.86,
      0.22,
      hw * 0.94,
      0.28,
      hw * 0.96,
      sH * 0.84,
      hw * 0.96,
      rH - 0.01,
      hw * 0.68,
      rH + 0.01,
      rH + 0.02
    ),
    // Tail transom
    sec(
      zR,
      hw * rTaper * 0.84,
      tH,
      hw * rTaper,
      tH + 0.07,
      hw * (rTaper + 0.04),
      rH * 0.82,
      hw * rTaper,
      rH - 0.01,
      hw * 0.62,
      rH,
      rH + 0.01
    ),
  ];
}

function getPlayerBlueprint(carId) {
  switch (carId) {
    case 'ronin':
      return {
        id: 'ronin',
        width: 2.14,
        height: 1.24,
        length: 4.64,
        radius: 1.72,
        zFront: -2.32,
        zRear: 2.32,
        wheelZFront: -1.38,
        wheelZRear: 1.38,
        wheelRadius: 0.35,
        wheelWidth: 0.29,
        wheelX: 2.14 * 0.5 - 0.145,
        rimStyle: 'jdm6',
        flareDepth: 0.24,
        noseHeight: 0.5,
        hoodHeight: 0.71,
        shoulderHeight: 0.77,
        rearDeckHeight: 0.84,
        tailBottom: 0.25,
        noseTaper: 0.78,
        tailTaper: 0.9,
        waistTuck: 0.9,
        pontoonDip: 0.0,
        cabin: {
          zWindshieldBot: -1.1,
          zRoofFront: -0.44,
          zRoofRear: 0.62,
          zRearBot: 1.62,
          yBase: 0.72,
          yRoof: 1.21,
          yRearBase: 0.81,
          wBase: 0.74,
          wRoof: 0.57,
          fastback: true,
        },
        headlightStyle: 'fang',
        taillightStyle: 'quad_blades',
        raceNumber: '90',
        exhausts: [
          [-0.6, 0.28, 2.34],
          [0.6, 0.28, 2.34],
        ],
      };

    case 'valkyrie':
      return {
        id: 'valkyrie',
        width: 2.08,
        height: 1.06,
        length: 4.76,
        radius: 1.72,
        zFront: -2.38,
        zRear: 2.38,
        wheelZFront: -1.45,
        wheelZRear: 1.42,
        wheelRadius: 0.35,
        wheelWidth: 0.29,
        wheelX: 2.08 * 0.5 - 0.145,
        rimStyle: 'split5',
        flareDepth: 0.2,
        noseHeight: 0.42,
        hoodHeight: 0.64,
        shoulderHeight: 0.69,
        rearDeckHeight: 0.77,
        tailBottom: 0.23,
        noseTaper: 0.72,
        tailTaper: 0.88,
        waistTuck: 0.88,
        pontoonDip: 0.08,
        cabin: {
          zWindshieldBot: -1.24,
          zRoofFront: -0.34,
          zRoofRear: 0.66,
          zRearBot: 1.72,
          yBase: 0.6,
          yRoof: 1.04,
          yRearBase: 0.73,
          wBase: 0.7,
          wRoof: 0.5,
          fastback: true,
        },
        headlightStyle: 'fang',
        taillightStyle: 'quad_blades',
        raceNumber: '01',
        exhausts: [
          [-0.22, 0.37, 2.4],
          [0.22, 0.37, 2.4],
        ],
      };

    case 'kitsune':
      return {
        id: 'kitsune',
        width: 1.98,
        height: 1.34,
        length: 4.12,
        radius: 1.56,
        zFront: -2.06,
        zRear: 2.06,
        wheelZFront: -1.25,
        wheelZRear: 1.24,
        wheelRadius: 0.34,
        wheelWidth: 0.27,
        wheelX: 1.98 * 0.5 - 0.14,
        rimStyle: 'jdm6',
        flareDepth: 0.22,
        noseHeight: 0.54,
        hoodHeight: 0.74,
        shoulderHeight: 0.78,
        rearDeckHeight: 0.82,
        tailBottom: 0.24,
        noseTaper: 0.84,
        tailTaper: 0.92,
        waistTuck: 0.94,
        pontoonDip: 0.0,
        cabin: {
          zWindshieldBot: -0.84,
          zRoofFront: -0.26,
          zRoofRear: 1.34, // long boxy hatchback roofline
          zRearBot: 1.88,
          yBase: 0.74,
          yRoof: 1.31,
          yRearBase: 0.82,
          wBase: 0.78,
          wRoof: 0.65,
          fastback: false,
        },
        headlightStyle: 'boxy',
        taillightStyle: 'hatch_pixels',
        raceNumber: '03',
        exhausts: [[-0.54, 0.27, 2.08]],
      };

    case 'brute':
      return {
        id: 'brute',
        width: 2.08,
        height: 1.28,
        length: 4.82,
        radius: 1.76,
        zFront: -2.41,
        zRear: 2.41,
        wheelZFront: -1.46,
        wheelZRear: 1.44,
        wheelRadius: 0.36,
        wheelWidth: 0.29,
        wheelX: 2.08 * 0.5 - 0.145,
        rimStyle: 'muscle5',
        flareDepth: 0.18,
        noseHeight: 0.58,
        hoodHeight: 0.78,
        shoulderHeight: 0.84,
        rearDeckHeight: 0.88,
        tailBottom: 0.26,
        noseTaper: 0.86,
        tailTaper: 0.93,
        waistTuck: 0.95,
        pontoonDip: 0.0,
        cabin: {
          zWindshieldBot: -0.78, // pushed rearward for iconic long muscle hood!
          zRoofFront: -0.18,
          zRoofRear: 0.78,
          zRearBot: 1.88,
          yBase: 0.78,
          yRoof: 1.25,
          yRearBase: 0.86,
          wBase: 0.77,
          wRoof: 0.61,
          fastback: true,
        },
        headlightStyle: 'quad_round',
        taillightStyle: 'muscle_loop',
        raceNumber: '66',
        exhausts: [
          [-0.64, 0.26, 2.43],
          [-0.46, 0.26, 2.43],
          [0.46, 0.26, 2.43],
          [0.64, 0.26, 2.43],
        ],
      };

    case 'apex':
      return {
        id: 'apex',
        width: 2.1,
        height: 1.04,
        length: 4.92,
        radius: 1.78,
        zFront: -2.46,
        zRear: 2.46,
        wheelZFront: -1.52,
        wheelZRear: 1.5,
        wheelRadius: 0.35,
        wheelWidth: 0.3,
        wheelX: 2.1 * 0.5 - 0.14,
        rimStyle: 'aero_cover',
        flareDepth: 0.2,
        noseHeight: 0.44,
        hoodHeight: 0.72,
        shoulderHeight: 0.75,
        rearDeckHeight: 0.73,
        tailBottom: 0.22,
        noseTaper: 0.78,
        tailTaper: 0.92,
        waistTuck: 0.86,
        pontoonDip: 0.14, // dramatic sunken LMP nose channel between pontoon wheel arches
        cabin: {
          zWindshieldBot: -1.16,
          zRoofFront: -0.44,
          zRoofRear: 0.52,
          zRearBot: 1.48,
          yBase: 0.58,
          yRoof: 1.02,
          yRearBase: 0.68,
          wBase: 0.56, // narrow endurance bubble cockpit
          wRoof: 0.4,
          fastback: true,
        },
        headlightStyle: 'endurance',
        taillightStyle: 'lmp_blade',
        raceNumber: '99',
        exhausts: [
          [-0.2, 0.34, 2.48],
          [0.2, 0.34, 2.48],
        ],
      };

    case 'specter':
    default:
      return {
        id: 'specter',
        width: 1.98,
        height: 1.2,
        length: 4.52,
        radius: 1.65,
        zFront: -2.26,
        zRear: 2.26,
        wheelZFront: -1.36,
        wheelZRear: 1.36,
        wheelRadius: 0.35,
        wheelWidth: 0.28,
        wheelX: 1.98 * 0.5 - 0.14,
        rimStyle: 'split5',
        flareDepth: 0.18,
        noseHeight: 0.48,
        hoodHeight: 0.69,
        shoulderHeight: 0.75,
        rearDeckHeight: 0.8,
        tailBottom: 0.23,
        noseTaper: 0.76,
        tailTaper: 0.88,
        waistTuck: 0.93,
        pontoonDip: 0.0,
        cabin: {
          zWindshieldBot: -1.04,
          zRoofFront: -0.36,
          zRoofRear: 0.6,
          zRearBot: 1.6,
          yBase: 0.69,
          yRoof: 1.17,
          yRearBase: 0.77,
          wBase: 0.72,
          wRoof: 0.55,
          fastback: true,
        },
        headlightStyle: 'sleek',
        taillightStyle: 'bar',
        raceNumber: '07',
        exhausts: [
          [-0.56, 0.27, 2.28],
          [0.56, 0.27, 2.28],
        ],
      };
  }
}

/**
 * Builds and caches all static shared geometries for a player car blueprint.
 */
function getPlayerCarGeometries(bp) {
  const prefix = `player:${bp.id}`;
  const sections = buildSculptedSections(bp);

  const hullGeo = getCachedGeo(`${prefix}:hull`, () =>
    createLoftedHull(sections, { creaseAngle: 40 })
  );

  // Cabin glass canopy
  const c = bp.cabin;
  const cabinSec = (z, wSide, yBot, yTop) => ({
    z,
    half: [
      [0, yBot],
      [wSide, yBot],
      [wSide * 0.92, (yBot + yTop) * 0.54],
      [wSide * 0.76, yTop - 0.015],
      [0, yTop],
    ],
  });
  const cabinSections = [
    cabinSec(c.zWindshieldBot, c.wBase * 0.92, c.yBase - 0.03, c.yBase + 0.02),
    cabinSec(c.zRoofFront, c.wRoof, c.yBase, c.yRoof - 0.01),
    cabinSec((c.zRoofFront + c.zRoofRear) * 0.5, c.wRoof * 1.01, c.yBase, c.yRoof),
    cabinSec(c.zRoofRear, c.wRoof * 0.98, c.yBase + 0.02, c.yRoof - 0.02),
    cabinSec(c.zRearBot, c.wBase * 0.86, c.yRearBase - 0.03, c.yRearBase + 0.02),
  ];
  const glassGeo = getCachedGeo(`${prefix}:glass`, () =>
    createLoftedHull(cabinSections, { creaseAngle: 32 })
  );

  // Roof cap + A-pillars + C-pillars (painted body metal framing the glass)
  const roofCapSections = [
    cabinSec(c.zRoofFront - 0.04, c.wRoof * 0.96, c.yRoof - 0.055, c.yRoof + 0.015),
    cabinSec((c.zRoofFront + c.zRoofRear) * 0.5, c.wRoof * 0.98, c.yRoof - 0.045, c.yRoof + 0.025),
    cabinSec(c.zRoofRear + 0.04, c.wRoof * 0.94, c.yRoof - 0.06, c.yRoof + 0.01),
  ];
  const roofFrameGeo = getCachedGeo(`${prefix}:roofFrame`, () => {
    const parts = [createLoftedHull(roofCapSections, { creaseAngle: 36 })];
    // A-pillars (left & right)
    const aLen = Math.hypot(c.zRoofFront - c.zWindshieldBot, c.yRoof - c.yBase);
    const aPitch = Math.atan2(c.yRoof - c.yBase, c.zRoofFront - c.zWindshieldBot);
    const aMidZ = (c.zWindshieldBot + c.zRoofFront) * 0.5;
    const aMidY = (c.yBase + c.yRoof) * 0.5;
    const aMidX = (c.wBase * 0.91 + c.wRoof * 0.95) * 0.5;
    for (const sx of [-1, 1]) {
      const aPil = new THREE.BoxGeometry(0.058, 0.048, aLen * 0.96);
      aPil.rotateX(-aPitch);
      aPil.rotateY(-sx * 0.16);
      aPil.translate(sx * aMidX, aMidY, aMidZ);
      parts.push(aPil);
    }

    // C-pillars / rear quarter buttresses
    const cLen = Math.hypot(c.zRearBot - c.zRoofRear, c.yRoof - c.yRearBase);
    const cPitch = Math.atan2(c.yRoof - c.yRearBase, c.zRearBot - c.zRoofRear);
    const cMidZ = (c.zRoofRear + c.zRearBot) * 0.5;
    const cMidY = (c.yRoof + c.yRearBase) * 0.5;
    const cMidX = (c.wRoof * 0.94 + c.wBase * 0.86) * 0.5;
    const cThick = c.fastback ? 0.095 : 0.12;
    for (const sx of [-1, 1]) {
      const cPil = new THREE.BoxGeometry(cThick, 0.055, cLen * 0.96);
      cPil.rotateX(cPitch);
      cPil.rotateY(sx * 0.14);
      cPil.translate(sx * cMidX, cMidY, cMidZ);
      parts.push(cPil);
    }

    // Side mirrors
    const mirrorZ = c.zWindshieldBot + 0.18;
    const mirrorY = bp.shoulderHeight + 0.07;
    const mirrorX = bp.width * 0.49;
    for (const sx of [-1, 1]) {
      const pod = makeTransformedBox(
        0.15,
        0.075,
        0.13,
        sx * (mirrorX + 0.05),
        mirrorY + 0.03,
        mirrorZ,
        0,
        sx * -0.18,
        0
      );
      parts.push(pod);
    }

    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  // Wheel arch flares (body-painted curved arches around all 4 wheels)
  const archFlaresGeo = getCachedGeo(`${prefix}:arches`, () => {
    const parts = [];
    for (const sx of [-1, 1]) {
      const fArch = createWheelArchFlareGeometry({
        rInner: bp.wheelRadius + 0.05,
        rOuter: bp.wheelRadius + 0.17,
        depth: bp.flareDepth,
        sideSign: sx,
      });
      fArch.translate(sx * (bp.width * 0.5 - 0.02), bp.wheelRadius, bp.wheelZFront);
      parts.push(fArch);

      const rArch = createWheelArchFlareGeometry({
        rInner: bp.wheelRadius + 0.05,
        rOuter: bp.wheelRadius + 0.18,
        depth: bp.flareDepth + 0.02,
        sideSign: sx,
      });
      rArch.translate(sx * (bp.width * 0.5), bp.wheelRadius, bp.wheelZRear);
      parts.push(rArch);
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  // Dark trim: wheel-well liners, splitter, side skirts, grille, diffuser strakes, mirror stalks, B-pillars
  const darkTrimGeo = getCachedGeo(`${prefix}:darkTrim`, () => {
    const parts = [];
    const hw = bp.width * 0.5;
    const zF = bp.zFront;
    const zR = bp.zRear;

    // Wheel-well inner dark backing drums (sit behind rotor & tire cleanly)
    for (const sx of [-1, 1]) {
      for (const wz of [bp.wheelZFront, bp.wheelZRear]) {
        const liner = new THREE.CylinderGeometry(
          bp.wheelRadius + 0.04,
          bp.wheelRadius + 0.04,
          0.07,
          14
        );
        liner.rotateZ(Math.PI / 2);
        liner.translate(sx * (bp.wheelX - bp.wheelWidth * 0.56), bp.wheelRadius, wz);
        parts.push(liner);
      }

      // Side skirt + front/rear aero winglets
      parts.push(
        makeTransformedBox(
          0.16,
          0.08,
          bp.wheelZRear - bp.wheelZFront - bp.wheelRadius * 2.1,
          sx * (hw - 0.04),
          0.19,
          (bp.wheelZFront + bp.wheelZRear) * 0.5
        )
      );
      // Front splitter canard
      parts.push(
        makeTransformedBox(0.045, 0.1, 0.28, sx * (hw * 0.94), 0.24, zF + 0.18, 0.15, sx * 0.12, 0)
      );
      // Mirror stalk
      parts.push(
        makeTransformedBox(
          0.08,
          0.03,
          0.05,
          sx * (hw - 0.02),
          bp.shoulderHeight + 0.05,
          c.zWindshieldBot + 0.18
        )
      );
      // B-pillar blackout post
      parts.push(
        makeTransformedBox(
          0.03,
          c.yRoof - c.yBase - 0.06,
          0.08,
          sx * (c.wBase * 0.84),
          (c.yRoof + c.yBase) * 0.5,
          (c.zRoofFront + c.zRoofRear) * 0.42,
          0,
          0,
          sx * -0.26
        )
      );
    }

    // Front splitter tray + recessed grille cavity
    parts.push(makeTransformedBox(bp.width * 0.94, 0.045, 0.42, 0, 0.175, zF + 0.16));
    parts.push(makeTransformedBox(bp.width * 0.58, 0.16, 0.14, 0, 0.34, zF + 0.09));

    // Rear diffuser base + 4 vertical aero fins
    parts.push(makeTransformedBox(bp.width * 0.84, 0.12, 0.28, 0, 0.22, zR - 0.08));
    for (const fx of [-0.48, -0.18, 0.18, 0.48]) {
      parts.push(makeTransformedBox(0.032, 0.16, 0.28, fx, 0.23, zR - 0.05));
    }
    // Recessed taillight housing backing
    parts.push(
      makeTransformedBox(bp.width * 0.84, 0.14, 0.09, 0, bp.rearDeckHeight - 0.12, zR - 0.03)
    );

    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  // Model-specific aero parts (split cleanly into body-painted, dark-trim/wing-blade, and chrome/blower)
  const { aeroBodyGeo, aeroTrimGeo, aeroChromeGeo } = getModelSpecificAeroGeos(bp);

  // Livery geometries (precomputed & cached, zero runtime rebuild!)
  const hoodEndIdx = sections.findIndex((s) => s.z >= c.zWindshieldBot);
  const rearStartIdx = sections.findIndex((s) => s.z >= c.zRearBot - 0.05);

  const hoodSecs = sections.slice(0, Math.max(2, hoodEndIdx + 1));
  const roofSecs = roofCapSections;
  const trunkSecs =
    rearStartIdx >= 0
      ? sections.slice(rearStartIdx)
      : [
          {
            z: c.zRearBot,
            half: [
              [0, bp.rearDeckHeight],
              [bp.width * 0.35, bp.rearDeckHeight],
            ],
          },
          {
            z: bp.zRear,
            half: [
              [0, bp.rearDeckHeight],
              [bp.width * 0.35, bp.rearDeckHeight],
            ],
          },
        ];

  const stripesGeo = getCachedGeo(`${prefix}:livery:stripes`, () => {
    const parts = [];
    const gap = bp.id === 'brute' ? 0.23 : 0.055;
    const sw = bp.id === 'brute' ? 0.17 : 0.15;
    for (const sx of [-1, 1]) {
      const x1 = sx > 0 ? gap : -(gap + sw);
      const x2 = sx > 0 ? gap + sw : -gap;
      parts.push(createStripeRibbonGeometry(hoodSecs, x1, x2, 0.007));
      parts.push(createStripeRibbonGeometry(roofSecs, x1 * 0.82, x2 * 0.82, 0.007));
      parts.push(createStripeRibbonGeometry(trunkSecs, x1, x2, 0.007));
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const racingStripesGeo = getCachedGeo(`${prefix}:livery:racing`, () => {
    const parts = [];
    // Wide center band + flanking door slashes
    parts.push(createStripeRibbonGeometry(hoodSecs, -0.22, 0.22, 0.007));
    parts.push(createStripeRibbonGeometry(roofSecs, -0.2, 0.2, 0.007));
    parts.push(createStripeRibbonGeometry(trunkSecs, -0.22, 0.22, 0.007));

    // Side rocker racing stripe
    const sideX = bp.width * 0.5 * (bp.waistTuck ?? 0.93) * 0.94 + 0.012;
    for (const sx of [-1, 1]) {
      parts.push(
        makeTransformedBox(
          0.016,
          0.09,
          (bp.wheelZRear - bp.wheelZFront) * 0.68,
          sx * sideX,
          0.34,
          (bp.wheelZFront + bp.wheelZRear) * 0.5
        )
      );
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const splitGeo = getCachedGeo(`${prefix}:livery:split`, () => {
    const hullLeft = createLoftedHull(sections, {
      creaseAngle: 40,
      sideFilter: 'left',
      inflate: 0.005,
    });
    const roofLeft = createLoftedHull(roofCapSections, {
      creaseAngle: 36,
      sideFilter: 'left',
      inflate: 0.005,
    });
    const merged = mergeGeometries([hullLeft, roofLeft]);
    hullLeft.dispose();
    roofLeft.dispose();
    return merged;
  });

  const carbonGeo = getCachedGeo(`${prefix}:livery:carbon`, () => {
    const parts = [
      createStripeRibbonGeometry(hoodSecs, -0.42, 0.42, 0.007),
      createStripeRibbonGeometry(roofSecs, -c.wRoof * 0.72, c.wRoof * 0.72, 0.008),
      createStripeRibbonGeometry(trunkSecs, -0.4, 0.4, 0.007),
    ];
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  return {
    hullGeo,
    glassGeo,
    roofFrameGeo,
    archFlaresGeo,
    darkTrimGeo,
    aeroBodyGeo,
    aeroTrimGeo,
    aeroChromeGeo,
    stripesGeo,
    racingStripesGeo,
    splitGeo,
    carbonGeo,
  };
}

function getModelSpecificAeroGeos(bp) {
  const prefix = `player:${bp.id}`;
  const zR = bp.zRear;
  const zF = bp.zFront;
  const w = bp.width;

  const aeroBodyGeo = getCachedGeo(`${prefix}:aeroBody`, () => {
    const parts = [];
    if (bp.id === 'valkyrie') {
      // Dorsal spine fin + sculpted wing endplates
      parts.push(makeTransformedBox(0.045, 0.24, 1.05, 0, 0.92, 1.15, 0.18, 0, 0));
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.036, 0.19, 0.36, sx * (w * 0.51), 0.94, zR - 0.14));
      }
    } else if (bp.id === 'ronin') {
      // Wide GT wing endplates + vented front fender louvers
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.04, 0.22, 0.38, sx * (w * 0.52), 1.12, zR - 0.12));
      }
    } else if (bp.id === 'kitsune') {
      // Rally roof-mounted wing + side endplates
      parts.push(
        makeTransformedBox(w * 0.86, 0.052, 0.3, 0, 1.38, bp.cabin.zRoofRear + 0.08, -0.1, 0, 0)
      );
      for (const sx of [-1, 1]) {
        parts.push(
          makeTransformedBox(0.04, 0.18, 0.32, sx * (w * 0.44), 1.35, bp.cabin.zRoofRear + 0.08)
        );
      }
    } else if (bp.id === 'brute') {
      // Muscular ducktail lip spoiler + hood power bulge
      parts.push(
        makeTransformedBox(w * 0.88, 0.11, 0.14, 0, bp.rearDeckHeight + 0.06, zR - 0.08, 0.45, 0, 0)
      );
      parts.push(makeTransformedBox(0.76, 0.065, 1.28, 0, bp.hoodHeight + 0.02, -1.52, 0.04, 0, 0));
    } else if (bp.id === 'apex') {
      // Tall LMP shark fin + massive rear wing endplates + roof air scoop
      parts.push(makeTransformedBox(0.042, 0.34, 1.48, 0, 0.96, 1.16, 0.08, 0, 0));
      parts.push(makeTransformedBox(0.24, 0.12, 0.48, 0, 1.05, -0.04));
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.045, 0.38, 0.46, sx * (w * 0.51), 0.92, zR - 0.16));
      }
    } else {
      // Specter pedestal street wing
      parts.push(makeTransformedBox(w * 0.9, 0.045, 0.26, 0, 0.99, zR - 0.14, -0.08, 0, 0));
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.036, 0.14, 0.28, sx * (w * 0.45), 0.99, zR - 0.14));
      }
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const aeroTrimGeo = getCachedGeo(`${prefix}:aeroTrim`, () => {
    const parts = [];
    if (bp.id === 'valkyrie') {
      parts.push(makeTransformedBox(w * 1.02, 0.045, 0.34, 0, 0.95, zR - 0.14, -0.09, 0, 0));
      for (const sx of [-0.62, 0.62]) {
        parts.push(makeTransformedBox(0.048, 0.24, 0.22, sx, 0.83, zR - 0.18));
      }
      // Side intake blades
      for (const sx of [-1, 1]) {
        parts.push(
          makeTransformedBox(0.06, 0.28, 0.44, sx * (w * 0.45), 0.5, 0.74, 0, sx * 0.14, 0)
        );
      }
    } else if (bp.id === 'ronin') {
      // Swan-neck GT wing + rear window louvers
      parts.push(makeTransformedBox(w * 1.04, 0.052, 0.32, 0, 1.15, zR - 0.12, -0.11, 0, 0));
      for (const sx of [-0.68, 0.68]) {
        parts.push(makeTransformedBox(0.055, 0.36, 0.2, sx, 0.97, zR - 0.15));
      }
      for (let i = 0; i < 3; i++) {
        parts.push(
          makeTransformedBox(w * 0.5, 0.028, 0.13, 0, 1.07 - i * 0.09, 0.9 + i * 0.2, 0.35, 0, 0)
        );
      }
    } else if (bp.id === 'kitsune') {
      // Hatch roof wing uprights + front bumper intercooler mesh + hood scoop
      for (const sx of [-0.54, 0.54]) {
        parts.push(makeTransformedBox(0.05, 0.14, 0.18, sx, 1.32, bp.cabin.zRoofRear + 0.02));
      }
      parts.push(makeTransformedBox(0.54, 0.055, 0.34, 0, bp.hoodHeight + 0.015, -1.3, 0.08, 0, 0));
      parts.push(makeTransformedBox(w * 0.62, 0.18, 0.12, 0, 0.31, zF + 0.1));
    } else if (bp.id === 'brute') {
      // Supercharger blower housing base + wide grille chin
      parts.push(makeTransformedBox(0.42, 0.14, 0.62, 0, bp.hoodHeight + 0.08, -1.48));
      parts.push(makeTransformedBox(w * 0.86, 0.2, 0.12, 0, 0.42, zF + 0.08));
    } else if (bp.id === 'apex') {
      // Huge LMP multi-element rear wing + pontoon wheel arch vents
      parts.push(makeTransformedBox(w * 1.02, 0.05, 0.4, 0, 1.06, zR - 0.16, -0.08, 0, 0));
      parts.push(makeTransformedBox(w * 0.98, 0.035, 0.2, 0, 0.95, zR - 0.12, -0.14, 0, 0));
      for (const sx of [-0.46, 0.46]) {
        parts.push(makeTransformedBox(0.045, 0.32, 0.26, sx, 0.86, zR - 0.22));
      }
      for (const sx of [-1, 1]) {
        parts.push(
          makeTransformedBox(0.28, 0.03, 0.38, sx * (w * 0.35), 0.74, bp.wheelZFront + 0.05)
        );
      }
    } else {
      // Specter wing pylons + hood NACA extractors
      for (const sx of [-0.56, 0.56]) {
        parts.push(makeTransformedBox(0.05, 0.22, 0.18, sx, 0.87, zR - 0.16));
      }
      for (const sx of [-0.28, 0.28]) {
        parts.push(
          makeTransformedBox(0.22, 0.025, 0.36, sx, bp.hoodHeight + 0.015, -1.34, 0.11, 0, 0)
        );
      }
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const aeroChromeGeo = getCachedGeo(`${prefix}:aeroChrome`, () => {
    const parts = [];
    // Exhaust tips
    for (const [ex, ey, ez] of bp.exhausts) {
      const tip = new THREE.CylinderGeometry(0.062, 0.072, 0.18, 12);
      tip.rotateX(Math.PI / 2);
      tip.translate(ex, ey, ez - 0.08);
      parts.push(tip);
    }
    // Brute supercharger chrome bug-catcher scoop + 3 butterfly valves
    if (bp.id === 'brute') {
      parts.push(makeTransformedBox(0.36, 0.11, 0.36, 0, bp.hoodHeight + 0.18, -1.56));
      for (const bx of [-0.1, 0, 0.1]) {
        const valve = new THREE.CylinderGeometry(0.042, 0.042, 0.04, 10);
        valve.rotateX(Math.PI / 2);
        valve.translate(bx, bp.hoodHeight + 0.185, -1.75);
        parts.push(valve);
      }
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  return { aeroBodyGeo, aeroTrimGeo, aeroChromeGeo };
}

/**
 * Builds one of the 6 player cars with full Paint Shop customization & live repaint support.
 */
function buildPlayerCar(carId, options) {
  const spec = isValidCarId(carId) ? CAR_SPECS[carId] : CAR_SPECS.specter;
  const bp = getPlayerBlueprint(spec.id);
  const dims = { width: bp.width, height: bp.height, length: bp.length, radius: bp.radius };

  const currentCustom = {
    bodyColor: parseColorInt(options.bodyColor, spec.bodyColor),
    accentColor: parseColorInt(options.accentColor, spec.accentColor),
    rimColor: parseColorInt(options.rimColor, 0x1a1d24),
    finish: PAINT_FINISHES.includes(options.finish) ? options.finish : 'metallic',
    livery: LIVERIES.includes(options.livery) ? options.livery : 'none',
    underglow: typeof options.underglow === 'boolean' ? options.underglow : true,
  };
  const enableHeadlights = options.enableHeadlights !== false;

  const root = new THREE.Group();
  root.name = `car_${spec.id}`;
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'bodyGroup';
  root.add(bodyGroup);

  const envMap = getSharedEnvMap();

  // Per-instance dynamic player materials (disposed cleanly when hot-swapping cars)
  const bodyMat = new THREE.MeshPhysicalMaterial({ color: currentCustom.bodyColor });
  applyFinishToMaterial(
    bodyMat,
    currentCustom.finish,
    currentCustom.bodyColor,
    currentCustom.accentColor
  );

  const liveryPaintMat = new THREE.MeshPhysicalMaterial({
    color: currentCustom.accentColor,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  applyFinishToMaterial(
    liveryPaintMat,
    currentCustom.finish,
    currentCustom.accentColor,
    currentCustom.bodyColor
  );

  const carbonTex = getCarbonTexture();
  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: carbonTex,
    bumpMap: carbonTex,
    bumpScale: 0.008,
    roughness: 0.28,
    metalness: 0.25,
    clearcoat: 0.92,
    clearcoatRoughness: 0.08,
    envMap,
    envMapIntensity: 1.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x0b0f17,
    roughness: 0.56,
    metalness: 0.48,
    envMap,
    envMapIntensity: 0.55,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x050a14,
    roughness: 0.04,
    metalness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMap,
    envMapIntensity: 1.45,
  });

  const neonTrimMat = new THREE.MeshStandardMaterial({
    color: currentCustom.accentColor,
    emissive: currentCustom.accentColor,
    emissiveIntensity: 2.0,
    roughness: 0.2,
  });

  const rimMat = new THREE.MeshPhysicalMaterial({
    color: currentCustom.rimColor,
    roughness: 0.22,
    metalness: 0.88,
    clearcoat: 0.65,
    clearcoatRoughness: 0.08,
    envMap,
    envMapIntensity: 1.25,
  });

  const caliperMat = new THREE.MeshStandardMaterial({
    color: currentCustom.accentColor,
    roughness: 0.3,
    metalness: 0.55,
    emissive: currentCustom.accentColor,
    emissiveIntensity: 0.22,
  });

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xb8c4d8,
    metalness: 0.94,
    roughness: 0.14,
    envMap,
    envMapIntensity: 1.35,
  });

  const tireMat = getSharedMaterial(
    'tire:player',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x0d1016,
        roughness: 0.84,
        metalness: 0.08,
        envMap,
        envMapIntensity: 0.25,
      })
  );

  const rotorMat = getSharedMaterial(
    'rotor:shared',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x7b8699,
        roughness: 0.32,
        metalness: 0.88,
        envMap,
        envMapIntensity: 0.9,
      })
  );

  // Assemble sculpted geometries
  const geos = getPlayerCarGeometries(bp);

  const hullMesh = new THREE.Mesh(geos.hullGeo, bodyMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;

  const archMesh = new THREE.Mesh(geos.archFlaresGeo, bodyMat);
  archMesh.castShadow = true;
  archMesh.receiveShadow = true;

  const roofMesh = new THREE.Mesh(geos.roofFrameGeo, bodyMat);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;

  const aeroBodyMesh = new THREE.Mesh(geos.aeroBodyGeo, bodyMat);
  aeroBodyMesh.castShadow = true;
  aeroBodyMesh.receiveShadow = true;

  const glassMesh = new THREE.Mesh(geos.glassGeo, glassMat);
  glassMesh.castShadow = false;
  glassMesh.receiveShadow = true;

  const darkTrimMesh = new THREE.Mesh(geos.darkTrimGeo, darkTrimMat);
  darkTrimMesh.castShadow = true;
  darkTrimMesh.receiveShadow = true;

  const aeroTrimMesh = new THREE.Mesh(geos.aeroTrimGeo, darkTrimMat);
  aeroTrimMesh.castShadow = true;
  aeroTrimMesh.receiveShadow = true;

  const chromeMesh = new THREE.Mesh(geos.aeroChromeGeo, chromeMat);
  chromeMesh.castShadow = false;
  chromeMesh.receiveShadow = true;

  bodyGroup.add(
    hullMesh,
    archMesh,
    roofMesh,
    aeroBodyMesh,
    glassMesh,
    darkTrimMesh,
    aeroTrimMesh,
    chromeMesh
  );

  // Crisp subtle neon side-skirt & front lip signature strips
  const neonGeo = getCachedGeo(`player:${bp.id}:neonStrips`, () => {
    const parts = [];
    for (const sx of [-1, 1]) {
      parts.push(
        makeTransformedBox(
          0.028,
          0.026,
          bp.wheelZRear - bp.wheelZFront - bp.wheelRadius * 2.2,
          sx * (bp.width * 0.49),
          0.2,
          (bp.wheelZFront + bp.wheelZRear) * 0.5
        )
      );
    }
    parts.push(makeTransformedBox(bp.width * 0.66, 0.022, 0.032, 0, 0.195, bp.zFront - 0.02));
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });
  bodyGroup.add(new THREE.Mesh(neonGeo, neonTrimMat));

  // Livery Groups (instant visibility toggling in applyCustomization!)
  const stripesMesh = new THREE.Mesh(geos.stripesGeo, liveryPaintMat);
  const splitMesh = new THREE.Mesh(geos.splitGeo, liveryPaintMat);
  const carbonMesh = new THREE.Mesh(geos.carbonGeo, carbonMat);

  const racingGroup = new THREE.Group();
  const racingBodyMesh = new THREE.Mesh(geos.racingStripesGeo, liveryPaintMat);
  racingGroup.add(racingBodyMesh);

  const numTex = getRacingNumberTexture(bp.raceNumber);
  if (numTex) {
    const decalMat = new THREE.MeshStandardMaterial({
      map: numTex,
      transparent: true,
      roughness: 0.35,
      metalness: 0.1,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const doorGeo = getCachedGeo('decal:doorPlate', () => new THREE.PlaneGeometry(0.46, 0.46));
    const sideX = bp.width * 0.5 * (bp.waistTuck ?? 0.93) * 0.94 + 0.016;
    for (const sx of [-1, 1]) {
      const doorDecal = new THREE.Mesh(doorGeo, decalMat);
      doorDecal.position.set(sx * sideX, bp.shoulderHeight * 0.72, 0.08);
      doorDecal.rotation.y = sx * (Math.PI / 2);
      racingGroup.add(doorDecal);
    }
    const hoodDecal = new THREE.Mesh(doorGeo, decalMat);
    if (bp.id === 'brute') {
      // Place racing plate cleanly on the flat rear deck behind the supercharger blower
      hoodDecal.position.set(0, bp.rearDeckHeight + 0.015, 2.02);
      hoodDecal.rotation.x = -Math.PI / 2;
      hoodDecal.scale.setScalar(0.85);
    } else if (bp.id === 'kitsune') {
      hoodDecal.position.set(0, bp.hoodHeight - 0.04, -1.68);
      hoodDecal.rotation.x = -Math.PI / 2 + 0.16;
      hoodDecal.scale.setScalar(0.82);
    } else {
      hoodDecal.position.set(0, bp.hoodHeight + 0.015 - bp.pontoonDip * 0.7, -1.64);
      hoodDecal.rotation.x = -Math.PI / 2 + 0.11;
      hoodDecal.scale.setScalar(0.85);
    }
    racingGroup.add(hoodDecal);
  }

  bodyGroup.add(stripesMesh, racingGroup, splitMesh, carbonMesh);

  function syncLiveryVisibility(livery) {
    stripesMesh.visible = livery === 'stripes';
    racingGroup.visible = livery === 'racing';
    splitMesh.visible = livery === 'split';
    carbonMesh.visible = livery === 'carbon';
  }
  syncLiveryVisibility(currentCustom.livery);

  // Headlights, Taillights, Underglow, Nitro Flames
  const hlRig = addHeadlights(bodyGroup, root, {
    xOffset: bp.width * 0.32,
    yPos: bp.noseHeight + 0.02,
    zFront: bp.zFront + 0.06,
    enableRealLight: enableHeadlights,
    color: 0xdff6ff,
    lensW: bp.id === 'valkyrie' ? 0.34 : 0.38,
    lensStyle: bp.headlightStyle,
  });

  const tailRig = addSignatureTaillights(bodyGroup, {
    width: bp.width * 0.84,
    yPos: bp.rearDeckHeight - 0.12,
    zRear: bp.zRear - 0.01,
    style: bp.taillightStyle,
  });

  const exhaustPoints = bp.exhausts.map(([ex, ey, ez]) => new THREE.Vector3(ex, ey, ez));
  const underglow = createUnderglow(root, bp.width, bp.length, currentCustom.accentColor);
  const nitroFlames = createNitroFlames(bodyGroup, exhaustPoints, currentCustom.accentColor);

  let currentNightFactor = 1.0;
  let currentNitroIntensity = 0.0;
  let currentDamage = 0.0;

  function updateUnderglowOpacity() {
    if (!underglow) return;
    if (!currentCustom.underglow) {
      underglow.visible = false;
      return;
    }
    const baseOpacity = 0.05 + 0.52 * currentNightFactor * currentNightFactor;
    const nitroBonus = currentNitroIntensity * (0.14 + 0.26 * currentNightFactor);
    const total = baseOpacity + nitroBonus;
    underglow.material.opacity = total;
    underglow.visible = total > 0.025;
  }

  function applyDamageAppearance() {
    const baseRough = bodyMat.userData._baseRoughness ?? 0.25;
    const baseCoat = bodyMat.userData._baseClearcoat ?? 0.95;
    bodyMat.roughness = clamp(baseRough + currentDamage * 0.24, 0.04, 0.92);
    bodyMat.clearcoat = clamp(baseCoat * (1 - currentDamage * 0.6), 0.0, 1.0);
  }

  // 4 Detailed Multi-Spoke Wheels with Brake Discs & Colored Calipers (resting on y = 0)
  const wR = bp.wheelRadius;
  const wW = bp.wheelWidth;
  const wx = bp.wheelX;
  const fl = buildWheel({
    tireMat,
    rimMat,
    rotorMat,
    caliperMat,
    rimStyle: bp.rimStyle,
    radius: wR,
    width: wW,
    sideSign: -1,
  });
  const fr = buildWheel({
    tireMat,
    rimMat,
    rotorMat,
    caliperMat,
    rimStyle: bp.rimStyle,
    radius: wR,
    width: wW,
    sideSign: 1,
  });
  const rl = buildWheel({
    tireMat,
    rimMat,
    rotorMat,
    caliperMat,
    rimStyle: bp.rimStyle,
    radius: wR,
    width: wW * 1.06,
    sideSign: -1,
  });
  const rr = buildWheel({
    tireMat,
    rimMat,
    rotorMat,
    caliperMat,
    rimStyle: bp.rimStyle,
    radius: wR,
    width: wW * 1.06,
    sideSign: 1,
  });

  fl.position.set(-wx, wR, bp.wheelZFront);
  fr.position.set(wx, wR, bp.wheelZFront);
  rl.position.set(-wx, wR, bp.wheelZRear);
  rr.position.set(wx, wR, bp.wheelZRear);
  root.add(fl, fr, rl, rr);

  const wheelPoints = {
    rl: new THREE.Vector3(-wx, 0.08, bp.wheelZRear),
    rr: new THREE.Vector3(wx, 0.08, bp.wheelZRear),
  };

  let motionPitch = 0;
  let motionRoll = 0;
  let motionHeave = 0;

  function syncBodyTransform() {
    bodyGroup.rotation.x = motionPitch;
    bodyGroup.rotation.z = motionRoll + currentDamage * 0.016;
    bodyGroup.position.y = motionHeave;
  }

  return {
    root,
    bodyGroup,
    wheelRadius: wR,
    wheels: { fl, fr, rl, rr },
    lights: {
      headlights: hlRig.headlights,
      taillights: tailRig.meshes,
      underglow,
    },
    exhaustPoints,
    wheelPoints,
    dimensions: dims,
    applyCustomization(custom = {}) {
      if (!custom || typeof custom !== 'object') return;
      currentCustom.bodyColor = parseColorInt(custom.bodyColor, currentCustom.bodyColor);
      currentCustom.accentColor = parseColorInt(custom.accentColor, currentCustom.accentColor);
      currentCustom.rimColor = parseColorInt(custom.rimColor, currentCustom.rimColor);
      if (PAINT_FINISHES.includes(custom.finish)) {
        currentCustom.finish = custom.finish;
      }
      if (LIVERIES.includes(custom.livery)) {
        currentCustom.livery = custom.livery;
      }
      if (typeof custom.underglow === 'boolean') {
        currentCustom.underglow = custom.underglow;
      }

      applyFinishToMaterial(
        bodyMat,
        currentCustom.finish,
        currentCustom.bodyColor,
        currentCustom.accentColor
      );
      applyFinishToMaterial(
        liveryPaintMat,
        currentCustom.finish,
        currentCustom.accentColor,
        currentCustom.bodyColor
      );
      applyDamageAppearance();

      rimMat.color.setHex(currentCustom.rimColor);
      neonTrimMat.color.setHex(currentCustom.accentColor);
      neonTrimMat.emissive.setHex(currentCustom.accentColor);
      caliperMat.color.setHex(currentCustom.accentColor);
      caliperMat.emissive.setHex(currentCustom.accentColor);
      if (underglow) underglow.material.color.setHex(currentCustom.accentColor);
      for (let i = 0; i < nitroFlames.length; i++) {
        nitroFlames[i].outerMat.color.setHex(currentCustom.accentColor);
      }

      syncLiveryVisibility(currentCustom.livery);
      updateUnderglowOpacity();
    },
    setBodyMotion(pitch, roll, heave = 0) {
      motionPitch = pitch || 0;
      motionRoll = roll || 0;
      motionHeave = heave || 0;
      syncBodyTransform();
    },
    setDamage(amount) {
      currentDamage = clamp(Number(amount) || 0, 0, 1);
      applyDamageAppearance();
      syncBodyTransform();
    },
    setBrakeLight(intensity) {
      const clamped = clamp(intensity, 0, 1);
      tailRig.mat.emissiveIntensity = 1.25 + clamped * 4.4;
    },
    setNitroGlow(intensity) {
      const clamped = clamp(intensity, 0, 1);
      currentNitroIntensity = clamped;
      const active = clamped > 0.03;
      for (let i = 0; i < nitroFlames.length; i++) {
        const f = nitroFlames[i];
        f.group.visible = active;
        if (active) {
          const flicker = 0.85 + Math.random() * 0.35;
          f.group.scale.set(
            0.8 + clamped * 0.35,
            0.8 + clamped * 0.35,
            (0.55 + clamped * 0.95) * flicker
          );
          f.outerMat.opacity = 0.45 + clamped * 0.45;
          f.innerMat.opacity = 0.6 + clamped * 0.35;
        }
      }
      updateUnderglowOpacity();
    },
    setNightFactor(nightFactor) {
      currentNightFactor = clamp(nightFactor, 0, 1);
      applyHeadlightNightFactor(hlRig, currentNightFactor, 0.55);
      updateUnderglowOpacity();
    },
    setSirenPhase() {},
    dispose() {
      disposeRigRoot(root);
    },
  };
}

// ---------------------------------------------------------------------------
// Police Variants ('police', 'police_suv', 'police_muscle') — Emissive Only!
// ---------------------------------------------------------------------------

function buildPoliceCar(kind = 'police', options = {}) {
  const isSUV = kind === 'police_suv';
  const isMuscle = kind === 'police_muscle';

  const dims = isSUV
    ? { width: 2.2, height: 1.72, length: 5.02, radius: 1.95 }
    : isMuscle
      ? { width: 2.08, height: 1.28, length: 4.8, radius: 1.75 }
      : { width: 2.02, height: 1.32, length: 4.65, radius: 1.68 };

  const wheelRadius = isSUV ? 0.43 : 0.35;
  const wheelWidth = isSUV ? 0.31 : 0.28;
  const wzF = isSUV ? -1.52 : isMuscle ? -1.46 : -1.38;
  const wzR = isSUV ? 1.5 : isMuscle ? 1.44 : 1.38;
  const wheelX = dims.width * 0.5 - (isSUV ? 0.15 : 0.13);

  const root = new THREE.Group();
  root.name = `car_${kind}`;
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'bodyGroup';
  root.add(bodyGroup);

  const envMap = getSharedEnvMap();
  const bodyColorHex = options.bodyColor ?? 0x0c111d;

  const darkBodyMat = getSharedMaterial(
    `police:body:${bodyColorHex.toString(16)}`,
    () =>
      new THREE.MeshPhysicalMaterial({
        color: bodyColorHex,
        roughness: 0.24,
        metalness: 0.72,
        clearcoat: 0.9,
        clearcoatRoughness: 0.08,
        envMap,
        envMapIntensity: 1.05,
      })
  );
  const whiteMat = getSharedMaterial(
    'police:white',
    () =>
      new THREE.MeshPhysicalMaterial({
        color: 0xe6edf8,
        roughness: 0.26,
        metalness: 0.22,
        clearcoat: 0.85,
        clearcoatRoughness: 0.1,
        envMap,
        envMapIntensity: 0.95,
      })
  );
  const glassMat = getSharedMaterial(
    'ai:glass',
    () =>
      new THREE.MeshPhysicalMaterial({
        color: 0x050a14,
        roughness: 0.06,
        metalness: 0.18,
        clearcoat: 0.95,
        envMap,
        envMapIntensity: 1.2,
      })
  );
  const trimMat = getSharedMaterial(
    'ai:darkTrim',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x0a0e16,
        roughness: 0.65,
        metalness: 0.45,
        envMap,
        envMapIntensity: 0.4,
      })
  );
  const tireMat = getSharedMaterial(
    'tire:ai',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x0b0e14,
        roughness: 0.86,
        metalness: 0.08,
      })
  );
  const rimMat = getSharedMaterial(
    'rim:police',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x1c222e,
        roughness: 0.32,
        metalness: 0.82,
        envMap,
        envMapIntensity: 1.0,
      })
  );

  const hw = dims.width * 0.5;
  const zF = -dims.length * 0.5;
  const zR = dims.length * 0.5;

  const bpParams = {
    width: dims.width,
    zFront: zF,
    zRear: zR,
    wheelZFront: wzF,
    wheelZRear: wzR,
    wheelRadius,
    wheelX,
    noseHeight: isSUV ? 0.76 : isMuscle ? 0.58 : 0.54,
    hoodHeight: isSUV ? 1.02 : isMuscle ? 0.78 : 0.74,
    shoulderHeight: isSUV ? 1.06 : isMuscle ? 0.84 : 0.78,
    rearDeckHeight: isSUV ? 1.08 : isMuscle ? 0.88 : 0.82,
    tailBottom: isSUV ? 0.34 : 0.25,
    noseTaper: isSUV ? 0.88 : isMuscle ? 0.85 : 0.78,
    tailTaper: isSUV ? 0.94 : 0.9,
    waistTuck: isSUV ? 0.98 : 0.94,
    pontoonDip: 0,
  };

  const hullGeo = getCachedGeo(`police:${kind}:hull`, () =>
    createLoftedHull(buildSculptedSections(bpParams), { creaseAngle: 40 })
  );

  // Cabin geometry
  const cabinGeo = getCachedGeo(`police:${kind}:glass`, () => {
    const cSec = (z, ws, yb, yt) => ({
      z,
      half: [
        [0, yb],
        [ws, yb],
        [ws * 0.92, (yb + yt) * 0.55],
        [ws * 0.8, yt - 0.015],
        [0, yt],
      ],
    });
    const secs = isSUV
      ? [
          cSec(-0.88, hw * 0.84, 1.0, 1.03),
          cSec(-0.22, hw * 0.74, 1.02, 1.66),
          cSec(1.75, hw * 0.74, 1.04, 1.66),
          cSec(2.36, hw * 0.8, 1.06, 1.08),
        ]
      : isMuscle
        ? [
            cSec(-0.78, hw * 0.78, 0.78, 0.8),
            cSec(-0.18, hw * 0.62, 0.79, 1.24),
            cSec(0.76, hw * 0.61, 0.81, 1.23),
            cSec(1.86, hw * 0.74, 0.86, 0.88),
          ]
        : [
            cSec(-1.02, hw * 0.78, 0.72, 0.74),
            cSec(-0.34, hw * 0.63, 0.74, 1.24),
            cSec(0.72, hw * 0.62, 0.75, 1.23),
            cSec(1.66, hw * 0.74, 0.8, 0.82),
          ];
    return createLoftedHull(secs, { creaseAngle: 34 });
  });

  // White doors + white roof panel
  const whitePanelGeo = getCachedGeo(`police:${kind}:whitePanels`, () => {
    const parts = [];
    const doorLen = wzR - wzF - wheelRadius * 2.05;
    const doorZ = (wzF + wzR) * 0.5;
    const doorY = isSUV ? 0.72 : 0.54;
    const doorH = isSUV ? 0.54 : 0.42;
    parts.push(makeTransformedBox(dims.width * 0.955, doorH, doorLen, 0, doorY, doorZ));
    // White roof cap
    if (isSUV) {
      parts.push(makeTransformedBox(dims.width * 0.71, 0.06, 1.92, 0, 1.66, 0.75));
    } else if (isMuscle) {
      parts.push(makeTransformedBox(dims.width * 0.59, 0.05, 0.92, 0, 1.245, 0.28));
    } else {
      parts.push(makeTransformedBox(dims.width * 0.6, 0.05, 1.04, 0, 1.245, 0.18));
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  // Pushbar, wheel wells, diffuser, grille, lightbar housing
  const barY = isSUV ? 1.72 : 1.29;
  const barZ = isSUV ? 0.02 : 0.14;
  const trimGeo = getCachedGeo(`police:${kind}:trim`, () => {
    const parts = [];
    // Pushbar / heavy ram bumper
    const pushW = isSUV ? 1.66 : 1.38;
    const pushY = isSUV ? 0.66 : 0.46;
    const pushZ = zF - 0.07;
    parts.push(makeTransformedBox(pushW, 0.08, 0.12, 0, pushY + 0.14, pushZ));
    parts.push(makeTransformedBox(pushW, 0.09, 0.14, 0, pushY - 0.12, pushZ));
    for (const sx of [-0.46, 0.46]) {
      parts.push(makeTransformedBox(0.08, isSUV ? 0.52 : 0.36, 0.14, sx, pushY, pushZ));
    }
    if (isSUV) {
      // Heavy wraparound side ram wings + roof rack rails
      for (const sx of [-1, 1]) {
        parts.push(
          makeTransformedBox(0.24, 0.12, 0.38, sx * (hw - 0.12), pushY - 0.05, pushZ + 0.15)
        );
        parts.push(makeTransformedBox(0.06, 0.06, 1.85, sx * (hw * 0.64), 1.71, 0.76));
      }
    }
    // Front grille + rear diffuser
    parts.push(
      makeTransformedBox(
        dims.width * 0.58,
        isSUV ? 0.28 : 0.18,
        0.1,
        0,
        isSUV ? 0.66 : 0.42,
        zF + 0.06
      )
    );
    parts.push(
      makeTransformedBox(dims.width * 0.84, 0.14, 0.22, 0, isSUV ? 0.32 : 0.24, zR - 0.06)
    );

    // Wheel-well inner dark backing drums
    for (const sx of [-1, 1]) {
      for (const wz of [wzF, wzR]) {
        const liner = new THREE.CylinderGeometry(wheelRadius + 0.04, wheelRadius + 0.04, 0.06, 12);
        liner.rotateZ(Math.PI / 2);
        liner.translate(sx * (wheelX - wheelWidth * 0.55), wheelRadius, wz);
        parts.push(liner);
      }
    }

    // Lightbar base mount
    parts.push(makeTransformedBox(isMuscle ? 1.06 : 1.24, 0.05, 0.22, 0, barY, barZ));
    if (isMuscle) {
      // Muscle blower scoop + rear ducktail
      parts.push(makeTransformedBox(0.42, 0.12, 0.56, 0, 0.84, -1.48));
      parts.push(makeTransformedBox(dims.width * 0.86, 0.1, 0.14, 0, 0.93, zR - 0.08, 0.42, 0, 0));
    }

    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  bodyGroup.add(
    new THREE.Mesh(hullGeo, darkBodyMat),
    new THREE.Mesh(cabinGeo, glassMat),
    new THREE.Mesh(whitePanelGeo, whiteMat),
    new THREE.Mesh(trimGeo, trimMat)
  );
  bodyGroup.children[0].castShadow = true;
  bodyGroup.children[0].receiveShadow = true;

  // POLICE Door & Hood Decals (Cached CanvasTexture + shared Material!)
  const label = isSUV ? 'ENFORCER' : isMuscle ? 'INTERCEPTOR' : 'POLICE';
  const doorTex = getPoliceDoorTexture('POLICE', label);
  if (doorTex) {
    const doorDecalMat = getSharedMaterial(
      `police:decal:${label}`,
      () =>
        new THREE.MeshStandardMaterial({
          map: doorTex,
          roughness: 0.35,
          metalness: 0.1,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        })
    );
    const decalGeo = getCachedGeo(`police:${kind}:doorDecal`, () => {
      const p = [];
      const dx = hw * 0.965;
      const dy = isSUV ? 0.72 : 0.54;
      const dz = (wzF + wzR) * 0.5;
      for (const sx of [-1, 1]) {
        const g = new THREE.PlaneGeometry(1.12, isSUV ? 0.36 : 0.28);
        g.rotateY(sx * (Math.PI / 2));
        g.translate(sx * dx, dy, dz);
        p.push(g);
      }
      const merged = mergeGeometries(p);
      for (let i = 0; i < p.length; i++) p[i].dispose();
      return merged;
    });
    bodyGroup.add(new THREE.Mesh(decalGeo, doorDecalMat));
  }

  const hoodTex = getPoliceHoodTexture();
  if (hoodTex) {
    const hoodMat = getSharedMaterial(
      'police:hoodMat',
      () =>
        new THREE.MeshStandardMaterial({
          map: hoodTex,
          transparent: true,
          roughness: 0.35,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        })
    );
    const hoodGeo = getCachedGeo(`police:${kind}:hoodDecal`, () => {
      const g = new THREE.PlaneGeometry(0.68, 0.32);
      g.rotateX(-Math.PI / 2 + 0.08);
      g.translate(0, (isSUV ? 1.02 : 0.75) + 0.02, isSUV ? -1.58 : -1.55);
      return g;
    });
    bodyGroup.add(new THREE.Mesh(hoodGeo, hoodMat));
  }

  // Per-car dynamic emissive lightbar + grille strobes (NO real THREE.Light!)
  const redMat = new THREE.MeshStandardMaterial({
    color: 0x3a000a,
    emissive: CITY_CONFIG.PALETTE.policeRed,
    emissiveIntensity: 3.5,
    roughness: 0.12,
  });
  const blueMat = new THREE.MeshStandardMaterial({
    color: 0x00123a,
    emissive: CITY_CONFIG.PALETTE.policeBlue,
    emissiveIntensity: 0.3,
    roughness: 0.12,
  });

  const redPodGeo = getCachedGeo(`police:${kind}:redBar`, () => {
    const p = [
      makeTransformedBox(0.48, 0.095, 0.2, -0.33, barY + 0.045, barZ),
      makeTransformedBox(0.14, 0.05, 0.05, -0.26, isSUV ? 0.68 : 0.44, zF + 0.01),
    ];
    const m = mergeGeometries(p);
    p[0].dispose();
    p[1].dispose();
    return m;
  });
  const bluePodGeo = getCachedGeo(`police:${kind}:blueBar`, () => {
    const p = [
      makeTransformedBox(0.48, 0.095, 0.2, 0.33, barY + 0.045, barZ),
      makeTransformedBox(0.14, 0.05, 0.05, 0.26, isSUV ? 0.68 : 0.44, zF + 0.01),
    ];
    const m = mergeGeometries(p);
    p[0].dispose();
    p[1].dispose();
    return m;
  });
  const centerBridgeGeo = getCachedGeo(`police:${kind}:barCenter`, () =>
    makeTransformedBox(0.16, 0.092, 0.2, 0, barY + 0.045, barZ)
  );

  const redBar = new THREE.Mesh(redPodGeo, redMat);
  const blueBar = new THREE.Mesh(bluePodGeo, blueMat);
  const centerBridge = new THREE.Mesh(centerBridgeGeo, trimMat);
  bodyGroup.add(redBar, blueBar, centerBridge);

  // Emissive-only headlights & taillights (enableRealLight: false!)
  const hlRig = addHeadlights(bodyGroup, root, {
    xOffset: dims.width * 0.33,
    yPos: isSUV ? 0.78 : 0.56,
    zFront: zF + 0.06,
    enableRealLight: false,
    color: 0xdff6ff,
    lensW: 0.34,
    lensStyle: isMuscle ? 'quad_round' : 'sleek',
  });
  const tailRig = addSignatureTaillights(bodyGroup, {
    width: dims.width * 0.84,
    yPos: isSUV ? 0.94 : 0.72,
    zRear: zR - 0.01,
    style: isMuscle ? 'muscle_loop' : 'bar',
  });

  // Wheels
  const fl = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'steel_police',
    radius: wheelRadius,
    width: wheelWidth,
    sideSign: -1,
    includeBrakes: false,
  });
  const fr = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'steel_police',
    radius: wheelRadius,
    width: wheelWidth,
    sideSign: 1,
    includeBrakes: false,
  });
  const rl = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'steel_police',
    radius: wheelRadius,
    width: wheelWidth,
    sideSign: -1,
    includeBrakes: false,
  });
  const rr = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'steel_police',
    radius: wheelRadius,
    width: wheelWidth,
    sideSign: 1,
    includeBrakes: false,
  });
  fl.position.set(-wheelX, wheelRadius, wzF);
  fr.position.set(wheelX, wheelRadius, wzF);
  rl.position.set(-wheelX, wheelRadius, wzR);
  rr.position.set(wheelX, wheelRadius, wzR);
  root.add(fl, fr, rl, rr);

  const exhaustPoints = [
    new THREE.Vector3(-0.52, 0.28, zR + 0.04),
    new THREE.Vector3(0.52, 0.28, zR + 0.04),
  ];
  const wheelPoints = {
    rl: new THREE.Vector3(-wheelX, 0.08, wzR),
    rr: new THREE.Vector3(wheelX, 0.08, wzR),
  };

  return {
    root,
    bodyGroup,
    wheelRadius,
    wheels: { fl, fr, rl, rr },
    lights: {
      headlights: hlRig.headlights, // empty [] (zero real lights)
      taillights: tailRig.meshes,
      siren: { red: redBar, blue: blueBar },
    },
    exhaustPoints,
    wheelPoints,
    dimensions: dims,
    setBodyMotion(pitch, roll, heave = 0) {
      bodyGroup.rotation.x = pitch || 0;
      bodyGroup.rotation.z = roll || 0;
      bodyGroup.position.y = heave || 0;
    },
    setBrakeLight(intensity) {
      const clamped = clamp(intensity, 0, 1);
      tailRig.mat.emissiveIntensity = 1.2 + clamped * 3.8;
    },
    setNitroGlow() {},
    setNightFactor(nightFactor) {
      applyHeadlightNightFactor(hlRig, nightFactor, 0.6);
    },
    setSirenPhase(t) {
      // Crisp double-pulse NCPD lightbar strobing
      const cycle = (((t * 2.3) % 1) + 1) % 1;
      const redHot = cycle < 0.14 || (cycle > 0.21 && cycle < 0.36);
      const blueHot = (cycle > 0.5 && cycle < 0.64) || (cycle > 0.71 && cycle < 0.86);
      redMat.emissiveIntensity = redHot ? 6.2 : 0.25;
      blueMat.emissiveIntensity = blueHot ? 6.2 : 0.25;
    },
    applyCustomization() {},
    dispose() {
      disposeRigRoot(root);
    },
  };
}

// ---------------------------------------------------------------------------
// 7 Distinct Civilian Traffic Variants (Shared Geo/Mat, Emissive Only)
// ---------------------------------------------------------------------------

const TRAFFIC_PALETTE = [
  0x22304a, 0x3a243b, 0x183c42, 0x473432, 0x263959, 0x4f5563, 0x8d2b2b, 0x1d5e57, 0xd1d7e2,
  0x62448c,
];
const TRAFFIC_ACCENTS = [0x00d4e6, 0x9b4dff, 0xff8c2a, 0x3ad68a, 0xff4c98];

function getTrafficSpec(variant) {
  switch (variant) {
    case 1: // Coupe
      return {
        name: 'coupe',
        width: 1.9,
        height: 1.2,
        length: 4.3,
        radius: 1.56,
        wheelRadius: 0.33,
        wzF: -1.3,
        wzR: 1.28,
        noseH: 0.48,
        hoodH: 0.68,
        shoulderH: 0.74,
        rearH: 0.78,
        cabin: {
          zWF: -0.94,
          zRF: -0.3,
          zRR: 0.54,
          zRB: 1.48,
          yB: 0.68,
          yR: 1.16,
          wB: 0.74,
          wR: 0.56,
        },
      };
    case 2: // Urban Van / MPV
      return {
        name: 'van',
        width: 1.96,
        height: 1.66,
        length: 4.6,
        radius: 1.68,
        wheelRadius: 0.35,
        wzF: -1.4,
        wzR: 1.38,
        noseH: 0.62,
        hoodH: 0.9,
        shoulderH: 0.94,
        rearH: 0.94,
        cabin: {
          zWF: -1.48,
          zRF: -0.82,
          zRR: 1.56,
          zRB: 2.12,
          yB: 0.88,
          yR: 1.62,
          wB: 0.82,
          wR: 0.72,
        },
      };
    case 3: // Compact Hatchback
      return {
        name: 'hatch',
        width: 1.84,
        height: 1.34,
        length: 3.92,
        radius: 1.48,
        wheelRadius: 0.32,
        wzF: -1.16,
        wzR: 1.16,
        noseH: 0.5,
        hoodH: 0.7,
        shoulderH: 0.74,
        rearH: 0.76,
        cabin: {
          zWF: -0.8,
          zRF: -0.22,
          zRR: 1.22,
          zRB: 1.78,
          yB: 0.72,
          yR: 1.3,
          wB: 0.76,
          wR: 0.64,
        },
      };
    case 4: // Pickup Truck
      return {
        name: 'pickup',
        width: 2.02,
        height: 1.62,
        length: 4.9,
        radius: 1.76,
        wheelRadius: 0.4,
        wzF: -1.48,
        wzR: 1.46,
        noseH: 0.74,
        hoodH: 0.96,
        shoulderH: 0.98,
        rearH: 0.98,
        cabin: {
          zWF: -1.04,
          zRF: -0.44,
          zRR: 0.46,
          zRB: 0.72,
          yB: 0.94,
          yR: 1.58,
          wB: 0.8,
          wR: 0.7,
        },
        hasBed: true,
      };
    case 5: // Metro Taxi
      return {
        name: 'taxi',
        width: 1.88,
        height: 1.34,
        length: 4.44,
        radius: 1.58,
        wheelRadius: 0.33,
        wzF: -1.34,
        wzR: 1.34,
        noseH: 0.52,
        hoodH: 0.72,
        shoulderH: 0.76,
        rearH: 0.78,
        cabin: {
          zWF: -0.96,
          zRF: -0.34,
          zRR: 0.74,
          zRB: 1.52,
          yB: 0.73,
          yR: 1.25,
          wB: 0.75,
          wR: 0.62,
        },
        isTaxi: true,
      };
    case 6: // Box Delivery Truck
      return {
        name: 'box_truck',
        width: 2.12,
        height: 2.35,
        length: 5.4,
        radius: 1.96,
        wheelRadius: 0.42,
        wzF: -1.68,
        wzR: 1.52,
        noseH: 0.88,
        hoodH: 1.18,
        shoulderH: 1.18,
        rearH: 0.96,
        cabin: {
          zWF: -2.42,
          zRF: -2.02,
          zRR: -1.06,
          zRB: -0.96,
          yB: 1.1,
          yR: 1.92,
          wB: 0.9,
          wR: 0.82,
        },
        isBoxTruck: true,
      };
    case 0: // Sedan
    default:
      return {
        name: 'sedan',
        width: 1.88,
        height: 1.3,
        length: 4.42,
        radius: 1.58,
        wheelRadius: 0.33,
        wzF: -1.34,
        wzR: 1.34,
        noseH: 0.52,
        hoodH: 0.72,
        shoulderH: 0.76,
        rearH: 0.79,
        cabin: {
          zWF: -0.96,
          zRF: -0.34,
          zRR: 0.74,
          zRB: 1.52,
          yB: 0.73,
          yR: 1.24,
          wB: 0.75,
          wR: 0.62,
        },
      };
  }
}

function buildTrafficCar(options = {}) {
  const rawVariant = options.variant ?? Math.floor(Math.random() * TRAFFIC_VARIANT_COUNT);
  const variant =
    ((Math.floor(rawVariant) % TRAFFIC_VARIANT_COUNT) + TRAFFIC_VARIANT_COUNT) %
    TRAFFIC_VARIANT_COUNT;
  const spec = getTrafficSpec(variant);
  const dims = { width: spec.width, height: spec.height, length: spec.length, radius: spec.radius };

  const bodyColor =
    options.bodyColor ??
    (spec.isTaxi
      ? 0xeab308
      : spec.isBoxTruck
        ? [0xd8e0ec, 0x2a3954, 0x3b485e][Math.floor(Math.random() * 3)]
        : TRAFFIC_PALETTE[Math.floor(Math.random() * TRAFFIC_PALETTE.length)]);
  const accentColor =
    options.accentColor ?? TRAFFIC_ACCENTS[Math.floor(Math.random() * TRAFFIC_ACCENTS.length)];

  const root = new THREE.Group();
  root.name = `car_traffic_${spec.name}`;
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'bodyGroup';
  root.add(bodyGroup);

  const envMap = getSharedEnvMap();
  const bodyMat = getSharedMaterial(
    `traffic:body:${bodyColor.toString(16)}`,
    () =>
      new THREE.MeshPhysicalMaterial({
        color: bodyColor,
        roughness: 0.32,
        metalness: 0.52,
        clearcoat: 0.65,
        clearcoatRoughness: 0.12,
        envMap,
        envMapIntensity: 0.85,
      })
  );
  const glassMat = getSharedMaterial(
    'ai:glass',
    () =>
      new THREE.MeshPhysicalMaterial({
        color: 0x050a14,
        roughness: 0.06,
        metalness: 0.18,
        clearcoat: 0.95,
        envMap,
        envMapIntensity: 1.2,
      })
  );
  const trimMat = getSharedMaterial(
    'ai:darkTrim',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x0a0e16,
        roughness: 0.65,
        metalness: 0.45,
        envMap,
        envMapIntensity: 0.4,
      })
  );
  const cargoMat = getSharedMaterial(
    'traffic:cargoWhite',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0xdce4f0,
        roughness: 0.46,
        metalness: 0.22,
        envMap,
        envMapIntensity: 0.6,
      })
  );
  const tireMat = getSharedMaterial(
    'tire:ai',
    () => new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.86, metalness: 0.08 })
  );
  const rimMat = getSharedMaterial(
    'rim:traffic',
    () =>
      new THREE.MeshStandardMaterial({
        color: 0x62708a,
        roughness: 0.28,
        metalness: 0.84,
        envMap,
        envMapIntensity: 1.0,
      })
  );

  const hw = dims.width * 0.5;
  const zF = -dims.length * 0.5;
  const zR = dims.length * 0.5;
  const wheelX = hw - 0.12;

  const hullGeo = getCachedGeo(`traffic:${spec.name}:hull`, () => {
    const hullSecs = buildSculptedSections({
      width: dims.width,
      zFront: zF,
      zRear: zR,
      wheelZFront: spec.wzF,
      wheelZRear: spec.wzR,
      wheelRadius: spec.wheelRadius,
      wheelX,
      noseHeight: spec.noseH,
      hoodHeight: spec.hoodH,
      shoulderHeight: spec.shoulderH,
      rearDeckHeight: spec.rearH,
      tailBottom: spec.wheelRadius * 0.72,
      noseTaper: spec.isBoxTruck ? 0.92 : spec.name === 'van' ? 0.86 : 0.8,
      tailTaper: spec.isBoxTruck ? 0.96 : 0.9,
      waistTuck: spec.isBoxTruck || spec.name === 'van' ? 0.98 : 0.94,
      pontoonDip: 0,
    });
    const parts = [createLoftedHull(hullSecs, { creaseAngle: 42 })];
    // Painted roof cap
    const c = spec.cabin;
    parts.push(
      makeTransformedBox(c.wR * 1.9, 0.055, c.zRR - c.zRF, 0, c.yR + 0.01, (c.zRF + c.zRR) * 0.5)
    );
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const glassGeo = getCachedGeo(`traffic:${spec.name}:glass`, () => {
    const c = spec.cabin;
    const cSec = (z, ws, yb, yt) => ({
      z,
      half: [
        [0, yb],
        [ws, yb],
        [ws * 0.92, (yb + yt) * 0.55],
        [ws * 0.8, yt - 0.015],
        [0, yt],
      ],
    });
    return createLoftedHull(
      [
        cSec(c.zWF, c.wB, c.yB - 0.02, c.yB + 0.02),
        cSec(c.zRF, c.wR, c.yB, c.yR - 0.01),
        cSec(c.zRR, c.wR, c.yB, c.yR - 0.01),
        cSec(c.zRB, c.wB * 0.95, c.yB, c.yB + 0.04),
      ],
      { creaseAngle: 34 }
    );
  });

  const trimGeo = getCachedGeo(`traffic:${spec.name}:trim`, () => {
    const parts = [];
    // Grille + bumpers + wheel-well liners
    parts.push(makeTransformedBox(dims.width * 0.56, 0.16, 0.1, 0, spec.noseH * 0.72, zF + 0.05));
    parts.push(
      makeTransformedBox(dims.width * 0.82, 0.12, 0.14, 0, spec.wheelRadius * 0.85, zR - 0.04)
    );
    for (const sx of [-1, 1]) {
      for (const wz of [spec.wzF, spec.wzR]) {
        const liner = new THREE.CylinderGeometry(
          spec.wheelRadius + 0.035,
          spec.wheelRadius + 0.035,
          0.06,
          10
        );
        liner.rotateZ(Math.PI / 2);
        liner.translate(sx * (wheelX - 0.15), spec.wheelRadius, wz);
        parts.push(liner);
      }
    }
    if (spec.hasBed) {
      // Pickup dark open cargo bed liner + side rails
      parts.push(makeTransformedBox(dims.width * 0.8, 0.06, 1.54, 0, spec.rearH + 0.01, 1.56));
      for (const sx of [-1, 1]) {
        parts.push(makeTransformedBox(0.08, 0.14, 1.52, sx * (hw * 0.88), spec.rearH + 0.07, 1.56));
      }
    }
    const merged = mergeGeometries(parts);
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
    return merged;
  });

  const hullMesh = new THREE.Mesh(hullGeo, bodyMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  bodyGroup.add(hullMesh, new THREE.Mesh(glassGeo, glassMat), new THREE.Mesh(trimGeo, trimMat));

  // Box Truck tall cargo container
  if (spec.isBoxTruck) {
    const cargoGeo = getCachedGeo('traffic:box_truck:cargo', () => {
      const p = [
        makeTransformedBox(dims.width * 0.98, 1.48, 3.32, 0, 1.66, 0.94),
        // Aero wind deflector above cab
        makeTransformedBox(dims.width * 0.78, 0.34, 0.56, 0, 2.06, -1.32, -0.35, 0, 0),
      ];
      const m = mergeGeometries(p);
      p[0].dispose();
      p[1].dispose();
      return m;
    });
    const cargoMesh = new THREE.Mesh(cargoGeo, cargoMat);
    cargoMesh.castShadow = true;
    cargoMesh.receiveShadow = true;
    bodyGroup.add(cargoMesh);
  }

  // Metro Taxi checker stripe & glowing roof sign
  if (spec.isTaxi) {
    const checkerTex = getTaxiCheckerTexture();
    if (checkerTex) {
      const checkerMat = getSharedMaterial(
        'traffic:taxiCheckerMat',
        () =>
          new THREE.MeshStandardMaterial({
            map: checkerTex,
            roughness: 0.4,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          })
      );
      const stripeGeo = getCachedGeo('traffic:taxi:checker', () => {
        const p = [];
        for (const sx of [-1, 1]) {
          const g = new THREE.PlaneGeometry(1.75, 0.14);
          g.rotateY(sx * (Math.PI / 2));
          g.translate(sx * (hw * 0.955), 0.56, 0.02);
          p.push(g);
        }
        const m = mergeGeometries(p);
        p[0].dispose();
        p[1].dispose();
        return m;
      });
      bodyGroup.add(new THREE.Mesh(stripeGeo, checkerMat));
    }

    const signTex = getTaxiSignTexture();
    const signMat = getSharedMaterial(
      'traffic:taxiSignMat',
      () =>
        new THREE.MeshStandardMaterial({
          map: signTex,
          color: 0xffd24a,
          emissive: 0xffb800,
          emissiveIntensity: 1.4,
          roughness: 0.2,
        })
    );
    const signGeo = getCachedGeo('traffic:taxi:sign', () =>
      makeTransformedBox(0.54, 0.16, 0.22, 0, 1.35, 0.16)
    );
    bodyGroup.add(new THREE.Mesh(signGeo, signMat));
  } else {
    // Subtle neon accent trim strip
    const accentMat = getSharedMaterial(
      `traffic:accent:${accentColor.toString(16)}`,
      () => new THREE.MeshBasicMaterial({ color: accentColor })
    );
    const accentGeo = getCachedGeo(`traffic:${spec.name}:accent`, () =>
      makeTransformedBox(dims.width * 0.96, 0.026, (spec.wzR - spec.wzF) * 0.72, 0, 0.36, 0)
    );
    bodyGroup.add(new THREE.Mesh(accentGeo, accentMat));
  }

  // Emissive-only headlights & taillights
  const hlRig = addHeadlights(bodyGroup, root, {
    xOffset: dims.width * 0.34,
    yPos: spec.noseH * 0.92,
    zFront: zF + 0.04,
    enableRealLight: false,
    color: 0xfff0d0,
    lensW: 0.32,
    lensStyle: spec.isBoxTruck || spec.name === 'hatch' ? 'boxy' : 'sleek',
  });
  const tailRig = addSignatureTaillights(bodyGroup, {
    width: dims.width * 0.82,
    yPos: spec.isBoxTruck ? 0.88 : spec.rearH * 0.82,
    zRear: zR - 0.01,
    style: spec.name === 'hatch' ? 'hatch_pixels' : 'bar',
  });

  // 4 Wheels resting cleanly on y = 0
  const fl = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'traffic5',
    radius: spec.wheelRadius,
    width: 0.26,
    sideSign: -1,
    includeBrakes: false,
  });
  const fr = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'traffic5',
    radius: spec.wheelRadius,
    width: 0.26,
    sideSign: 1,
    includeBrakes: false,
  });
  const rl = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'traffic5',
    radius: spec.wheelRadius,
    width: 0.26,
    sideSign: -1,
    includeBrakes: false,
  });
  const rr = buildWheel({
    tireMat,
    rimMat,
    rimStyle: 'traffic5',
    radius: spec.wheelRadius,
    width: 0.26,
    sideSign: 1,
    includeBrakes: false,
  });
  fl.position.set(-wheelX, spec.wheelRadius, spec.wzF);
  fr.position.set(wheelX, spec.wheelRadius, spec.wzF);
  rl.position.set(-wheelX, spec.wheelRadius, spec.wzR);
  rr.position.set(wheelX, spec.wheelRadius, spec.wzR);
  root.add(fl, fr, rl, rr);

  const exhaustPoints = [new THREE.Vector3(-0.42, 0.24, zR + 0.04)];
  const wheelPoints = {
    rl: new THREE.Vector3(-wheelX, 0.08, spec.wzR),
    rr: new THREE.Vector3(wheelX, 0.08, spec.wzR),
  };

  return {
    root,
    bodyGroup,
    wheelRadius: spec.wheelRadius,
    wheels: { fl, fr, rl, rr },
    lights: {
      headlights: hlRig.headlights,
      taillights: tailRig.meshes,
    },
    exhaustPoints,
    wheelPoints,
    dimensions: dims,
    setBodyMotion(pitch, roll, heave = 0) {
      bodyGroup.rotation.x = pitch || 0;
      bodyGroup.rotation.z = roll || 0;
      bodyGroup.position.y = heave || 0;
    },
    setBrakeLight(intensity) {
      const clamped = clamp(intensity, 0, 1);
      tailRig.mat.emissiveIntensity = 1.0 + clamped * 3.4;
    },
    setNitroGlow() {},
    setNightFactor(nightFactor) {
      applyHeadlightNightFactor(hlRig, nightFactor, 0.35);
    },
    setSirenPhase() {},
    applyCustomization() {},
    dispose() {
      disposeRigRoot(root);
    },
  };
}

/**
 * Factory creating a procedural 3D vehicle mesh + control handles.
 * Local forward = -Z, wheels resting on y = 0.
 *
 * @param {'specter'|'ronin'|'valkyrie'|'kitsune'|'brute'|'apex'|'traffic'|'police'|'police_suv'|'police_muscle'} carId
 * @param {{
 *   bodyColor?: number,
 *   accentColor?: number,
 *   rimColor?: number,
 *   finish?: 'gloss'|'metallic'|'matte'|'pearl'|'chrome',
 *   livery?: 'none'|'stripes'|'racing'|'split'|'carbon',
 *   underglow?: boolean,
 *   enableHeadlights?: boolean,
 *   variant?: number,
 * }} [options]
 */
export function createCarMesh(carId, options = {}) {
  if (carId === 'police' || carId === 'police_suv' || carId === 'police_muscle') {
    return buildPoliceCar(carId, options);
  }
  if (carId === 'traffic') {
    return buildTrafficCar(options);
  }
  return buildPlayerCar(carId, options);
}
