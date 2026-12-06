#!/usr/bin/env node
/**
 * Offline OpenStreetMap extractor for Ghisalba (BG), Italy.
 * Fetches real roads, buildings, river/water, and parks via Overpass API,
 * simplifies and adapts them for arcade 60 FPS driving, and writes
 * src/world/maps/ghisalbaData.js.
 *
 * Usage: node scripts/fetch-ghisalba-osm.mjs
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(__dirname, '../src/world/maps/ghisalbaData.js');

// Ghisalba (BG) center: Piazza Garibaldi / Chiesa di San Lorenzo
const LAT0 = 45.5956;
const LON0 = 9.759;
const EARTH_R = 6378137;
const COS_LAT0 = Math.cos((LAT0 * Math.PI) / 180);

// 2.6 km x 2.6 km playable area (covers entire Ghisalba urban core, SS498, SP98,
// industrial area, Serio river & surrounding countryside)
const HALF_SIZE = 1300;
const PLAYABLE_LIMIT = HALF_SIZE - 20;

const D_LAT = (HALF_SIZE / EARTH_R) * (180 / Math.PI);
const D_LON = (HALF_SIZE / (EARTH_R * COS_LAT0)) * (180 / Math.PI);

const BBOX = {
  south: Number((LAT0 - D_LAT).toFixed(6)),
  west: Number((LON0 - D_LON).toFixed(6)),
  north: Number((LAT0 + D_LAT).toFixed(6)),
  east: Number((LON0 + D_LON).toFixed(6)),
};

const OVERPASS_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const ROAD_WIDTHS = {
  primary: 10.5,
  primary_link: 9.0,
  secondary: 9.5,
  secondary_link: 8.5,
  tertiary: 8.5,
  tertiary_link: 7.5,
  unclassified: 7.5,
  residential: 6.8,
  living_street: 5.5,
};

const ROAD_PRIORITY = {
  primary: 5,
  primary_link: 4,
  secondary: 4,
  secondary_link: 3,
  tertiary: 3,
  tertiary_link: 2,
  unclassified: 2,
  residential: 1,
  living_street: 1,
};

function project(lat, lon) {
  const x = (((lon - LON0) * Math.PI) / 180) * EARTH_R * COS_LAT0;
  const z = -(((lat - LAT0) * Math.PI) / 180) * EARTH_R;
  return [x, z];
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function dist2D(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

function pointToSegmentDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function douglasPeucker(pts, epsilon) {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let maxIdx = 0;
  const [ax, az] = pts[0];
  const [bx, bz] = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(pts[i][0], pts[i][1], ax, az, bx, bz);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = douglasPeucker(pts.slice(0, maxIdx + 1), epsilon);
    const right = douglasPeucker(pts.slice(maxIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[pts.length - 1]];
}

async function fetchOverpass() {
  const b = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;
  const query = `
[out:json][timeout:60];
(
  way["highway"~"^(primary|secondary|tertiary|unclassified|residential|living_street|primary_link|secondary_link|tertiary_link)$"](${b});
  way["building"](${b});
  node["amenity"~"^(place_of_worship|post_office|school|kindergarten|fast_food|restaurant|cafe|bar|pharmacy|bank|community_centre|townhall)$"](${b});
  node["shop"](${b});
  way["amenity"~"^(place_of_worship|post_office|school|kindergarten|fast_food|restaurant|cafe|bar|pharmacy|bank|community_centre|townhall)$"](${b});
  way["shop"](${b});
  way["waterway"~"^(river|riverbank|stream|canal)$"](${b});
  way["natural"="water"](${b});
  way["landuse"~"^(forest|meadow|grass|recreation_ground|village_green|industrial|commercial)$"](${b});
  way["leisure"="park"](${b});
);
(._;>;);
out body;
`;

  let lastErr = null;
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      console.log(`Querying Overpass: ${url} ...`);
      const res = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(25000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'NeonDriftNightRun-OSM-Extractor/1.0',
        },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const json = await res.json();
      if (!Array.isArray(json.elements) || json.elements.length === 0) {
        throw new Error('Empty Overpass response');
      }
      console.log(`Received ${json.elements.length} OSM elements.`);
      return json;
    } catch (err) {
      console.warn(`Failed ${url}: ${err.message}`);
      lastErr = err;
    }
  }
  throw lastErr || new Error('All Overpass endpoints failed');
}

function buildRoadGraph(ways, nodeCoords) {
  // 1. Collect raw road polylines clipped to playable area
  const rawPolylines = [];
  for (const w of ways) {
    const hw = w.tags?.highway;
    if (!hw || !ROAD_WIDTHS[hw]) continue;
    const pts = [];
    for (const nid of w.nodes || []) {
      const c = nodeCoords.get(nid);
      if (!c) continue;
      if (Math.abs(c[0]) <= PLAYABLE_LIMIT && Math.abs(c[1]) <= PLAYABLE_LIMIT) {
        pts.push({ nid, x: c[0], z: c[1] });
      }
    }
    if (pts.length >= 2) {
      rawPolylines.push({
        hw,
        width: ROAD_WIDTHS[hw],
        priority: ROAD_PRIORITY[hw],
        name: w.tags?.name || '',
        pts,
      });
    }
  }

  // 2. Count OSM node occurrences to preserve true junctions during Douglas-Peucker
  const nidCount = new Map();
  for (const pl of rawPolylines) {
    for (let i = 0; i < pl.pts.length; i++) {
      const nid = pl.pts[i].nid;
      nidCount.set(nid, (nidCount.get(nid) || 0) + (i === 0 || i === pl.pts.length - 1 ? 2 : 1));
    }
  }

  // 3. Simplify segments between junctions and subdivide overly long edges (> 120m)
  const rawNodes = []; // { x, z }
  const rawEdges = []; // { a, b, width, hw, priority, name }
  const osmIdToRawIdx = new Map();

  function getOrCreateNode(x, z, osmId = null) {
    if (osmId !== null && osmIdToRawIdx.has(osmId)) {
      return osmIdToRawIdx.get(osmId);
    }
    const idx = rawNodes.length;
    rawNodes.push({ x, z });
    if (osmId !== null) osmIdToRawIdx.set(osmId, idx);
    return idx;
  }

  for (const pl of rawPolylines) {
    // Split polyline at every junction node
    let segStart = 0;
    for (let i = 1; i < pl.pts.length; i++) {
      const isEnd = i === pl.pts.length - 1;
      const isJunction = (nidCount.get(pl.pts[i].nid) || 0) > 1;
      if (isEnd || isJunction) {
        const sub = pl.pts.slice(segStart, i + 1);
        const simplified = douglasPeucker(
          sub.map((p) => [p.x, p.z]),
          3.8
        );

        // Subdivide any segment > 115m so roadGraph has regular waypoints
        const finalPts = [simplified[0]];
        for (let k = 1; k < simplified.length; k++) {
          const [ax, az] = simplified[k - 1];
          const [bx, bz] = simplified[k];
          const len = dist2D(ax, az, bx, bz);
          if (len > 115) {
            const steps = Math.ceil(len / 95);
            for (let s = 1; s < steps; s++) {
              const t = s / steps;
              finalPts.push([ax + (bx - ax) * t, az + (bz - az) * t]);
            }
          }
          finalPts.push(simplified[k]);
        }

        const startIdx = getOrCreateNode(sub[0].x, sub[0].z, sub[0].nid);
        const endIdx = getOrCreateNode(
          sub[sub.length - 1].x,
          sub[sub.length - 1].z,
          sub[sub.length - 1].nid
        );

        let prevIdx = startIdx;
        for (let k = 1; k < finalPts.length; k++) {
          const currIdx =
            k === finalPts.length - 1
              ? endIdx
              : getOrCreateNode(finalPts[k][0], finalPts[k][1], null);
          if (prevIdx !== currIdx) {
            rawEdges.push({
              a: prevIdx,
              b: currIdx,
              width: pl.width,
              hw: pl.hw,
              priority: pl.priority,
              name: pl.name,
            });
          }
          prevIdx = currIdx;
        }
        segStart = i;
      }
    }
  }

  // 4. Cluster/merge nodes within MERGE_DIST (20m) using union-find
  const MERGE_DIST = 20;
  const parent = new Int32Array(rawNodes.length);
  for (let i = 0; i < rawNodes.length; i++) parent[i] = i;
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Spatial bucket for fast node merging
  const cell = MERGE_DIST;
  const buckets = new Map();
  for (let i = 0; i < rawNodes.length; i++) {
    const cx = Math.floor(rawNodes[i].x / cell);
    const cz = Math.floor(rawNodes[i].z / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const key = `${cx + dx},${cz + dz}`;
        const list = buckets.get(key);
        if (!list) continue;
        for (const j of list) {
          if (dist2D(rawNodes[i].x, rawNodes[i].z, rawNodes[j].x, rawNodes[j].z) < MERGE_DIST) {
            union(i, j);
          }
        }
      }
    }
    const ownKey = `${cx},${cz}`;
    if (!buckets.has(ownKey)) buckets.set(ownKey, []);
    buckets.get(ownKey).push(i);
  }

  // Compute cluster centroids
  const clusterAcc = new Map();
  for (let i = 0; i < rawNodes.length; i++) {
    const r = find(i);
    let acc = clusterAcc.get(r);
    if (!acc) {
      acc = { sx: 0, sz: 0, count: 0 };
      clusterAcc.set(r, acc);
    }
    acc.sx += rawNodes[i].x;
    acc.sz += rawNodes[i].z;
    acc.count += 1;
  }

  const rootToNewIdx = new Map();
  const nodes = [];
  for (const [r, acc] of clusterAcc.entries()) {
    rootToNewIdx.set(r, nodes.length);
    nodes.push({
      x: round1(acc.sx / acc.count),
      z: round1(acc.sz / acc.count),
      adj: new Map(), // neighborIdx -> { width, hw, priority, name }
    });
  }

  // Remap edges, drop self-loops, keep highest-priority road metadata on parallel edges
  for (const e of rawEdges) {
    const u = rootToNewIdx.get(find(e.a));
    const v = rootToNewIdx.get(find(e.b));
    if (u === undefined || v === undefined || u === v) continue;
    const len = dist2D(nodes[u].x, nodes[u].z, nodes[v].x, nodes[v].z);
    if (len < 12) continue;

    const existing = nodes[u].adj.get(v);
    if (!existing || e.priority > existing.priority) {
      const meta = { width: e.width, hw: e.hw, priority: e.priority, name: e.name };
      nodes[u].adj.set(v, meta);
      nodes[v].adj.set(u, meta);
    }
  }

  // 5. Keep largest connected component
  const compId = new Int32Array(nodes.length).fill(-1);
  let bestComp = -1;
  let bestSize = 0;
  let compCounter = 0;

  for (let i = 0; i < nodes.length; i++) {
    if (compId[i] !== -1 || nodes[i].adj.size === 0) continue;
    const cid = compCounter++;
    const queue = [i];
    compId[i] = cid;
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const nxt of nodes[curr].adj.keys()) {
        if (compId[nxt] === -1) {
          compId[nxt] = cid;
          queue.push(nxt);
        }
      }
    }
    if (queue.length > bestSize) {
      bestSize = queue.length;
      bestComp = cid;
    }
  }

  // 6. Keep dead-end streets! Only drop completely isolated nodes (degree 0)
  const active = new Uint8Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    if (compId[i] === bestComp) active[i] = 1;
  }

  // Re-index compactly
  const oldToFinal = new Map();
  const finalNodes = [];
  for (let i = 0; i < nodes.length; i++) {
    if (!active[i]) continue;
    oldToFinal.set(i, finalNodes.length);
    finalNodes.push({
      id: `g_${finalNodes.length}`,
      x: nodes[i].x,
      z: nodes[i].z,
      neighbors: [],
    });
  }

  const finalSegments = [];
  for (let i = 0; i < nodes.length; i++) {
    if (!active[i]) continue;
    const u = oldToFinal.get(i);
    for (const [j, meta] of nodes[i].adj.entries()) {
      if (!active[j]) continue;
      const v = oldToFinal.get(j);
      finalNodes[u].neighbors.push(finalNodes[v].id);
      if (u < v) {
        const cls = meta.hw.replace('_link', '');
        finalSegments.push({
          a: u,
          b: v,
          width: meta.width,
          cls,
          name: meta.name || '',
        });
      }
    }
  }

  return { nodes: finalNodes, segments: finalSegments };
}

function computeOBB(pts) {
  // Align OBB to longest polygon edge (clean architectural alignment)
  let bestAngle = 0;
  let maxEdgeLenSq = -1;
  for (let i = 0; i < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[(i + 1) % pts.length];
    const dx = bx - ax;
    const dz = bz - az;
    const d2 = dx * dx + dz * dz;
    if (d2 > maxEdgeLenSq) {
      maxEdgeLenSq = d2;
      bestAngle = Math.atan2(dz, dx);
    }
  }

  const cos = Math.cos(-bestAngle);
  const sin = Math.sin(-bestAngle);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const [px, pz] of pts) {
    const u = px * cos - pz * sin;
    const v = px * sin + pz * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  const halfW = (maxU - minU) * 0.5;
  const halfD = (maxV - minV) * 0.5;

  const cosW = Math.cos(bestAngle);
  const sinW = Math.sin(bestAngle);
  const cx = midU * cosW - midV * sinW;
  const cz = midU * sinW + midV * cosW;

  return { cx, cz, halfW, halfD, angle: bestAngle };
}

function segmentIntersectsExpandedOBB(x1, z1, x2, z2, obb, pad) {
  const cos = Math.cos(obb.angle);
  const sin = Math.sin(obb.angle);
  const hw = obb.halfW + pad;
  const hd = obb.halfD + pad;

  const dx1 = x1 - obb.cx;
  const dz1 = z1 - obb.cz;
  const ax = dx1 * cos + dz1 * sin;
  const az = -dx1 * sin + dz1 * cos;

  const dx2 = x2 - obb.cx;
  const dz2 = z2 - obb.cz;
  const bx = dx2 * cos + dz2 * sin;
  const bz = -dx2 * sin + dz2 * cos;

  const vx = bx - ax;
  const vz = bz - az;
  let tmin = 0;
  let tmax = 1;

  if (Math.abs(vx) < 1e-8) {
    if (ax < -hw || ax > hw) return false;
  } else {
    const inv = 1 / vx;
    let t1 = (-hw - ax) * inv;
    let t2 = (hw - ax) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  if (Math.abs(vz) < 1e-8) {
    if (az < -hd || az > hd) return false;
  } else {
    const inv = 1 / vz;
    let t1 = (-hd - az) * inv;
    let t2 = (hd - az) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  return tmax >= 0 && tmin <= 1;
}

function classifyPoiFromTags(tags) {
  if (!tags) return null;
  const name = String(tags.name || tags.brand || '').trim();
  const lower = `${name} ${tags.brand || ''} ${tags.operator || ''}`.toLowerCase();
  const amenity = tags.amenity || '';
  const shop = tags.shop || '';
  const bTag = tags.building || '';

  if (
    bTag === 'church' ||
    bTag === 'cathedral' ||
    amenity === 'place_of_worship' ||
    lower.includes('san lorenzo') ||
    lower.includes('chiesa')
  ) {
    return { cat: 'church', label: name || 'Chiesa di San Lorenzo', style: 3 };
  }
  if (lower.includes('mcdonald')) {
    return { cat: 'mcdonalds', label: "McDonald's", style: 5 };
  }
  if (amenity === 'post_office' || lower.includes('poste')) {
    return { cat: 'post', label: name || 'Poste Italiane', style: 4 };
  }
  if (lower.includes('oratorio')) {
    return { cat: 'oratorio', label: name || 'Oratorio', style: 7 };
  }
  if (
    amenity === 'school' ||
    amenity === 'kindergarten' ||
    bTag === 'school' ||
    lower.includes('scuola')
  ) {
    return { cat: 'school', label: name || 'Scuola', style: 6 };
  }
  if (
    shop === 'supermarket' ||
    shop === 'convenience' ||
    shop === 'department_store' ||
    bTag === 'supermarket' ||
    lower.includes('conad') ||
    lower.includes('lidl') ||
    lower.includes('eurospin') ||
    lower.includes('carrefour') ||
    lower.includes('esselunga') ||
    lower.includes('md ')
  ) {
    return { cat: 'supermarket', label: name || 'Supermercato', style: 8 };
  }
  if (amenity === 'pharmacy' || lower.includes('farmacia')) {
    return { cat: 'pharmacy', label: name || 'Farmacia', style: 9 };
  }
  if (amenity === 'townhall' || lower.includes('comune') || lower.includes('municipio')) {
    return { cat: 'townhall', label: name || 'Municipio', style: 6 };
  }
  if (
    amenity === 'fast_food' ||
    amenity === 'restaurant' ||
    amenity === 'cafe' ||
    amenity === 'bar'
  ) {
    return {
      cat: 'food',
      label: name || (amenity === 'bar' || amenity === 'cafe' ? 'Bar' : 'Ristorante'),
      style: 9,
    };
  }
  if (shop) {
    return { cat: 'shop', label: name || 'Negozio', style: 9 };
  }
  return null;
}

function extractBuildings(ways, nodeCoords, roadNodes, roadSegments, poiNodes) {
  // Build spatial grid of road segments for exact clearance checking
  const cell = 60;
  const segGrid = new Map();
  for (let i = 0; i < roadSegments.length; i++) {
    const s = roadSegments[i];
    const a = roadNodes[s.a];
    const b = roadNodes[s.b];
    const pad = s.width * 0.5 + 35;
    const minCx = Math.floor((Math.min(a.x, b.x) - pad) / cell);
    const maxCx = Math.floor((Math.max(a.x, b.x) + pad) / cell);
    const minCz = Math.floor((Math.min(a.z, b.z) - pad) / cell);
    const maxCz = Math.floor((Math.max(a.z, b.z) + pad) / cell);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = `${cx},${cz}`;
        if (!segGrid.has(key)) segGrid.set(key, []);
        segGrid.get(key).push(i);
      }
    }
  }

  const buildings = [];
  const poiBuildings = []; // { cx, cz, halfW, halfD, angle, h, cat, label }

  for (const w of ways) {
    const bTag = w.tags?.building;
    if (!bTag) continue;

    const pts = [];
    for (const nid of w.nodes || []) {
      const c = nodeCoords.get(nid);
      if (c) pts.push(c);
    }
    if (pts.length < 4) continue;
    if (pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) {
      pts.pop();
    }
    if (pts.length < 3) continue;

    const obb = computeOBB(pts);
    if (
      Math.abs(obb.cx) > PLAYABLE_LIMIT - 10 ||
      Math.abs(obb.cz) > PLAYABLE_LIMIT - 10 ||
      obb.halfW < 2.2 ||
      obb.halfD < 2.2 ||
      obb.halfW > 95 ||
      obb.halfD > 95
    ) {
      continue;
    }

    // Match POI from building tags or nearest unclaimed POI node inside/near footprint
    let poi = classifyPoiFromTags(w.tags);
    if (!poi) {
      const maxR = Math.hypot(obb.halfW, obb.halfD) + 12;
      let bestD = maxR;
      let bestPn = null;
      for (const pn of poiNodes) {
        if (pn.claimed) continue;
        const d = Math.hypot(pn.x - obb.cx, pn.z - obb.cz);
        if (d < bestD) {
          bestD = d;
          bestPn = pn;
        }
      }
      if (bestPn) {
        bestPn.claimed = true;
        poi = bestPn.poi;
      }
    }
    const isChurch = poi?.cat === 'church';

    // Exact segment-vs-expanded-OBB road clearance check (guarantees ZERO buildings on roads)
    const r = Math.hypot(obb.halfW, obb.halfD);
    const minCx = Math.floor((obb.cx - r - 22) / cell);
    const maxCx = Math.floor((obb.cx + r + 22) / cell);
    const minCz = Math.floor((obb.cz - r - 22) / cell);
    const maxCz = Math.floor((obb.cz + r + 22) / cell);

    let overlapsRoad = false;
    const checked = new Set();
    for (let cx = minCx; cx <= maxCx && !overlapsRoad; cx++) {
      for (let cz = minCz; cz <= maxCz && !overlapsRoad; cz++) {
        const list = segGrid.get(`${cx},${cz}`);
        if (!list) continue;
        for (const si of list) {
          if (checked.has(si)) continue;
          checked.add(si);
          const s = roadSegments[si];
          const a = roadNodes[s.a];
          const b = roadNodes[s.b];
          const clearance = s.width * 0.5 + (isChurch ? 0.6 : 1.8);
          if (segmentIntersectsExpandedOBB(a.x, a.z, b.x, b.z, obb, clearance)) {
            overlapsRoad = true;
            break;
          }
        }
      }
    }
    if (overlapsRoad) continue;

    // Classify style & height
    const levels = parseFloat(w.tags?.['building:levels']);
    const explicitHeight = parseFloat(w.tags?.height);
    const area = obb.halfW * 2 * (obb.halfD * 2);
    const distCenter = Math.hypot(obb.cx, obb.cz);

    let style = 0; // 0: residential, 1: historic, 2: industrial, 3: church, 4+: special POI
    if (poi) {
      style = poi.style;
    } else if (
      bTag === 'industrial' ||
      bTag === 'warehouse' ||
      bTag === 'commercial' ||
      bTag === 'retail' ||
      area > 550
    ) {
      style = 2;
    } else if (distCenter < 340) {
      style = 1;
    }

    let h = 7.5;
    if (Number.isFinite(explicitHeight) && explicitHeight >= 3 && explicitHeight <= 60) {
      h = explicitHeight;
    } else if (Number.isFinite(levels) && levels >= 1 && levels <= 12) {
      h = levels * 3.3 + 1.2;
    } else if (style === 3) {
      h = 15.5;
    } else if (style === 2 || style === 8) {
      h = 7.5 + (area > 1200 ? 2.5 : 0);
    } else if (style === 5) {
      h = 5.8;
    } else if (style === 6) {
      h = 10.5;
    } else if (style === 1) {
      h = 9.5 + ((buildings.length * 7) % 4);
    } else {
      h = 6.5 + ((buildings.length * 5) % 5);
    }

    buildings.push([
      round1(obb.cx),
      round1(obb.cz),
      round1(obb.halfW),
      round1(obb.halfD),
      Math.round(obb.angle * 1000) / 1000,
      round1(h),
      style,
    ]);

    if (poi && poi.label) {
      poiBuildings.push({
        x: round1(obb.cx),
        z: round1(obb.cz),
        h: round1(h),
        halfW: round1(obb.halfW),
        halfD: round1(obb.halfD),
        angle: Math.round(obb.angle * 1000) / 1000,
        cat: poi.cat,
        label: poi.label.slice(0, 28),
      });
    }
  }

  return { buildings, poiBuildings };
}

function extractWater(ways, nodeCoords) {
  const rivers = [];
  const polygons = [];

  for (const w of ways) {
    const ww = w.tags?.waterway;
    const nat = w.tags?.natural;
    if (!ww && nat !== 'water') continue;

    const pts = [];
    for (const nid of w.nodes || []) {
      const c = nodeCoords.get(nid);
      if (!c) continue;
      if (Math.abs(c[0]) <= HALF_SIZE + 80 && Math.abs(c[1]) <= HALF_SIZE + 80) {
        pts.push(c);
      }
    }
    if (pts.length < 2) continue;

    const simplified = douglasPeucker(pts, 6.0).map(([x, z]) => [round1(x), round1(z)]);
    if (nat === 'water' || ww === 'riverbank') {
      if (simplified.length >= 3) polygons.push(simplified);
    } else if (ww === 'river' || ww === 'canal' || ww === 'stream') {
      rivers.push({
        width: ww === 'river' ? 38 : ww === 'canal' ? 12 : 8,
        pts: simplified,
      });
    }
  }

  return { rivers, polygons };
}

function extractGreenZones(ways, nodeCoords) {
  const zones = [];
  for (const w of ways) {
    const lu = w.tags?.landuse;
    const lei = w.tags?.leisure;
    const isGreen =
      lei === 'park' ||
      lu === 'forest' ||
      lu === 'meadow' ||
      lu === 'grass' ||
      lu === 'recreation_ground' ||
      lu === 'village_green';
    if (!isGreen) continue;

    const pts = [];
    for (const nid of w.nodes || []) {
      const c = nodeCoords.get(nid);
      if (!c) continue;
      if (Math.abs(c[0]) <= HALF_SIZE && Math.abs(c[1]) <= HALF_SIZE) {
        pts.push(c);
      }
    }
    if (pts.length < 4) continue;
    const obb = computeOBB(pts);
    if (obb.halfW < 10 || obb.halfD < 10) continue;
    zones.push([
      round1(obb.cx),
      round1(obb.cz),
      round1(obb.halfW),
      round1(obb.halfD),
      Math.round(obb.angle * 1000) / 1000,
      lu === 'forest' ? 1 : 0, // 1 = dense trees, 0 = meadow/park
    ]);
  }
  return zones;
}

function pickSpawnPoint(nodes, segments, churchAnchor) {
  // Spawn right in front of the Chiesa Parrocchiale di San Lorenzo (closest road segment)
  const targetX = churchAnchor ? churchAnchor.x : 0;
  const targetZ = churchAnchor ? churchAnchor.z : 0;

  let bestSeg = segments[0];
  let bestDist = Infinity;
  let bestPt = [0, 0];

  for (const s of segments) {
    const a = nodes[s.a];
    const b = nodes[s.b];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 100) continue;
    const t = Math.max(0.15, Math.min(0.85, ((targetX - a.x) * dx + (targetZ - a.z) * dz) / lenSq));
    const px = a.x + t * dx;
    const pz = a.z + t * dz;
    const d = Math.hypot(px - targetX, pz - targetZ);
    if (d < bestDist) {
      bestDist = d;
      bestSeg = s;
      bestPt = [px, pz];
    }
  }

  const a = nodes[bestSeg.a];
  const b = nodes[bestSeg.b];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const heading = Math.round(Math.atan2(-dx, -dz) * 1000) / 1000;
  return { x: round1(bestPt[0]), y: 0, z: round1(bestPt[1]), heading };
}

async function main() {
  const osm = await fetchOverpass();
  const nodeCoords = new Map();
  const ways = [];
  const worshipAnchors = [];
  const poiNodes = [];

  // Load optional manual POI overrides from scripts/ghisalba-pois.json
  const CAT_ALIASES = {
    post_office: 'post',
    cafe: 'food',
    bar: 'food',
    restaurant: 'food',
    fast_food: 'food',
  };
  const CAT_TO_STYLE = {
    church: 3,
    post: 4,
    mcdonalds: 5,
    school: 6,
    townhall: 6,
    oratorio: 7,
    supermarket: 8,
    pharmacy: 9,
    food: 9,
    shop: 9,
    park: 0,
  };
  const manualLandmarks = [];
  try {
    const manualRaw = await fs.readFile(path.resolve(__dirname, 'ghisalba-pois.json'), 'utf8');
    const manualPois = JSON.parse(manualRaw);
    if (Array.isArray(manualPois)) {
      for (const mp of manualPois) {
        if (typeof mp.lat !== 'number' || typeof mp.lon !== 'number') continue;
        const [mx, mz] = project(mp.lat, mp.lon);
        const label = String(mp.name || 'POI').trim();
        const lowerLabel = label.toLowerCase();
        let cat = CAT_ALIASES[mp.cat] || mp.cat || 'shop';
        if (lowerLabel.includes('mcdonald')) cat = 'mcdonalds';
        else if (lowerLabel.includes('oratorio')) cat = 'oratorio';
        else if (lowerLabel.includes('chiesa') || lowerLabel.includes('san lorenzo'))
          cat = 'church';
        const poi = { cat, label, style: CAT_TO_STYLE[cat] ?? 9, manual: true };
        if (cat !== 'park') {
          poiNodes.push({ x: round1(mx), z: round1(mz), poi });
        }
        manualLandmarks.push({ name: label, x: round1(mx), z: round1(mz), cat });
        if (cat === 'church') {
          worshipAnchors.push({ name: label, x: round1(mx), z: round1(mz) });
        }
      }
      console.log(`Loaded ${manualPois.length} manual POI overrides from ghisalba-pois.json.`);
    }
  } catch {
    // Optional file
  }

  for (const el of osm.elements) {
    if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      const projected = project(el.lat, el.lon);
      nodeCoords.set(el.id, projected);
      const poi = classifyPoiFromTags(el.tags);
      if (poi) {
        poiNodes.push({ x: round1(projected[0]), z: round1(projected[1]), poi });
        if (poi.cat === 'church') {
          worshipAnchors.push({
            name: poi.label,
            x: round1(projected[0]),
            z: round1(projected[1]),
          });
        }
      }
    } else if (el.type === 'way') {
      ways.push(el);
    }
  }

  console.log(`Projected ${nodeCoords.size} nodes, ${ways.length} ways, ${poiNodes.length} POIs.`);

  const { nodes, segments } = buildRoadGraph(ways, nodeCoords);
  const { buildings, poiBuildings } = extractBuildings(ways, nodeCoords, nodes, segments, poiNodes);
  const water = extractWater(ways, nodeCoords);
  const greenZones = extractGreenZones(ways, nodeCoords);

  // Deduplicate POIs & build landmarks list (by category + Euclidean distance < 60m)
  const landmarks = [];
  function addLandmark(name, x, z, cat = 'poi') {
    const dup = landmarks.some((lm) => lm.cat === cat && Math.hypot(lm.x - x, lm.z - z) < 60);
    if (dup) return;
    landmarks.push({ name, x, z, cat });
  }

  // Locate main town church (Chiesa di San Lorenzo)
  let churchAnchor = null;
  let bestChurchDist = Infinity;
  for (const pb of poiBuildings) {
    if (pb.cat === 'church') {
      const d = Math.hypot(pb.x, pb.z);
      if (d < bestChurchDist) {
        bestChurchDist = d;
        churchAnchor = { name: pb.label, x: pb.x, z: pb.z, cat: 'church' };
      }
    }
  }
  for (const wa of worshipAnchors) {
    const d = Math.hypot(wa.x, wa.z);
    if (d < bestChurchDist) {
      bestChurchDist = d;
      churchAnchor = { ...wa, cat: 'church' };
    }
  }
  if (!churchAnchor) {
    churchAnchor = { name: 'Chiesa di San Lorenzo', x: 0, z: 0, cat: 'church' };
  }
  addLandmark(churchAnchor.name, churchAnchor.x, churchAnchor.z, 'church');

  // Always include all user-provided manual landmarks first
  for (const ml of manualLandmarks) {
    addLandmark(ml.name, ml.x, ml.z, ml.cat);
  }

  const majorCats = new Set(['mcdonalds', 'post', 'school', 'supermarket', 'oratorio', 'townhall']);
  for (const pb of poiBuildings) {
    if (majorCats.has(pb.cat)) {
      addLandmark(pb.label, pb.x, pb.z, pb.cat);
    }
  }
  for (const pn of poiNodes) {
    if (majorCats.has(pn.poi.cat)) {
      addLandmark(pn.poi.label, pn.x, pn.z, pn.poi.cat);
    }
  }

  console.log('Main church anchor:', churchAnchor);
  console.log(`Matched ${poiBuildings.length} POI buildings and ${landmarks.length} landmarks.`);

  const spawnPoint = pickSpawnPoint(nodes, segments, churchAnchor);

  // Build deduplicated street name table
  const streetNames = [];
  const nameToIdx = new Map();
  function getStreetNameIdx(name) {
    const clean = String(name || '').trim();
    if (!clean) return -1;
    if (nameToIdx.has(clean)) return nameToIdx.get(clean);
    const idx = streetNames.length;
    streetNames.push(clean);
    nameToIdx.set(clean, idx);
    return idx;
  }

  const compactSegments = segments.map((s) => {
    const clsCode =
      s.cls === 'primary'
        ? 4
        : s.cls === 'secondary'
          ? 3
          : s.cls === 'tertiary'
            ? 2
            : s.cls === 'unclassified'
              ? 1
              : 0;
    return [s.a, s.b, s.width, clsCode, getStreetNameIdx(s.name)];
  });

  console.log(
    `Built Ghisalba dataset: ${nodes.length} road nodes, ${segments.length} road segments, ` +
      `${streetNames.length} street names, ${buildings.length} buildings.`
  );

  // Compact serialization
  const dataObj = {
    meta: {
      id: 'ghisalba',
      name: 'Ghisalba (BG)',
      lat0: LAT0,
      lon0: LON0,
      halfSize: HALF_SIZE,
      generatedAt: new Date().toISOString(),
    },
    spawnPoint,
    landmarks,
    poiBuildings,
    streetNames,
    // Compact node list: [x, z] (index is node id `g_${i}`)
    nodes: nodes.map((n) => [n.x, n.z]),
    // Compact segments: [aIdx, bIdx, width, clsCode, nameIdx]
    segments: compactSegments,
    // Compact buildings: [cx, cz, halfW, halfD, angle, height, style]
    buildings,
    water,
    greenZones,
  };

  const outContent = `/**
 * Static OpenStreetMap dataset for Ghisalba (BG), Italy (2.6 km x 2.6 km).
 * Generated offline by scripts/fetch-ghisalba-osm.mjs — © OpenStreetMap contributors (ODbL).
 *
 * Compact schema:
 * - nodes: Array<[x, z]>
 * - segments: Array<[aIdx, bIdx, width, clsCode]> (0=residential,1=unclassified,2=tertiary,3=secondary,4=primary)
 * - buildings: Array<[cx, cz, halfW, halfD, angle, height, style]> (0=res,1=historic,2=industrial,3=church)
 * - greenZones: Array<[cx, cz, halfW, halfD, angle, isForest]>
 */

export const GHISALBA_DATA = ${JSON.stringify(dataObj)};
`;

  await fs.writeFile(OUT_FILE, outContent, 'utf8');
  const stat = await fs.stat(OUT_FILE);
  console.log(`Wrote ${OUT_FILE} (${(stat.size / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error('OSM extraction failed:', err);
  process.exit(1);
});
