/**
 * Stylized low-poly Cyberpunk Pedestrian System.
 *
 * Uses 7 InstancedMeshes (<= 8 draw calls total) with per-instance color,
 * preallocated scratch transforms (zero per-frame allocations), a 12x12
 * sidewalk-and-crosswalk navigation graph derived from CITY_CONFIG,
 * curb-waiting & chatting groups, vehicle/siren panic reactions, and
 * non-graphic knockdown physics.
 */

import * as THREE from 'three';
import { CITY_CONFIG } from '../engine/state.js';

// ---------------------------------------------------------------------------
// Constants & Tunables
// ---------------------------------------------------------------------------
const DEFAULT_COUNT = 120;
const SIDEWALK_INSET = 2.25; // Centerline inset from block edge (clears buildings <=18.29m & lamps at 20.7m)
const CURB_WAIT_INSET = 0.55; // Corner curb wait spot inset inside block
const CROSSWALK_LINE_OFFSET = 6.84; // Center of painted zebra stripes inside 16x16 intersection
const CROSSWALK_END_OFFSET = 7.2; // X/Z coordinate along zebra stripe near curb step-off
const BUILDING_KEEP_OUT_HALF = 18.55; // Half-extent of building keep-out square inside 44x44 block
const LAMP_POLE_OFFSET = 11.0; // Streetlight pole offset from block center along edges
const LAMP_POLE_INSET_FROM_CENTER = 20.7; // halfBlock (22) - 1.3
const LAMP_POLE_RADIUS = 0.36;
const PED_RADIUS = 0.28;
const SEPARATION_DIST = 0.85;
const LOD_ANIM_DIST_SQ = 120 * 120;
const SPAWN_CLEAR_RADIUS = 20.0;

const STATE_WALK = 0;
const STATE_CHAT = 1;
const STATE_WAIT_CURB = 2;
const STATE_CROSS = 3;
const STATE_PANIC = 4;
const STATE_DIVE = 5;
const STATE_KNOCKED = 6;
const STATE_LYING = 7;
const STATE_GETTING_UP = 8;
const STATE_RETURN_SIDEWALK = 9;

// High-contrast urban & cyberpunk clothing palettes (readable against sidewalks in day & night)
const JACKET_PALETTE = [
  0xe8eef8, 0xff4d6d, 0xffb703, 0x00d4ff, 0xf77f00, 0x56cfe1, 0xd63af9, 0x4cc9f0, 0x90be6d,
  0xf4a261, 0xe07a5f, 0xc7d2fe, 0x3b82f6,
];

const PANTS_PALETTE = [0x2c364d, 0x3b445e, 0x4b5670, 0x3f3652, 0x526078, 0x2d4354];

const SKIN_HEAD_PALETTE = [
  0xd9a98b,
  0xc48b6b,
  0x9b6449,
  0x6c4331,
  0xebbfa5,
  0x20283c, // Dark cyber-helmet/hood
  0x181c28, // Matte visor helmet
];

const NEON_ACCENT_PALETTE = [
  0x00f0ff, // Cyan
  0xff2a85, // Magenta
  0xffb800, // Amber
  0x39ff14, // Lime
  0x9b4dff, // Purple
  0x3ab8ff, // Electric blue
];

// ---------------------------------------------------------------------------
// Math & Deterministic PRNG Helpers
// ---------------------------------------------------------------------------
function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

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
// Pure Sidewalk & Crosswalk Navigation Graph (Testable Headlessly)
// ---------------------------------------------------------------------------

/**
 * Builds the sidewalk-ring & zebra-crosswalk navigation graph matching cityBuilder.js.
 *
 * Each of the GRID_COUNT x GRID_COUNT blocks owns 4 corner nodes inset by `SIDEWALK_INSET`
 * from its outer curb edges, forming a connected (2*GRID_COUNT) x (2*GRID_COUNT) corner lattice.
 *
 * @param {object} [cityConfig]
 * @param {Array<{ minX: number, maxX: number, minZ: number, maxZ: number, centerX: number, centerZ: number }>} [cityBlocks]
 */
