/**
 * Procedural Neon Dusk 3D City Builder.
 * Builds a 6x6 block cyberpunk metropolis with wet asphalt roads, crosswalks,
 * 4 procedural skyscraper facade palettes, neon holographic signage, streetlights,
 * neon plazas, overhead road arches, perimeter energy walls, road graph, and fast collisions.
 */

import * as THREE from 'three';
import { CITY_CONFIG } from '../engine/state.js';

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32) so the skyline is iconic and reproducible
// ---------------------------------------------------------------------------
function createRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Lightweight BufferGeometry merger (zero external imports)
// ---------------------------------------------------------------------------
function mergeBoxSpecs(boxes) {
  // Each box: { x, y, z, w, h, d, uvScaleU?, uvScaleV? }
  // Builds a single indexed BufferGeometry with world-scaled UVs on side faces.
  const count = boxes.length;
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
    const { x, y, z, w, h, d, uvScaleU = 14, uvScaleV = 16 } = boxes[b];
    const vOffset = b * vertsPerBox;
    const iOffset = b * indicesPerBox;

    for (let v = 0; v < vertsPerBox; v++) {
      const p3 = v * 3;
      const u2 = v * 2;
      const outP3 = (vOffset + v) * 3;
      const outU2 = (vOffset + v) * 2;

      const nx = baseNorm[p3];
      const ny = baseNorm[p3 + 1];
      const nz = baseNorm[p3 + 2];

      positions[outP3] = basePos[p3] * w + x;
      positions[outP3 + 1] = basePos[p3 + 1] * h + y;
      positions[outP3 + 2] = basePos[p3 + 2] * d + z;

      normals[outP3] = nx;
      normals[outP3 + 1] = ny;
      normals[outP3 + 2] = nz;

      // World-space UV tiling so skyscraper windows never stretch
      const rawU = baseUv[u2];
      const rawV = baseUv[u2 + 1];
      if (Math.abs(ny) > 0.5) {
        // Top/bottom faces: sample dark unlit roof strip at very bottom of texture
        uvs[outU2] = rawU * 0.04;
        uvs[outU2 + 1] = 0.01;
      } else if (Math.abs(nx) > 0.5) {
        // Left/right faces (span d horizontally, h vertically)
        uvs[outU2] = rawU * Math.max(0.5, d / uvScaleU);
        uvs[outU2 + 1] = rawV * Math.max(0.5, h / uvScaleV);
      } else {
        // Front/back faces (span w horizontally, h vertically)
        uvs[outU2] = rawU * Math.max(0.5, w / uvScaleU);
        uvs[outU2 + 1] = rawV * Math.max(0.5, h / uvScaleV);
      }
    }

    for (let i = 0; i < indicesPerBox; i++) {
      indices[iOffset + i] = baseIdx[i] + vOffset;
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

// ---------------------------------------------------------------------------
// Procedural Canvas Textures
// ---------------------------------------------------------------------------
function configureTexture(tex, repeatX = 1, repeatY = 1, isColor = true) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

function createRoadSegmentTextures() {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d');

  const rng = createRng(1042);

  // Base slate-charcoal wet asphalt (readable in both daylight and night)
  ctx.fillStyle = '#252e42';
  ctx.fillRect(0, 0, size, size);

  rctx.fillStyle = '#929292';
  rctx.fillRect(0, 0, size, size);

  // Subtle asphalt grain + wet glossy patches
  for (let i = 0; i < 3800; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 34 + Math.floor(rng() * 24);
    ctx.fillStyle = `rgb(${v},${v + 7},${v + 18})`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Wet puddle reflections (darker roughness -> shinier)
  for (let i = 0; i < 26; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const rx = 22 + rng() * 56;
    const ry = 18 + rng() * 44;
    const grad = rctx.createRadialGradient(px, py, 2, px, py, rx);
    grad.addColorStop(0, 'rgba(34,34,34,0.82)');
    grad.addColorStop(1, 'rgba(146,146,146,0)');
    rctx.fillStyle = grad;
    rctx.beginPath();
    rctx.ellipse(px, py, rx, ry, rng() * Math.PI, 0, Math.PI * 2);
    rctx.fill();
  }

  // Subtle darker tire tracks along both lanes (horizontal road along U)
  ctx.fillStyle = 'rgba(12, 16, 28, 0.28)';
  ctx.fillRect(0, size * 0.24, size, size * 0.14);
  ctx.fillRect(0, size * 0.62, size, size * 0.14);

  // Shoulder lines (crisp high-contrast cyan-tinted white)
  ctx.fillStyle = 'rgba(218, 242, 255, 0.88)';
  ctx.fillRect(0, size * 0.075, size, 8);
  ctx.fillRect(0, size * 0.925 - 8, size, 8);

  // Double dashed center divider (vivid amber / neon gold)
  ctx.fillStyle = 'rgba(255, 210, 74, 0.94)';
  const dashCount = 6;
  const step = size / dashCount;
  for (let i = 0; i < dashCount; i++) {
    const dx = i * step + step * 0.16;
    const dw = step * 0.62;
    ctx.fillRect(dx, size * 0.5 - 8, dw, 5);
    ctx.fillRect(dx, size * 0.5 + 3, dw, 5);
  }

  const map = configureTexture(new THREE.CanvasTexture(colorCanvas), 1, 1, true);
  const roughnessMap = configureTexture(new THREE.CanvasTexture(roughCanvas), 1, 1, false);
  return { map, roughnessMap };
}

function createIntersectionTextures() {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d');

  const rng = createRng(2099);

  ctx.fillStyle = '#273045';
  ctx.fillRect(0, 0, size, size);

  rctx.fillStyle = '#848484';
  rctx.fillRect(0, 0, size, size);

  // Grain & wet sheen
  for (let i = 0; i < 3000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 36 + Math.floor(rng() * 22);
    ctx.fillStyle = `rgb(${v},${v + 7},${v + 18})`;
    ctx.fillRect(x, y, 2, 2);
  }

  for (let i = 0; i < 16; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const rad = 28 + rng() * 64;
    const grad = rctx.createRadialGradient(px, py, 2, px, py, rad);
    grad.addColorStop(0, 'rgba(30,30,30,0.82)');
    grad.addColorStop(1, 'rgba(132,132,132,0)');
    rctx.fillStyle = grad;
    rctx.beginPath();
    rctx.arc(px, py, rad, 0, Math.PI * 2);
    rctx.fill();
  }

  // Zebra crosswalk stripes on all 4 edges (high-contrast day & night)
  ctx.fillStyle = 'rgba(240, 248, 255, 0.92)';
  const stripeCount = 7;
  const margin = 64;
  const span = size - margin * 2;
  const stripeW = 24;
  const stripeLen = 46;
  for (let i = 0; i < stripeCount; i++) {
    const pos = margin + (i + 0.5) * (span / stripeCount) - stripeW * 0.5;
    // Top & bottom
    ctx.fillRect(pos, 14, stripeW, stripeLen);
    ctx.fillRect(pos, size - 14 - stripeLen, stripeW, stripeLen);
    // Left & right
    ctx.fillRect(14, pos, stripeLen, stripeW);
    ctx.fillRect(size - 14 - stripeLen, pos, stripeLen, stripeW);
  }

  // Subtle cyan corner guide chevrons
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
  ctx.lineWidth = 4;
  ctx.strokeRect(72, 72, size - 144, size - 144);

  const map = configureTexture(new THREE.CanvasTexture(colorCanvas), 1, 1, true);
  const roughnessMap = configureTexture(new THREE.CanvasTexture(roughCanvas), 1, 1, false);
  return { map, roughnessMap };
}

function createSidewalkTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#44526e';
  ctx.fillRect(0, 0, size, size);

  // Concrete paving grid
  ctx.strokeStyle = 'rgba(20, 28, 46, 0.45)';
  ctx.lineWidth = 2;
  const step = 32;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Crisp curb outer highlight border (clear road-to-sidewalk separation)
  ctx.strokeStyle = 'rgba(205, 224, 245, 0.78)';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, size - 3, size - 3);

  return configureTexture(new THREE.CanvasTexture(canvas), 1, 1, true);
}

/**
 * Generates paired diffuse + emissive skyscraper window facade textures.
 */
function createFacadeTextureSet(variantIndex) {
  const size = 512;
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = size;
  diffCanvas.height = size;
  const dctx = diffCanvas.getContext('2d');

  const emisCanvas = document.createElement('canvas');
  emisCanvas.width = size;
  emisCanvas.height = size;
  const ectx = emisCanvas.getContext('2d');

  const rng = createRng(5000 + variantIndex * 911);

  const palettes = [
    {
      wall: '#0e1629',
      mullion: '#070b15',
      litColors: ['#00f0ff', '#7ceeff', '#d8f8ff', '#ffb800'],
      litProb: 0.42,
      cols: 12,
      rows: 20,
      ribbon: false,
    },
    {
      wall: '#161229',
      mullion: '#090714',
      litColors: ['#ff2a85', '#ff77b7', '#00f0ff', '#ffe2f0'],
      litProb: 0.4,
      cols: 10,
      rows: 18,
      ribbon: false,
    },
    {
      wall: '#121826',
      mullion: '#080c14',
      litColors: ['#ffb800', '#ffd966', '#fff2cc', '#00e5ff'],
      litProb: 0.44,
      cols: 14,
      rows: 22,
      ribbon: false,
    },
    {
      wall: '#0c1524',
      mullion: '#060a14',
      litColors: ['#4ce8ff', '#9b4dff', '#dff6ff', '#ff2a85'],
      litProb: 0.48,
      cols: 8,
      rows: 24,
      ribbon: true,
    },
  ];

  const pal = palettes[variantIndex % palettes.length];

  dctx.fillStyle = pal.wall;
  dctx.fillRect(0, 0, size, size);

  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, size, size);

  const cellW = size / pal.cols;
  const cellH = size / pal.rows;

  // Architectural floor slabs & vertical mullions
  dctx.fillStyle = pal.mullion;
  for (let r = 0; r < pal.rows; r++) {
    dctx.fillRect(0, r * cellH, size, Math.max(2, cellH * 0.22));
  }
  for (let c = 0; c < pal.cols; c++) {
    dctx.fillRect(c * cellW, 0, Math.max(2, cellW * 0.16), size);
  }

  // Reserve very bottom band (y near size) as dark unlit roof/base sample
  for (let r = 0; r < pal.rows - 1; r++) {
    // Occasional full-floor neon accent band
    const isAccentFloor = rng() < 0.07;
    const floorColor = pal.litColors[Math.floor(rng() * pal.litColors.length)];

    for (let c = 0; c < pal.cols; c++) {
      const padX = pal.ribbon ? cellW * 0.06 : cellW * 0.18;
      const padY = cellH * 0.26;
      const wx = c * cellW + padX;
      const wy = r * cellH + padY;
      const ww = cellW - padX * 2;
      const wh = cellH - padY * 1.4;

      const lit = isAccentFloor || rng() < pal.litProb;
      if (lit) {
        const col = isAccentFloor
          ? floorColor
          : pal.litColors[Math.floor(rng() * pal.litColors.length)];
        const intensity = 0.55 + rng() * 0.45;

        dctx.globalAlpha = intensity;
        dctx.fillStyle = col;
        dctx.fillRect(wx, wy, ww, wh);
        dctx.globalAlpha = 1;

        ectx.globalAlpha = intensity * 0.92;
        ectx.fillStyle = col;
        ectx.fillRect(wx, wy, ww, wh);
        ectx.globalAlpha = 1;
      } else {
        // Dark reflective unlit window glass
        dctx.fillStyle = '#18243d';
        dctx.fillRect(wx, wy, ww, wh);
      }
    }
  }

  // Bottom strip guaranteed dark for roof/top UV mapping
  dctx.fillStyle = '#0d1322';
  dctx.fillRect(0, size - 16, size, 16);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, size - 16, size, 16);

  const map = configureTexture(new THREE.CanvasTexture(diffCanvas), 1, 1, true);
  const emissiveMap = configureTexture(new THREE.CanvasTexture(emisCanvas), 1, 1, true);
  return { map, emissiveMap };
}

