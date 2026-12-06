import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

import { GHISALBA_DATA } from '../src/world/maps/ghisalbaData.js';
import { RoadGraph } from '../src/vehicles/ai/roadGraph.js';

// Minimal Three.js stub scoped to ghisalbaBuilder.js so pure geometry helpers can be tested in Node
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three' && context.parentURL?.endsWith('/ghisalbaBuilder.js')) {
      return { url: 'stub:three-ghisalba', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'stub:three-ghisalba') {
      return { format: 'module', shortCircuit: true, source: 'export default {};' };
    }
    return nextLoad(url, context);
  },
});

let resolveCircleOBB;
let segmentIntersectsOBB;
try {
  ({ resolveCircleOBB, segmentIntersectsOBB } =
    await import('../src/world/maps/ghisalbaBuilder.js'));
} finally {
  hooks.deregister();
}

function pointToSegmentDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

describe('GHISALBA_DATA OSM integrity & drivability invariants', () => {
  it('contains valid metadata, spawnPoint, road graph, and buildings', () => {
    assert.equal(GHISALBA_DATA.meta.id, 'ghisalba');
    assert.ok(GHISALBA_DATA.meta.halfSize >= 1000, 'Expected large map (>= 2km span)');
    assert.ok(GHISALBA_DATA.nodes.length >= 100, 'Expected rich Ghisalba road network');
    assert.ok(GHISALBA_DATA.segments.length >= 100, 'Expected rich Ghisalba road segments');
    assert.ok(GHISALBA_DATA.buildings.length >= 200, 'Expected Ghisalba buildings');

    const sp = GHISALBA_DATA.spawnPoint;
    assert.ok(Number.isFinite(sp.x) && Number.isFinite(sp.z) && Number.isFinite(sp.heading));
  });

  it('forms a single connected road component with valid finite coordinates, widths, and street names', () => {
    const { nodes, segments, meta, streetNames } = GHISALBA_DATA;
    const adj = Array.from({ length: nodes.length }, () => []);

    for (const [x, z] of nodes) {
      assert.ok(Number.isFinite(x) && Number.isFinite(z));
      assert.ok(Math.abs(x) <= meta.halfSize && Math.abs(z) <= meta.halfSize);
    }

    for (const [a, b, width, clsCode, nameIdx = -1] of segments) {
      assert.ok(a >= 0 && a < nodes.length && b >= 0 && b < nodes.length && a !== b);
      assert.ok(width >= 5 && width <= 20, `Unexpected road width ${width}`);
      assert.ok(clsCode >= 0 && clsCode <= 4);
      assert.ok(
        nameIdx === -1 ||
          (Number.isInteger(nameIdx) && nameIdx >= 0 && nameIdx < streetNames.length),
        `Invalid street nameIdx ${nameIdx}`
      );
      const len = Math.hypot(nodes[b][0] - nodes[a][0], nodes[b][1] - nodes[a][1]);
      assert.ok(len >= 12, `Edge ${a}-${b} too short (${len.toFixed(1)}m)`);
      adj[a].push(b);
      adj[b].push(a);
    }

    // BFS from node 0 must visit every node
    const visited = new Uint8Array(nodes.length);
    const queue = [0];
    visited[0] = 1;
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const nxt of adj[curr]) {
        if (!visited[nxt]) {
          visited[nxt] = 1;
          queue.push(nxt);
        }
      }
    }
    assert.equal(queue.length, nodes.length, 'Road graph must be a single connected component');
  });

  it('places spawnPoint on a road and keeps every building OBB clear of every road lane', () => {
    const { nodes, segments, buildings, spawnPoint } = GHISALBA_DATA;

    let minSpawnDist = Infinity;
    for (const [a, b] of segments) {
      const d = pointToSegmentDist(
        spawnPoint.x,
        spawnPoint.z,
        nodes[a][0],
        nodes[a][1],
        nodes[b][0],
        nodes[b][1]
      );
      if (d < minSpawnDist) minSpawnDist = d;
    }
    assert.ok(minSpawnDist < 2.0, `spawnPoint should sit on a road (dist=${minSpawnDist})`);

    // Exact segment-vs-expanded-OBB clearance check across all 985 buildings & 570 road segments
    for (let bi = 0; bi < buildings.length; bi++) {
      const [cx, cz, hw, hd, angle, h, style] = buildings[bi];
      assert.ok(
        Number.isFinite(cx) &&
          Number.isFinite(cz) &&
          hw > 1.5 &&
          hd > 1.5 &&
          Number.isFinite(angle) &&
          h >= 3 &&
          style >= 0 &&
          style <= 9
      );
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const padMargin = style === 3 ? 0.5 : 1.5;

      for (let si = 0; si < segments.length; si++) {
        const [a, b, width] = segments[si];
        const ax = nodes[a][0];
        const az = nodes[a][1];
        const bx = nodes[b][0];
        const bz = nodes[b][1];
        // Quick bounding-circle reject before exact slab OBB test
        const pad = width * 0.5 + padMargin;
        const maxR = Math.hypot(hw + pad, hd + pad);
        if (
          Math.max(ax, bx) < cx - maxR ||
          Math.min(ax, bx) > cx + maxR ||
          Math.max(az, bz) < cz - maxR ||
          Math.min(az, bz) > cz + maxR
        ) {
          continue;
        }
        const expandedObb = { cx, cz, halfW: hw + pad, halfD: hd + pad, cos, sin };
        assert.equal(
          segmentIntersectsOBB(ax, az, bx, bz, expandedObb),
          false,
          `Building #${bi} (${cx},${cz}) overlaps road segment #${si}`
        );
      }
    }
  });

  it('propagates real road widths (narrow <=7m vs primary 10.5m) into RoadGraph and routes across Ghisalba', () => {
    const intersections = GHISALBA_DATA.nodes.map(([x, z], i) => ({
      id: `g_${i}`,
      ix: i,
      iz: 0,
      x,
      z,
      neighbors: [],
      maxWidth: 0,
    }));
    for (const [a, b, width] of GHISALBA_DATA.segments) {
      intersections[a].neighbors.push(intersections[b].id);
      intersections[b].neighbors.push(intersections[a].id);
      if (width > intersections[a].maxWidth) intersections[a].maxWidth = width;
      if (width > intersections[b].maxWidth) intersections[b].maxWidth = width;
    }

    const graph = new RoadGraph({ roadIntersections: intersections, colliders: [] });
    assert.equal(graph.getNodeCount(), GHISALBA_DATA.nodes.length);
    assert.equal(graph.edges.length, GHISALBA_DATA.segments.length * 2);

    const hasNarrowEdge = graph.edges.some((e) => e.width <= 7.0);
    const hasPrimaryEdge = graph.edges.some((e) => e.width >= 10.0);
    assert.equal(hasNarrowEdge, true, 'Expected narrow residential edges (<=7m) in RoadGraph');
    assert.equal(hasPrimaryEdge, true, 'Expected primary arterial edges (>=10m) in RoadGraph');

    const step = graph.findNextNodeIndex(0, Math.min(50, intersections.length - 1));
    assert.ok(step >= 0 && step < intersections.length, 'Expected valid route across Ghisalba');
  });
});

