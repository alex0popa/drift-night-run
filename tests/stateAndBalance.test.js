import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAR_IDS,
  CAR_SPECS,
  GameState,
  STORAGE_KEY,
  UPGRADE_MAX_LEVEL,
  computeEffectiveCarStats,
  isValidCarId,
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
});
