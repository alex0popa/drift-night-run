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
});
