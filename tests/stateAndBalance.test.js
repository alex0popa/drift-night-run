import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAR_IDS,
  CAR_SPECS,
  GameState,
  MAP_IDS,
  STORAGE_KEY,
  UPGRADE_MAX_LEVEL,
  computeEffectiveCarStats,
  isValidCarId,
  isValidMapId,
} from '../src/engine/state.js';
import { HEAT_LEVELS } from '../src/vehicles/ai/heatSystem.js';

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

describe('CAR_SPECS & police chase balance invariants', () => {
  it('defines valid finite positive physics stats for every car', () => {
    assert.ok(CAR_IDS.length >= 6);
    assert.ok(isValidCarId('specter'));
    assert.equal(isValidCarId('__proto__'), false);
    assert.equal(isValidCarId('nonexistent'), false);

    for (const id of CAR_IDS) {
      const spec = CAR_SPECS[id];
      for (const field of [
        'maxSpeed',
        'acceleration',
        'handling',
        'nitroCapacity',
        'nitroBoost',
        'armor',
        'driftControl',
      ]) {
        assert.ok(
          Number.isFinite(spec[field]) && spec[field] > 0,
          `${id}.${field} must be a finite positive number (got ${spec[field]})`
        );
      }
    }
  });

  it('keeps every player car faster than Heat 1 police so starter chases stay fair', () => {
    const heat1Max = HEAT_LEVELS[1].maxSpeed;
    for (const id of CAR_IDS) {
      assert.ok(
        CAR_SPECS[id].maxSpeed > heat1Max,
        `${id}.maxSpeed (${CAR_SPECS[id].maxSpeed}) must exceed Heat 1 police maxSpeed (${heat1Max})`
      );
    }
  });

  it('scales effective car stats monotonically across every upgrade tier with finite values', () => {
    const scaledFields = [
      'maxSpeed',
      'acceleration',
      'handling',
      'driftControl',
      'nitroCapacity',
      'nitroBoost',
      'armor',
    ];

    for (const id of CAR_IDS) {
      let prev = computeEffectiveCarStats(id, { engine: 0, handling: 0, nitro: 0, armor: 0 });
      for (let tier = 1; tier <= UPGRADE_MAX_LEVEL; tier++) {
        const curr = computeEffectiveCarStats(id, {
          engine: tier,
          handling: tier,
          nitro: tier,
          armor: tier,
        });
        for (const field of scaledFields) {
          assert.ok(Number.isFinite(curr[field]), `${id}.${field} at tier ${tier} must be finite`);
          assert.ok(
            curr[field] > prev[field],
            `${id}.${field} must increase from tier ${tier - 1} (${prev[field]}) to ${tier} (${curr[field]})`
          );
        }
        prev = curr;
      }
    }
  });
});

describe('GameState core state transitions', () => {
  it('initializes defaults, persists credits/settings, and rejects prototype-pollution keys', () => {
    withMockStorage((store) => {
      store.set(
        STORAGE_KEY,
        JSON.stringify({ selectedCar: '__proto__', ownedCars: ['__proto__'] })
      );
      const gs = new GameState();
      const snap = gs.getSnapshot();

      assert.equal(snap.selectedCar, 'specter');
      assert.ok(snap.ownedCars.includes('specter'));
      assert.equal(snap.ownedCars.includes('__proto__'), false);

      gs.recordMaxHeat(3);
      assert.equal(gs.getSnapshot().stats.maxHeatReached, 3);
      assert.ok(store.has(STORAGE_KEY));
    });
  });

  it('enforces economy, rep, upgrade caps, and ownership guards', () => {
    withMockStorage(() => {
      const gs = new GameState();

      // Cannot select or upgrade an unowned car
      assert.equal(gs.selectCar('ronin'), false);
      assert.equal(gs.upgradeCar('ronin', 'engine'), false);

      // Cannot buy ronin with default credits (500) & rep (0)
      assert.equal(gs.canBuyCar('ronin').ok, false);
      assert.equal(gs.buyCar('ronin'), false);

      // Grant sufficient rep & credits -> purchase succeeds once, double purchase rejected
      gs.addRewards({ credits: CAR_SPECS.ronin.price, reputation: CAR_SPECS.ronin.repRequired });
      assert.equal(gs.buyCar('ronin'), true);
      assert.equal(gs.getSnapshot().selectedCar, 'ronin');
      assert.equal(gs.buyCar('ronin'), false);

      // Upgrade engine up to UPGRADE_MAX_LEVEL, then reject further upgrades
      gs.addRewards({ credits: 50000 });
      for (let tier = 0; tier < UPGRADE_MAX_LEVEL; tier++) {
        assert.equal(gs.upgradeCar('ronin', 'engine'), true);
      }
      assert.equal(gs.upgradeCar('ronin', 'engine'), false);

      // chargeCredits never drops below 0
      const remaining = gs.getSnapshot().credits;
      const charged = gs.chargeCredits(remaining + 9999);
      assert.equal(charged, remaining);
      assert.equal(gs.getSnapshot().credits, 0);

      // recordMissionComplete updates bestTimes only when faster and rejects unsafe keys
      assert.equal(gs.recordMissionComplete('__proto__', 10), false);
      assert.equal(gs.recordMissionComplete('m1_express_delivery', 30.5), true);
      assert.equal(gs.recordMissionComplete('m1_express_delivery', 35.0), false);
      assert.equal(gs.recordMissionComplete('m1_express_delivery', 24.2), true);
      assert.equal(gs.getSnapshot().bestTimes.m1_express_delivery, 24.2);
    });
  });

  it('validates MAP_IDS, sanitizes persisted selectedMap, and persists selectMap cleanly', () => {
    assert.ok(MAP_IDS.includes('neon_city') && MAP_IDS.includes('ghisalba'));
    assert.equal(isValidMapId('ghisalba'), true);
    assert.equal(isValidMapId('__proto__'), false);
    assert.equal(isValidMapId('unknown_city'), false);

    withMockStorage((store) => {
      store.set(STORAGE_KEY, JSON.stringify({ selectedMap: '__proto__' }));
      const gs = new GameState();
      assert.equal(gs.getSnapshot().selectedMap, 'neon_city');

      assert.equal(gs.selectMap('ghisalba'), 'ghisalba');
      assert.equal(gs.getSnapshot().selectedMap, 'ghisalba');

      const reloaded = new GameState();
      assert.equal(reloaded.getSnapshot().selectedMap, 'ghisalba');

      assert.equal(reloaded.selectMap('ghisalba'), 'ghisalba');
      assert.equal(reloaded.selectMap('constructor'), 'neon_city');
      assert.equal(reloaded.getSnapshot().selectedMap, 'neon_city');
    });
  });
});
