import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

import { RoadGraph } from '../src/vehicles/ai/roadGraph.js';

// Minimal Three.js stub scoped to pedestrians.js / roadblocks.js / aiTraffic.js
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'three' &&
      (context.parentURL?.endsWith('/pedestrians.js') ||
        context.parentURL?.endsWith('/roadblocks.js') ||
        context.parentURL?.endsWith('/aiTraffic.js') ||
        context.parentURL?.endsWith('/carModels.js'))
    ) {
      return { url: 'stub:three-sim', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'stub:three-sim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          class Vec3 {
            constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
            set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
          }
          class Obj3D {
            constructor() {
              this.position = new Vec3();
              this.rotation = new Vec3();
              this.scale = new Vec3(1, 1, 1);
              this.children = [];
            }
            add(...objs) { this.children.push(...objs); }
            remove() {}
            traverse(fn) { fn(this); for (const c of this.children) if (c.traverse) c.traverse(fn); }
          }
          export class Group extends Obj3D {}
          export class Mesh extends Obj3D { constructor(g, m) { super(); this.geometry = g; this.material = m; } }
          export class Object3D extends Obj3D {}
          export class Matrix4 { makeScale() { return this; } }
          export class Color { setHex() { return this; } multiplyScalar() { return this; } }
          export class BoxGeometry { dispose() {} }
          export class CylinderGeometry { dispose() {} }
          export class PlaneGeometry { rotateX() {} dispose() {} }
          export class MeshStandardMaterial { dispose() {} }
          export class MeshBasicMaterial { dispose() {} }
          export class CanvasTexture { dispose() {} }
          export const DoubleSide = 2;
          export const SRGBColorSpace = 'srgb';
          export const RepeatWrapping = 1000;
        `,
      };
    }
    return nextLoad(url, context);
  },
});

let buildSegmentSidewalkGraph;
let RoadblockManager;
let AITrafficManager;
try {
  ({ buildSegmentSidewalkGraph } = await import('../src/world/pedestrians.js'));
  ({ RoadblockManager } = await import('../src/vehicles/roadblocks.js'));
  ({ AITrafficManager } = await import('../src/vehicles/aiTraffic.js'));
} finally {
  hooks.deregister();
}

describe('buildSegmentSidewalkGraph (non-grid OSM sidewalks)', () => {
  it('filters collapsed (<6.5m) segments so no isolated degree-0 nodes remain, and recovers cleanly', () => {
    const segments = [
      // Collapsed <6.5m stub first (used to leave nodes[0] with neighbors = [])
      { x1: 0, z1: 0, x2: 3, z2: 2 },
      // Valid urban sidewalk chain with a dead-end
      { x1: 10, z1: 0, x2: 50, z2: 0 },
      { x1: 52, z1: 1, x2: 52, z2: 40 },
    ];
    const city = {
      mapBounds: { halfSize: 1300 },
      getCollision(x, z, r) {
        if (x < 0) return { hit: true, pushX: r - x, pushZ: 0, type: 'block' };
        return null;
      },
    };

    const g = buildSegmentSidewalkGraph(segments, city);
    assert.equal(g.isSegmentGraph, true);
    assert.ok(g.nodes.length >= 2, 'Expected valid sidewalk nodes after filtering short stub');

    for (const n of g.nodes) {
      assert.ok(
        n.neighbors.length >= 1,
        `Node ${n.id} must have >= 1 neighbor (no isolated degree-0 nodes)`
      );
    }

    // Recovery snaps to a valid node and neighbor
    const out = { tx: 0, tz: 0, currNodeIdx: -1, nextNodeIdx: -1 };
    g.findNearestRingRecovery(48, 38, out);
    assert.ok(out.currNodeIdx >= 0 && out.currNodeIdx < g.nodes.length);
    assert.ok(out.nextNodeIdx >= 0 && out.nextNodeIdx < g.nodes.length);

    // Collision resolution delegates to city.getCollision
    const pos = [-2, 10];
    g.resolveCollisions(pos, 0.4);
    assert.ok(pos[0] >= 0, 'Expected city collider to push pedestrian out of building');
  });
});

describe('RoadblockManager non-grid segment filtering & narrow-road scaling', () => {
  it('skips short (<30m) and narrow (<8.5m) segments and scales obstacles inside 10.5m roads', () => {
    const shortOnlyCity = {
      roadIntersections: [
        { id: 'a', x: 0, z: 0, maxWidth: 10.5, neighbors: ['b'] },
        { id: 'b', x: 0, z: -20, maxWidth: 10.5, neighbors: ['a'] }, // len = 20m < 30m
      ],
      colliders: [],
    };
    const graphShort = new RoadGraph(shortOnlyCity);
    const mgrShort = new RoadblockManager(null, shortOnlyCity, null);
    const player = { x: 0, z: 110, vx: 0, vz: -25, forward: { x: 0, z: -1 } };
    assert.equal(mgrShort._trySpawnAhead(player, 3, { roadblocks: true }, graphShort), false);

    // Narrow 6.8m residential road (long enough, but too narrow for a roadblock)
    const narrowCity = {
      roadIntersections: [
        { id: 'a', x: 0, z: 40, maxWidth: 6.8, neighbors: ['b'] },
        { id: 'b', x: 0, z: -60, maxWidth: 6.8, neighbors: ['a'] },
      ],
      colliders: [],
    };
    const graphNarrow = new RoadGraph(narrowCity);
    const mgrNarrow = new RoadblockManager(null, narrowCity, null);
    assert.equal(mgrNarrow._trySpawnAhead(player, 3, { roadblocks: true }, graphNarrow), false);

    // Arterial 10.5m road (SS498): roadblock spawns with obstacles inside [-5.25, +5.25] and no unbeatable spike
    const arterialCity = {
      roadIntersections: [
        { id: 'a', x: 0, z: 40, maxWidth: 10.5, neighbors: ['b'] },
        { id: 'b', x: 0, z: -60, maxWidth: 10.5, neighbors: ['a'] },
      ],
      colliders: [],
    };
    const graphArt = new RoadGraph(arterialCity);
    const mgrArt = new RoadblockManager(null, arterialCity, null, {
      carMeshFactory: () => ({ root: null, dimensions: { radius: 1.6 }, setNightFactor() {} }),
    });
    assert.equal(
      mgrArt._trySpawnAhead(
        player,
        3,
        { roadblocks: true, roadblockCars: 4, spikes: true },
        graphArt
      ),
      true
    );
    assert.equal(mgrArt.roadblocks.length, 1);
    const rb = mgrArt.roadblocks[0];
    assert.ok(rb.cars.length <= 2, 'Should cap cars on 10.5m arterial road');
    assert.equal(
      rb.spike,
      null,
      'Should omit spike strip on 10.5m road so escape gap remains clear'
    );
    for (const c of rb.cars) {
      assert.ok(Math.abs(c.x) <= 5.25, `Roadblock car x=${c.x} must stay inside 10.5m road`);
    }
    mgrArt.dispose();
  });
});

describe('AITrafficManager large-map streaming bubble & narrow-road guard', () => {
  it('recycles distant civilians into 145..290m bubble on isLargeMap while sparing police units', () => {
    const city = {
      isLargeMap: true,
      mapBounds: { halfSize: 1300 },
      colliders: [],
      roadIntersections: [
        { id: 'n0', x: 0, z: 0, maxWidth: 6.8, neighbors: ['n1'] },
        { id: 'n1', x: 200, z: 0, maxWidth: 6.8, neighbors: ['n0', 'n2'] },
        { id: 'n2', x: 200, z: 200, maxWidth: 6.8, neighbors: ['n1'] },
        { id: 'n3', x: 900, z: 900, maxWidth: 6.8, neighbors: ['n4'] },
        { id: 'n4', x: 960, z: 900, maxWidth: 6.8, neighbors: ['n3'] },
      ],
    };
    const mgr = new AITrafficManager(null, city, null, { civilianCount: 0 });
    const player = { x: 0, z: 0, vx: 0, vz: 0, heading: 0, forward: { x: 0, z: -1 } };

    const makeRig = () => ({
      root: { position: { set() {} }, rotation: { y: 0 } },
      wheels: {},
      setBrakeLight() {},
    });

    // Civilian far away (>360m) must be recycled near player (145..290m) using real 5-arg call
    const civ = {
      type: 'civilian',
      x: 900,
      z: 900,
      vx: 0,
      vz: 0,
      speed: 12,
      cruiseSpeed: 14,
      heading: 0,
      currentNodeIdx: 3,
      targetNodeIdx: 4,
      nextNodeIdx: -1,
      inArc: false,
      bypassTimer: 0,
      pullOverTimer: 0,
      stuckTimer: 0,
      radius: 1.5,
      wheelSpin: 0,
      brakeLight: 0,
      rig: makeRig(),
    };
    mgr._driveRoadGraphCar(civ, 0.016, player, [], false);
    const civDist = Math.hypot(civ.x - player.x, civ.z - player.z);
    assert.ok(
      civDist >= 130 && civDist <= 310,
      `Expected recycled civilian near player, got ${civDist}`
    );

    // Police unit far away (>360m) must NOT be recycled by the civilian bubble
    const cop = {
      type: 'police',
      x: 900,
      z: 900,
      vx: 10,
      vz: 0,
      speed: 12,
      cruiseSpeed: 18,
      heading: 0,
      currentNodeIdx: 3,
      targetNodeIdx: 4,
      nextNodeIdx: -1,
      inArc: false,
      bypassTimer: 0,
      pullOverTimer: 0,
      stuckTimer: 0,
      radius: 1.5,
      wheelSpin: 0,
      brakeLight: 0,
      rig: makeRig(),
    };
    mgr._driveRoadGraphCar(cop, 0.016, player, [], true);
    const copDist = Math.hypot(cop.x - player.x, cop.z - player.z);
    assert.ok(
      copDist > 800,
      `Police unit must not be teleported by civilian bubble (dist=${copDist})`
    );
    mgr.dispose();
  });
});