export function buildSidewalkGraph(cityConfig = CITY_CONFIG, cityBlocks = null) {
  const gridCount = cityConfig?.GRID_COUNT ?? CITY_CONFIG.GRID_COUNT;
  const blockSize = cityConfig?.BLOCK_SIZE ?? CITY_CONFIG.BLOCK_SIZE;
  const roadWidth = cityConfig?.ROAD_WIDTH ?? CITY_CONFIG.ROAD_WIDTH;
  const cellSize = cityConfig?.CELL_SIZE ?? blockSize + roadWidth;
  const worldHalfSize = cityConfig?.WORLD_HALF_SIZE ?? CITY_CONFIG.WORLD_HALF_SIZE;
  const sidewalkHeight = cityConfig?.SIDEWALK_HEIGHT ?? CITY_CONFIG.SIDEWALK_HEIGHT;

  const halfBlock = blockSize * 0.5;
  const ringOffset = halfBlock - SIDEWALK_INSET;
  const latticeCount = gridCount * 2;
  const halfGridSpan = gridCount * cellSize * 0.5;

  const blocks = [];
  for (let bx = 0; bx < gridCount; bx++) {
    for (let bz = 0; bz < gridCount; bz++) {
      const provided = Array.isArray(cityBlocks) ? cityBlocks[bx * gridCount + bz] : null;
      const centerX = provided?.centerX ?? (bx - (gridCount - 1) * 0.5) * cellSize;
      const centerZ = provided?.centerZ ?? (bz - (gridCount - 1) * 0.5) * cellSize;
      const minX = provided?.minX ?? centerX - halfBlock;
      const maxX = provided?.maxX ?? centerX + halfBlock;
      const minZ = provided?.minZ ?? centerZ - halfBlock;
      const maxZ = provided?.maxZ ?? centerZ + halfBlock;
      blocks.push({
        bx,
        bz,
        centerX,
        centerZ,
        minX,
        maxX,
        minZ,
        maxZ,
        keepOutMinX: centerX - BUILDING_KEEP_OUT_HALF,
        keepOutMaxX: centerX + BUILDING_KEEP_OUT_HALF,
        keepOutMinZ: centerZ - BUILDING_KEEP_OUT_HALF,
        keepOutMaxZ: centerZ + BUILDING_KEEP_OUT_HALF,
      });
    }
  }

  const nodes = [];
  const nodeGrid = Array.from({ length: latticeCount }, () => new Array(latticeCount));

  for (let gx = 0; gx < latticeCount; gx++) {
    const bx = gx >> 1;
    const sx = (gx & 1) === 0 ? -1 : 1;
    for (let gz = 0; gz < latticeCount; gz++) {
      const bz = gz >> 1;
      const sz = (gz & 1) === 0 ? -1 : 1;
      const blk = blocks[bx * gridCount + bz];
      const index = nodes.length;
      const node = {
        index,
        id: `sw_${gx}_${gz}`,
        gx,
        gz,
        bx,
        bz,
        sx,
        sz,
        x: blk.centerX + sx * ringOffset,
        z: blk.centerZ + sz * ringOffset,
        neighbors: [],
        neighborTypes: [],
      };
      nodes.push(node);
      nodeGrid[gx][gz] = index;
    }
  }

  // Wire orthogonal edges on the 12x12 lattice:
  // within same block -> 'sidewalk', across road to adjacent block -> 'crosswalk'
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    for (let d = 0; d < 4; d++) {
      const ngx = n.gx + dirs[d][0];
      const ngz = n.gz + dirs[d][1];
      if (ngx < 0 || ngx >= latticeCount || ngz < 0 || ngz >= latticeCount) continue;
      const nIdx = nodeGrid[ngx][ngz];
      const other = nodes[nIdx];
      const sameBlock = other.bx === n.bx && other.bz === n.bz;
      n.neighbors.push(nIdx);
      n.neighborTypes.push(sameBlock ? 'sidewalk' : 'crosswalk');
    }
  }

  function getBlockByIndices(bx, bz) {
    if (bx < 0 || bx >= gridCount || bz < 0 || bz >= gridCount) return null;
    return blocks[bx * gridCount + bz];
  }

  function getBlockAt(x, z) {
    const bx = Math.floor((x + halfGridSpan) / cellSize);
    const bz = Math.floor((z + halfGridSpan) / cellSize);
    if (bx < 0 || bx >= gridCount || bz < 0 || bz >= gridCount) return null;
    const blk = blocks[bx * gridCount + bz];
    if (x >= blk.minX && x <= blk.maxX && z >= blk.minZ && z <= blk.maxZ) {
      return blk;
    }
    return null;
  }

  function getNearestBlock(x, z) {
    const bx = clamp(Math.floor((x + halfGridSpan) / cellSize), 0, gridCount - 1);
    const bz = clamp(Math.floor((z + halfGridSpan) / cellSize), 0, gridCount - 1);
    return blocks[bx * gridCount + bz];
  }

  function isOnSidewalk(x, z) {
    return getBlockAt(x, z) !== null;
  }

  function isInsideBuildingFootprint(x, z, margin = 0) {
    const blk = getBlockAt(x, z);
    if (!blk) return false;
    const limit = BUILDING_KEEP_OUT_HALF - 0.2 + margin;
    return Math.abs(x - blk.centerX) < limit && Math.abs(z - blk.centerZ) < limit;
  }

  /**
   * Computes the 6-point path across a crosswalk edge so pedestrians wait at the
   * corner curb and cross directly along the painted zebra stripes in cityBuilder.js.
   * Writes into preallocated arrays outX[0..5], outZ[0..5] (zero allocation).
   */
  function fillCrosswalkPoints(fromNode, toNode, outX, outZ) {
    const fromBlk = blocks[fromNode.bx * gridCount + fromNode.bz];
    const toBlk = blocks[toNode.bx * gridCount + toNode.bz];
    const halfRoad = roadWidth * 0.5;

    if (fromNode.bx !== toNode.bx) {
      // Horizontal crossing across vertical road between fromBlk and toBlk
      const dirX = Math.sign(toNode.bx - fromNode.bx); // +1 = East, -1 = West
      const roadX = dirX > 0 ? fromBlk.maxX + halfRoad : fromBlk.minX - halfRoad;
      // Intersection center Z adjacent to this corner (sz = -1 -> North edge, sz = +1 -> South edge)
      const roadZ = fromNode.sz < 0 ? fromBlk.minZ - halfRoad : fromBlk.maxZ + halfRoad;
      // Curb wait inset on each block corner
      const curbFromX = dirX > 0 ? fromBlk.maxX - CURB_WAIT_INSET : fromBlk.minX + CURB_WAIT_INSET;
      const curbToX = dirX > 0 ? toBlk.minX + CURB_WAIT_INSET : toBlk.maxX - CURB_WAIT_INSET;
      const curbZ =
        fromNode.sz < 0 ? fromBlk.minZ + CURB_WAIT_INSET : fromBlk.maxZ - CURB_WAIT_INSET;
      // Zebra stripe Z is inside the intersection (+6.84 for North block edge, -6.84 for South block edge)
      const zebraZ = roadZ - fromNode.sz * CROSSWALK_LINE_OFFSET;

      outX[0] = fromNode.x;
      outZ[0] = fromNode.z;
      outX[1] = curbFromX;
      outZ[1] = curbZ;
      outX[2] = roadX - dirX * CROSSWALK_END_OFFSET;
      outZ[2] = zebraZ;
      outX[3] = roadX + dirX * CROSSWALK_END_OFFSET;
      outZ[3] = zebraZ;
      outX[4] = curbToX;
      outZ[4] = curbZ;
      outX[5] = toNode.x;
      outZ[5] = toNode.z;
    } else {
      // Vertical crossing across horizontal road between fromBlk and toBlk
      const dirZ = Math.sign(toNode.bz - fromNode.bz); // +1 = South, -1 = North
      const roadZ = dirZ > 0 ? fromBlk.maxZ + halfRoad : fromBlk.minZ - halfRoad;
      const roadX = fromNode.sx < 0 ? fromBlk.minX - halfRoad : fromBlk.maxX + halfRoad;
      const curbFromZ = dirZ > 0 ? fromBlk.maxZ - CURB_WAIT_INSET : fromBlk.minZ + CURB_WAIT_INSET;
      const curbToZ = dirZ > 0 ? toBlk.minZ + CURB_WAIT_INSET : toBlk.maxZ - CURB_WAIT_INSET;
      const curbX =
        fromNode.sx < 0 ? fromBlk.minX + CURB_WAIT_INSET : fromBlk.maxX - CURB_WAIT_INSET;
      const zebraX = roadX - fromNode.sx * CROSSWALK_LINE_OFFSET;

      outX[0] = fromNode.x;
      outZ[0] = fromNode.z;
      outX[1] = curbX;
      outZ[1] = curbFromZ;
      outX[2] = zebraX;
      outZ[2] = roadZ - dirZ * CROSSWALK_END_OFFSET;
      outX[3] = zebraX;
      outZ[3] = roadZ + dirZ * CROSSWALK_END_OFFSET;
      outX[4] = curbX;
      outZ[4] = curbToZ;
      outX[5] = toNode.x;
      outZ[5] = toNode.z;
    }
  }

  /**
   * Pushes (out[0], out[1]) out of the nearest block's building core, streetlight poles,
   * and outer city barrier walls. Zero allocations.
   */
  function resolveCollisions(pos, radius = PED_RADIUS) {
    let x = pos[0];
    let z = pos[1];

    const blk = getNearestBlock(x, z);
    if (blk) {
      // 1. Push out of building core keep-out AABB
      const halfKO = BUILDING_KEEP_OUT_HALF + radius;
      const dx = x - blk.centerX;
      const dz = z - blk.centerZ;
      if (Math.abs(dx) < halfKO && Math.abs(dz) < halfKO) {
        const penX = halfKO - Math.abs(dx);
        const penZ = halfKO - Math.abs(dz);
        if (penX < penZ) {
          x = blk.centerX + (dx >= 0 ? halfKO : -halfKO);
        } else {
          z = blk.centerZ + (dz >= 0 ? halfKO : -halfKO);
        }
      }

      // 2. Gentle push away from the block's 8 streetlight poles (only if near curb band)
      const absDx = Math.abs(x - blk.centerX);
      const absDz = Math.abs(z - blk.centerZ);
      if (absDx > 19.6 || absDz > 19.6) {
        const minLampDist = LAMP_POLE_RADIUS + radius;
        const minLampDistSq = minLampDist * minLampDist;
        for (let s = -1; s <= 1; s += 2) {
          for (let o = -1; o <= 1; o += 2) {
            // North/South lamps
            const lx1 = blk.centerX + o * LAMP_POLE_OFFSET;
            const lz1 = blk.centerZ + s * LAMP_POLE_INSET_FROM_CENTER;
            const ddx1 = x - lx1;
            const ddz1 = z - lz1;
            const d2_1 = ddx1 * ddx1 + ddz1 * ddz1;
            if (d2_1 < minLampDistSq && d2_1 > 1e-6) {
              const d1 = Math.sqrt(d2_1);
              const push = minLampDist - d1;
              x += (ddx1 / d1) * push;
              z += (ddz1 / d1) * push;
            }
            // West/East lamps
            const lx2 = blk.centerX + s * LAMP_POLE_INSET_FROM_CENTER;
            const lz2 = blk.centerZ + o * LAMP_POLE_OFFSET;
            const ddx2 = x - lx2;
            const ddz2 = z - lz2;
            const d2_2 = ddx2 * ddx2 + ddz2 * ddz2;
            if (d2_2 < minLampDistSq && d2_2 > 1e-6) {
              const d2 = Math.sqrt(d2_2);
              const push = minLampDist - d2;
              x += (ddx2 / d2) * push;
              z += (ddz2 / d2) * push;
            }
          }
        }
      }
    }

    // 3. Keep inside outer energy walls
    const limit = worldHalfSize - 0.5 - radius;
    pos[0] = clamp(x, -limit, limit);
    pos[1] = clamp(z, -limit, limit);
  }

  /**
   * Projects (x, z) onto the nearest point of the nearest block's sidewalk ring
   * and returns the edge corners (nodeAIdx, nodeBIdx) + ring coordinates.
   */
  function findNearestRingRecovery(x, z, out) {
    const blk = getNearestBlock(x, z);
    const localX = x - blk.centerX;
    const localZ = z - blk.centerZ;
    const baseGx = blk.bx * 2;
    const baseGz = blk.bz * 2;

    if (Math.abs(localX) >= Math.abs(localZ)) {
      // West (sx=-1) or East (sx=+1) sidewalk edge
      const sx = localX >= 0 ? 1 : 0;
      const targetX = blk.centerX + (sx === 1 ? ringOffset : -ringOffset);
      const targetZ = clamp(z, blk.centerZ - ringOffset, blk.centerZ + ringOffset);
      const fromGz = localZ >= 0 ? 1 : 0;
      out.tx = targetX;
      out.tz = targetZ;
      out.currNodeIdx = nodeGrid[baseGx + sx][baseGz + fromGz];
      out.nextNodeIdx = nodeGrid[baseGx + sx][baseGz + (fromGz ^ 1)];
    } else {
      // North (sz=-1) or South (sz=+1) sidewalk edge
      const sz = localZ >= 0 ? 1 : 0;
      const targetZ = blk.centerZ + (sz === 1 ? ringOffset : -ringOffset);
      const targetX = clamp(x, blk.centerX - ringOffset, blk.centerX + ringOffset);
      const fromGx = localX >= 0 ? 1 : 0;
      out.tx = targetX;
      out.tz = targetZ;
      out.currNodeIdx = nodeGrid[baseGx + fromGx][baseGz + sz];
      out.nextNodeIdx = nodeGrid[baseGx + (fromGx ^ 1)][baseGz + sz];
    }
  }

  return {
    gridCount,
    latticeCount,
    blockSize,
    roadWidth,
    cellSize,
    worldHalfSize,
    sidewalkHeight,
    halfBlock,
    ringOffset,
    inset: SIDEWALK_INSET,
    blocks,
    nodes,
    nodeGrid,
    getBlockByIndices,
    getBlockAt,
    getNearestBlock,
    isOnSidewalk,
    isInsideBuildingFootprint,
    fillCrosswalkPoints,
    resolveCollisions,
    findNearestRingRecovery,
  };
}

/**
 * Builds a sidewalk navigation graph from arbitrary urban sidewalk segments
 * (used on real-world non-grid maps such as Ghisalba).
 */