describe('Ghisalba spatial OBB collision & LOS math', () => {
  it('resolves circle-vs-rotated-OBB collisions cleanly (outside, edge, and interior)', () => {
    const angle = Math.PI / 4; // 45 degrees
    const obb = {
      cx: 10,
      cz: 20,
      halfW: 6,
      halfD: 3,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
    };

    // Far away -> null
    assert.equal(resolveCircleOBB(30, 20, 1.5, obb), null);

    // Touching local +Z face (at local (0, 3.8) with radius 1.5 -> penetration 0.7)
    const wx = obb.cx - 3.8 * obb.sin;
    const wz = obb.cz + 3.8 * obb.cos;
    const hit = resolveCircleOBB(wx, wz, 1.5, obb);
    assert.ok(hit && hit.type === 'block');
    assert.ok(Math.abs(hit.pen - 0.7) < 1e-6);
    assert.ok(Math.abs(Math.hypot(hit.nx, hit.nz) - 1) < 1e-6);

    // Center inside OBB -> still pushes out along shallowest axis with finite normal
    const insideHit = resolveCircleOBB(10, 20, 1.5, obb);
    assert.ok(insideHit && insideHit.pen >= 4.5 - 1e-6);
    assert.ok(Number.isFinite(insideHit.nx) && Number.isFinite(insideHit.nz));
  });

  it('detects segment-vs-rotated-OBB intersection accurately for LOS', () => {
    const angle = Math.PI / 6;
    const obb = {
      cx: 0,
      cz: 0,
      halfW: 5,
      halfD: 2,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
    };

    assert.equal(segmentIntersectsOBB(-20, 0, 20, 0, obb), true);
    assert.equal(segmentIntersectsOBB(-20, 10, 20, 10, obb), false);
    // Collinear segment stopping before the OBB must not intersect
    assert.equal(segmentIntersectsOBB(-20, 0, -10, 0, obb), false);
  });
});
