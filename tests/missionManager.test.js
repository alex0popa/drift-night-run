import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Minimal Three.js stub for MissionManager 3D beacon/arrow construction
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three' && context.parentURL?.endsWith('/missionManager.js')) {
      return { url: 'stub:three-missions', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'stub:three-missions') {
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
              this.children = [];
              this.position = new Vec3();
              this.rotation = new Vec3();
              this.scale = new Vec3(1, 1, 1);
              this.visible = true;
              this.userData = {};
              this.name = '';
            }
            add(...objs) { this.children.push(...objs); }
            remove(obj) { this.children = this.children.filter((c) => c !== obj); }
            traverse(fn) { fn(this); for (const c of this.children) c.traverse?.(fn); }
          }
          export class Group extends Obj3D {}
          export class Mesh extends Obj3D {
            constructor(geometry, material) {
              super();
              this.isMesh = true;
              this.geometry = geometry;
              this.material = material;
            }
          }
          class Disposable {
            rotateX() { return this; }
            rotateY() { return this; }
            rotateZ() { return this; }
            translate() { return this; }
            dispose() {}
          }
          export class CylinderGeometry extends Disposable {}
          export class RingGeometry extends Disposable {}
          export class TorusGeometry extends Disposable {}
          export class OctahedronGeometry extends Disposable {}
          export class ConeGeometry extends Disposable {}
          export class BoxGeometry extends Disposable {}
          export class SphereGeometry extends Disposable {}
          export class PlaneGeometry extends Disposable {}
          export class MeshBasicMaterial extends Disposable {
            constructor(opts = {}) {
              super();
              Object.assign(this, opts);
              this.color = new Color(opts.color ?? 0xffffff);
            }
          }
          export class MeshStandardMaterial extends Disposable {
            constructor(opts = {}) {
              super();
              Object.assign(this, opts);
              this.color = new Color(opts.color ?? 0xffffff);
              this.emissive = new Color(opts.emissive ?? 0x000000);
            }
          }
          export class Color { constructor(v = 0) { this.v = v; } setHex(v) { this.v = v; } }
          export class Vector3 extends Vec3 {}
          export const DoubleSide = 2;
          export const AdditiveBlending = 2;
        `,
      };
    }
    return nextLoad(url, context);
  },
});

let MISSIONS;
let MissionManager;
let getNextMissionForMap;
try {
  ({ MISSIONS, MissionManager, getNextMissionForMap } =
    await import('../src/missions/missionManager.js'));
} finally {
  hooks.deregister();
}
const { EventBus } = await import('../src/engine/eventBus.js');
const { GameState } = await import('../src/engine/state.js');
const { GHISALBA_DATA } = await import('../src/world/maps/ghisalbaData.js');

function withMockStorage(fn) {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    return fn(store);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
}

function createMissionHarness() {
  const bus = new EventBus();
  const state = new GameState(bus);
  const scene = { add() {}, remove() {} };
  const manager = new MissionManager(scene, null, bus, state, null);
  const playerVehicle = {
    pos: { x: 0, y: 0, z: 0, heading: 0 },
    reset(sp) {
      this.pos = { x: sp.x, y: sp.y || 0, z: sp.z, heading: sp.heading || 0 };
    },
    getState() {
      return { ...this.pos, speed: 0, speedKmh: 0 };
    },
  };
  const aiTraffic = {
    pursuitCalls: [],
    setPursuitActive(active, count) {
      this.pursuitCalls.push({ active, count });
    },
    getNearestPoliceDistance() {
      return Infinity;
    },
  };
  return { manager, bus, state, playerVehicle, aiTraffic };
}

describe('MISSIONS data invariants', () => {
  it('defines unique IDs, positive rewards/timeLimits, and valid target arrays', () => {
    const ids = new Set();
    for (const m of MISSIONS) {
      assert.ok(!ids.has(m.id), `Duplicate mission id: ${m.id}`);
      ids.add(m.id);
      assert.ok(m.timeLimit > 0, `${m.id} must have positive timeLimit`);
      assert.ok(m.rewardCredits > 0, `${m.id} must have positive rewardCredits`);
      assert.ok(m.rewardRep > 0, `${m.id} must have positive rewardRep`);
      assert.ok(
        m.startPoint && Number.isFinite(m.startPoint.x) && Number.isFinite(m.startPoint.z),
        `${m.id} must define valid startPoint`
      );
      if (['delivery', 'checkpoint', 'pickup'].includes(m.type)) {
        assert.ok(m.targets.length > 0, `${m.id} (${m.type}) must define at least one target`);
      }
    }
  });
});

describe('MissionManager lifecycle & rewards', () => {
  it('completes a delivery mission, awards credits/rep, and records bestTime', () => {
    withMockStorage(() => {
      const { manager, bus, state, playerVehicle, aiTraffic } = createMissionHarness();
      const completed = [];
      bus.on('mission:complete', (p) => completed.push(p));

      const startCredits = state.getSnapshot().credits;
      const startRep = state.getSnapshot().reputation;

      assert.equal(manager.startMission('m1_express_delivery', playerVehicle, aiTraffic), true);
      const target = MISSIONS[0].targets[0];

      // Drive for 5s then arrive at drop zone
      manager.update(5, { x: 0, y: 0, z: 0, speed: 20, speedKmh: 72 }, aiTraffic);
      manager.update(0.1, { x: target.x, y: 0, z: target.z, speed: 20, speedKmh: 72 }, aiTraffic);

      assert.equal(completed.length, 1);
      const snap = state.getSnapshot();
      assert.ok(snap.credits >= startCredits + MISSIONS[0].rewardCredits);
      assert.ok(snap.reputation >= startRep + MISSIONS[0].rewardRep);
      assert.ok(snap.completedMissions.includes('m1_express_delivery'));
      assert.ok(snap.bestTimes.m1_express_delivery > 0);
    });
  });

  it('fails the mission cleanly when timeLimit expires', () => {
    withMockStorage(() => {
      const { manager, bus, playerVehicle, aiTraffic } = createMissionHarness();
      const failed = [];
      bus.on('mission:fail', (p) => failed.push(p));

      manager.startMission('m1_express_delivery', playerVehicle, aiTraffic);
      manager.update(
        MISSIONS[0].timeLimit + 1,
        { x: 0, y: 0, z: 120, speed: 0, speedKmh: 0 },
        aiTraffic
      );

      assert.equal(failed.length, 1);
    });
  });

  it('fails active mission on police:caught and aborts without rewards on abortMission()', () => {
    withMockStorage(() => {
      const { manager, bus, state, playerVehicle, aiTraffic } = createMissionHarness();
      const failed = [];
      bus.on('mission:fail', (p) => failed.push(p));

      manager.startMission('m1_express_delivery', playerVehicle, aiTraffic);
      bus.emit('police:caught', {});
      assert.equal(failed.length, 1);
      assert.equal(failed[0].reason, 'BUSTED BY NCPD');

      const creditsBeforeAbort = state.getSnapshot().credits;
      manager.startMission('m1_express_delivery', playerVehicle, aiTraffic);
      manager.abortMission(aiTraffic);
      assert.equal(manager.getActiveMissionState(), null);
      assert.equal(state.getSnapshot().credits, creditsBeforeAbort);
    });
  });

  it('partitions missions cleanly by mapId and validates Ghisalba anchors on real OSM nodes', () => {
    withMockStorage(() => {
      const { manager } = createMissionHarness();
      const neonMissions = manager.getMissions('neon_city');
      const ghisalbaMissions = manager.getMissions('ghisalba');

      assert.equal(neonMissions.length, 10);
      assert.equal(ghisalbaMissions.length, 6);
      assert.equal(neonMissions.length + ghisalbaMissions.length, MISSIONS.length);

      manager.setCity({ id: 'ghisalba' });
      assert.equal(manager.getMissions().length, 6);

      const nodeSet = new Set(GHISALBA_DATA.nodes.map(([x, z]) => `${x},${z}`));
      for (const m of ghisalbaMissions) {
        assert.ok(
          nodeSet.has(`${m.startPoint.x},${m.startPoint.z}`),
          `${m.id} startPoint must snap to a real Ghisalba OSM node`
        );
        const seenTargets = new Set();
        for (const t of m.targets) {
          const key = `${t.x},${t.z}`;
          assert.ok(nodeSet.has(key), `${m.id} target (${key}) must snap to a real OSM node`);
          assert.ok(!seenTargets.has(key), `${m.id} should not duplicate targets at ${key}`);
          seenTargets.add(key);
        }
      }

      const g4 = ghisalbaMissions.find((m) => m.id === 'g4_fuga_rotonde');
      const g5 = ghisalbaMissions.find((m) => m.id === 'g5_drift_industriale');
      const g6 = ghisalbaMissions.find((m) => m.id === 'g6_gauntlet_bassa');
      assert.equal(g4?.escapeDistance, 105);
      assert.equal(g5?.targetDriftScore, 2800);
      assert.equal(g6?.policeCount, 2);
    });
  });

  it('blocks cross-map startMission launches and scopes getNextMissionForMap to the active map', () => {
    withMockStorage(() => {
      const { manager, playerVehicle, aiTraffic } = createMissionHarness();

      // Default active map is neon_city -> launching a Ghisalba mission must be rejected
      assert.equal(manager.startMission('g1_ss498_sprint', playerVehicle, aiTraffic), false);
      assert.equal(manager.getActiveMissionState(), null);

      // Switching city to ghisalba allows Ghisalba missions and blocks neon_city missions
      manager.setCity({ id: 'ghisalba' });
      assert.equal(manager.startMission('m1_express_delivery', playerVehicle, aiTraffic), false);
      assert.equal(manager.startMission('g1_ss498_sprint', playerVehicle, aiTraffic), true);
      manager.abortMission(aiTraffic);

      // After last Neon City mission (m10), next mission must be null (never leak into g1!)
      assert.equal(getNextMissionForMap('m10_apex_grand_tour', 9999), null);
      assert.equal(getNextMissionForMap('g1_ss498_sprint', 9999)?.id, 'g2_circuito_ghisalba');
      assert.equal(getNextMissionForMap('g6_gauntlet_bassa', 9999), null);
    });
  });
});
