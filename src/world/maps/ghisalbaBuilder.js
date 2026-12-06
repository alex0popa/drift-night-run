/**
 * Real-world 3D Map Builder for Ghisalba (BG), Italy (2.6 km x 2.6 km).
 * Built from static OpenStreetMap data (ghisalbaData.js) with spatial chunking,
 * Lombard architectural palettes, Chiesa di San Lorenzo landmark, Fiume Serio,
 * InstancedMesh trees & streetlights, and O(1) spatial-hash OBB collisions & LOS.
 */

import * as THREE from 'three';
import { GHISALBA_DATA } from './ghisalbaData.js';

const ROAD_CLASS_NAMES = ['residential', 'unclassified', 'tertiary', 'secondary', 'primary'];

function createRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function configureTexture(tex, repeatX = 1, repeatY = 1, isColor = true) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Procedural Canvas Textures (Lombard / Italian countryside & town palettes)
// ---------------------------------------------------------------------------
function createRoadTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rng = createRng(49801);

  ctx.fillStyle = '#2c323d';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 1800; i++) {
    const v = 38 + Math.floor(rng() * 20);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }

  // Crisp white shoulder lines
  ctx.fillStyle = 'rgba(238, 242, 248, 0.88)';
  ctx.fillRect(0, size * 0.06, size, 6);
  ctx.fillRect(0, size * 0.94 - 6, size, 6);

  // Dashed white Italian centerline
  ctx.fillStyle = 'rgba(242, 245, 250, 0.86)';
  const dashes = 4;
  const step = size / dashes;
  for (let i = 0; i < dashes; i++) {
    ctx.fillRect(i * step + step * 0.18, size * 0.5 - 3, step * 0.56, 6);
  }

  return configureTexture(new THREE.CanvasTexture(canvas), 1, 1, true);
}

function createGroundTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rng = createRng(9759);

  ctx.fillStyle = '#2d3f26';
  ctx.fillRect(0, 0, size, size);

  // Subtle Lombardy agricultural patchwork
  const patches = ['#314528', '#2a3b22', '#3a4d2c', '#3f4a2a', '#273720'];
  for (let i = 0; i < 42; i++) {
    ctx.fillStyle = patches[i % patches.length];
    ctx.fillRect(rng() * size, rng() * size, 48 + rng() * 110, 48 + rng() * 110);
  }

  for (let i = 0; i < 2400; i++) {
    ctx.fillStyle = rng() > 0.5 ? 'rgba(95,125,70,0.14)' : 'rgba(20,30,15,0.16)';
    ctx.fillRect(rng() * size, rng() * size, 3, 3);
  }

  return configureTexture(new THREE.CanvasTexture(canvas), 24, 24, true);
}

function createFacadeTexture(palette) {
  const w = 256;
  const h = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = w;
  colorCanvas.height = h;
  const ctx = colorCanvas.getContext('2d');

  const emissiveCanvas = document.createElement('canvas');
  emissiveCanvas.width = w;
  emissiveCanvas.height = h;
  const ectx = emissiveCanvas.getContext('2d');

  const rng = createRng(palette.seed);

  ctx.fillStyle = palette.wall;
  ctx.fillRect(0, 0, w, h);

  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, w, h);

  // Subtle plaster grain
  for (let i = 0; i < 1200; i++) {
    ctx.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(rng() * w, rng() * h, 4, 4);
  }

  // Ground floor band / stone plinth
  ctx.fillStyle = palette.plinth;
  ctx.fillRect(0, h - 42, w, 42);

  // Roof cornice strip at very top (used for roof top face UVs too)
  ctx.fillStyle = palette.roof;
  ctx.fillRect(0, 0, w, 24);

  // Windows grid
  const cols = palette.cols;
  const rows = palette.rows;
  const cellW = w / cols;
  const cellH = (h - 68) / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const wx = c * cellW + cellW * 0.22;
      const wy = 32 + r * cellH + cellH * 0.18;
      const ww = cellW * 0.56;
      const wh = cellH * 0.62;

      // Shutters / frame
      if (palette.shutter) {
        ctx.fillStyle = palette.shutter;
        ctx.fillRect(wx - 4, wy - 2, ww + 8, wh + 4);
      }

      const lit = rng() < palette.litChance;
      ctx.fillStyle = lit ? palette.litDay : '#232c3b';
      ctx.fillRect(wx, wy, ww, wh);

      if (lit) {
        ectx.fillStyle = palette.litNight;
        ectx.fillRect(wx + 1, wy + 1, ww - 2, wh - 2);
      }
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(colorCanvas), 1, 1, true),
    emissiveMap: configureTexture(new THREE.CanvasTexture(emissiveCanvas), 1, 1, true),
  };
}

const POI_SIGN_STYLES = {
  church: { bg: '#2b1f14', border: '#ffd56b', fg: '#ffe79e', tag: 'CHIESA' },
  post: { bg: '#ffd400', border: '#003da5', fg: '#003da5', tag: 'POSTE' },
  mcdonalds: { bg: '#c8102e', border: '#ffc72c', fg: '#ffc72c', tag: 'M' },
  school: { bg: '#1e3a5f', border: '#f5b041', fg: '#ffffff', tag: 'SCUOLA' },
  oratorio: { bg: '#8a3a29', border: '#ffd56b', fg: '#fff4dc', tag: 'ORATORIO' },
  supermarket: { bg: '#0c4a8a', border: '#38bdf8', fg: '#ffffff', tag: 'MARKET' },
  pharmacy: { bg: '#0f6b3a', border: '#4ade80', fg: '#ffffff', tag: '+' },
  townhall: { bg: '#1e293b', border: '#e2c275', fg: '#fef3c7', tag: 'COMUNE' },
  food: { bg: '#3b1d2a', border: '#ff8a5b', fg: '#fff1e6', tag: 'BAR' },
  shop: { bg: '#16243b', border: '#38bdf8', fg: '#e6f6ff', tag: 'SHOP' },
};

function createPoiSignMesh(poi) {
  const st = POI_SIGN_STYLES[poi.cat] || POI_SIGN_STYLES.shop;
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = st.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = st.border;
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, w - 10, h - 10);

  // Category badge on the left
  ctx.fillStyle = st.border;
  ctx.fillRect(14, 16, 98, h - 32);
  ctx.fillStyle = st.bg;
  ctx.font = '900 32px "Space Grotesk", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(st.tag, 63, h * 0.52, 88);

  // Main POI label
  ctx.fillStyle = st.fg;
  ctx.font = '800 42px "Space Grotesk", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(poi.label || st.tag).toUpperCase(), 128, h * 0.52, w - 146);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;

  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: tex,
    emissiveIntensity: 0.35,
    roughness: 0.35,
    side: THREE.DoubleSide,
  });

  const signW = Math.max(7.5, Math.min(15, poi.halfW * 1.4));
  const signH = signW * 0.25;
  const geo = new THREE.PlaneGeometry(signW, signH);
  const group = new THREE.Group();
  group.position.set(poi.x, poi.h + signH * 0.5 + 1.4, poi.z);
  group.rotation.y = -poi.angle;

  const board = new THREE.Mesh(geo, mat);
  group.add(board);

  // Support posts
  const postGeo = new THREE.CylinderGeometry(0.12, 0.12, 1.8, 5);
  const postMat = new THREE.MeshStandardMaterial({
    color: 0x333b48,
    metalness: 0.6,
    roughness: 0.4,
  });
  const pL = new THREE.Mesh(postGeo, postMat);
  pL.position.set(-signW * 0.35, -signH * 0.5 - 0.7, 0);
  const pR = new THREE.Mesh(postGeo, postMat);
  pR.position.set(signW * 0.35, -signH * 0.5 - 0.7, 0);
  group.add(pL, pR);

  return { group, mat };
}