function createNeonSignTexture(title, subtitle, primaryHex, secondaryHex) {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#060a16';
  ctx.fillRect(0, 0, w, h);

  // Subtle scanlines
  ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
  for (let y = 0; y < h; y += 4) {
    ctx.fillRect(0, y, w, 1);
  }

  // Neon frame
  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = 5;
  ctx.shadowColor = primaryHex;
  ctx.shadowBlur = 14;
  ctx.strokeRect(8, 8, w - 16, h - 16);

  // Accent corner bars
  ctx.fillStyle = secondaryHex;
  ctx.fillRect(14, 14, 34, 5);
  ctx.fillRect(w - 48, h - 19, 34, 5);

  // Primary bold title
  ctx.fillStyle = primaryHex;
  ctx.font = 'bold 34px "Space Grotesk", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, w * 0.5, h * 0.44);

  // Secondary subtitle
  ctx.shadowColor = secondaryHex;
  ctx.shadowBlur = 8;
  ctx.fillStyle = secondaryHex;
  ctx.font = '600 16px "JetBrains Mono", monospace';
  ctx.fillText(subtitle, w * 0.5, h * 0.74);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createGlowPoolTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.48)');
  grad.addColorStop(0.45, 'rgba(130, 215, 255, 0.16)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createEnergyBarrierTexture() {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, w, h);

  // Translucent vertical gradient
  const grad = ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, 'rgba(0, 240, 255, 0.55)');
  grad.addColorStop(0.45, 'rgba(0, 240, 255, 0.18)');
  grad.addColorStop(1, 'rgba(255, 42, 133, 0.05)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Diagonal warning chevrons
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.85)';
  ctx.lineWidth = 6;
  for (let x = -h; x < w + h; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x + 40, h * 0.45);
    ctx.stroke();
  }

  // Top glowing rail
  ctx.fillStyle = '#ff2a85';
  ctx.fillRect(0, 4, w, 6);
  ctx.fillStyle = '#00f0ff';
  ctx.fillRect(0, h - 10, w, 8);

  return configureTexture(new THREE.CanvasTexture(canvas), 28, 1, true);
}

