import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  RoadGraph,
  clamp,
  hasLineOfSight,
  headingFromDir,
  normalizeAngle,
  segmentIntersectsAABB,
} from '../src/vehicles/ai/roadGraph.js';

function make3x3City() {
  // 3x3 intersection grid spaced by 60m: (0,0)..(120,120)
  const nodes = [];
  const id = (ix, iz) => `${ix}_${iz}`;
  for (let ix = 0; ix < 3; ix++) {
    for (let iz = 0; iz < 3; iz++) {
      const neighbors = [];
      if (ix > 0) neighbors.push(id(ix - 1, iz));
      if (ix < 2) neighbors.push(id(ix + 1, iz));
      if (iz > 0) neighbors.push(id(ix, iz - 1));
      if (iz < 2) neighbors.push(id(ix, iz + 1));
      nodes.push({ id: id(ix, iz), ix, iz, x: ix * 60, z: iz * 60, neighbors });
    }
  }
  return { roadIntersections: nodes, colliders: [] };
}

describe('roadGraph math & line-of-sight utilities', () => {
  it('clamps, normalizes angles to [-pi, pi], and computes forward=-Z headings', () => {
    assert.equal(clamp(15, 0, 10), 10);
    assert.equal(clamp(-5, 0, 10), 0);

    assert.ok(Math.abs(normalizeAngle(3 * Math.PI) - Math.PI) < 1e-9);
    assert.ok(Math.abs(normalizeAngle(-2.5 * Math.PI) + 0.5 * Math.PI) < 1e-9);

    assert.ok(Math.abs(headingFromDir(0, -1)) < 1e-9);
    assert.ok(Math.abs(headingFromDir(-1, 0) - Math.PI / 2) < 1e-9);
  });

  it('detects segment-vs-AABB intersections and respects wall-type LOS exemptions', () => {
    const building = { minX: 10, maxX: 30, minZ: -10, maxZ: 10, type: 'block' };
    assert.equal(segmentIntersectsAABB(0, 0, 40, 0, building), true);
    assert.equal(segmentIntersectsAABB(0, 20, 40, 20, building), false);

    assert.equal(hasLineOfSight(0, 0, 40, 0, { colliders: [building] }), false);
    assert.equal(hasLineOfSight(0, 20, 40, 20, { colliders: [building] }), true);
    assert.equal(hasLineOfSight(0, 0, 40, 0, { colliders: [{ ...building, type: 'wall' }] }), true);
  });
});

describe('RoadGraph indexing, BFS routing & non-U-turn navigation', () => {
  it('indexes nodes and directed edges and finds nearest nodes accurately', () => {
    const graph = new RoadGraph(make3x3City());
    assert.equal(graph.getNodeCount(), 9);
    // 3x3 grid has 12 undirected edges = 24 directed edges
    assert.equal(graph.edges.length, 24);

    const centerIdx = graph.findNearestNodeIndex(58, 63);
    const center = graph.getNode(centerIdx);
    assert.equal(center.x, 60);
    assert.equal(center.z, 60);
  });

  it('routes multi-hop shortest paths via zero-allocation BFS and handles disconnected nodes', () => {
    const city = make3x3City();
    city.roadIntersections.push({ id: 'isolated', ix: 9, iz: 9, x: 500, z: 500, neighbors: [] });
    const graph = new RoadGraph(city);

    const start = graph.idToIndex.get('0_0');
    const goal = graph.idToIndex.get('2_2');
    const isolated = graph.idToIndex.get('isolated');

    assert.equal(graph.findNextNodeIndex(start, start), start);
    assert.equal(graph.findNextNodeIndex(start, isolated), -1);

    // Walk BFS steps from (0,0) to (2,2): shortest path on 3x3 grid is 4 edges
    let curr = start;
    let hops = 0;
    while (curr !== goal && hops < 10) {
      const next = graph.findNextNodeIndex(curr, goal);
      assert.ok(graph.getEdge(curr, next), `Expected valid edge ${curr} -> ${next}`);
      curr = next;
      hops++;
    }
    assert.equal(curr, goal);
    assert.equal(hops, 4);
  });

  it('avoids U-turns when other exits exist in pickNextNeighborIndex', () => {
    const graph = new RoadGraph(make3x3City());
    const prev = graph.idToIndex.get('0_1');
    const curr = graph.idToIndex.get('1_1');

    for (let i = 0; i < 30; i++) {
      const next = graph.pickNextNeighborIndex(prev, curr, 0.55);
      assert.notEqual(next, prev, 'Should never U-turn at a 4-way intersection');
    }
  });

  it('propagates per-edge neighborWidths (falling back to maxWidth) and delegates city.hasLineOfSight', () => {
    const city = {
      roadIntersections: [
        { id: 'a', x: 0, z: 0, maxWidth: 10.5, neighbors: ['b'], neighborWidths: [6.8] },
        {
          id: 'b',
          x: 40,
          z: 0,
          maxWidth: 10.5,
          neighbors: ['a', 'c'],
          neighborWidths: [6.8, 10.5],
        },
        { id: 'c', x: 80, z: 30, maxWidth: 10.5, neighbors: ['b'], neighborWidths: [10.5] },
      ],
      colliders: [],
      hasLineOfSightCalls: 0,
      hasLineOfSight(x1, z1, x2, z2) {
        this.hasLineOfSightCalls += 1;
        return x1 + z1 + x2 + z2 >= 0;
      },
    };
    const graph = new RoadGraph(city);
    const eAB = graph.getEdge(0, 1);
    const eBC = graph.getEdge(1, 2);
    assert.equal(eAB.width, 6.8, 'Narrow residential link between arterials must keep 6.8m width');
    assert.equal(eBC.width, 10.5);

    assert.equal(hasLineOfSight(0, 0, 10, 10, city), true);
    assert.equal(hasLineOfSight(-10, -10, -5, -5, city), false);
    assert.equal(city.hasLineOfSightCalls, 2);
  });

  it('handles short (<8m) and non-90-degree edges safely in computeIntersectionArc and reanchor', () => {
    const city = {
      roadIntersections: [
        { id: 'n0', x: 0, z: 0, maxWidth: 6.8, neighbors: ['n1'] },
        { id: 'n1', x: 6, z: 0, maxWidth: 6.8, neighbors: ['n0', 'n2'] },
        { id: 'n2', x: 10, z: 4.5, maxWidth: 6.8, neighbors: ['n1'] },
      ],
      colliders: [],
    };
    const graph = new RoadGraph(city);
    const arc = {};
    const ok = graph.computeIntersectionArc(0, 1, 2, 1.5, arc);
    assert.equal(ok, true);
    assert.ok(Number.isFinite(arc.arcLen) && arc.arcLen > 0);
    assert.ok(Number.isFinite(arc.p0x) && Number.isFinite(arc.p1x) && Number.isFinite(arc.p2x));

    const out = {};
    const anchored = graph.reanchor(3, 1.5, 0, 1.5, out);
    assert.equal(anchored, true);
    assert.ok(out.fromIdx >= 0 && out.toIdx >= 0);
  });
});