/**
 * Builds a recognizable Italian parish church (Chiesa di San Lorenzo):
 * pitched limestone nave, front pediment, wooden arched portal, glowing rose window,
 * tall campanile with clock face, belfry arches, terracotta spire, and golden cross.
 */
function buildChurchLandmark(obb) {
  const group = new THREE.Group();
  group.position.set(obb.cx, 0, obb.cz);
  group.rotation.y = -obb.angle;

  const naveW = Math.max(12, obb.halfW * 2);
  const naveD = Math.max(10, obb.halfD * 2);
  const naveH = Math.max(13, obb.height);

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xe6dbc4, roughness: 0.78 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xcabca0, roughness: 0.7 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x8f3a27, roughness: 0.82 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x4b2c1a, roughness: 0.85 });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xffd166,
    emissive: new THREE.Color(0xffb800),
    emissiveIntensity: 0.35,
    metalness: 0.7,
    roughness: 0.25,
  });
  const roseMat = new THREE.MeshStandardMaterial({
    color: 0xffdf8e,
    emissive: new THREE.Color(0xffb84d),
    emissiveIntensity: 0.45,
    roughness: 0.2,
  });

  // Main nave body
  const nave = new THREE.Mesh(new THREE.BoxGeometry(naveW, naveH, naveD), stoneMat);
  nave.position.y = naveH * 0.5;
  nave.castShadow = true;
  nave.receiveShadow = true;
  group.add(nave);

  // Pitched gable roof along X (or Z depending on longer axis)
  const roofShape = new THREE.Shape();
  const halfSpan = naveD * 0.54;
  const ridgeH = Math.min(6.5, halfSpan * 0.75);
  roofShape.moveTo(-halfSpan, 0);
  roofShape.lineTo(0, ridgeH);
  roofShape.lineTo(halfSpan, 0);
  roofShape.closePath();
  const roofGeo = new THREE.ExtrudeGeometry(roofShape, {
    depth: naveW * 1.04,
    bevelEnabled: false,
  });
  roofGeo.rotateY(Math.PI * 0.5);
  roofGeo.translate(-naveW * 0.52, naveH, 0);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  roof.castShadow = true;
  group.add(roof);

  // Front & back facade portals + glowing rose windows (visible from both sides)
  const portalGeo = new THREE.BoxGeometry(0.4, 5.2, 3.6);
  const roseGeo = new THREE.CylinderGeometry(1.7, 1.7, 0.35, 20);
  roseGeo.rotateZ(Math.PI * 0.5);
  for (const side of [-1, 1]) {
    const fx = side * (naveW * 0.5 + 0.15);
    const portal = new THREE.Mesh(portalGeo, woodMat);
    portal.position.set(fx, 2.6, 0);
    group.add(portal);

    const rose = new THREE.Mesh(roseGeo, roseMat);
    rose.position.set(fx, naveH * 0.68, 0);
    group.add(rose);
  }

  // Tall Campanile (bell tower)
  const towerW = 5.4;
  const towerH = 31;
  const tx = naveW * 0.42;
  const tz = naveD * 0.42;
  const tower = new THREE.Mesh(new THREE.BoxGeometry(towerW, towerH, towerW), stoneMat);
  tower.position.set(tx, towerH * 0.5, tz);
  tower.castShadow = true;
  group.add(tower);

  // Belfry cornice & clock faces
  const cornice = new THREE.Mesh(new THREE.BoxGeometry(towerW + 0.9, 1.1, towerW + 0.9), trimMat);
  cornice.position.set(tx, towerH - 4.5, tz);
  group.add(cornice);

  const belfry = new THREE.Mesh(new THREE.BoxGeometry(towerW * 0.72, 3.4, towerW * 0.72), woodMat);
  belfry.position.set(tx, towerH - 2.2, tz);
  group.add(belfry);

  // Pyramid terracotta spire
  const spire = new THREE.Mesh(new THREE.ConeGeometry(towerW * 0.74, 8.5, 4), roofMat);
  spire.rotation.y = Math.PI * 0.25;
  spire.position.set(tx, towerH + 4.25, tz);
  spire.castShadow = true;
  group.add(spire);

  // Golden Cross on top of spire + front gable
  const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.35, 3.2, 0.35), goldMat);
  crossV.position.set(tx, towerH + 9.6, tz);
  const crossH = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.35, 0.35), goldMat);
  crossH.position.set(tx, towerH + 10.3, tz);
  group.add(crossV, crossH);

  return { group, emissiveMats: [roseMat, goldMat] };
}

// ---------------------------------------------------------------------------
// Geometry Mergers (Rotated OBB Boxes & Road Ribbons)
// ---------------------------------------------------------------------------
function mergeRotatedBoxes(specs) {
  const count = specs.length;
  if (count === 0) return null;

  const vertsPerBox = 24;
  const indicesPerBox = 36;
  const positions = new Float32Array(count * vertsPerBox * 3);
  const normals = new Float32Array(count * vertsPerBox * 3);
  const uvs = new Float32Array(count * vertsPerBox * 2);
  const indices = new Uint32Array(count * indicesPerBox);

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const basePos = unitBox.attributes.position.array;
  const baseNorm = unitBox.attributes.normal.array;
  const baseUv = unitBox.attributes.uv.array;
  const baseIdx = unitBox.index.array;

  for (let b = 0; b < count; b++) {
    const { cx, y, cz, w, h, d, angle } = specs[b];
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const vOff = b * vertsPerBox;
    const iOff = b * indicesPerBox;

    for (let v = 0; v < vertsPerBox; v++) {
      const p3 = v * 3;
      const u2 = v * 2;
      const o3 = (vOff + v) * 3;
      const o2 = (vOff + v) * 2;

      const lx = basePos[p3] * w;
      const ly = basePos[p3 + 1] * h;
      const lz = basePos[p3 + 2] * d;

      // Rotate around Y by `angle` matching computeOBB: x' = lx*cos - lz*sin, z' = lx*sin + lz*cos
      positions[o3] = cx + lx * cos - lz * sin;
      positions[o3 + 1] = y + ly;
      positions[o3 + 2] = cz + lx * sin + lz * cos;

      const nx = baseNorm[p3];
      const ny = baseNorm[p3 + 1];
      const nz = baseNorm[p3 + 2];
      normals[o3] = nx * cos - nz * sin;
      normals[o3 + 1] = ny;
      normals[o3 + 2] = nx * sin + nz * cos;

      const rawU = baseUv[u2];
      const rawV = baseUv[u2 + 1];
      if (Math.abs(ny) > 0.5) {
        // Sample roof terracotta/concrete band at top of facade texture
        uvs[o2] = rawU * 0.2;
        uvs[o2 + 1] = 0.96;
      } else if (Math.abs(nx) > 0.5) {
        uvs[o2] = rawU * Math.max(1, d / 12);
        uvs[o2 + 1] = rawV * Math.max(0.6, h / 10);
      } else {
        uvs[o2] = rawU * Math.max(1, w / 12);
        uvs[o2 + 1] = rawV * Math.max(0.6, h / 10);
      }
    }

    for (let i = 0; i < indicesPerBox; i++) {
      indices[iOff + i] = baseIdx[i] + vOff;
    }
  }

  unitBox.dispose();
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  return geom;
}