export function buildSegmentSidewalkGraph(sidewalkSegments, city) {
  const worldHalfSize = city?.mapBounds?.halfSize ?? CITY_CONFIG.WORLD_HALF_SIZE;
  const sidewalkHeight = 0.04;
  const rawNodes = [];
  const MERGE_R2 = 6.5 * 6.5;

  function findOrAddNode(x, z) {
    for (let i = 0; i < rawNodes.length; i++) {
      const dx = rawNodes[i].x - x;
      const dz = rawNodes[i].z - z;
      if (dx * dx + dz * dz < MERGE_R2) return i;
    }
    const index = rawNodes.length;
    rawNodes.push({
      index,
      id: `sws_${index}`,
      gx: 0,
      gz: 0,
      bx: 0,
      bz: 0,
      sx: 1,
      sz: 1,
      x,
      z,
      neighbors: [],
      neighborTypes: [],
    });
    return index;
  }

  for (let i = 0; i < sidewalkSegments.length; i++) {
    const s = sidewalkSegments[i];
    if (!s || Math.hypot(s.x2 - s.x1, s.z2 - s.z1) < 6.5) continue;
    const a = findOrAddNode(s.x1, s.z1);
    const b = findOrAddNode(s.x2, s.z2);
    if (a === b) continue;
    if (!rawNodes[a].neighbors.includes(b)) {
      rawNodes[a].neighbors.push(b);
      rawNodes[a].neighborTypes.push('sidewalk');
    }
    if (!rawNodes[b].neighbors.includes(a)) {
      rawNodes[b].neighbors.push(a);
      rawNodes[b].neighborTypes.push('sidewalk');
    }
  }

  // Compact away any isolated degree-0 nodes so every node has >= 1 neighbor
  const oldToNew = new Map();
  const nodes = [];
  for (let i = 0; i < rawNodes.length; i++) {
    if (rawNodes[i].neighbors.length === 0) continue;
    oldToNew.set(i, nodes.length);
    nodes.push({
      ...rawNodes[i],
      index: nodes.length,
      id: `sws_${nodes.length}`,
      neighbors: [],
      neighborTypes: [],
    });
  }
  for (let i = 0; i < rawNodes.length; i++) {
    const newIdx = oldToNew.get(i);
    if (newIdx === undefined) continue;
    const src = rawNodes[i];
    for (let j = 0; j < src.neighbors.length; j++) {
      const targetNew = oldToNew.get(src.neighbors[j]);
      if (targetNew !== undefined) {
        nodes[newIdx].neighbors.push(targetNew);
        nodes[newIdx].neighborTypes.push(src.neighborTypes[j]);
      }
    }
  }

  function isOnSidewalk() {
    return true;
  }

  function isInsideBuildingFootprint(x, z) {
    if (typeof city?.getCollision === 'function') {
      const hit = city.getCollision(x, z, 0.35);
      return Boolean(hit && hit.type === 'block');
    }
    return false;
  }

  function fillCrosswalkPoints(fromNode, toNode, outX, outZ) {
    if (!fromNode || !toNode || !outX || !outZ) return false;
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      outX[i] = fromNode.x + (toNode.x - fromNode.x) * t;
      outZ[i] = fromNode.z + (toNode.z - fromNode.z) * t;
    }
    return true;
  }

  function resolveCollisions(pos, radius) {
    let x = pos[0];
    let z = pos[1];
    if (typeof city?.getCollision === 'function') {
      const hit = city.getCollision(x, z, radius);
      if (hit) {
        x += hit.pushX;
        z += hit.pushZ;
      }
    }
    const limit = worldHalfSize - 1 - radius;
    pos[0] = clamp(x, -limit, limit);
    pos[1] = clamp(z, -limit, limit);
  }

  function findNearestRingRecovery(x, z, out) {
    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const dx = nodes[i].x - x;
      const dz = nodes[i].z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    const n = nodes[bestIdx];
    out.tx = n ? n.x : 0;
    out.tz = n ? n.z : 0;
    out.currNodeIdx = bestIdx;
    out.nextNodeIdx = n && n.neighbors.length > 0 ? n.neighbors[0] : bestIdx;
  }

  return {
    isSegmentGraph: true,
    gridCount: 0,
    latticeCount: 0,
    blockSize: 0,
    roadWidth: 12,
    cellSize: 0,
    worldHalfSize,
    sidewalkHeight,
    halfBlock: 0,
    ringOffset: 0,
    inset: SIDEWALK_INSET,
    blocks: [],
    nodes,
    nodeGrid: [],
    getBlockByIndices: () => null,
    getBlockAt: () => null,
    getNearestBlock: () => null,
    isOnSidewalk,
    isInsideBuildingFootprint,
    fillCrosswalkPoints,
    resolveCollisions,
    findNearestRingRecovery,
  };
}

// ---------------------------------------------------------------------------
// PedestrianManager
// ---------------------------------------------------------------------------
export class PedestrianManager {
  /**
   * @param {THREE.Scene | null} scene
   * @param {object | null} city
   * @param {object | null} eventBus
   * @param {{ count?: number, seed?: number, lodDistance?: number }} [options]
   */
  constructor(scene, city, eventBus = null, options = {}) {
    this._scene = scene || null;
    this._city = city || null;
    this._eventBus = eventBus || null;
    this._count = Math.max(0, Math.floor(options.count ?? DEFAULT_COUNT));
    this._seed = options.seed ?? 772077;
    this._lodDistSq =
      options.lodDistance != null ? options.lodDistance * options.lodDistance : LOD_ANIM_DIST_SQ;

    this._graph =
      Array.isArray(city?.sidewalkSegments) && city.sidewalkSegments.length > 0
        ? buildSegmentSidewalkGraph(city.sidewalkSegments, city)
        : buildSidewalkGraph(CITY_CONFIG, city?.blocks ?? null);
    this._rng = createRng(this._seed);
    this._nightFactor = 1.0;
    this._frameCounter = 0;

    // Preallocated output caches (zero per-frame allocations)
    this._obstacles = new Array(this._count);
    this._minimapList = new Array(this._count);
    for (let i = 0; i < this._count; i++) {
      this._obstacles[i] = { x: 0, z: 0, crossing: false };
      this._minimapList[i] = { x: 0, z: 0 };
    }

    // Preallocated scratch buffers
    this._bodyDummy = new THREE.Object3D();
    this._partDummy = new THREE.Object3D();
    this._worldMat = new THREE.Matrix4();
    this._zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    this._tmpColor = new THREE.Color();
    this._tmpPos2 = [0, 0];
    this._tmpRecovery = { tx: 0, tz: 0, currNodeIdx: 0, nextNodeIdx: 0 };
    this._tmpThreat = { bestSeverity: 0, escapeX: 0, escapeZ: 0, anyApproachingCrosswalk: false };

    // Preallocated threat pool (populated once per update)
    this._threats = [];
    this._threatCount = 0;

    // Pedestrian state records
    this._peds = new Array(this._count);
    for (let i = 0; i < this._count; i++) {
      this._peds[i] = this._createPedRecord(i);
    }

    // 7 InstancedMeshes (<= 8 draw calls total)
    this._group = new THREE.Group();
    this._group.name = 'CyberPedestrians';
    this._geometries = [];
    this._materials = [];
    this._meshes = [];
    this._visorMat = null;
    this._accentMat = null;

    if (this._count > 0) {
      this._buildInstancedMeshes();
      if (this._scene && typeof this._scene.add === 'function') {
        this._scene.add(this._group);
      }
      this._spawnAll();
    }

    this.setNightFactor(1.0);
  }

  _createPedRecord(id) {
    return {
      id,
      x: 0,
      y: this._graph.sidewalkHeight,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      pitch: 0,
      roll: 0,
      tumblePitchRate: 0,
      tumbleRollRate: 0,
      tumbleYawRate: 0,

      // Body proportions & style
      heightScale: 1,
      widthScale: 1,
      hasVisor: true,
      hasAccent: true,
      hasPack: false,
      baseSpeed: 1.4,
      laneBias: 0,
      walkPhase: 0,
      sideSign: 1,

      // Navigation state
      state: STATE_WALK,
      currNodeIdx: 0,
      nextNodeIdx: 1,
      destNodeIdx: 0,
      isCrosswalkEdge: false,
      crossStep: 0,
      crossX: new Float64Array(6),
      crossZ: new Float64Array(6),
      onSidewalk: true,
      crossing: false,
      hurry: false,
      targetX: 0,
      targetZ: 0,

      // Timers & social/reaction state
      stateTimer: 0,
      waitElapsed: 0,
      chatPartnerIdx: -1,
      chatTargetYaw: 0,
      panicDirX: 0,
      panicDirZ: 0,
      hitCooldown: 0,
      needsMatrixInit: true,
    };
  }

