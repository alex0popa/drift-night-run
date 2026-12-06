import { CITY_CONFIG } from '../../engine/state.js';

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function headingFromDir(dx, dz) {
  return Math.atan2(-dx, -dz);
}

/**
 * Fast 2D segment-vs-AABB intersection check (slab method).
 * Used for both police line-of-sight occlusion and AI lane re-anchoring.
 */
export function segmentIntersectsAABB(ax, az, bx, bz, box) {
  const dx = bx - ax;
  const dz = bz - az;
  let tmin = 0.0;
  let tmax = 1.0;

  if (Math.abs(dx) < 1e-8) {
    if (ax <= box.minX || ax >= box.maxX) return false;
  } else {
    const invD = 1.0 / dx;
    let t1 = (box.minX - ax) * invD;
    let t2 = (box.maxX - ax) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  if (Math.abs(dz) < 1e-8) {
    if (az <= box.minZ || az >= box.maxZ) return false;
  } else {
    const invD = 1.0 / dz;
    let t1 = (box.minZ - az) * invD;
    let t2 = (box.maxZ - az) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  return tmax > 0.0 && tmin < 1.0;
}

/**
 * Checks whether the 2D line of sight between (ax, az) and (bx, bz) is clear
 * of all city block colliders. Zero heap allocations.
 */
export function hasLineOfSight(ax, az, bx, bz, city) {
  if (!city) return true;
  if (typeof city.hasLineOfSight === 'function') {
    return city.hasLineOfSight(ax, az, bx, bz);
  }
  if (!Array.isArray(city.colliders) || city.colliders.length === 0) {
    return true;
  }
  const colliders = city.colliders;
  for (let i = 0; i < colliders.length; i++) {
    const box = colliders[i];
    if (box.type === 'wall') continue;
    if (segmentIntersectsAABB(ax, az, bx, bz, box)) {
      return false;
    }
  }
  return true;
}

const INTERSECTION_HALF_SPAN = (CITY_CONFIG.ROAD_WIDTH || 16) * 0.5; // 8m

/**
 * Pre-indexed road graph with zero-allocation BFS, directed lane geometry,
 * quadratic Bezier intersection turn arcs, and off-lane re-anchoring.
 */
export class RoadGraph {
  /**
   * @param {object} city
   */
  constructor(city) {
    this.city = city;
    this.nodes = [];
    this.idToIndex = new Map();
    this.edges = []; // All directed edges { fromIdx, toIdx, ux, uz, rx, rz, len }
    this.adjEdges = []; // Per-node outgoing edge objects

    this._build(city);

    const n = this.nodes.length;
    this._bfsQueue = new Int16Array(Math.max(1, n));
    this._bfsCameFrom = new Int16Array(Math.max(1, n));
    this._bfsStamp = new Int32Array(Math.max(1, n));
    this._bfsToken = 1;
  }

  _build(city) {
    let rawNodes = [];
    if (city) {
      if (Array.isArray(city.roadIntersections) && city.roadIntersections.length > 0) {
        rawNodes = city.roadIntersections;
      } else if (city.roadNodes && typeof city.roadNodes.values === 'function') {
        rawNodes = Array.from(city.roadNodes.values());
      } else if (city.roadNodes && typeof city.roadNodes === 'object') {
        rawNodes = Object.values(city.roadNodes);
      }
    }

    for (let i = 0; i < rawNodes.length; i++) {
      const rn = rawNodes[i];
      if (!rn || typeof rn.x !== 'number' || typeof rn.z !== 'number') continue;
      const idx = this.nodes.length;
      this.idToIndex.set(rn.id, idx);
      this.nodes.push({
        idx,
        id: rn.id,
        ix: rn.ix ?? 0,
        iz: rn.iz ?? 0,
        x: rn.x,
        z: rn.z,
        maxWidth: rn.maxWidth || CITY_CONFIG.ROAD_WIDTH,
        neighbors: Array.isArray(rn.neighbors) ? rn.neighbors.slice() : [],
        neighborWidths: Array.isArray(rn.neighborWidths) ? rn.neighborWidths.slice() : null,
        neighborIndices: [],
      });
      this.adjEdges.push([]);
    }

    for (let i = 0; i < this.nodes.length; i++) {
      const u = this.nodes[i];
      for (let j = 0; j < u.neighbors.length; j++) {
        const vIdx = this.idToIndex.get(u.neighbors[j]);
        if (vIdx === undefined || vIdx === i) continue;
        const v = this.nodes[vIdx];
        const dx = v.x - u.x;
        const dz = v.z - u.z;
        const len = Math.hypot(dx, dz) || 1;
        const ux = dx / len;
        const uz = dz / len;
        const rx = -uz;
        const rz = ux;
        const edgeWidth =
          u.neighborWidths && typeof u.neighborWidths[j] === 'number'
            ? u.neighborWidths[j]
            : Math.min(u.maxWidth || CITY_CONFIG.ROAD_WIDTH, v.maxWidth || CITY_CONFIG.ROAD_WIDTH);
        const edge = {
          fromIdx: i,
          toIdx: vIdx,
          ux,
          uz,
          rx,
          rz,
          len,
          width: edgeWidth,
          midX: (u.x + v.x) * 0.5,
          midZ: (u.z + v.z) * 0.5,
        };
        u.neighborIndices.push(vIdx);
        this.edges.push(edge);
        this.adjEdges[i].push(edge);
      }
    }
  }

  getNodeCount() {
    return this.nodes.length;
  }

  getNode(idx) {
    return idx >= 0 && idx < this.nodes.length ? this.nodes[idx] : null;
  }

  getEdge(fromIdx, toIdx) {
    if (fromIdx < 0 || fromIdx >= this.nodes.length) return null;
    const out = this.adjEdges[fromIdx];
    for (let i = 0; i < out.length; i++) {
      if (out[i].toIdx === toIdx) return out[i];
    }
    return null;
  }

  findNearestNodeIndex(x, z) {
    let bestIdx = -1;
    let bestD2 = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const dx = n.x - x;
      const dz = n.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  /**
   * Zero-allocation BFS returning the immediate next node index from startIdx toward goalIdx.
   */
  findNextNodeIndex(startIdx, goalIdx) {
    if (startIdx < 0 || goalIdx < 0) return -1;
    if (startIdx === goalIdx) return goalIdx;

    this._bfsToken += 1;
    if (this._bfsToken > 2000000000) {
      this._bfsStamp.fill(0);
      this._bfsToken = 1;
    }
    const token = this._bfsToken;

    const queue = this._bfsQueue;
    const cameFrom = this._bfsCameFrom;
    const stamp = this._bfsStamp;

    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;
    stamp[startIdx] = token;
    cameFrom[startIdx] = -1;

    let found = false;
    while (head < tail) {
      const curr = queue[head++];
      if (curr === goalIdx) {
        found = true;
        break;
      }
      const neighbors = this.nodes[curr].neighborIndices;
      for (let i = 0; i < neighbors.length; i++) {
        const nxt = neighbors[i];
        if (stamp[nxt] !== token) {
          stamp[nxt] = token;
          cameFrom[nxt] = curr;
          queue[tail++] = nxt;
        }
      }
    }

    if (!found) return -1;
    let step = goalIdx;
    let prev = cameFrom[step];
    while (prev !== -1 && prev !== startIdx) {
      step = prev;
      prev = cameFrom[step];
    }
    return step;
  }

  /**
   * Picks next node index exiting targetIdx when arriving from prevIdx.
   */
  pickNextNeighborIndex(prevIdx, currIdx, straightBias = 0.55) {
    const curr = this.getNode(currIdx);
    if (!curr || curr.neighborIndices.length === 0) return -1;
    const neighbors = curr.neighborIndices;
    if (neighbors.length === 1) return neighbors[0];

    const prev = this.getNode(prevIdx);
    let inUx = 0;
    let inUz = -1;
    if (prev) {
      const dx = curr.x - prev.x;
      const dz = curr.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      inUx = dx / len;
      inUz = dz / len;
    }

    // Never pick U-turn back to prevIdx unless no other neighbor exists
    if (prev && Math.random() < straightBias) {
      let bestIdx = -1;
      let bestDot = -2;
      for (let i = 0; i < neighbors.length; i++) {
        const candIdx = neighbors[i];
        if (candIdx === prevIdx) continue;
        const cand = this.nodes[candIdx];
        const cdx = cand.x - curr.x;
        const cdz = cand.z - curr.z;
        const clen = Math.hypot(cdx, cdz) || 1;
        const dot = (cdx / clen) * inUx + (cdz / clen) * inUz;
        if (dot > bestDot) {
          bestDot = dot;
          bestIdx = candIdx;
        }
      }
      if (bestIdx !== -1) return bestIdx;
    }

    // Random non-U-turn choice
    const nonBackCount =
      prevIdx >= 0 && neighbors.includes(prevIdx) ? neighbors.length - 1 : neighbors.length;
    if (nonBackCount <= 0) return neighbors[0];

    let pick = Math.floor(Math.random() * nonBackCount);
    for (let i = 0; i < neighbors.length; i++) {
      if (neighbors[i] === prevIdx) continue;
      if (pick === 0) return neighbors[i];
      pick--;
    }
    return neighbors[0];
  }

  /**
   * Computes quadratic Bezier intersection turn geometry (written into `out`).
   * Connects incoming right-hand lane exit to outgoing right-hand lane entry.
   */
  computeIntersectionArc(prevIdx, currIdx, nextIdx, laneOffset, out) {
    const curr = this.getNode(currIdx);
    const inEdge = this.getEdge(prevIdx, currIdx);
    const outEdge = this.getEdge(currIdx, nextIdx);
    if (!curr || !inEdge || !outEdge) return false;

    const rInt = Math.min(INTERSECTION_HALF_SPAN, inEdge.len * 0.35, outEdge.len * 0.35);

    out.p0x = curr.x - inEdge.ux * rInt + inEdge.rx * laneOffset;
    out.p0z = curr.z - inEdge.uz * rInt + inEdge.rz * laneOffset;

    out.p2x = curr.x + outEdge.ux * rInt + outEdge.rx * laneOffset;
    out.p2z = curr.z + outEdge.uz * rInt + outEdge.rz * laneOffset;

    const dot = inEdge.ux * outEdge.ux + inEdge.uz * outEdge.uz;
    out.dot = dot;
    if (dot > 0.7) {
      // Straight through intersection
      out.p1x = curr.x + inEdge.rx * laneOffset;
      out.p1z = curr.z + inEdge.rz * laneOffset;
      out.arcLen = Math.hypot(out.p2x - out.p0x, out.p2z - out.p0z) || 1;
    } else if (dot < -0.7) {
      // Rare U-turn fallback
      out.p1x = curr.x + inEdge.ux * 2.0;
      out.p1z = curr.z + inEdge.uz * 2.0;
      out.arcLen = Math.max(
        4.0,
        Math.hypot(out.p1x - out.p0x, out.p1z - out.p0z) +
          Math.hypot(out.p2x - out.p1x, out.p2z - out.p1z)
      );
    } else {
      // 90-degree turn: exact tangent intersection of incoming & outgoing lanes
      out.p1x = curr.x + (inEdge.rx + outEdge.rx) * laneOffset;
      out.p1z = curr.z + (inEdge.rz + outEdge.rz) * laneOffset;
      const chord =
        Math.hypot(out.p1x - out.p0x, out.p1z - out.p0z) +
        Math.hypot(out.p2x - out.p1x, out.p2z - out.p1z);
      out.arcLen = Math.max(4.0, chord * 0.85);
    }

    out.outUx = outEdge.ux;
    out.outUz = outEdge.uz;
    return true;
  }

  evalBezier(arc, t, outPos) {
    const u = 1 - t;
    const uu = u * u;
    const tt = t * t;
    const tu2 = 2 * u * t;
    outPos.x = uu * arc.p0x + tu2 * arc.p1x + tt * arc.p2x;
    outPos.z = uu * arc.p0z + tu2 * arc.p1z + tt * arc.p2z;
  }

  /**
   * Finds closest parameter t in [minT, 1] on the quadratic Bezier arc. Zero heap allocations.
   */
  findClosestArcT(arc, x, z, minT = 0) {
    let bestT = minT;
    let bestD2 = Infinity;
    const steps = 10;
    const span = 1 - minT;
    for (let i = 0; i <= steps; i++) {
      const t = minT + (span * i) / steps;
      const u = 1 - t;
      const bx = u * u * arc.p0x + 2 * u * t * arc.p1x + t * t * arc.p2x;
      const bz = u * u * arc.p0z + 2 * u * t * arc.p1z + t * t * arc.p2z;
      const dx = bx - x;
      const dz = bz - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestT = t;
      }
    }
    return bestT;
  }

  /**
   * Re-anchors an off-lane or post-stun vehicle onto the best road segment & travel direction.
   * Prioritizes unobstructed line-of-sight to the lane, proximity, and heading alignment.
   */
  reanchor(x, z, heading, laneOffset, out) {
    if (this.edges.length === 0) return false;

    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);

    let bestScore = Infinity;
    let bestEdge = null;
    let bestS = 0;
    let bestNextIdx = -1;

    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      const u = this.nodes[e.fromIdx];
      // Quick bounding filter (~95m from segment midpoint)
      if (Math.abs(x - e.midX) > 95 || Math.abs(z - e.midZ) > 95) continue;

      const laneStartX = u.x + e.rx * laneOffset;
      const laneStartZ = u.z + e.rz * laneOffset;
      const relX = x - laneStartX;
      const relZ = z - laneStartZ;

      const sRaw = relX * e.ux + relZ * e.uz;
      const pad = Math.min(INTERSECTION_HALF_SPAN * 0.5, e.len * 0.45);
      const sClamped = clamp(sRaw, pad, e.len - pad);
      const projX = laneStartX + e.ux * sClamped;
      const projZ = laneStartZ + e.uz * sClamped;

      const distToLane = Math.hypot(x - projX, z - projZ);
      const outOfSeg = sRaw < 0 ? -sRaw : sRaw > e.len ? sRaw - e.len : 0;

      // Heading alignment: prefer lane traveling in roughly the same direction
      const alignDot = fx * e.ux + fz * e.uz; // -1..1
      const alignPenalty = (1 - alignDot) * 4.5;

      // Strong penalty if blocked by a building collider between vehicle and lane point
      const clear = hasLineOfSight(x, z, projX, projZ, this.city);
      const blockPenalty = clear ? 0 : 120;

      const score = distToLane + outOfSeg * 0.8 + alignPenalty + blockPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestEdge = e;
        bestS = sRaw;
      }
    }

    if (!bestEdge) {
      bestEdge = this.edges[0];
      bestS = bestEdge.len * 0.5;
    }

    // If re-anchored right at the end of a segment, advance into next outgoing edge aligned with heading
    let fromIdx = bestEdge.fromIdx;
    let toIdx = bestEdge.toIdx;
    if (bestS > bestEdge.len - INTERSECTION_HALF_SPAN) {
      const candOut = this.adjEdges[toIdx];
      let chosen = null;
      let bestAlign = -2;
      for (let i = 0; i < candOut.length; i++) {
        const ce = candOut[i];
        if (ce.toIdx === fromIdx) continue;
        const align = fx * ce.ux + fz * ce.uz;
        if (align > bestAlign) {
          bestAlign = align;
          chosen = ce;
        }
      }
      if (chosen) {
        fromIdx = chosen.fromIdx;
        toIdx = chosen.toIdx;
      }
    }

    bestNextIdx = this.pickNextNeighborIndex(fromIdx, toIdx, 0.55);
    out.fromIdx = fromIdx;
    out.toIdx = toIdx;
    out.nextIdx = bestNextIdx;
    out.inArc = false;
    out.arcT = 0;
    return true;
  }
}