function buildRoadRibbonGeometry(segments, nodes, yLevel = 0.03) {
  const count = segments.length;
  if (count === 0) return null;

  const positions = new Float32Array(count * 4 * 3);
  const normals = new Float32Array(count * 4 * 3);
  const uvs = new Float32Array(count * 4 * 2);
  const indices = new Uint32Array(count * 6);

  for (let i = 0; i < count; i++) {
    const s = segments[i];
    const a = nodes[s.a];
    const b = nodes[s.b];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const hw = s.width * 0.5;

    const vOff = i * 4;
    const pOff = vOff * 3;
    const uOff = vOff * 2;
    const iOff = i * 6;

    // Extend slightly at ends (0.6m) to overlap junction discs cleanly
    const ex = (dx / len) * 0.6;
    const ez = (dz / len) * 0.6;
    const ax = a.x - ex;
    const az = a.z - ez;
    const bx = b.x + ex;
    const bz = b.z + ez;

    const v0x = ax + nx * hw;
    const v0z = az + nz * hw;
    const v1x = ax - nx * hw;
    const v1z = az - nz * hw;
    const v2x = bx - nx * hw;
    const v2z = bz - nz * hw;
    const v3x = bx + nx * hw;
    const v3z = bz + nz * hw;

    positions[pOff] = v0x;
    positions[pOff + 1] = yLevel;
    positions[pOff + 2] = v0z;
    positions[pOff + 3] = v1x;
    positions[pOff + 4] = yLevel;
    positions[pOff + 5] = v1z;
    positions[pOff + 6] = v2x;
    positions[pOff + 7] = yLevel;
    positions[pOff + 8] = v2z;
    positions[pOff + 9] = v3x;
    positions[pOff + 10] = yLevel;
    positions[pOff + 11] = v3z;

    for (let k = 0; k < 4; k++) {
      normals[pOff + k * 3] = 0;
      normals[pOff + k * 3 + 1] = 1;
      normals[pOff + k * 3 + 2] = 0;
    }

    const uRep = Math.max(1, len / 18);
    uvs[uOff] = 0;
    uvs[uOff + 1] = 0;
    uvs[uOff + 2] = 0;
    uvs[uOff + 3] = 1;
    uvs[uOff + 4] = uRep;
    uvs[uOff + 5] = 1;
    uvs[uOff + 6] = uRep;
    uvs[uOff + 7] = 0;

    indices[iOff] = vOff;
    indices[iOff + 1] = vOff + 2;
    indices[iOff + 2] = vOff + 1;
    indices[iOff + 3] = vOff;
    indices[iOff + 4] = vOff + 3;
    indices[iOff + 5] = vOff + 2;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  return geom;
}

// ---------------------------------------------------------------------------
// Circle-vs-OBB & Segment-vs-OBB Math
// ---------------------------------------------------------------------------
export function resolveCircleOBB(x, z, radius, obb) {
  const dx = x - obb.cx;
  const dz = z - obb.cz;
  // Transform into OBB local frame (inverse rotation by -angle)
  const lx = dx * obb.cos + dz * obb.sin;
  const lz = -dx * obb.sin + dz * obb.cos;

  const clampedX = Math.max(-obb.halfW, Math.min(obb.halfW, lx));
  const clampedZ = Math.max(-obb.halfD, Math.min(obb.halfD, lz));

  const diffX = lx - clampedX;
  const diffZ = lz - clampedZ;
  const distSq = diffX * diffX + diffZ * diffZ;
  if (distSq >= radius * radius) return null;

  let localNx = 0;
  let localNz = 0;
  let pen = 0;

  if (distSq > 1e-8) {
    const dist = Math.sqrt(distSq);
    localNx = diffX / dist;
    localNz = diffZ / dist;
    pen = radius - dist;
  } else {
    // Center is inside OBB: push out along shallowest axis
    const penX = obb.halfW - Math.abs(lx);
    const penZ = obb.halfD - Math.abs(lz);
    if (penX < penZ) {
      localNx = lx >= 0 ? 1 : -1;
      pen = penX + radius;
    } else {
      localNz = lz >= 0 ? 1 : -1;
      pen = penZ + radius;
    }
  }

  // Rotate local normal back to world space
  const nx = localNx * obb.cos - localNz * obb.sin;
  const nz = localNx * obb.sin + localNz * obb.cos;
  return { nx, nz, pen, type: 'block' };
}

export function segmentIntersectsOBB(x1, z1, x2, z2, obb) {
  // Transform segment endpoints into OBB local space and run slab AABB test
  const dx1 = x1 - obb.cx;
  const dz1 = z1 - obb.cz;
  const ax = dx1 * obb.cos + dz1 * obb.sin;
  const az = -dx1 * obb.sin + dz1 * obb.cos;

  const dx2 = x2 - obb.cx;
  const dz2 = z2 - obb.cz;
  const bx = dx2 * obb.cos + dz2 * obb.sin;
  const bz = -dx2 * obb.sin + dz2 * obb.cos;

  const vx = bx - ax;
  const vz = bz - az;
  let tmin = 0;
  let tmax = 1;

  if (Math.abs(vx) < 1e-8) {
    if (ax < -obb.halfW || ax > obb.halfW) return false;
  } else {
    const inv = 1 / vx;
    let t1 = (-obb.halfW - ax) * inv;
    let t2 = (obb.halfW - ax) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  if (Math.abs(vz) < 1e-8) {
    if (az < -obb.halfD || az > obb.halfD) return false;
  } else {
    const inv = 1 / vz;
    let t1 = (-obb.halfD - az) * inv;
    let t2 = (obb.halfD - az) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Main Ghisalba 3D Builder
// ---------------------------------------------------------------------------
export function buildGhisalba(scene) {
  const halfSize = GHISALBA_DATA.meta.halfSize;
  const mapBounds = {
    minX: -halfSize,
    maxX: halfSize,
    minZ: -halfSize,
    maxZ: halfSize,
    halfSize,
  };

  const cityGroup = new THREE.Group();
  cityGroup.name = 'GhisalbaWorld';
  scene.add(cityGroup);

  // 1. Expand compact road graph
  const roadIntersections = GHISALBA_DATA.nodes.map(([x, z], i) => ({
    id: `g_${i}`,
    ix: i,
    iz: 0,
    x,
    z,
    neighbors: [],
    neighborWidths: [],
    maxWidth: 0,
  }));
  const roadNodes = new Map();
  for (let i = 0; i < roadIntersections.length; i++) {
    roadNodes.set(roadIntersections[i].id, roadIntersections[i]);
  }

  const roadSegments = [];
  const rawSegments = [];
  const sidewalkSegments = [];
  const streetNames = GHISALBA_DATA.streetNames || [];
  const labelPlacedByStreet = new Map();
  const roadLabels = [];

  for (let i = 0; i < GHISALBA_DATA.segments.length; i++) {
    const [aIdx, bIdx, width, clsCode, nameIdx = -1] = GHISALBA_DATA.segments[i];
    const a = roadIntersections[aIdx];
    const b = roadIntersections[bIdx];
    a.neighbors.push(b.id);
    a.neighborWidths.push(width);
    b.neighbors.push(a.id);
    b.neighborWidths.push(width);
    if (width > a.maxWidth) a.maxWidth = width;
    if (width > b.maxWidth) b.maxWidth = width;

    const roadClass = ROAD_CLASS_NAMES[clsCode] || 'residential';
    const streetName = nameIdx >= 0 ? streetNames[nameIdx] || '' : '';
    rawSegments.push({ a: aIdx, b: bIdx, width, roadClass, streetName });
    roadSegments.push({
      x1: a.x,
      z1: a.z,
      x2: b.x,
      z2: b.z,
      width,
      roadClass,
      name: streetName,
    });

    // Place well-spaced street labels (min 220m apart for the same street name)
    if (streetName) {
      const mx = (a.x + b.x) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      const prevList = labelPlacedByStreet.get(streetName);
      let tooClose = false;
      if (prevList) {
        for (let k = 0; k < prevList.length; k++) {
          if (Math.hypot(mx - prevList[k][0], mz - prevList[k][1]) < 220) {
            tooClose = true;
            break;
          }
        }
      }
      if (!tooClose) {
        if (!prevList) labelPlacedByStreet.set(streetName, [[mx, mz]]);
        else prevList.push([mx, mz]);
        roadLabels.push({ x: mx, z: mz, name: streetName, priority: clsCode });
      }
    }

    // Sidewalks in urban core (< 580m from Piazza Garibaldi)
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    if (Math.hypot(mx, mz) < 580) {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len >= 20) {
        const nx = -dz / len;
        const nz = dx / len;
        const off = width * 0.5 + 1.35;
        sidewalkSegments.push({
          x1: a.x + nx * off,
          z1: a.z + nz * off,
          x2: b.x + nx * off,
          z2: b.z + nz * off,
        });
        sidewalkSegments.push({
          x1: a.x - nx * off,
          z1: a.z - nz * off,
          x2: b.x - nx * off,
          z2: b.z - nz * off,
        });
      }
    }
  }

  // 2. Ground Plane (Lombard countryside)
  const groundTex = createGroundTexture();
  const groundMat = new THREE.MeshStandardMaterial({
    map: groundTex,
    roughness: 0.94,
    metalness: 0.02,
  });
  const groundGeo = new THREE.PlaneGeometry(halfSize * 2 + 240, halfSize * 2 + 240);
  groundGeo.rotateX(-Math.PI * 0.5);
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.position.y = -0.18;
  groundMesh.receiveShadow = true;
  cityGroup.add(groundMesh);

  // 3. Green Zones & Fiume Serio
  const parkMat = new THREE.MeshStandardMaterial({
    color: 0x355829,
    roughness: 0.92,
    metalness: 0.0,
  });
  const parkBoxes = [];
  for (const [cx, cz, hw, hd, angle] of GHISALBA_DATA.greenZones || []) {
    parkBoxes.push({ cx, y: -0.14, cz, w: hw * 2, h: 0.04, d: hd * 2, angle });
  }
  if (parkBoxes.length > 0) {
    const parkGeo = mergeRotatedBoxes(parkBoxes);
    if (parkGeo) {
      const parkMesh = new THREE.Mesh(parkGeo, parkMat);
      parkMesh.receiveShadow = true;
      cityGroup.add(parkMesh);
    }
  }

  const waterPolygons = [];
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x1b5c7a,
    roughness: 0.22,
    metalness: 0.25,
  });

  // Render Fiume Serio river ribbons
  const riverSegs = [];
  const riverNodes = [];
  for (const r of GHISALBA_DATA.water?.rivers || []) {
    const pts = r.pts || [];
    if (pts.length < 2) continue;
    const baseIdx = riverNodes.length;
    for (let i = 0; i < pts.length; i++) {
      riverNodes.push({ x: pts[i][0], z: pts[i][1] });
      if (i > 0) {
        riverSegs.push({ a: baseIdx + i - 1, b: baseIdx + i, width: r.width || 32 });
      }
    }
    // Also build approximate polygon for minimap
    const leftSide = [];
    const rightSide = [];
    const hw = (r.width || 32) * 0.5;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      leftSide.push([pts[i][0] + nx * hw, pts[i][1] + nz * hw]);
      rightSide.push([pts[i][0] - nx * hw, pts[i][1] - nz * hw]);
    }
    waterPolygons.push(leftSide.concat(rightSide.reverse()));
  }
  if (riverSegs.length > 0) {
    const riverGeo = buildRoadRibbonGeometry(riverSegs, riverNodes, -0.09);
    if (riverGeo) {
      const riverMesh = new THREE.Mesh(riverGeo, waterMat);
      riverMesh.receiveShadow = true;
      cityGroup.add(riverMesh);
    }
  }

  // 4. Roads (chunked ribbons + raised seam-free asphalt junction discs)
  const roadTex = createRoadTexture();
  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex,
    roughness: 0.78,
    metalness: 0.08,
  });

  const CHUNK_SIZE = 320;
  const roadChunks = new Map();
  for (let i = 0; i < rawSegments.length; i++) {
    const s = rawSegments[i];
    const a = roadIntersections[s.a];
    const b = roadIntersections[s.b];
    const key = `${Math.floor(((a.x + b.x) * 0.5) / CHUNK_SIZE)},${Math.floor(((a.z + b.z) * 0.5) / CHUNK_SIZE)}`;
    if (!roadChunks.has(key)) roadChunks.set(key, []);
    roadChunks.get(key).push(s);
  }
  for (const segList of roadChunks.values()) {
    const rGeo = buildRoadRibbonGeometry(segList, roadIntersections, 0.01);
    if (rGeo) {
      const rMesh = new THREE.Mesh(rGeo, roadMat);
      rMesh.receiveShadow = true;
      cityGroup.add(rMesh);
    }
  }

  // Smooth junction discs slightly above ribbons so lane markings terminate cleanly without Z-fighting
  const discGeo = new THREE.CylinderGeometry(1, 1, 0.022, 18);
  const discMat = new THREE.MeshStandardMaterial({
    color: 0x2c323d,
    roughness: 0.78,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const discMesh = new THREE.InstancedMesh(discGeo, discMat, roadIntersections.length);
  discMesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < roadIntersections.length; i++) {
    const n = roadIntersections[i];
    const r = n.maxWidth * 0.55;
    dummy.position.set(n.x, 0.018, n.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(r, 1, r);
    dummy.updateMatrix();
    discMesh.setMatrixAt(i, dummy.matrix);
  }
  discMesh.instanceMatrix.needsUpdate = true;
  cityGroup.add(discMesh);

  // 4b. Animated 3D Traffic Lights (Semafori) at major intersections
  const trafficLightNodes = [];
  for (let i = 0; i < roadIntersections.length && trafficLightNodes.length < 24; i++) {
    const n = roadIntersections[i];
    if (n.neighbors.length < 3 || n.maxWidth < 8.4) continue;
    // Keep at least 95m between traffic-light intersections
    let tooClose = false;
    for (let j = 0; j < trafficLightNodes.length; j++) {
      if (Math.hypot(n.x - trafficLightNodes[j].x, n.z - trafficLightNodes[j].z) < 95) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) trafficLightNodes.push(n);
  }

  const tlRedMat = new THREE.MeshStandardMaterial({
    color: 0xff2233,
    emissive: new THREE.Color(0xff1e32),
    emissiveIntensity: 1.8,
    roughness: 0.25,
  });
  const tlAmberMat = new THREE.MeshStandardMaterial({
    color: 0xffb800,
    emissive: new THREE.Color(0xffaa00),
    emissiveIntensity: 0.1,
    roughness: 0.25,
  });
  const tlGreenMat = new THREE.MeshStandardMaterial({
    color: 0x22ee66,
    emissive: new THREE.Color(0x18e058),
    emissiveIntensity: 0.1,
    roughness: 0.25,
  });

  if (trafficLightNodes.length > 0) {
    const tlPoleGeo = new THREE.CylinderGeometry(0.11, 0.14, 5.4, 6);
    const tlPoleMat = new THREE.MeshStandardMaterial({
      color: 0x3b4452,
      roughness: 0.55,
      metalness: 0.6,
    });
    const tlBoxGeo = new THREE.BoxGeometry(0.45, 1.35, 0.45);
    const tlBoxMat = new THREE.MeshStandardMaterial({ color: 0x161a22, roughness: 0.7 });
    const tlLensGeo = new THREE.SphereGeometry(0.16, 8, 8);

    const tlTotal = trafficLightNodes.length * 2;
    const tlPoles = new THREE.InstancedMesh(tlPoleGeo, tlPoleMat, tlTotal);
    const tlBoxes = new THREE.InstancedMesh(tlBoxGeo, tlBoxMat, tlTotal);
    const tlReds = new THREE.InstancedMesh(tlLensGeo, tlRedMat, tlTotal);
    const tlAmbers = new THREE.InstancedMesh(tlLensGeo, tlAmberMat, tlTotal);
    const tlGreens = new THREE.InstancedMesh(tlLensGeo, tlGreenMat, tlTotal);

    let idx = 0;
    for (let i = 0; i < trafficLightNodes.length; i++) {
      const n = trafficLightNodes[i];
      const off = n.maxWidth * 0.58 + 0.9;
      const corners = [
        [n.x + off, n.z + off],
        [n.x - off, n.z - off],
      ];
      for (let c = 0; c < 2; c++) {
        const [px, pz] = corners[c];
        dummy.position.set(px, 2.7, pz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        tlPoles.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(px, 4.95, pz);
        dummy.updateMatrix();
        tlBoxes.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(px, 5.32, pz);
        dummy.updateMatrix();
        tlReds.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(px, 4.95, pz);
        dummy.updateMatrix();
        tlAmbers.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(px, 4.58, pz);
        dummy.updateMatrix();
        tlGreens.setMatrixAt(idx, dummy.matrix);
        idx++;
      }
    }
    tlPoles.instanceMatrix.needsUpdate = true;
    tlBoxes.instanceMatrix.needsUpdate = true;
    tlReds.instanceMatrix.needsUpdate = true;
    tlAmbers.instanceMatrix.needsUpdate = true;
    tlGreens.instanceMatrix.needsUpdate = true;
    cityGroup.add(tlPoles, tlBoxes, tlReds, tlAmbers, tlGreens);
  }

  // 5. Buildings (chunked by 320m tile & Lombard architectural style) + OBB Spatial Hash
  const facadePalettes = [
    // 0: Residential Lombard villa/house
    {
      seed: 101,
      wall: '#dfd3be',
      plinth: '#999287',
      roof: '#8c3b2b',
      shutter: '#3c5942',
      litDay: '#46586e',
      litNight: '#ffcf78',
      cols: 4,
      rows: 3,
      litChance: 0.42,
    },
    // 1: Historic center (warm ochre / terracotta)
    {
      seed: 202,
      wall: '#d8a66e',
      plinth: '#8c7d6b',
      roof: '#7d3022',
      shutter: '#4a3525',
      litDay: '#424c5c',
      litNight: '#ffbe66',
      cols: 4,
      rows: 3,
      litChance: 0.52,
    },
    // 2: Industrial / commercial warehouse
    {
      seed: 303,
      wall: '#b8bec7',
      plinth: '#6e7580',
      roof: '#5d6570',
      shutter: null,
      litDay: '#394657',
      litNight: '#c8e4ff',
      cols: 6,
      rows: 2,
      litChance: 0.35,
    },
    // 3: Church / landmark (warm stone)
    {
      seed: 404,
      wall: '#e6dcc8',
      plinth: '#9c9282',
      roof: '#7a3324',
      shutter: '#5e4934',
      litDay: '#4a5568',
      litNight: '#ffd584',
      cols: 3,
      rows: 2,
      litChance: 0.65,
    },
    // 4: Poste Italiane (yellow + navy plinth)
    {
      seed: 505,
      wall: '#f2c94c',
      plinth: '#163c7a',
      roof: '#2d3748',
      shutter: null,
      litDay: '#334e75',
      litNight: '#fff2b2',
      cols: 5,
      rows: 2,
      litChance: 0.7,
    },
    // 5: McDonald's / Fast food (dark wood/charcoal + red roof trim)
    {
      seed: 606,
      wall: '#3a3430',
      plinth: '#c8102e',
      roof: '#b3122a',
      shutter: null,
      litDay: '#5a6a7d',
      litNight: '#ffdd77',
      cols: 5,
      rows: 2,
      litChance: 0.85,
    },
    // 6: Scuola / Municipio (warm institutional cream + terracotta)
    {
      seed: 707,
      wall: '#eddcc2',
      plinth: '#9e6b4f',
      roof: '#8c3b2b',
      shutter: '#4b6584',
      litDay: '#526c85',
      litNight: '#ffe8a3',
      cols: 6,
      rows: 3,
      litChance: 0.55,
    },
    // 7: Oratorio (terracotta ochre)
    {
      seed: 808,
      wall: '#dfa46c',
      plinth: '#854d32',
      roof: '#823222',
      shutter: '#3d5a45',
      litDay: '#4b5a6e',
      litNight: '#ffd27d',
      cols: 5,
      rows: 2,
      litChance: 0.65,
    },
    // 8: Supermercato (clean modern white/blue glazed retail)
    {
      seed: 909,
      wall: '#e4eaf2',
      plinth: '#165291',
      roof: '#4a5568',
      shutter: null,
      litDay: '#6895b8',
      litNight: '#e0f4ff',
      cols: 6,
      rows: 1,
      litChance: 0.9,
    },
    // 9: Negozi / Bar / Farmacia (warm shopfront)
    {
      seed: 1010,
      wall: '#e6d5be',
      plinth: '#264653',
      roof: '#8a3a29',
      shutter: '#2a9d8f',
      litDay: '#527082',
      litNight: '#ffe099',
      cols: 4,
      rows: 2,
      litChance: 0.78,
    },
  ];

  const facadeMaterials = facadePalettes.map((pal) => {
    const tex = createFacadeTexture(pal);
    return new THREE.MeshStandardMaterial({
      map: tex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: tex.emissiveMap,
      emissiveIntensity: 0.1,
      roughness: 0.72,
      metalness: 0.04,
    });
  });

  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x8a3a29,
    roughness: 0.85,
    metalness: 0.02,
  });

  const buildingChunks = new Map(); // `${style}_${cx}_${cz}` -> specs[]
  const roofChunks = new Map();
  const churchEmissiveMats = [];
  const signMaterials = [];
  const obbs = [];
  const placedChurches = [];
  const colliders = [];
  const blocks = [];

  // Spatial hash for O(1) OBB collisions & LOS
  const HASH_CELL = 40;
  const obbGrid = new Map();

  for (let i = 0; i < GHISALBA_DATA.buildings.length; i++) {
    const [cx, cz, halfW, halfD, angle, h, style] = GHISALBA_DATA.buildings[i];
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const obb = { cx, cz, halfW, halfD, angle, cos, sin, height: h, style };
    const obbIdx = obbs.length;
    obbs.push(obb);

    // Axis-aligned envelope for legacy `colliders` & `blocks` compatibility
    const extX = Math.abs(halfW * cos) + Math.abs(halfD * sin);
    const extZ = Math.abs(halfW * sin) + Math.abs(halfD * cos);
    const aabb = {
      minX: cx - extX,
      maxX: cx + extX,
      minZ: cz - extZ,
      maxZ: cz + extZ,
      type: 'block',
    };
    colliders.push(aabb);
    blocks.push({ ...aabb, cx, cz, halfW, halfD, angle, centerX: cx, centerZ: cz });

    // Insert OBB into spatial hash grid
    const minGx = Math.floor((cx - extX) / HASH_CELL);
    const maxGx = Math.floor((cx + extX) / HASH_CELL);
    const minGz = Math.floor((cz - extZ) / HASH_CELL);
    const maxGz = Math.floor((cz + extZ) / HASH_CELL);
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const key = `${gx},${gz}`;
        if (!obbGrid.has(key)) obbGrid.set(key, []);
        obbGrid.get(key).push(obbIdx);
      }
    }

    // Add to visual chunk (Churches get bespoke 3D architecture, deduplicated within 90m)
    const isDuplicateChurch =
      style === 3 && placedChurches.some((pc) => Math.hypot(cx - pc.cx, cz - pc.cz) < 90);
    const effectiveStyle = isDuplicateChurch ? 1 : style;

    if (effectiveStyle === 3) {
      placedChurches.push({ cx, cz });
      const church = buildChurchLandmark(obb);
      cityGroup.add(church.group);
      churchEmissiveMats.push(...church.emissiveMats);
    } else {
      const chX = Math.floor(cx / CHUNK_SIZE);
      const chZ = Math.floor(cz / CHUNK_SIZE);
      const key = `${effectiveStyle}_${chX}_${chZ}`;
      if (!buildingChunks.has(key)) buildingChunks.set(key, []);
      buildingChunks.get(key).push({ cx, y: h * 0.5, cz, w: halfW * 2, h, d: halfD * 2, angle });

      // Stepped terracotta roof on residential, historic, schools, oratorio, shops
      if (
        effectiveStyle === 0 ||
        effectiveStyle === 1 ||
        effectiveStyle === 6 ||
        effectiveStyle === 7 ||
        effectiveStyle === 9
      ) {
        const rKey = `${chX}_${chZ}`;
        if (!roofChunks.has(rKey)) roofChunks.set(rKey, []);
        roofChunks.get(rKey).push(
          {
            cx,
            y: h + 0.45,
            cz,
            w: halfW * 2.08,
            h: 0.9,
            d: halfD * 2.08,
            angle,
          },
          {
            cx,
            y: h + 1.35,
            cz,
            w: halfW * 1.42,
            h: 0.95,
            d: halfD * 1.42,
            angle,
          }
        );
      }
    }
  }

  for (const [key, specs] of buildingChunks.entries()) {
    const styleIdx = Number(key.split('_')[0]) || 0;
    const geom = mergeRotatedBoxes(specs);
    if (!geom) continue;
    const mesh = new THREE.Mesh(geom, facadeMaterials[styleIdx] || facadeMaterials[0]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    cityGroup.add(mesh);
  }

  for (const specs of roofChunks.values()) {
    const geom = mergeRotatedBoxes(specs);
    if (!geom) continue;
    const mesh = new THREE.Mesh(geom, roofMat);
    mesh.receiveShadow = true;
    cityGroup.add(mesh);
  }

  // 5b. 3D Rooftop Signs for real Ghisalba POIs (deduplicated within 75m per category)
  const poiBuildings = GHISALBA_DATA.poiBuildings || [];
  const placedSigns = [];
  for (let i = 0; i < poiBuildings.length && placedSigns.length < 40; i++) {
    const poi = poiBuildings[i];
    if (poi.cat === 'church') continue; // Church already has iconic 3D campanile & cross
    const dup = placedSigns.some(
      (ps) => ps.cat === poi.cat && Math.hypot(ps.x - poi.x, ps.z - poi.z) < 75
    );
    if (dup) continue;
    placedSigns.push(poi);
    const sign = createPoiSignMesh(poi);
    cityGroup.add(sign.group);
    signMaterials.push(sign.mat);
  }

  // 6. Instanced Trees (Parco del Serio & countryside)
  const rng = createRng(24050);
  const treePositions = [];
  const segGridCell = 60;
  const segSpatial = new Map();
  for (let i = 0; i < rawSegments.length; i++) {
    const s = rawSegments[i];
    const a = roadIntersections[s.a];
    const b = roadIntersections[s.b];
    const pad = s.width * 0.5 + 12;
    const minX = Math.floor((Math.min(a.x, b.x) - pad) / segGridCell);
    const maxX = Math.floor((Math.max(a.x, b.x) + pad) / segGridCell);
    const minZ = Math.floor((Math.min(a.z, b.z) - pad) / segGridCell);
    const maxZ = Math.floor((Math.max(a.z, b.z) + pad) / segGridCell);
    for (let gx = minX; gx <= maxX; gx++) {
      for (let gz = minZ; gz <= maxZ; gz++) {
        const k = `${gx},${gz}`;
        if (!segSpatial.has(k)) segSpatial.set(k, []);
        segSpatial.get(k).push(i);
      }
    }
  }

  function isClearOfRoadsAndBuildings(px, pz, margin = 4) {
    // Check OBB grid
    const gx = Math.floor(px / HASH_CELL);
    const gz = Math.floor(pz / HASH_CELL);
    const bList = obbGrid.get(`${gx},${gz}`);
    if (bList) {
      for (let i = 0; i < bList.length; i++) {
        if (resolveCircleOBB(px, pz, margin, obbs[bList[i]])) return false;
      }
    }
    // Check road segments
    const sx = Math.floor(px / segGridCell);
    const sz = Math.floor(pz / segGridCell);
    const sList = segSpatial.get(`${sx},${sz}`);
    if (sList) {
      for (let i = 0; i < sList.length; i++) {
        const s = rawSegments[sList[i]];
        const a = roadIntersections[s.a];
        const b = roadIntersections[s.b];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const lenSq = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / lenSq));
        const dist = Math.hypot(px - (a.x + t * dx), pz - (a.z + t * dz));
        if (dist < s.width * 0.5 + margin) return false;
      }
    }
    return true;
  }

  // Place trees along roadsides and parks
  for (let i = 0; i < rawSegments.length && treePositions.length < 480; i++) {
    const s = rawSegments[i];
    const a = roadIntersections[s.a];
    const b = roadIntersections[s.b];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 28) continue;
    const nx = -(b.z - a.z) / len;
    const nz = (b.x - a.x) / len;
    const side = i % 2 === 0 ? 1 : -1;
    const off = s.width * 0.5 + 4.5 + rng() * 6;
    const t = 0.25 + rng() * 0.5;
    const tx = a.x + (b.x - a.x) * t + nx * off * side;
    const tz = a.z + (b.z - a.z) * t + nz * off * side;
    if (isClearOfRoadsAndBuildings(tx, tz, 3.2)) {
      treePositions.push({ x: tx, z: tz, scale: 0.75 + rng() * 0.65 });
    }
  }

  // Extra trees in green zones (respecting OBB rotation angle)
  for (const [cx, cz, hw, hd, angle = 0] of GHISALBA_DATA.greenZones || []) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const count = Math.min(18, Math.floor((hw * hd) / 400));
    for (let k = 0; k < count && treePositions.length < 620; k++) {
      const lx = (rng() * 2 - 1) * hw * 0.85;
      const lz = (rng() * 2 - 1) * hd * 0.85;
      const tx = cx + lx * cos - lz * sin;
      const tz = cz + lx * sin + lz * cos;
      if (isClearOfRoadsAndBuildings(tx, tz, 3.0)) {
        treePositions.push({ x: tx, z: tz, scale: 0.85 + rng() * 0.7 });
      }
    }
  }

  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 3.2, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.95 });
  const crownGeo = new THREE.DodecahedronGeometry(2.6, 0);
  const crownMat = new THREE.MeshStandardMaterial({ color: 0x2f5e2e, roughness: 0.88 });

  if (treePositions.length > 0) {
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treePositions.length);
    for (let i = 0; i < treePositions.length; i++) {
      const tp = treePositions[i];
      dummy.position.set(tp.x, 1.6 * tp.scale, tp.z);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(tp.scale, tp.scale, tp.scale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(tp.x, 4.1 * tp.scale, tp.z);
      dummy.scale.set(tp.scale * 1.05, tp.scale * 1.15, tp.scale * 1.05);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
    }
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    cityGroup.add(trunks, crowns);
  }

  // 7. Instanced Streetlights along urban roads
  const lampPositions = [];
  for (let i = 0; i < rawSegments.length && lampPositions.length < 360; i++) {
    const s = rawSegments[i];
    const a = roadIntersections[s.a];
    const b = roadIntersections[s.b];
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    if (Math.hypot(mx, mz) > 780 && s.roadClass !== 'primary' && s.roadClass !== 'secondary') {
      continue;
    }
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 22) continue;
    const nx = -(b.z - a.z) / len;
    const nz = (b.x - a.x) / len;
    const off = s.width * 0.5 + 1.1;
    const side = i % 2 === 0 ? 1 : -1;
    lampPositions.push({ x: mx + nx * off * side, z: mz + nz * off * side });
  }

  const poleGeo = new THREE.CylinderGeometry(0.1, 0.14, 6.2, 5);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x3b424d,
    roughness: 0.6,
    metalness: 0.5,
  });
  const headGeo = new THREE.BoxGeometry(0.75, 0.22, 0.35);
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xffe4a8,
    emissive: new THREE.Color(0xffbd59),
    emissiveIntensity: 0.2,
    roughness: 0.3,
  });

  if (lampPositions.length > 0) {
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPositions.length);
    const heads = new THREE.InstancedMesh(headGeo, headMat, lampPositions.length);
    for (let i = 0; i < lampPositions.length; i++) {
      const lp = lampPositions[i];
      dummy.position.set(lp.x, 3.1, lp.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);

      dummy.position.set(lp.x, 6.2, lp.z);
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    }
    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    cityGroup.add(poles, heads);
  }

  // 8. O(1) Spatial-Hash Collision Query (Perimeter + OBBs)
  const visitedStamp = new Int32Array(obbs.length);
  let queryToken = 1;

  function getCollision(x, z, radius = 1.6) {
    let totalPushX = 0;
    let totalPushZ = 0;
    let maxPen = 0;
    let bestNx = 0;
    let bestNz = 0;
    let hitType = null;

    // World perimeter bounds
    if (x - radius < mapBounds.minX) {
      const pen = mapBounds.minX - (x - radius);
      totalPushX += pen;
      if (pen > maxPen) {
        maxPen = pen;
        bestNx = 1;
        bestNz = 0;
        hitType = 'wall';
      }
    } else if (x + radius > mapBounds.maxX) {
      const pen = x + radius - mapBounds.maxX;
      totalPushX -= pen;
      if (pen > maxPen) {
        maxPen = pen;
        bestNx = -1;
        bestNz = 0;
        hitType = 'wall';
      }
    }

    if (z - radius < mapBounds.minZ) {
      const pen = mapBounds.minZ - (z - radius);
      totalPushZ += pen;
      if (pen > maxPen) {
        maxPen = pen;
        bestNx = 0;
        bestNz = 1;
        hitType = 'wall';
      }
    } else if (z + radius > mapBounds.maxZ) {
      const pen = z + radius - mapBounds.maxZ;
      totalPushZ -= pen;
      if (pen > maxPen) {
        maxPen = pen;
        bestNx = 0;
        bestNz = -1;
        hitType = 'wall';
      }
    }

    // Spatial hash OBB lookup
    queryToken += 1;
    if (queryToken > 2000000000) {
      visitedStamp.fill(0);
      queryToken = 1;
    }
    const token = queryToken;
    const minGx = Math.floor((x - radius) / HASH_CELL);
    const maxGx = Math.floor((x + radius) / HASH_CELL);
    const minGz = Math.floor((z - radius) / HASH_CELL);
    const maxGz = Math.floor((z + radius) / HASH_CELL);

    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const list = obbGrid.get(`${gx},${gz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (visitedStamp[idx] === token) continue;
          visitedStamp[idx] = token;
          const res = resolveCircleOBB(x, z, radius, obbs[idx]);
          if (res) {
            totalPushX += res.nx * res.pen;
            totalPushZ += res.nz * res.pen;
            if (res.pen > maxPen) {
              maxPen = res.pen;
              bestNx = res.nx;
              bestNz = res.nz;
              hitType = res.type;
            }
          }
        }
      }
    }

    if (hitType === null) return null;
    const pushLen = Math.hypot(totalPushX, totalPushZ);
    return {
      hit: true,
      normalX: pushLen > 1e-6 ? totalPushX / pushLen : bestNx,
      normalZ: pushLen > 1e-6 ? totalPushZ / pushLen : bestNz,
      penetration: pushLen > 1e-6 ? pushLen : maxPen,
      pushX: totalPushX,
      pushZ: totalPushZ,
      type: hitType,
    };
  }

  // 9. Fast Spatial-Hash Line of Sight (for police pursuit)
  function hasLineOfSight(x1, z1, x2, z2) {
    queryToken += 1;
    if (queryToken > 2000000000) {
      visitedStamp.fill(0);
      queryToken = 1;
    }
    const token = queryToken;
    const minGx = Math.floor(Math.min(x1, x2) / HASH_CELL);
    const maxGx = Math.floor(Math.max(x1, x2) / HASH_CELL);
    const minGz = Math.floor(Math.min(z1, z2) / HASH_CELL);
    const maxGz = Math.floor(Math.max(z1, z2) / HASH_CELL);

    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const list = obbGrid.get(`${gx},${gz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (visitedStamp[idx] === token) continue;
          visitedStamp[idx] = token;
          if (segmentIntersectsOBB(x1, z1, x2, z2, obbs[idx])) {
            return false;
          }
        }
      }
    }
    return true;
  }

  // 10. Nearest Road Point Helper (projects onto closest real road segment)
  function getNearestRoadPoint(x, z) {
    let bestD2 = Infinity;
    let bestX = GHISALBA_DATA.spawnPoint.x;
    let bestZ = GHISALBA_DATA.spawnPoint.z;
    let bestHeading = GHISALBA_DATA.spawnPoint.heading;
    let bestNodeId = roadIntersections[0]?.id || 'g_0';
    let bestStreetName = '';

    for (let i = 0; i < rawSegments.length; i++) {
      const s = rawSegments[i];
      const a = roadIntersections[s.a];
      const b = roadIntersections[s.b];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lenSq = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lenSq));
      const px = a.x + t * dx;
      const pz = a.z + t * dz;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestX = px;
        bestZ = pz;
        bestHeading = Math.atan2(-dx, -dz);
        bestNodeId = t < 0.5 ? a.id : b.id;
        bestStreetName = s.streetName || '';
      }
    }
    return {
      x: bestX,
      z: bestZ,
      heading: bestHeading,
      nodeId: bestNodeId,
      streetName: bestStreetName,
    };
  }

  // 11. Day / Night Material Modulation
  function setNightFactor(nightFactor) {
    const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 1));
    const windowGlow = 0.03 + 1.15 * nf;
    for (let i = 0; i < facadeMaterials.length; i++) {
      facadeMaterials[i].emissiveIntensity = windowGlow;
    }
    const signGlow = 0.22 + 1.15 * nf;
    for (let i = 0; i < signMaterials.length; i++) {
      signMaterials[i].emissiveIntensity = signGlow;
    }
    for (let i = 0; i < churchEmissiveMats.length; i++) {
      churchEmissiveMats[i].emissiveIntensity = 0.2 + 1.3 * nf;
    }
    headMat.emissiveIntensity = 0.1 + 2.1 * nf;
    roadMat.roughness = 0.84 - 0.22 * nf;
    discMat.roughness = 0.84 - 0.22 * nf;
  }

  function update(_dt, elapsedTime = 0) {
    // 14-second realistic traffic light cycle (6s green -> 2s amber -> 6s red)
    const phase = (((elapsedTime || 0) % 14) + 14) % 14;
    const isGreen = phase < 6;
    const isAmber = phase >= 6 && phase < 8;
    const isRed = phase >= 8;
    tlGreenMat.emissiveIntensity = isGreen ? 2.2 : 0.08;
    tlAmberMat.emissiveIntensity = isAmber ? 2.2 : 0.08;
    tlRedMat.emissiveIntensity = isRed ? 2.2 : 0.08;
  }

  function dispose() {
    const disposedGeos = new Set();
    const disposedMats = new Set();
    const disposedTexs = new Set();
    const texKeys = ['map', 'roughnessMap', 'emissiveMap'];

    cityGroup.traverse((child) => {
      if (child.isMesh) {
        if (child.isInstancedMesh && typeof child.dispose === 'function') {
          child.dispose();
        }
        if (child.geometry && !disposedGeos.has(child.geometry)) {
          disposedGeos.add(child.geometry);
          child.geometry.dispose();
        }
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat || disposedMats.has(mat)) continue;
          disposedMats.add(mat);
          for (let k = 0; k < texKeys.length; k++) {
            const tex = mat[texKeys[k]];
            if (tex && !disposedTexs.has(tex) && typeof tex.dispose === 'function') {
              disposedTexs.add(tex);
              tex.dispose();
            }
          }
          if (typeof mat.dispose === 'function') mat.dispose();
        }
      }
    });
    // Also dispose any eagerly allocated facade materials/textures not mounted in cityGroup
    for (let i = 0; i < facadeMaterials.length; i++) {
      const mat = facadeMaterials[i];
      if (!mat || disposedMats.has(mat)) continue;
      disposedMats.add(mat);
      for (let k = 0; k < texKeys.length; k++) {
        const tex = mat[texKeys[k]];
        if (tex && !disposedTexs.has(tex) && typeof tex.dispose === 'function') {
          disposedTexs.add(tex);
          tex.dispose();
        }
      }
      if (typeof mat.dispose === 'function') mat.dispose();
    }
    scene.remove(cityGroup);
  }

  return {
    id: 'ghisalba',
    name: 'GHISALBA (BG)',
    isLargeMap: true,
    colliders,
    roadNodes,
    roadIntersections,
    roadSegments,
    roadLabels,
    landmarks: GHISALBA_DATA.landmarks || [],
    waterPolygons,
    sidewalkSegments,
    spawnPoint: { ...GHISALBA_DATA.spawnPoint },
    mapBounds,
    blocks,
    getCollision,
    hasLineOfSight,
    getNearestRoadPoint,
    setNightFactor,
    update,
    dispose,
  };
}