  _buildInstancedMeshes() {
    const n = this._count;

    // Origin of _bodyDummy is at pelvis/hip (0.80m above soles when upright)
    const torsoGeo = new THREE.BoxGeometry(0.4, 0.58, 0.22);
    const headGeo = new THREE.BoxGeometry(0.24, 0.25, 0.24);
    const legGeo = new THREE.BoxGeometry(0.135, 0.8, 0.155);
    legGeo.translate(0, -0.4, 0); // Hip pivot at y = 0
    const armGeo = new THREE.BoxGeometry(0.115, 0.54, 0.125);
    armGeo.translate(0, -0.27, 0); // Shoulder pivot at y = 0
    const visorGeo = new THREE.BoxGeometry(0.255, 0.068, 0.055);
    const accentGeo = new THREE.BoxGeometry(0.418, 0.085, 0.238);
    const packGeo = new THREE.BoxGeometry(0.28, 0.36, 0.13);

    this._geometries.push(torsoGeo, headGeo, legGeo, armGeo, visorGeo, accentGeo, packGeo);

    const torsoMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.2,
    });
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.55,
      metalness: 0.08,
    });
    const legMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.14,
    });
    const armMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.64,
      metalness: 0.16,
    });
    this._visorMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this._accentMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const packMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.5,
      metalness: 0.35,
    });

    this._materials.push(
      torsoMat,
      headMat,
      legMat,
      armMat,
      this._visorMat,
      this._accentMat,
      packMat
    );

    const mkInst = (geo, mat, capacity, castShadow = false) => {
      const mesh = new THREE.InstancedMesh(geo, mat, capacity);
      mesh.frustumCulled = false;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = false;
      this._meshes.push(mesh);
      this._group.add(mesh);
      return mesh;
    };

    // 7 draw calls total (legs & arms pack left+right into 2*n instances each)
    this._torsoMesh = mkInst(torsoGeo, torsoMat, n, true);
    this._headMesh = mkInst(headGeo, headMat, n, true);
    this._legMesh = mkInst(legGeo, legMat, n * 2, true);
    this._armMesh = mkInst(armGeo, armMat, n * 2, true);
    this._visorMesh = mkInst(visorGeo, this._visorMat, n, false);
    this._accentMesh = mkInst(accentGeo, this._accentMat, n, false);
    this._packMesh = mkInst(packGeo, packMat, n, false);
  }

  _spawnAll() {
    const g = this._graph;
    if (!g || !Array.isArray(g.nodes) || g.nodes.length === 0) return;
    const sp = this._city?.spawnPoint || CITY_CONFIG.SPAWN_POINT;
    const rng = this._rng;
    const cTmp = this._tmpColor;

    // Pick ~5-6 sidewalk chat cluster anchors across blocks
    const chatAnchors = [];
    for (let k = 0; k < Math.min(8, Math.floor(this._count / 7)); k++) {
      let anchor = null;
      for (let tries = 0; tries < 20; tries++) {
        const nA = g.nodes[Math.floor(rng() * g.nodes.length)];
        // Pick a neighbor on the SAME block (sidewalk edge)
        const swNeighbors = [];
        for (let m = 0; m < nA.neighbors.length; m++) {
          if (nA.neighborTypes[m] === 'sidewalk') swNeighbors.push(nA.neighbors[m]);
        }
        if (swNeighbors.length === 0) continue;
        const nB = g.nodes[swNeighbors[Math.floor(rng() * swNeighbors.length)]];
        const t = 0.28 + rng() * 0.44;
        const ax = nA.x + (nB.x - nA.x) * t;
        const az = nA.z + (nB.z - nA.z) * t;
        if (Math.hypot(ax - sp.x, az - sp.z) < SPAWN_CLEAR_RADIUS) continue;
        anchor = { ax, az, nodeA: nA.index, nodeB: nB.index, count: 0 };
        break;
      }
      if (anchor) chatAnchors.push(anchor);
    }

    const chatGroupTargetCount = Math.floor(this._count * 0.22);

    for (let i = 0; i < this._count; i++) {
      const ped = this._peds[i];
      ped.heightScale = 1.06 + rng() * 0.18;
      ped.widthScale = 1.04 + rng() * 0.24;
      ped.baseSpeed = 1.15 + rng() * 0.85; // 1.15..2.0 m/s
      ped.laneBias = (rng() - 0.5) * 0.56; // Stays cleanly inside sidewalk band away from lamps
      ped.walkPhase = rng() * Math.PI * 2;
      ped.sideSign = rng() < 0.5 ? 1 : -1;
      ped.hitCooldown = 0;
      ped.pitch = 0;
      ped.roll = 0;
      ped.vx = 0;
      ped.vy = 0;
      ped.vz = 0;
      ped.hurry = false;
      ped.crossing = false;
      ped.onSidewalk = true;
      ped.needsMatrixInit = true;

      // Outfit & glowing cyberpunk accents
      const styleRoll = rng();
      ped.hasVisor = styleRoll < 0.72;
      ped.hasAccent = styleRoll < 0.85;
      ped.hasPack = rng() < 0.38;

      const jacketHex = JACKET_PALETTE[Math.floor(rng() * JACKET_PALETTE.length)];
      const pantsHex = PANTS_PALETTE[Math.floor(rng() * PANTS_PALETTE.length)];
      const headHex = SKIN_HEAD_PALETTE[Math.floor(rng() * SKIN_HEAD_PALETTE.length)];
      const neonHex = NEON_ACCENT_PALETTE[Math.floor(rng() * NEON_ACCENT_PALETTE.length)];

      cTmp.setHex(jacketHex);
      this._torsoMesh.setColorAt(i, cTmp);
      this._armMesh.setColorAt(i * 2, cTmp);
      this._armMesh.setColorAt(i * 2 + 1, cTmp);

      cTmp.setHex(headHex);
      this._headMesh.setColorAt(i, cTmp);

      cTmp.setHex(pantsHex);
      this._legMesh.setColorAt(i * 2, cTmp);
      this._legMesh.setColorAt(i * 2 + 1, cTmp);

      cTmp.setHex(jacketHex).multiplyScalar(0.75);
      this._packMesh.setColorAt(i, cTmp);

      cTmp.setHex(neonHex);
      this._visorMesh.setColorAt(i, cTmp);
      this._accentMesh.setColorAt(i, cTmp);

      // Assign initial placement (chat cluster vs walking sidewalk edge)
      if (i < chatGroupTargetCount && chatAnchors.length > 0) {
        const anchor = chatAnchors[i % chatAnchors.length];
        const ang = anchor.count * 2.1 + rng() * 0.5;
        const rad = 0.55 + rng() * 0.35;
        ped.x = anchor.ax + Math.cos(ang) * rad;
        ped.z = anchor.az + Math.sin(ang) * rad;
        this._tmpPos2[0] = ped.x;
        this._tmpPos2[1] = ped.z;
        g.resolveCollisions(this._tmpPos2, PED_RADIUS);
        ped.x = this._tmpPos2[0];
        ped.z = this._tmpPos2[1];
        ped.y = g.sidewalkHeight;
        ped.currNodeIdx = anchor.nodeA;
        ped.nextNodeIdx = anchor.nodeB;
        ped.destNodeIdx = this._pickRandomDest(anchor.nodeB);
        ped.isCrosswalkEdge = false;
        ped.state = STATE_CHAT;
        ped.stateTimer = 3.0 + rng() * 6.0;
        ped.chatTargetYaw = Math.atan2(-(anchor.ax - ped.x), -(anchor.az - ped.z));
        ped.yaw = ped.chatTargetYaw;
        anchor.count++;
      } else {
        this._spawnOnSidewalkEdge(ped, sp);
      }

      this._obstacles[i].x = ped.x;
      this._obstacles[i].z = ped.z;
      this._obstacles[i].crossing = false;
      this._minimapList[i].x = ped.x;
      this._minimapList[i].z = ped.z;

      this._writePedMatrices(i, ped, true);
    }

    this._markAllColorsDirty();
    this._markAllMatricesDirty();
  }

  _spawnOnSidewalkEdge(ped, sp) {
    const g = this._graph;
    const rng = this._rng;

    let nA = g.nodes[0];
    let nB = g.nodes[g.nodes[0].neighbors[0]];
    let px = nA.x;
    let pz = nA.z;

    for (let tries = 0; tries < 40; tries++) {
      const candA = g.nodes[Math.floor(rng() * g.nodes.length)];
      const swChoices = [];
      for (let m = 0; m < candA.neighbors.length; m++) {
        if (candA.neighborTypes[m] === 'sidewalk') swChoices.push(candA.neighbors[m]);
      }
      if (swChoices.length === 0) continue;
      const candB = g.nodes[swChoices[Math.floor(rng() * swChoices.length)]];
      const t = 0.15 + rng() * 0.7;
      const edgeDx = candB.x - candA.x;
      const edgeDz = candB.z - candA.z;
      const len = Math.hypot(edgeDx, edgeDz) || 1;
      const nx = -edgeDz / len;
      const nz = edgeDx / len;
      const tx = candA.x + edgeDx * t + nx * ped.laneBias;
      const tz = candA.z + edgeDz * t + nz * ped.laneBias;

      if (Math.hypot(tx - sp.x, tz - sp.z) < SPAWN_CLEAR_RADIUS) continue;
      nA = candA;
      nB = candB;
      px = tx;
      pz = tz;
      break;
    }

    this._tmpPos2[0] = px;
    this._tmpPos2[1] = pz;
    g.resolveCollisions(this._tmpPos2, PED_RADIUS);
    ped.x = this._tmpPos2[0];
    ped.z = this._tmpPos2[1];
    ped.y = g.sidewalkHeight;
    ped.currNodeIdx = nA.index;
    ped.nextNodeIdx = nB.index;
    ped.destNodeIdx = this._pickRandomDest(nB.index);
    ped.isCrosswalkEdge = false;
    ped.state = STATE_WALK;
    this._setWalkEdgeTarget(ped, nA, nB);
    ped.yaw = Math.atan2(-(ped.targetX - ped.x), -(ped.targetZ - ped.z));
  }

  _pickRandomDest(excludeNodeIdx) {
    const nodes = this._graph.nodes;
    if (nodes.length <= 1) return 0;
    const curr = nodes[excludeNodeIdx];
    if (this._graph.isSegmentGraph) {
      for (let tries = 0; tries < 10; tries++) {
        const candIdx = Math.floor(this._rng() * nodes.length);
        if (candIdx === excludeNodeIdx) continue;
        const cand = nodes[candIdx];
        const dist = Math.hypot(cand.x - curr.x, cand.z - curr.z);
        if (dist >= 30 && dist <= 180) return candIdx;
      }
      return (excludeNodeIdx + 7) % nodes.length;
    }
    // Prefer destinations 2-6 grid steps away for natural multi-block walks
    for (let tries = 0; tries < 8; tries++) {
      const candIdx = Math.floor(this._rng() * nodes.length);
      if (candIdx === excludeNodeIdx) continue;
      const cand = nodes[candIdx];
      const manhattan = Math.abs(cand.gx - curr.gx) + Math.abs(cand.gz - curr.gz);
      if (manhattan >= 2 && manhattan <= 8) return candIdx;
    }
    return (excludeNodeIdx + 7) % nodes.length;
  }

  _setWalkEdgeTarget(ped, nA, nB) {
    const dx = nB.x - nA.x;
    const dz = nB.z - nA.z;
    const len = Math.hypot(dx, dz) || 1;
    // Perpendicular offset inside sidewalk band
    const nx = -dz / len;
    const nz = dx / len;
    ped.targetX = nB.x + nx * ped.laneBias;
    ped.targetZ = nB.z + nz * ped.laneBias;
  }

  _advanceToNextEdge(ped) {
    const g = this._graph;
    const prevIdx = ped.currNodeIdx;
    const curr = g.nodes[ped.nextNodeIdx];
    if (!curr || !curr.neighbors || curr.neighbors.length === 0) {
      ped.state = STATE_CHAT;
      ped.stateTimer = 1.5;
      return;
    }
    ped.currNodeIdx = curr.index;

    if (ped.destNodeIdx === curr.index) {
      ped.destNodeIdx = this._pickRandomDest(curr.index);
    }
    const dest = g.nodes[ped.destNodeIdx] || curr;

    // Non-grid segment graph (e.g. real OSM maps like Ghisalba)
    if (g.isSegmentGraph || !g.nodeGrid || g.nodeGrid.length === 0) {
      const neighbors = curr.neighbors;
      let nextIdx = neighbors[0];
      if (neighbors.length > 1) {
        let bestScore = Infinity;
        for (let i = 0; i < neighbors.length; i++) {
          const candIdx = neighbors[i];
          if (candIdx === prevIdx) continue;
          const cand = g.nodes[candIdx];
          const d = Math.hypot(dest.x - cand.x, dest.z - cand.z) * (0.85 + this._rng() * 0.3);
          if (d < bestScore) {
            bestScore = d;
            nextIdx = candIdx;
          }
        }
      }
      const nextNode = g.nodes[nextIdx];
      ped.nextNodeIdx = nextIdx;
      ped.isCrosswalkEdge = false;
      ped.state = STATE_WALK;
      this._setWalkEdgeTarget(ped, curr, nextNode);
      return;
    }

    // O(1) Manhattan shortest step on the 12x12 sidewalk/crosswalk lattice
    const dGx = dest.gx - curr.gx;
    const dGz = dest.gz - curr.gz;
    let nextGx = curr.gx;
    let nextGz = curr.gz;

    if (dGx !== 0 && dGz !== 0) {
      if (this._rng() < Math.abs(dGx) / (Math.abs(dGx) + Math.abs(dGz))) {
        nextGx += Math.sign(dGx);
      } else {
        nextGz += Math.sign(dGz);
      }
    } else if (dGx !== 0) {
      nextGx += Math.sign(dGx);
    } else if (dGz !== 0) {
      nextGz += Math.sign(dGz);
    } else {
      const nIdx = curr.neighbors[Math.floor(this._rng() * curr.neighbors.length)];
      nextGx = g.nodes[nIdx].gx;
      nextGz = g.nodes[nIdx].gz;
    }

    const nextIdx = g.nodeGrid[nextGx][nextGz];
    const nextNode = g.nodes[nextIdx];
    ped.nextNodeIdx = nextIdx;

    const isCrosswalk = curr.bx !== nextNode.bx || curr.bz !== nextNode.bz;
    ped.isCrosswalkEdge = isCrosswalk;

    if (isCrosswalk) {
      g.fillCrosswalkPoints(curr, nextNode, ped.crossX, ped.crossZ);
      ped.crossStep = 1; // Step 1 = curb wait point on curr block
      ped.targetX = ped.crossX[1];
      ped.targetZ = ped.crossZ[1];
      ped.state = STATE_CROSS;
      ped.waitElapsed = 0;
    } else {
      ped.state = STATE_WALK;
      this._setWalkEdgeTarget(ped, curr, nextNode);
    }
  }

  _markAllColorsDirty() {
    for (let i = 0; i < this._meshes.length; i++) {
      if (this._meshes[i].instanceColor) {
        this._meshes[i].instanceColor.needsUpdate = true;
      }
    }
  }

  _markAllMatricesDirty() {
    for (let i = 0; i < this._meshes.length; i++) {
      this._meshes[i].instanceMatrix.needsUpdate = true;
    }
  }

  /**
   * Scales neon visors & cyber-jacket trims for day/sunset/night visibility.
   * @param {number} nf - 0 (full day) to 1 (full night)
   */
  setNightFactor(nf) {
    const clamped = clamp(Number.isFinite(nf) ? nf : 1, 0, 1);
    this._nightFactor = clamped;
    const gain = 0.95 + 0.55 * clamped;
    if (this._visorMat) this._visorMat.color.setRGB(gain, gain, gain);
    if (this._accentMat) this._accentMat.color.setRGB(gain, gain, gain);
  }

  /**
   * Preallocated list of pedestrian positions & crossing flags for AI traffic braking.
   * @returns {Array<{ x: number, z: number, crossing: boolean }>}
   */
  getObstacles() {
    return this._obstacles;
  }

  /**
   * Preallocated list of pedestrian coordinates for 2D minimap rendering.
   * @returns {Array<{ x: number, z: number }>}
   */
  getPedestriansForMinimap() {
    return this._minimapList;
  }

  _collectThreats(playerState, vehicles) {
    let count = 0;

    const addThreat = (v, defaultRadius, isPlayer) => {
      if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.z)) return;
      const hasVx = Number.isFinite(v.vx);
      const hasVz = Number.isFinite(v.vz);
      const hasSpeed = Number.isFinite(v.speed);

      let vx = hasVx ? v.vx : 0;
      let vz = hasVz ? v.vz : 0;
      let speed = hasSpeed ? v.speed : Math.hypot(vx, vz);

      if (vx === 0 && vz === 0 && speed > 0.01 && Number.isFinite(v.heading)) {
        vx = -Math.sin(v.heading) * speed;
        vz = -Math.cos(v.heading) * speed;
      }
      if (speed <= 0.01 && (vx !== 0 || vz !== 0)) {
        speed = Math.hypot(vx, vz);
      }

      const typeStr = typeof v.type === 'string' ? v.type : '';
      const isPolice = typeStr.startsWith('police') || v.siren === true;
      const sirenActive = isPolice && v.pursuing !== false;

      // Ignore stationary non-siren cars
      if (!sirenActive && speed < 3.0) return;

      let slot = this._threats[count];
      if (!slot) {
        slot = {
          x: 0,
          z: 0,
          vx: 0,
          vz: 0,
          ux: 0,
          uz: -1,
          speed: 0,
          radius: 1.7,
          sirenActive: false,
          detectDist: 0,
          isPlayer: false,
        };
        this._threats[count] = slot;
      }

      slot.x = v.x;
      slot.z = v.z;
      slot.vx = vx;
      slot.vz = vz;
      if (speed > 0.05) {
        slot.ux = vx / speed;
        slot.uz = vz / speed;
      } else {
        slot.ux = 0;
        slot.uz = -1;
      }
      slot.speed = speed;
      slot.radius = Number.isFinite(v.radius)
        ? v.radius
        : Number.isFinite(v.dimensions?.radius)
          ? v.dimensions.radius
          : defaultRadius;
      slot.sirenActive = sirenActive;
      slot.detectDist = clamp(7.0 + speed * 0.36, 9.0, 22.0);
      slot.isPlayer = isPlayer;
      count++;
    };

    if (playerState) {
      addThreat(playerState, 1.7, true);
    }
    if (Array.isArray(vehicles)) {
      for (let i = 0; i < vehicles.length; i++) {
        addThreat(vehicles[i], 1.65, false);
      }
    }

    this._threatCount = count;
  }

  _checkThreatsForPed(ped) {
    let bestSeverity = 0; // 0 = none, 1 = hurry/siren, 2 = panic, 3 = imminent dive
    let escapeX = 0;
    let escapeZ = 0;
    let anyApproachingCrosswalk = false;

    for (let t = 0; t < this._threatCount; t++) {
      const car = this._threats[t];
      const dx = ped.x - car.x;
      const dz = ped.z - car.z;
      const distSq = dx * dx + dz * dz;

      // Fast distance reject
      const maxCheck = ped.crossing ? 27.0 : Math.max(car.detectDist, car.sirenActive ? 17.5 : 0);
      if (distSq > maxCheck * maxCheck) continue;

      const dist = Math.sqrt(distSq) || 0.001;
      const along = dx * car.ux + dz * car.uz;
      const sideSigned = dx * -car.uz + dz * car.ux;
      const perpDist = Math.abs(sideSigned);

      // Crossing / curb check for vehicles heading toward this ped
      if (car.speed > 3.5 && along > -1.0 && along < 26.0 && perpDist < car.radius + 5.2) {
        anyApproachingCrosswalk = true;
      }

      // 1. Siren nearby
      if (car.sirenActive && dist < 16.5) {
        const sev = dist < 9.5 ? 2 : 1;
        if (sev >= bestSeverity) {
          bestSeverity = Math.max(bestSeverity, 2); // Sirens trigger panic flee away from cruiser
          escapeX = dx / dist;
          escapeZ = dz / dist;
        }
      }

      // 2. Fast vehicle approaching ped's path
      if (car.speed >= 5.5 && along >= -1.5 && along <= car.detectDist) {
        const corridorHalf = car.radius + (ped.onSidewalk ? 2.4 : 3.2);
        if (perpDist <= corridorHalf) {
          const isImminent =
            along > 0 && along < 8.5 && car.speed > 9.5 && perpDist <= car.radius + 2.1;
          const sev = isImminent ? 3 : 2;
          if (sev > bestSeverity) {
            bestSeverity = sev;
            const sign = sideSigned !== 0 ? (sideSigned > 0 ? 1 : -1) : ped.sideSign;
            const perpX = -car.uz * sign;
            const perpZ = car.ux * sign;
            const radX = dx / dist;
            const radZ = dz / dist;
            escapeX = perpX * 0.78 + radX * 0.22;
            escapeZ = perpZ * 0.78 + radZ * 0.22;
            const elen = Math.hypot(escapeX, escapeZ) || 1;
            escapeX /= elen;
            escapeZ /= elen;
          }
        }
      } else if (car.speed >= 5.0 && dist < car.radius + 2.8) {
        // Very close fast vehicle regardless of heading
        bestSeverity = Math.max(bestSeverity, 3);
        escapeX = dx / dist;
        escapeZ = dz / dist;
      }
    }

    const out = this._tmpThreat;
    out.bestSeverity = bestSeverity;
    out.escapeX = escapeX;
    out.escapeZ = escapeZ;
    out.anyApproachingCrosswalk = anyApproachingCrosswalk;
    return out;
  }

  _checkPlayerHit(ped, playerState) {
    if (!playerState || ped.hitCooldown > 0) return false;
    if (
      ped.state === STATE_KNOCKED ||
      ped.state === STATE_LYING ||
      ped.state === STATE_GETTING_UP
    ) {
      return false;
    }

    const px = playerState.x;
    const pz = playerState.z;
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return false;

    const pSpeed = Number.isFinite(playerState.speed)
      ? playerState.speed
      : Math.hypot(playerState.vx || 0, playerState.vz || 0);
    if (pSpeed <= 3.0) return false;

    const pRadius = Number.isFinite(playerState.radius)
      ? playerState.radius
      : Number.isFinite(playerState.dimensions?.radius)
        ? playerState.dimensions.radius
        : 1.7;

    const dx = ped.x - px;
    const dz = ped.z - pz;
    const hitDist = pRadius + 0.5;
    const distSq = dx * dx + dz * dz;
    if (distSq >= hitDist * hitDist) return false;

    const dist = Math.sqrt(distSq) || 0.001;
    const pvx = Number.isFinite(playerState.vx)
      ? playerState.vx
      : -Math.sin(playerState.heading || 0) * pSpeed;
    const pvz = Number.isFinite(playerState.vz)
      ? playerState.vz
      : -Math.cos(playerState.heading || 0) * pSpeed;

    const pDirX = pvx / pSpeed;
    const pDirZ = pvz / pSpeed;
    const radX = dx / dist;
    const radZ = dz / dist;

    let throwDirX = pDirX * 0.45 + radX * 0.55;
    let throwDirZ = pDirZ * 0.45 + radZ * 0.55;
    const tLen = Math.hypot(throwDirX, throwDirZ) || 1;
    throwDirX /= tLen;
    throwDirZ /= tLen;

    const intensity = clamp((pSpeed - 3.0) / 30.0, 0.15, 1.0);
    const throwSpeed = clamp(4.5 + pSpeed * 0.42, 5.0, 17.5);

    ped.vx = throwDirX * throwSpeed;
    ped.vz = throwDirZ * throwSpeed;
    ped.vy = clamp(3.2 + intensity * 4.5, 3.2, 7.7);
    ped.tumblePitchRate = (ped.sideSign > 0 ? 1 : -1) * (6.5 + intensity * 5.0);
    ped.tumbleRollRate = (ped.id % 2 === 0 ? 1 : -1) * (4.0 + intensity * 4.0);
    ped.tumbleYawRate = (ped.id % 3 === 0 ? 1 : -1) * 5.0;
    ped.state = STATE_KNOCKED;
    ped.stateTimer = 0;
    ped.hurry = false;
    ped.hitCooldown = 4.2;

    if (this._eventBus && typeof this._eventBus.emit === 'function') {
      this._eventBus.emit('pedestrian:hit', {
        x: ped.x,
        z: ped.z,
        intensity,
      });
    }
    return true;
  }

  /**
   * Advances simulation & instanced animations.
   * @param {number} dt
   * @param {{ playerState?: object | null, vehicles?: Array<object> | null }} [payload]
   */
  update(dt, payload = {}) {
    if (!Number.isFinite(dt) || dt <= 0 || this._count === 0) return;
    const step = Math.min(dt, 0.05);
    this._frameCounter++;

    const playerState = payload?.playerState ?? null;
    const vehicles = Array.isArray(payload?.vehicles) ? payload.vehicles : null;

    this._collectThreats(playerState, vehicles, step);

    const g = this._graph;
    const hasPlayer = Boolean(
      playerState && Number.isFinite(playerState.x) && Number.isFinite(playerState.z)
    );
    const px = hasPlayer ? playerState.x : 0;
    const pz = hasPlayer ? playerState.z : 0;

    // 1. Update individual pedestrian state, navigation, threats, and player hits
    for (let i = 0; i < this._count; i++) {
      const ped = this._peds[i];
      if (ped.hitCooldown > 0) {
        ped.hitCooldown = Math.max(0, ped.hitCooldown - step);
      }

      this._checkPlayerHit(ped, playerState);

      if (ped.state === STATE_KNOCKED) {
        this._updateKnocked(ped, step);
        continue;
      }
      if (ped.state === STATE_LYING) {
        this._updateLying(ped, step);
        continue;
      }
      if (ped.state === STATE_GETTING_UP) {
        this._updateGettingUp(ped, step);
        continue;
      }

      // Check nearby threats (fast vehicles & sirens)
      const threat = this._checkThreatsForPed(ped);
      ped.hurry = ped.crossing && threat.anyApproachingCrosswalk;

      if (threat.bestSeverity === 3 && ped.state !== STATE_DIVE) {
        ped.state = STATE_DIVE;
        ped.stateTimer = 0.45;
        ped.panicDirX = threat.escapeX;
        ped.panicDirZ = threat.escapeZ;
        ped.vy = 2.6;
        ped.vx = threat.escapeX * 6.4;
        ped.vz = threat.escapeZ * 6.4;
      } else if (threat.bestSeverity >= 2 && ped.state !== STATE_DIVE) {
        ped.state = STATE_PANIC;
        ped.stateTimer = 2.4 + (ped.id % 5) * 0.25;
        ped.panicDirX = threat.escapeX;
        ped.panicDirZ = threat.escapeZ;
      }

      switch (ped.state) {
        case STATE_DIVE:
          this._updateDive(ped, step);
          break;
        case STATE_PANIC:
          this._updatePanic(ped, step);
          break;
        case STATE_CHAT:
          this._updateChat(ped, step);
          break;
        case STATE_WAIT_CURB:
          this._updateWaitCurb(ped, step, threat.anyApproachingCrosswalk);
          break;
        case STATE_CROSS:
          this._updateCross(ped, step, threat.anyApproachingCrosswalk);
          break;
        case STATE_RETURN_SIDEWALK:
          this._updateReturnSidewalk(ped, step);
          break;
        case STATE_WALK:
        default:
          this._updateWalk(ped, step);
          break;
      }
    }

    // 2. Light pairwise separation on active standing/walking peds
    const sepDistSq = SEPARATION_DIST * SEPARATION_DIST;
    for (let i = 0; i < this._count; i++) {
      const a = this._peds[i];
      if (a.state >= STATE_KNOCKED && a.state <= STATE_GETTING_UP) continue;

      for (let j = i + 1; j < this._count; j++) {
        const b = this._peds[j];
        if (b.state >= STATE_KNOCKED && b.state <= STATE_GETTING_UP) continue;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= sepDistSq || d2 < 1e-6) continue;

        const d = Math.sqrt(d2);
        const push = (SEPARATION_DIST - d) * 1.8 * step;
        const nx = dx / d;
        const nz = dz / d;

        if (a.state !== STATE_WAIT_CURB) {
          a.x -= nx * push;
          a.z -= nz * push;
        }
        if (b.state !== STATE_WAIT_CURB) {
          b.x += nx * push;
          b.z += nz * push;
        }
      }
    }

    // 3. Final collision containment, ground height, obstacle/minimap sync & InstancedMesh matrices
    for (let i = 0; i < this._count; i++) {
      const ped = this._peds[i];

      this._tmpPos2[0] = ped.x;
      this._tmpPos2[1] = ped.z;
      g.resolveCollisions(this._tmpPos2, PED_RADIUS);
      ped.x = this._tmpPos2[0];
      ped.z = this._tmpPos2[1];

      // Keep normal walking/chatting peds strictly inside their block's sidewalk bounds (grid maps)
      if (!g.isSegmentGraph && (ped.state === STATE_WALK || ped.state === STATE_CHAT)) {
        const blk = g.getNearestBlock(ped.x, ped.z);
        if (blk) {
          const edgePad = 0.65;
          ped.x = clamp(ped.x, blk.minX + edgePad, blk.maxX - edgePad);
          ped.z = clamp(ped.z, blk.minZ + edgePad, blk.maxZ - edgePad);
        }
      }

      ped.onSidewalk = g.isOnSidewalk(ped.x, ped.z);
      const groundY = ped.onSidewalk ? g.sidewalkHeight : 0;

      if (ped.state !== STATE_KNOCKED && ped.state !== STATE_DIVE) {
        ped.y = damp(ped.y, groundY, 16, step);
      } else if (ped.y < groundY) {
        ped.y = groundY;
      }

      // Crossing flag: true whenever ped is off sidewalk (physically on road surface)
      ped.crossing = !ped.onSidewalk;

      this._obstacles[i].x = ped.x;
      this._obstacles[i].z = ped.z;
      this._obstacles[i].crossing = ped.crossing;
      this._minimapList[i].x = ped.x;
      this._minimapList[i].z = ped.z;

      // Optional LOD: beyond 120m from player, stagger static-pose matrix writes every 4 frames
      let animateLimbs = true;
      let skipMatrixUpdate = false;
      if (hasPlayer && !ped.needsMatrixInit && ped.state < STATE_DIVE) {
        const pdx = ped.x - px;
        const pdz = ped.z - pz;
        if (pdx * pdx + pdz * pdz > this._lodDistSq) {
          animateLimbs = false;
          if (((i + this._frameCounter) & 3) !== 0) {
            skipMatrixUpdate = true;
          }
        }
      }

      if (!skipMatrixUpdate) {
        this._writePedMatrices(i, ped, animateLimbs);
        ped.needsMatrixInit = false;
      }
    }

    this._markAllMatricesDirty();
  }

  _updateWalk(ped, step) {
    if (ped.stateTimer > 0) {
      ped.stateTimer = Math.max(0, ped.stateTimer - step);
    }

    const dx = ped.targetX - ped.x;
    const dz = ped.targetZ - ped.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.45) {
      this._advanceToNextEdge(ped);
      return;
    }

    const ux = dx / dist;
    const uz = dz / dist;
    const speed = ped.baseSpeed;

    ped.vx = ux * speed;
    ped.vz = uz * speed;
    ped.x += ped.vx * step;
    ped.z += ped.vz * step;

    const targetYaw = Math.atan2(-ux, -uz);
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(targetYaw - ped.yaw), -7.5 * step, 7.5 * step)
    );
    ped.walkPhase += speed * 4.4 * step;
    ped.pitch = damp(ped.pitch, -0.04, 10, step);
    ped.roll = damp(ped.roll, 0, 10, step);

    // Opportunistic idle/chat on sidewalk mid-block (when cooldown expired)
    if (!ped.isCrosswalkEdge && dist > 8 && dist < 30 && ped.stateTimer <= 0) {
      // Join an existing nearby chatting ped or occasionally start an idle pause
      for (let j = 0; j < this._count; j++) {
        if (j === ped.id) continue;
        const other = this._peds[j];
        if (other.state === STATE_CHAT) {
          const cdx = other.x - ped.x;
          const cdz = other.z - ped.z;
          if (cdx * cdx + cdz * cdz < 6.25) {
            ped.state = STATE_CHAT;
            ped.stateTimer = 3.2 + this._rng() * 4.0;
            ped.chatTargetYaw = Math.atan2(-cdx, -cdz);
            ped.vx = 0;
            ped.vz = 0;
            return;
          }
        }
      }
      if (this._rng() < 0.12 * step) {
        ped.state = STATE_CHAT;
        ped.stateTimer = 2.5 + this._rng() * 4.0;
        ped.chatTargetYaw = ped.yaw + (this._rng() - 0.5) * 1.4;
        ped.vx = 0;
        ped.vz = 0;
      }
    }
  }

  _updateChat(ped, step) {
    ped.vx = 0;
    ped.vz = 0;
    ped.stateTimer -= step;
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(ped.chatTargetYaw - ped.yaw), -5.0 * step, 5.0 * step)
    );
    ped.walkPhase += step * 1.8; // Subtle idle breathing/head-nod phase
    ped.pitch = damp(ped.pitch, 0, 10, step);
    ped.roll = damp(ped.roll, 0, 10, step);

    if (ped.stateTimer <= 0) {
      ped.state = STATE_WALK;
      ped.stateTimer = 6.0 + this._rng() * 4.0; // Chat cooldown before pausing again
      const g = this._graph;
      this._setWalkEdgeTarget(ped, g.nodes[ped.currNodeIdx], g.nodes[ped.nextNodeIdx]);
    }
  }

  _updateWaitCurb(ped, step, carApproaching) {
    ped.vx = 0;
    ped.vz = 0;
    ped.waitElapsed += step;

    // Look toward zebra crosswalk
    const lookDx = ped.crossX[2] - ped.x;
    const lookDz = ped.crossZ[2] - ped.z;
    const targetYaw = Math.atan2(-lookDx, -lookDz);
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(targetYaw - ped.yaw), -7.0 * step, 7.0 * step)
    );
    ped.pitch = damp(ped.pitch, 0, 10, step);
    ped.roll = damp(ped.roll, 0, 10, step);

    // Proceed once minimum curb pause elapsed AND either road is clear or max wait reached
    if (ped.waitElapsed >= ped.stateTimer && (!carApproaching || ped.waitElapsed >= 2.2)) {
      ped.state = STATE_CROSS;
      ped.crossStep = 2;
      ped.targetX = ped.crossX[2];
      ped.targetZ = ped.crossZ[2];
    }
  }

  _updateCross(ped, step, carApproaching) {
    const dx = ped.targetX - ped.x;
    const dz = ped.targetZ - ped.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.38) {
      if (ped.crossStep === 1) {
        // Reached curb wait spot -> pause briefly and check traffic
        ped.state = STATE_WAIT_CURB;
        ped.waitElapsed = 0;
        ped.stateTimer = 0.25 + this._rng() * 0.55;
        return;
      }
      if (ped.crossStep < 5) {
        ped.crossStep++;
        ped.targetX = ped.crossX[ped.crossStep];
        ped.targetZ = ped.crossZ[ped.crossStep];
        return;
      }
      // Finished crosswalk -> advance onto destination block
      this._advanceToNextEdge(ped);
      return;
    }

    const ux = dx / dist;
    const uz = dz / dist;
    const hurryBoost = !ped.onSidewalk && carApproaching ? 2.15 : 1.0;
    const speed = ped.baseSpeed * hurryBoost;

    ped.vx = ux * speed;
    ped.vz = uz * speed;
    ped.x += ped.vx * step;
    ped.z += ped.vz * step;

    const targetYaw = Math.atan2(-ux, -uz);
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(targetYaw - ped.yaw), -8.5 * step, 8.5 * step)
    );
    ped.walkPhase += speed * 4.8 * step;
    ped.pitch = damp(ped.pitch, hurryBoost > 1 ? -0.14 : -0.04, 10, step);
    ped.roll = damp(ped.roll, 0, 10, step);
  }

  _updatePanic(ped, step) {
    ped.stateTimer -= step;
    const speed = 4.6 + (ped.id % 4) * 0.35;
    ped.vx = ped.panicDirX * speed;
    ped.vz = ped.panicDirZ * speed;
    ped.x += ped.vx * step;
    ped.z += ped.vz * step;

    const targetYaw = Math.atan2(-ped.panicDirX, -ped.panicDirZ);
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(targetYaw - ped.yaw), -12 * step, 12 * step)
    );
    ped.walkPhase += speed * 5.2 * step;
    ped.pitch = damp(ped.pitch, -0.22, 12, step);
    ped.roll = damp(ped.roll, 0, 12, step);

    if (ped.stateTimer <= 0) {
      this._beginReturnToSidewalk(ped);
    }
  }

  _updateDive(ped, step) {
    ped.stateTimer -= step;
    const groundY = this._graph.isOnSidewalk(ped.x, ped.z) ? this._graph.sidewalkHeight : 0;
    ped.vy -= 16.0 * step;
    ped.x += ped.vx * step;
    ped.z += ped.vz * step;
    ped.y += ped.vy * step;
    if (ped.y <= groundY) {
      ped.y = groundY;
      ped.vy = 0;
    }

    const targetYaw = Math.atan2(-ped.panicDirX, -ped.panicDirZ);
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(targetYaw - ped.yaw), -14 * step, 14 * step)
    );
    ped.pitch = damp(ped.pitch, -0.45, 14, step);
    ped.roll = damp(ped.roll, ped.sideSign * 0.25, 14, step);
    ped.walkPhase += 22.0 * step;

    if (ped.stateTimer <= 0) {
      ped.state = STATE_PANIC;
      ped.stateTimer = 2.0 + (ped.id % 3) * 0.4;
    }
  }

  _updateKnocked(ped, step) {
    ped.stateTimer += step;
    const g = this._graph;
    const groundY = g.isOnSidewalk(ped.x, ped.z) ? g.sidewalkHeight : 0;

    ped.vy -= 18.5 * step;
    ped.x += ped.vx * step;
    ped.z += ped.vz * step;
    ped.y += ped.vy * step;

    if (ped.y <= groundY) {
      ped.y = groundY;
      if (Math.abs(ped.vy) > 2.2) {
        ped.vy = -ped.vy * 0.24;
      } else {
        ped.vy = 0;
      }
      const friction = Math.exp(-7.5 * step);
      ped.vx *= friction;
      ped.vz *= friction;
      ped.tumblePitchRate *= Math.exp(-6.0 * step);
      ped.tumbleRollRate *= Math.exp(-6.0 * step);
      ped.tumbleYawRate *= Math.exp(-6.0 * step);
    }

    ped.pitch = normalizeAngle(ped.pitch + ped.tumblePitchRate * step);
    ped.roll = normalizeAngle(ped.roll + ped.tumbleRollRate * step);
    ped.yaw = normalizeAngle(ped.yaw + ped.tumbleYawRate * step);

    const hSpeed = Math.hypot(ped.vx, ped.vz);
    if (ped.y <= groundY + 0.02 && ped.vy === 0 && (hSpeed < 0.55 || ped.stateTimer > 1.3)) {
      ped.state = STATE_LYING;
      ped.stateTimer = 2.2 + (ped.id % 4) * 0.2; // 2.2..2.8s lying on ground
      ped.vx = 0;
      ped.vz = 0;
      // Settle cleanly flat onto back/chest
      ped.pitch = ped.pitch >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      ped.roll = 0;
    }
  }

  _updateLying(ped, step) {
    ped.stateTimer -= step;
    const groundY = this._graph.isOnSidewalk(ped.x, ped.z) ? this._graph.sidewalkHeight : 0;
    ped.y = damp(ped.y, groundY, 12, step);
    ped.roll = damp(ped.roll, 0, 8, step);

    if (ped.stateTimer <= 0) {
      ped.state = STATE_GETTING_UP;
      ped.stateTimer = 0.55;
    }
  }

  _updateGettingUp(ped, step) {
    ped.stateTimer -= step;
    const groundY = this._graph.isOnSidewalk(ped.x, ped.z) ? this._graph.sidewalkHeight : 0;
    ped.y = damp(ped.y, groundY, 14, step);
    ped.pitch = damp(ped.pitch, 0, 8, step);
    ped.roll = damp(ped.roll, 0, 8, step);

    if (ped.stateTimer <= 0) {
      ped.pitch = 0;
      ped.roll = 0;
      ped.hitCooldown = Math.max(ped.hitCooldown, 1.5);
      this._beginReturnToSidewalk(ped);
    }
  }

  _beginReturnToSidewalk(ped) {
    this._graph.findNearestRingRecovery(ped.x, ped.z, this._tmpRecovery);
    ped.targetX = this._tmpRecovery.tx;
    ped.targetZ = this._tmpRecovery.tz;
    ped.currNodeIdx = this._tmpRecovery.currNodeIdx;
    ped.nextNodeIdx = this._tmpRecovery.nextNodeIdx;
    ped.destNodeIdx = this._pickRandomDest(ped.nextNodeIdx);
    ped.isCrosswalkEdge = false;
    ped.state = STATE_RETURN_SIDEWALK;
  }

  _updateReturnSidewalk(ped, step) {
    const dx = ped.targetX - ped.x;
    const dz = ped.targetZ - ped.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.45) {
      ped.state = STATE_WALK;
      const g = this._graph;
      this._setWalkEdgeTarget(ped, g.nodes[ped.currNodeIdx], g.nodes[ped.nextNodeIdx]);
      return;
    }

    const ux = dx / dist;
    const uz = dz / dist;
    const speed = ped.onSidewalk ? ped.baseSpeed * 1.15 : ped.baseSpeed * 1.85;
    ped.vx = ux * speed;
    ped.vz = uz * speed;
    ped.x += ped.vx * step;
    ped.z += ped.vz * step;

    const targetYaw = Math.atan2(-ux, -uz);
    ped.yaw = normalizeAngle(
      ped.yaw + clamp(normalizeAngle(targetYaw - ped.yaw), -8.0 * step, 8.0 * step)
    );
    ped.walkPhase += speed * 4.6 * step;
    ped.pitch = damp(ped.pitch, -0.06, 10, step);
    ped.roll = damp(ped.roll, 0, 10, step);
  }

  _writePedMatrices(idx, ped, animateLimbs) {
    const hs = ped.heightScale;
    const ws = ped.widthScale;
    const bodyDummy = this._bodyDummy;
    const partDummy = this._partDummy;
    const worldMat = this._worldMat;

    // Pelvis height keeps soles at ped.y when upright and torso flush when lying flat
    const uprightFrac = Math.abs(Math.cos(ped.pitch)) * Math.abs(Math.cos(ped.roll));
    const isMoving =
      ped.state === STATE_WALK ||
      ped.state === STATE_CROSS ||
      ped.state === STATE_PANIC ||
      ped.state === STATE_RETURN_SIDEWALK;

    let legSwing = 0;
    let armSwing = 0;
    let bobY = 0;
    let headYaw = 0;
    let armOutZ = 0;

    if (animateLimbs) {
      if (isMoving) {
        const amp = ped.state === STATE_PANIC ? 0.92 : ped.hurry ? 0.78 : 0.52;
        const s = Math.sin(ped.walkPhase);
        legSwing = s * amp;
        armSwing = -s * amp * 0.8;
        bobY = Math.abs(Math.cos(ped.walkPhase)) * 0.04;
        if (ped.state === STATE_PANIC) {
          armOutZ = 0.35; // Raised arms when fleeing
          armSwing -= 0.45;
        }
      } else if (ped.state === STATE_CHAT) {
        headYaw = Math.sin(ped.walkPhase) * 0.22;
        armSwing = Math.sin(ped.walkPhase * 1.3) * 0.14;
        armOutZ = 0.08;
      } else if (ped.state === STATE_DIVE) {
        legSwing = -0.55;
        armSwing = 1.1;
        armOutZ = 0.4;
      } else if (ped.state === STATE_KNOCKED || ped.state === STATE_LYING) {
        legSwing = ped.sideSign * 0.28;
        armSwing = -ped.sideSign * 0.45;
        armOutZ = 0.45;
      }
    }

    const pelvisY = 0.14 + (0.8 * hs - 0.14) * uprightFrac + bobY * uprightFrac;
    bodyDummy.position.set(ped.x, ped.y + pelvisY, ped.z);
    bodyDummy.rotation.set(ped.pitch, ped.yaw, ped.roll);
    bodyDummy.scale.set(ws, hs, ws);
    bodyDummy.updateMatrix();
    const bodyMat = bodyDummy.matrix;

    // 1. Torso
    partDummy.position.set(0, 0.29, 0);
    partDummy.rotation.set(0, 0, 0);
    partDummy.scale.set(1, 1, 1);
    partDummy.updateMatrix();
    worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
    this._torsoMesh.setMatrixAt(idx, worldMat);

    // 2. Head
    partDummy.position.set(0, 0.73, 0);
    partDummy.rotation.set(0, headYaw, 0);
    partDummy.scale.set(1, 1, 1);
    partDummy.updateMatrix();
    worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
    this._headMesh.setMatrixAt(idx, worldMat);

    // 3. Left & Right Legs (hip pivot at local y = 0)
    partDummy.position.set(-0.105, 0, 0);
    partDummy.rotation.set(legSwing, 0, 0);
    partDummy.scale.set(1, 1, 1);
    partDummy.updateMatrix();
    worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
    this._legMesh.setMatrixAt(idx * 2, worldMat);

    partDummy.position.set(0.105, 0, 0);
    partDummy.rotation.set(-legSwing, 0, 0);
    partDummy.updateMatrix();
    worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
    this._legMesh.setMatrixAt(idx * 2 + 1, worldMat);

    // 4. Left & Right Arms (shoulder pivot at local y = 0.54)
    partDummy.position.set(-0.265, 0.54, 0);
    partDummy.rotation.set(armSwing, 0, -armOutZ);
    partDummy.scale.set(1, 1, 1);
    partDummy.updateMatrix();
    worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
    this._armMesh.setMatrixAt(idx * 2, worldMat);

    partDummy.position.set(0.265, 0.54, 0);
    partDummy.rotation.set(-armSwing, 0, armOutZ);
    partDummy.updateMatrix();
    worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
    this._armMesh.setMatrixAt(idx * 2 + 1, worldMat);

    // 5. Optional glowing visor (attached to head yaw, facing -Z)
    if (ped.hasVisor) {
      const cosH = Math.cos(headYaw);
      const sinH = Math.sin(headYaw);
      partDummy.position.set(-0.105 * sinH, 0.75, -0.105 * cosH);
      partDummy.rotation.set(0, headYaw, 0);
      partDummy.scale.set(1, 1, 1);
      partDummy.updateMatrix();
      worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
      this._visorMesh.setMatrixAt(idx, worldMat);
    } else if (ped.needsMatrixInit) {
      this._visorMesh.setMatrixAt(idx, this._zeroMat);
    }

    // 6. Optional glowing cyber-jacket trim / collar
    if (ped.hasAccent) {
      partDummy.position.set(0, 0.51, 0);
      partDummy.rotation.set(0, 0, 0);
      partDummy.scale.set(1, 1, 1);
      partDummy.updateMatrix();
      worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
      this._accentMesh.setMatrixAt(idx, worldMat);
    } else if (ped.needsMatrixInit) {
      this._accentMesh.setMatrixAt(idx, this._zeroMat);
    }

    // 7. Optional backpack / tech-pack on back (+Z)
    if (ped.hasPack) {
      partDummy.position.set(0, 0.33, 0.16);
      partDummy.rotation.set(0, 0, 0);
      partDummy.scale.set(1, 1, 1);
      partDummy.updateMatrix();
      worldMat.multiplyMatrices(bodyMat, partDummy.matrix);
      this._packMesh.setMatrixAt(idx, worldMat);
    } else if (ped.needsMatrixInit) {
      this._packMesh.setMatrixAt(idx, this._zeroMat);
    }
  }

  /**
   * Resets all pedestrians cleanly to fresh sidewalk positions away from player spawn.
   */
  reset() {
    this._threatCount = 0;
    if (this._count === 0) return;
    this._rng = createRng(this._seed);
    this._spawnAll();
  }

  /**
   * Removes InstancedMeshes from the scene and frees GPU geometries and materials.
   */
  dispose() {
    if (this._scene && typeof this._scene.remove === 'function') {
      this._scene.remove(this._group);
    }
    for (let i = 0; i < this._meshes.length; i++) {
      if (typeof this._meshes[i].dispose === 'function') {
        this._meshes[i].dispose();
      }
    }
    for (let i = 0; i < this._geometries.length; i++) {
      this._geometries[i].dispose();
    }
    for (let i = 0; i < this._materials.length; i++) {
      this._materials[i].dispose();
    }
    this._meshes.length = 0;
    this._geometries.length = 0;
    this._materials.length = 0;
    this._visorMat = null;
    this._accentMat = null;
  }
}