// ---------------------------------------------------------------------------
// Main City Builder
// ---------------------------------------------------------------------------
export function buildCity(scene) {
  const {
    GRID_COUNT,
    BLOCK_SIZE,
    ROAD_WIDTH,
    CELL_SIZE,
    WORLD_HALF_SIZE,
    SIDEWALK_HEIGHT,
    SPAWN_POINT,
    PALETTE,
  } = CITY_CONFIG;

  const rng = createRng(207709);
  const cityGroup = new THREE.Group();
  cityGroup.name = 'NeonDuskCity';
  scene.add(cityGroup);

  const halfBlock = BLOCK_SIZE * 0.5;
  const roadCount = GRID_COUNT + 1; // 7 road centerlines
  const roadCoords = [];
  for (let i = 0; i < roadCount; i++) {
    roadCoords.push((i - 3) * CELL_SIZE);
  }

  // -------------------------------------------------------------------------
  // 1. Road Graph (7x7 intersections)
  // -------------------------------------------------------------------------
  const roadNodes = new Map();
  const roadIntersections = [];

  for (let ix = 0; ix < roadCount; ix++) {
    for (let iz = 0; iz < roadCount; iz++) {
      const id = `node_${ix}_${iz}`;
      const neighbors = [];
      if (ix > 0) neighbors.push(`node_${ix - 1}_${iz}`);
      if (ix < roadCount - 1) neighbors.push(`node_${ix + 1}_${iz}`);
      if (iz > 0) neighbors.push(`node_${ix}_${iz - 1}`);
      if (iz < roadCount - 1) neighbors.push(`node_${ix}_${iz + 1}`);

      const node = {
        id,
        ix,
        iz,
        x: roadCoords[ix],
        z: roadCoords[iz],
        neighbors,
      };
      roadNodes.set(id, node);
      roadIntersections.push(node);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Road Surface (4 draw calls total!)
  // -------------------------------------------------------------------------
  const groundSize = WORLD_HALF_SIZE * 2 + 12;
  const baseGroundMat = new THREE.MeshStandardMaterial({
    color: PALETTE.asphalt,
    roughness: 0.82,
    metalness: 0.05,
  });
  const baseGround = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), baseGroundMat);
  baseGround.rotation.x = -Math.PI * 0.5;
  baseGround.position.y = -0.01;
  baseGround.receiveShadow = true;
  cityGroup.add(baseGround);

  const roadSegTex = createRoadSegmentTextures();
  const roadSegMat = new THREE.MeshStandardMaterial({
    map: roadSegTex.map,
    roughnessMap: roadSegTex.roughnessMap,
    roughness: 0.62,
    metalness: 0.06,
  });

  const interTex = createIntersectionTextures();
  const interMat = new THREE.MeshStandardMaterial({
    map: interTex.map,
    roughnessMap: interTex.roughnessMap,
    roughness: 0.58,
    metalness: 0.06,
  });

  const dummy = new THREE.Object3D();

  // Intersections (49 instances)
  const interGeo = new THREE.PlaneGeometry(ROAD_WIDTH, ROAD_WIDTH);
  interGeo.rotateX(-Math.PI * 0.5);
  const interMesh = new THREE.InstancedMesh(interGeo, interMat, roadIntersections.length);
  interMesh.receiveShadow = true;
  for (let i = 0; i < roadIntersections.length; i++) {
    const n = roadIntersections[i];
    dummy.position.set(n.x, 0.004, n.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    interMesh.setMatrixAt(i, dummy.matrix);
  }
  interMesh.instanceMatrix.needsUpdate = true;
  cityGroup.add(interMesh);

  // Horizontal road segments (along X, 6 * 7 = 42)
  const hSegGeo = new THREE.PlaneGeometry(BLOCK_SIZE, ROAD_WIDTH);
  hSegGeo.rotateX(-Math.PI * 0.5);
  const hSegMesh = new THREE.InstancedMesh(hSegGeo, roadSegMat, GRID_COUNT * roadCount);
  hSegMesh.receiveShadow = true;
  let idx = 0;
  for (let iz = 0; iz < roadCount; iz++) {
    const z = roadCoords[iz];
    for (let bx = 0; bx < GRID_COUNT; bx++) {
      const x = (bx - 2.5) * CELL_SIZE;
      dummy.position.set(x, 0.004, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      hSegMesh.setMatrixAt(idx++, dummy.matrix);
    }
  }
  hSegMesh.instanceMatrix.needsUpdate = true;
  cityGroup.add(hSegMesh);

  // Vertical road segments (along Z, 7 * 6 = 42)
  const vSegGeo = new THREE.PlaneGeometry(BLOCK_SIZE, ROAD_WIDTH);
  vSegGeo.rotateX(-Math.PI * 0.5);
  vSegGeo.rotateY(Math.PI * 0.5);
  const vSegMesh = new THREE.InstancedMesh(vSegGeo, roadSegMat, roadCount * GRID_COUNT);
  vSegMesh.receiveShadow = true;
  idx = 0;
  for (let ix = 0; ix < roadCount; ix++) {
    const x = roadCoords[ix];
    for (let bz = 0; bz < GRID_COUNT; bz++) {
      const z = (bz - 2.5) * CELL_SIZE;
      dummy.position.set(x, 0.004, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      vSegMesh.setMatrixAt(idx++, dummy.matrix);
    }
  }
  vSegMesh.instanceMatrix.needsUpdate = true;
  cityGroup.add(vSegMesh);

  // Wet-asphalt intersection neon reflection pools (1 draw call, zero point-light cost!)
  const glowTex = createGlowPoolTexture();
  const glowPoolGeo = new THREE.PlaneGeometry(18, 18);
  glowPoolGeo.rotateX(-Math.PI * 0.5);
  const glowPoolMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glowPoolMesh = new THREE.InstancedMesh(glowPoolGeo, glowPoolMat, roadIntersections.length);
  const poolColors = [
    new THREE.Color(PALETTE.cyan),
    new THREE.Color(PALETTE.magenta),
    new THREE.Color(PALETTE.amber),
    new THREE.Color(PALETTE.purple),
  ];
  for (let i = 0; i < roadIntersections.length; i++) {
    const n = roadIntersections[i];
    dummy.position.set(n.x, 0.012, n.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    glowPoolMesh.setMatrixAt(i, dummy.matrix);
    glowPoolMesh.setColorAt(i, poolColors[(n.ix + n.iz) % poolColors.length]);
  }
  glowPoolMesh.instanceMatrix.needsUpdate = true;
  if (glowPoolMesh.instanceColor) glowPoolMesh.instanceColor.needsUpdate = true;
  cityGroup.add(glowPoolMesh);

  // -------------------------------------------------------------------------
  // 3. City Blocks, Sidewalks, Buildings, Neon Trims, Plazas & Streetlights
  // -------------------------------------------------------------------------
  const blocks = [];
  const colliders = [];

  // Building batches per facade variant (4 variants -> 4 draw calls)
  const facadeBuckets = [[], [], [], []];
  const darkRoofBoxes = [];
  const neonTrimBuckets = [[], [], [], []]; // cyan, magenta, amber, purple
  const antennaPositions = [];
  const beaconPositions = [];
  const streetLampTransforms = [];
  const signPlacements = [];
  const plazaMonoliths = [];
  const plazaTrees = [];

  const sidewalkTex = createSidewalkTexture();
  const sidewalkGeo = new THREE.BoxGeometry(BLOCK_SIZE, SIDEWALK_HEIGHT, BLOCK_SIZE);
  const sidewalkMat = new THREE.MeshStandardMaterial({
    map: sidewalkTex,
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.05,
  });
  const sidewalkMesh = new THREE.InstancedMesh(sidewalkGeo, sidewalkMat, GRID_COUNT * GRID_COUNT);
  sidewalkMesh.receiveShadow = true;

  // Plaza block coordinates (breathers in midtown)
  const plazaSet = new Set(['1_2', '4_3', '2_4']);

  let blockIdx = 0;
  for (let bx = 0; bx < GRID_COUNT; bx++) {
    for (let bz = 0; bz < GRID_COUNT; bz++) {
      const centerX = (bx - 2.5) * CELL_SIZE;
      const centerZ = (bz - 2.5) * CELL_SIZE;
      const minX = centerX - halfBlock;
      const maxX = centerX + halfBlock;
      const minZ = centerZ - halfBlock;
      const maxZ = centerZ + halfBlock;

      const distFromCenter = Math.max(Math.abs(bx - 2.5), Math.abs(bz - 2.5));
      let district = 'Synth Heights';
      if (distFromCenter < 1.0) district = 'Neon Core';
      else if (distFromCenter < 2.0) district = bx < 3 ? 'Chrome District' : 'Sakura Plaza';
      else district = bz < 3 ? 'Harbor Edge' : 'Outer Loop';

      blocks.push({ minX, maxX, minZ, maxZ, centerX, centerZ, district });
      colliders.push({ minX, maxX, minZ, maxZ, type: 'block' });

      // Sidewalk plinth
      dummy.position.set(centerX, SIDEWALK_HEIGHT * 0.5, centerZ);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      sidewalkMesh.setMatrixAt(blockIdx++, dummy.matrix);

      // Streetlights along the 4 edges of each block (2 per side, facing outward toward road)
      const lampInset = halfBlock - 1.3;
      const lampOffsets = [-11, 11];
      for (const off of lampOffsets) {
        // North edge (-Z)
        streetLampTransforms.push({ x: centerX + off, z: centerZ - lampInset, rotY: Math.PI });
        // South edge (+Z)
        streetLampTransforms.push({ x: centerX + off, z: centerZ + lampInset, rotY: 0 });
        // West edge (-X)
        streetLampTransforms.push({
          x: centerX - lampInset,
          z: centerZ + off,
          rotY: -Math.PI * 0.5,
        });
        // East edge (+X)
        streetLampTransforms.push({
          x: centerX + lampInset,
          z: centerZ + off,
          rotY: Math.PI * 0.5,
        });
      }

      const isPlaza = plazaSet.has(`${bx}_${bz}`);
      if (isPlaza) {
        // Neon cyber-park plaza: glowing central holo-monolith + stylized trees + corner low pavilions
        plazaMonoliths.push({ x: centerX, z: centerZ, colorIdx: (bx + bz) % 4 });
        const treeRing = [
          [-12, -12],
          [12, -12],
          [-12, 12],
          [12, 12],
          [0, -14],
          [0, 14],
          [-14, 0],
          [14, 0],
        ];
        for (const [tx, tz] of treeRing) {
          plazaTrees.push({
            x: centerX + tx + (rng() - 0.5) * 2,
            z: centerZ + tz + (rng() - 0.5) * 2,
            scale: 0.85 + rng() * 0.45,
          });
        }
        // Low glowing seating / planter rim
        neonTrimBuckets[(bx + bz) % 4].push({
          x: centerX,
          y: SIDEWALK_HEIGHT + 0.35,
          z: centerZ,
          w: 10,
          h: 0.25,
          d: 10,
        });
        continue;
      }

      // Subdivide block into a 2x2 lot layout (or 1 megatower lot in Neon Core)
      const isCore = distFromCenter < 1.0;
      const useSingleMega = isCore && rng() < 0.55;

      const lots = useSingleMega
        ? [{ ox: 0, oz: 0, maxW: 34, maxD: 34, isHero: true }]
        : [
            { ox: -10.2, oz: -10.2, maxW: 16.5, maxD: 16.5, isHero: false },
            { ox: 10.2, oz: -10.2, maxW: 16.5, maxD: 16.5, isHero: false },
            { ox: -10.2, oz: 10.2, maxW: 16.5, maxD: 16.5, isHero: false },
            { ox: 10.2, oz: 10.2, maxW: 16.5, maxD: 16.5, isHero: false },
          ];

      for (const lot of lots) {
        const w = lot.maxW * (0.76 + rng() * 0.22);
        const d = lot.maxD * (0.76 + rng() * 0.22);

        let minH = 13;
        let maxH = 26;
        if (isCore) {
          minH = lot.isHero ? 48 : 34;
          maxH = lot.isHero ? 74 : 58;
        } else if (distFromCenter < 2.0) {
          minH = 20;
          maxH = 44;
        } else {
          minH = 12;
          maxH = 28;
        }

        const h = minH + rng() * (maxH - minH);
        const variant = Math.floor(rng() * 4);
        const neonColorIdx = (variant + (rng() < 0.35 ? 1 : 0)) % 4;
        const bxPos = centerX + lot.ox;
        const bzPos = centerZ + lot.oz;

        // Main tower volume
        facadeBuckets[variant].push({
          x: bxPos,
          y: SIDEWALK_HEIGHT + h * 0.5,
          z: bzPos,
          w,
          h,
          d,
        });

        let topY = SIDEWALK_HEIGHT + h;
        let topW = w;
        let topD = d;

        // Architectural stepped setback for tall buildings
        if (h > 28 && rng() < 0.72) {
          const setW = w * (0.62 + rng() * 0.16);
          const setD = d * (0.62 + rng() * 0.16);
          const setH = 6 + rng() * 14;
          facadeBuckets[variant].push({
            x: bxPos,
            y: topY + setH * 0.5,
            z: bzPos,
            w: setW,
            h: setH,
            d: setD,
          });
          // Neon band between tiers
          neonTrimBuckets[neonColorIdx].push({
            x: bxPos,
            y: topY + 0.28,
            z: bzPos,
            w: w + 0.35,
            h: 0.42,
            d: d + 0.35,
          });
          topY += setH;
          topW = setW;
          topD = setD;
        }

        // Rooftop neon crown trim
        if (rng() < 0.78) {
          neonTrimBuckets[neonColorIdx].push({
            x: bxPos,
            y: topY + 0.25,
            z: bzPos,
            w: topW + 0.3,
            h: 0.42,
            d: topD + 0.3,
          });
        }

        // Dark mechanical rooftop penthouse / HVAC box
        darkRoofBoxes.push({
          x: bxPos + (rng() - 0.5) * topW * 0.25,
          y: topY + 1.1,
          z: bzPos + (rng() - 0.5) * topD * 0.25,
          w: Math.max(2.6, topW * 0.35),
          h: 2.2,
          d: Math.max(2.6, topD * 0.35),
        });

        // Tall spires get antennas + blinking aviation beacons
        if (topY > 36 && rng() < 0.7) {
          const mastH = 7 + rng() * 9;
          antennaPositions.push({ x: bxPos, y: topY + mastH * 0.5, z: bzPos, h: mastH });
          beaconPositions.push({ x: bxPos, y: topY + mastH + 0.3, z: bzPos });
        }

        // Place holographic neon signs on street-facing facades
        if (h > 18 && rng() < 0.38) {
          const signY = SIDEWALK_HEIGHT + 7.5 + rng() * Math.min(14, h - 12);
          // Pick a face that faces outward from block center
          const faceX = lot.ox !== 0 ? Math.sign(lot.ox) : rng() < 0.5 ? 1 : -1;
          const faceZ = lot.oz !== 0 ? Math.sign(lot.oz) : rng() < 0.5 ? 1 : -1;
          if (rng() < 0.5) {
            signPlacements.push({
              x: bxPos + faceX * (w * 0.5 + 0.35),
              y: signY,
              z: bzPos,
              rotY: faceX > 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
              signIdx: Math.floor(rng() * 8),
            });
          } else {
            signPlacements.push({
              x: bxPos,
              y: signY,
              z: bzPos + faceZ * (d * 0.5 + 0.35),
              rotY: faceZ > 0 ? 0 : Math.PI,
              signIdx: Math.floor(rng() * 8),
            });
          }
        }
      }
    }
  }

  sidewalkMesh.instanceMatrix.needsUpdate = true;
  cityGroup.add(sidewalkMesh);

  // Build 4 merged building facade meshes (4 draw calls total!)
  const facadeMaterials = [];
  for (let v = 0; v < 4; v++) {
    const geom = mergeBoxSpecs(facadeBuckets[v]);
    if (!geom) continue;
    const { map, emissiveMap } = createFacadeTextureSet(v);
    const mat = new THREE.MeshStandardMaterial({
      map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap,
      emissiveIntensity: 1.32,
      roughness: 0.42,
      metalness: 0.16,
    });
    facadeMaterials.push(mat);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    cityGroup.add(mesh);
  }

  // Dark rooftop mechanical units (1 draw call)
  const darkRoofGeo = mergeBoxSpecs(darkRoofBoxes);
  if (darkRoofGeo) {
    const darkRoofMat = new THREE.MeshStandardMaterial({
      color: 0x0d1324,
      roughness: 0.7,
      metalness: 0.35,
    });
    const darkRoofMesh = new THREE.Mesh(darkRoofGeo, darkRoofMat);
    darkRoofMesh.castShadow = true;
    cityGroup.add(darkRoofMesh);
  }

  // Neon architectural crown & tier trims (4 draw calls)
  const neonTrimColors = [PALETTE.cyan, PALETTE.magenta, PALETTE.amber, PALETTE.purple];
  const neonTrimMaterials = [];
  for (let c = 0; c < 4; c++) {
    const geom = mergeBoxSpecs(neonTrimBuckets[c]);
    if (!geom) continue;
    const mat = new THREE.MeshStandardMaterial({
      color: neonTrimColors[c],
      emissive: new THREE.Color(neonTrimColors[c]),
      emissiveIntensity: 1.85,
      roughness: 0.2,
      metalness: 0.1,
    });
    neonTrimMaterials.push(mat);
    const mesh = new THREE.Mesh(geom, mat);
    cityGroup.add(mesh);
  }

  // -------------------------------------------------------------------------
  // 4. Rooftop Antennas & Aviation Beacons (2 draw calls)
  // -------------------------------------------------------------------------
  if (antennaPositions.length > 0) {
    const antGeo = new THREE.CylinderGeometry(0.12, 0.28, 1, 6);
    const antMat = new THREE.MeshStandardMaterial({
      color: 0x202b46,
      roughness: 0.5,
      metalness: 0.6,
    });
    const antMesh = new THREE.InstancedMesh(antGeo, antMat, antennaPositions.length);
    for (let i = 0; i < antennaPositions.length; i++) {
      const a = antennaPositions[i];
      dummy.position.set(a.x, a.y, a.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, a.h, 1);
      dummy.updateMatrix();
      antMesh.setMatrixAt(i, dummy.matrix);
    }
    antMesh.instanceMatrix.needsUpdate = true;
    cityGroup.add(antMesh);
  }

  let beaconMat = null;
  if (beaconPositions.length > 0) {
    const beaconGeo = new THREE.SphereGeometry(0.42, 8, 8);
    beaconMat = new THREE.MeshStandardMaterial({
      color: PALETTE.magenta,
      emissive: new THREE.Color(PALETTE.magenta),
      emissiveIntensity: 2.6,
      roughness: 0.1,
    });
    const beaconMesh = new THREE.InstancedMesh(beaconGeo, beaconMat, beaconPositions.length);
    for (let i = 0; i < beaconPositions.length; i++) {
      const b = beaconPositions[i];
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      beaconMesh.setMatrixAt(i, dummy.matrix);
    }
    beaconMesh.instanceMatrix.needsUpdate = true;
    cityGroup.add(beaconMesh);
  }

  // -------------------------------------------------------------------------
  // 5. Modern Cyberpunk Streetlights (3 InstancedMeshes -> 3 draw calls)
  // -------------------------------------------------------------------------
  const lampCount = streetLampTransforms.length;
  const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 6.2, 6);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x26334d,
    roughness: 0.5,
    metalness: 0.3,
  });
  const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, lampCount);

  const armGeo = new THREE.BoxGeometry(0.18, 0.16, 2.2);
  const armMesh = new THREE.InstancedMesh(armGeo, poleMat, lampCount);

  const headGeo = new THREE.BoxGeometry(0.55, 0.14, 1.05);
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xfff0cc,
    emissive: new THREE.Color(0xffc966),
    emissiveIntensity: 2.35,
    roughness: 0.15,
  });
  const headMesh = new THREE.InstancedMesh(headGeo, headMat, lampCount);

  for (let i = 0; i < lampCount; i++) {
    const l = streetLampTransforms[i];
    const sinR = Math.sin(l.rotY);
    const cosR = Math.cos(l.rotY);

    // Pole
    dummy.position.set(l.x, SIDEWALK_HEIGHT + 3.1, l.z);
    dummy.rotation.set(0, l.rotY, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poleMesh.setMatrixAt(i, dummy.matrix);

    // Horizontal arm extending toward the road
    dummy.position.set(l.x + sinR * 1.0, SIDEWALK_HEIGHT + 6.15, l.z + cosR * 1.0);
    dummy.rotation.set(0, l.rotY, 0);
    dummy.updateMatrix();
    armMesh.setMatrixAt(i, dummy.matrix);

    // Emissive lamp fixture
    dummy.position.set(l.x + sinR * 1.85, SIDEWALK_HEIGHT + 6.02, l.z + cosR * 1.85);
    dummy.rotation.set(0, l.rotY, 0);
    dummy.updateMatrix();
    headMesh.setMatrixAt(i, dummy.matrix);
  }
  poleMesh.instanceMatrix.needsUpdate = true;
  armMesh.instanceMatrix.needsUpdate = true;
  headMesh.instanceMatrix.needsUpdate = true;
  cityGroup.add(poleMesh, armMesh, headMesh);

  // -------------------------------------------------------------------------
  // 6. Holographic Neon Signs (8 shared textures -> <= 8 draw calls)
  // -------------------------------------------------------------------------
  const signCatalog = [
    ['NEON CORP', 'CYBERNETICS // 01', '#00f0ff', '#ff2a85'],
    ['NIGHT RUN', 'APEX TUNING', '#ff2a85', '#00f0ff'],
    ['SYNTH LAB', 'BIOTECH SECTOR', '#ffb800', '#00f0ff'],
    ['KAIJU GT', 'DRIFT DIVISION', '#00f0ff', '#ffb800'],
    ['VOID TECH', 'QUANTUM CORE', '#9b4dff', '#00f0ff'],
    ['HYPER 99', '24H OVERDRIVE', '#ff2a85', '#ffb800'],
    ['CHROME', 'LOUNGE & BAR', '#00f0ff', '#9b4dff'],
    ['ZERO-G', 'TURBO SYSTEMS', '#ffb800', '#ff2a85'],
  ];

  const signBuckets = Array.from({ length: signCatalog.length }, () => []);
  for (const s of signPlacements) {
    signBuckets[s.signIdx % signCatalog.length].push(s);
  }

  const signMaterials = [];
  const signGeo = new THREE.PlaneGeometry(7.2, 3.6);
  for (let i = 0; i < signCatalog.length; i++) {
    const list = signBuckets[i];
    if (list.length === 0) continue;
    const [title, sub, c1, c2] = signCatalog[i];
    const tex = createNeonSignTexture(title, sub, c1, c2);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: tex,
      emissiveIntensity: 1.55,
      roughness: 0.25,
      metalness: 0.1,
      side: THREE.DoubleSide,
    });
    signMaterials.push(mat);

    const inst = new THREE.InstancedMesh(signGeo, mat, list.length);
    for (let j = 0; j < list.length; j++) {
      const s = list[j];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(j, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    cityGroup.add(inst);
  }

  // -------------------------------------------------------------------------
  // 7. Neon Plazas (Holo-Monoliths + Stylized Neon Trees)
  // -------------------------------------------------------------------------
  const animatedMonoliths = [];
  const monolithMaterials = [];
  if (plazaMonoliths.length > 0) {
    const monoGeo = new THREE.OctahedronGeometry(2.6, 0);
    for (const m of plazaMonoliths) {
      const col = neonTrimColors[m.colorIdx];
      const monoMat = new THREE.MeshStandardMaterial({
        color: col,
        emissive: new THREE.Color(col),
        emissiveIntensity: 1.8,
        roughness: 0.15,
        metalness: 0.4,
        wireframe: false,
      });
      monolithMaterials.push(monoMat);
      const mesh = new THREE.Mesh(monoGeo, monoMat);
      mesh.position.set(m.x, SIDEWALK_HEIGHT + 5.2, m.z);
      cityGroup.add(mesh);
      animatedMonoliths.push(mesh);
    }
  }

  let treeCrownMat = null;
  if (plazaTrees.length > 0) {
    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.35, 3.0, 6);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x1a2036, roughness: 0.8 });
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, plazaTrees.length);

    const crownGeo = new THREE.ConeGeometry(2.1, 4.6, 6);
    treeCrownMat = new THREE.MeshStandardMaterial({
      color: 0x0d364d,
      emissive: new THREE.Color(0x00c8ff),
      emissiveIntensity: 0.45,
      roughness: 0.5,
    });
    const crownMesh = new THREE.InstancedMesh(crownGeo, treeCrownMat, plazaTrees.length);

    for (let i = 0; i < plazaTrees.length; i++) {
      const t = plazaTrees[i];
      dummy.position.set(t.x, SIDEWALK_HEIGHT + 1.5 * t.scale, t.z);
      dummy.rotation.set(0, i * 0.7, 0);
      dummy.scale.set(t.scale, t.scale, t.scale);
      dummy.updateMatrix();
      trunkMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, SIDEWALK_HEIGHT + 4.4 * t.scale, t.z);
      dummy.updateMatrix();
      crownMesh.setMatrixAt(i, dummy.matrix);
    }
    trunkMesh.instanceMatrix.needsUpdate = true;
    crownMesh.instanceMatrix.needsUpdate = true;
    cityGroup.add(trunkMesh, crownMesh);
  }

  // -------------------------------------------------------------------------
  // 8. Overhead Neon Road Arches on Main Avenues (high clearance: y = 10.8m)
  // -------------------------------------------------------------------------
  const archFrameBoxes = [];
  const archNeonBoxes = [];
  const archSpecs = [
    { x: 0, z: -30, alongZ: true },
    { x: 0, z: 30, alongZ: true },
    { x: 0, z: 90, alongZ: true },
    { x: -30, z: 0, alongZ: false },
    { x: 30, z: 0, alongZ: false },
    { x: 0, z: -90, alongZ: true },
  ];
  const archSpan = ROAD_WIDTH + 1.4;
  const archHeight = 11.2;

  for (const a of archSpecs) {
    if (a.alongZ) {
      // Road runs along Z -> arch spans across X
      archFrameBoxes.push({
        x: a.x - archSpan * 0.5,
        y: archHeight * 0.5,
        z: a.z,
        w: 0.9,
        h: archHeight,
        d: 0.9,
      });
      archFrameBoxes.push({
        x: a.x + archSpan * 0.5,
        y: archHeight * 0.5,
        z: a.z,
        w: 0.9,
        h: archHeight,
        d: 0.9,
      });
      archFrameBoxes.push({ x: a.x, y: archHeight, z: a.z, w: archSpan + 0.9, h: 0.9, d: 0.9 });
      archNeonBoxes.push({
        x: a.x,
        y: archHeight - 0.55,
        z: a.z,
        w: archSpan - 0.8,
        h: 0.32,
        d: 0.45,
      });
    } else {
      // Road runs along X -> arch spans across Z
      archFrameBoxes.push({
        x: a.x,
        y: archHeight * 0.5,
        z: a.z - archSpan * 0.5,
        w: 0.9,
        h: archHeight,
        d: 0.9,
      });
      archFrameBoxes.push({
        x: a.x,
        y: archHeight * 0.5,
        z: a.z + archSpan * 0.5,
        w: 0.9,
        h: archHeight,
        d: 0.9,
      });
      archFrameBoxes.push({ x: a.x, y: archHeight, z: a.z, w: 0.9, h: 0.9, d: archSpan + 0.9 });
      archNeonBoxes.push({
        x: a.x,
        y: archHeight - 0.55,
        z: a.z,
        w: 0.45,
        h: 0.32,
        d: archSpan - 0.8,
      });
    }
  }

  const archFrameGeo = mergeBoxSpecs(archFrameBoxes);
  if (archFrameGeo) {
    cityGroup.add(
      new THREE.Mesh(
        archFrameGeo,
        new THREE.MeshStandardMaterial({ color: 0x141d34, roughness: 0.4, metalness: 0.7 })
      )
    );
  }
  const archNeonGeo = mergeBoxSpecs(archNeonBoxes);
  const archNeonMat = new THREE.MeshStandardMaterial({
    color: PALETTE.cyan,
    emissive: new THREE.Color(PALETTE.cyan),
    emissiveIntensity: 2.1,
    roughness: 0.15,
  });
  if (archNeonGeo) {
    cityGroup.add(new THREE.Mesh(archNeonGeo, archNeonMat));
  }

  // -------------------------------------------------------------------------
  // 9. Perimeter Energy Barriers at ±WORLD_HALF_SIZE
  // -------------------------------------------------------------------------
  const wallLen = WORLD_HALF_SIZE * 2;
  const wallThick = 2.0;

  // Add 4 outer wall colliders
  colliders.push(
    {
      minX: -WORLD_HALF_SIZE - wallThick,
      maxX: -WORLD_HALF_SIZE,
      minZ: -WORLD_HALF_SIZE,
      maxZ: WORLD_HALF_SIZE,
      type: 'wall',
    },
    {
      minX: WORLD_HALF_SIZE,
      maxX: WORLD_HALF_SIZE + wallThick,
      minZ: -WORLD_HALF_SIZE,
      maxZ: WORLD_HALF_SIZE,
      type: 'wall',
    },
    {
      minX: -WORLD_HALF_SIZE,
      maxX: WORLD_HALF_SIZE,
      minZ: -WORLD_HALF_SIZE - wallThick,
      maxZ: -WORLD_HALF_SIZE,
      type: 'wall',
    },
    {
      minX: -WORLD_HALF_SIZE,
      maxX: WORLD_HALF_SIZE,
      minZ: WORLD_HALF_SIZE,
      maxZ: WORLD_HALF_SIZE + wallThick,
      type: 'wall',
    }
  );

  // Low dark jersey base
  const wallBaseBoxes = [
    { x: 0, y: 0.45, z: -WORLD_HALF_SIZE - 0.4, w: wallLen + 1.6, h: 0.9, d: 0.8 },
    { x: 0, y: 0.45, z: WORLD_HALF_SIZE + 0.4, w: wallLen + 1.6, h: 0.9, d: 0.8 },
    { x: -WORLD_HALF_SIZE - 0.4, y: 0.45, z: 0, w: 0.8, h: 0.9, d: wallLen + 1.6 },
    { x: WORLD_HALF_SIZE + 0.4, y: 0.45, z: 0, w: 0.8, h: 0.9, d: wallLen + 1.6 },
  ];
  const wallBaseGeo = mergeBoxSpecs(wallBaseBoxes);
  if (wallBaseGeo) {
    cityGroup.add(
      new THREE.Mesh(
        wallBaseGeo,
        new THREE.MeshStandardMaterial({ color: 0x151e34, roughness: 0.65, metalness: 0.35 })
      )
    );
  }

  // Translucent glowing energy wall planes
  const energyTex = createEnergyBarrierTexture();
  const energyMat = new THREE.MeshBasicMaterial({
    map: energyTex,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const wallH = 3.4;
  const barrierWalls = [
    { x: 0, z: -WORLD_HALF_SIZE, rotY: 0 },
    { x: 0, z: WORLD_HALF_SIZE, rotY: Math.PI },
    { x: -WORLD_HALF_SIZE, z: 0, rotY: Math.PI * 0.5 },
    { x: WORLD_HALF_SIZE, z: 0, rotY: -Math.PI * 0.5 },
  ];
  const barrierPlaneGeo = new THREE.PlaneGeometry(wallLen, wallH);
  for (const bw of barrierWalls) {
    const m = new THREE.Mesh(barrierPlaneGeo, energyMat);
    m.position.set(bw.x, 0.9 + wallH * 0.5, bw.z);
    m.rotation.y = bw.rotY;
    cityGroup.add(m);
  }

  // -------------------------------------------------------------------------
  // 10. Fast & Smooth Collision Solver (getCollision)
  // -------------------------------------------------------------------------
  const mapBounds = {
    minX: -WORLD_HALF_SIZE,
    maxX: WORLD_HALF_SIZE,
    minZ: -WORLD_HALF_SIZE,
    maxZ: WORLD_HALF_SIZE,
    halfSize: WORLD_HALF_SIZE,
  };

  function resolveCircleAABB(x, z, radius, box) {
    const cx = Math.max(box.minX, Math.min(x, box.maxX));
    const cz = Math.max(box.minZ, Math.min(z, box.maxZ));
    const dx = x - cx;
    const dz = z - cz;
    const distSq = dx * dx + dz * dz;

    if (distSq >= radius * radius) return null;

    if (distSq > 1e-8) {
      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const nz = dz / dist;
      const pen = radius - dist;
      return { nx, nz, pen, type: box.type };
    }

    // Center is inside the AABB (e.g. high-speed tunneling): eject via shortest axis
    const dLeft = Math.abs(x - box.minX);
    const dRight = Math.abs(box.maxX - x);
    const dTop = Math.abs(z - box.minZ);
    const dBottom = Math.abs(box.maxZ - z);
    const minD = Math.min(dLeft, dRight, dTop, dBottom);

    if (minD === dLeft) return { nx: -1, nz: 0, pen: dLeft + radius, type: box.type };
    if (minD === dRight) return { nx: 1, nz: 0, pen: dRight + radius, type: box.type };
    if (minD === dTop) return { nx: 0, nz: -1, pen: dTop + radius, type: box.type };
    return { nx: 0, nz: 1, pen: dBottom + radius, type: box.type };
  }

  function getCollision(x, z, radius) {
    let totalPushX = 0;
    let totalPushZ = 0;
    let maxPen = 0;
    let bestNx = 0;
    let bestNz = 0;
    let hitType = null;

    // 1. Check outer world boundaries directly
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

    // 2. O(1) spatial grid lookup into the 6x6 blocks (check candidate neighborhood)
    const approxBx = Math.floor((x + GRID_COUNT * CELL_SIZE * 0.5) / CELL_SIZE);
    const approxBz = Math.floor((z + GRID_COUNT * CELL_SIZE * 0.5) / CELL_SIZE);
    const minBx = Math.max(0, approxBx - 1);
    const maxBx = Math.min(GRID_COUNT - 1, approxBx + 1);
    const minBz = Math.max(0, approxBz - 1);
    const maxBz = Math.min(GRID_COUNT - 1, approxBz + 1);

    for (let bx = minBx; bx <= maxBx; bx++) {
      for (let bz = minBz; bz <= maxBz; bz++) {
        const box = colliders[bx * GRID_COUNT + bz];
        const res = resolveCircleAABB(x, z, radius, box);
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

    if (hitType === null) return null;

    const pushLen = Math.hypot(totalPushX, totalPushZ);
    const normalX = pushLen > 1e-6 ? totalPushX / pushLen : bestNx;
    const normalZ = pushLen > 1e-6 ? totalPushZ / pushLen : bestNz;

    return {
      hit: true,
      normalX,
      normalZ,
      penetration: pushLen > 1e-6 ? pushLen : maxPen,
      pushX: totalPushX,
      pushZ: totalPushZ,
      type: hitType,
    };
  }

  // -------------------------------------------------------------------------
  // 11. Nearest Road Point Helper (getNearestRoadPoint)
  // -------------------------------------------------------------------------
  function getNearestRoadPoint(x, z) {
    const clampedX = Math.max(-180, Math.min(180, x));
    const clampedZ = Math.max(-180, Math.min(180, z));

    const nearestIx = Math.max(0, Math.min(roadCount - 1, Math.round(clampedX / CELL_SIZE) + 3));
    const nearestIz = Math.max(0, Math.min(roadCount - 1, Math.round(clampedZ / CELL_SIZE) + 3));
    const roadX = roadCoords[nearestIx];
    const roadZ = roadCoords[nearestIz];

    const distToVertRoad = Math.abs(clampedX - roadX);
    const distToHorizRoad = Math.abs(clampedZ - roadZ);

    const nodeId = `node_${nearestIx}_${nearestIz}`;

    if (distToVertRoad <= distToHorizRoad) {
      // Snap to vertical road (running along Z, heading = 0 faces -Z)
      return { x: roadX, z: clampedZ, heading: 0, nodeId };
    }
    // Snap to horizontal road (running along X, heading = -PI/2 faces +X)
    return { x: clampedX, z: roadZ, heading: -Math.PI * 0.5, nodeId };
  }

  // -------------------------------------------------------------------------
  // 12. Dynamic Day / Night Material Modulation & City Pulse
  // -------------------------------------------------------------------------
  let currentNightFactor = 1.0;

  function setNightFactor(nightFactor) {
    const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 1));
    currentNightFactor = nf;

    // Skyscraper windows: sleek dark architectural glass in daylight, vibrant lit windows at night
    const facadeEmissive = 0.04 + 1.28 * nf;
    const facadeRoughness = 0.28 + 0.1 * nf;
    for (let i = 0; i < facadeMaterials.length; i++) {
      facadeMaterials[i].emissiveIntensity = facadeEmissive;
      facadeMaterials[i].roughness = facadeRoughness;
    }

    // Architectural rooftop & tier neon trims
    const trimEmissive = 0.22 + 1.63 * nf;
    for (let i = 0; i < neonTrimMaterials.length; i++) {
      neonTrimMaterials[i].emissiveIntensity = trimEmissive;
    }

    // Streetlight fixtures
    headMat.emissiveIntensity = 0.12 + 2.23 * nf;

    // Wet-road intersection neon reflection pools (invisible in bright day, vivid at night)
    glowPoolMat.opacity = 0.015 + 0.405 * nf;

    // Asphalt readability: drier matte in bright day, slick wet sheen at night
    roadSegMat.roughness = 0.78 - 0.18 * nf;
    interMat.roughness = 0.74 - 0.18 * nf;

    // Perimeter energy barrier
    energyMat.opacity = 0.36 + 0.42 * nf;

    // Plaza holo-monoliths & stylized neon trees
    const monoEmissive = 0.42 + 1.38 * nf;
    for (let i = 0; i < monolithMaterials.length; i++) {
      monolithMaterials[i].emissiveIntensity = monoEmissive;
    }
    if (treeCrownMat) {
      treeCrownMat.emissiveIntensity = 0.06 + 0.39 * nf;
    }

    // Sync animated emissives immediately so toggling time-of-day while paused updates them too
    if (beaconMat) {
      beaconMat.emissiveIntensity = 1.5 * (0.25 + 0.75 * nf);
    }
    const signBase = 0.24 + 1.18 * nf;
    for (let i = 0; i < signMaterials.length; i++) {
      signMaterials[i].emissiveIntensity = signBase;
    }
    archNeonMat.emissiveIntensity = 0.3 + 1.65 * nf;
  }

  function update(dt, elapsedTime = 0) {
    const nf = currentNightFactor;

    // Gentle aviation beacon blink
    if (beaconMat) {
      const blink = Math.sin(elapsedTime * 3.8) > 0.25 ? 2.8 : 0.35;
      beaconMat.emissiveIntensity = blink * (0.25 + 0.75 * nf);
    }

    // Subtle holographic sign breathing (readable in day, glowing at night)
    const signBase = 0.24 + 1.18 * nf;
    const signAmp = 0.05 + 0.17 * nf;
    for (let i = 0; i < signMaterials.length; i++) {
      signMaterials[i].emissiveIntensity =
        signBase + signAmp * Math.sin(elapsedTime * 1.9 + i * 1.15);
    }

    // Overhead arch neon shimmer
    archNeonMat.emissiveIntensity =
      0.3 + 1.65 * nf + (0.06 + 0.19 * nf) * Math.sin(elapsedTime * 2.4);

    // Floating plaza monoliths
    for (let i = 0; i < animatedMonoliths.length; i++) {
      const m = animatedMonoliths[i];
      m.rotation.y += dt * 0.65;
      m.position.y = SIDEWALK_HEIGHT + 5.2 + Math.sin(elapsedTime * 1.8 + i * 2.1) * 0.55;
    }

    // Subtle energy barrier texture scroll
    energyTex.offset.x = (elapsedTime * 0.12) % 1;
  }

  function dispose() {
    const disposedGeos = new Set();
    const disposedMats = new Set();
    const disposedTexs = new Set();
    const texKeys = [
      'map',
      'roughnessMap',
      'metalnessMap',
      'bumpMap',
      'normalMap',
      'emissiveMap',
      'alphaMap',
    ];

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
    scene.remove(cityGroup);
  }

  return {
    colliders,
    roadNodes,
    roadIntersections,
    spawnPoint: { ...SPAWN_POINT },
    mapBounds,
    blocks,
    getCollision,
    getNearestRoadPoint,
    setNightFactor,
    update,
    setVisible(visible) {
      cityGroup.visible = Boolean(visible);
    },
    dispose,
  };
}
