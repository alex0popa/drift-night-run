import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAR_IDS,
  CAR_SPECS,
  GameState,
  UPGRADE_MAX_LEVEL,
  computeEffectiveCarStats,
  isValidCarId,
} from '../src/engine/state.js';
import { HEAT_LEVELS } from '../src/vehicles/ai/heatSystem.js';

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

  it('scales effective car stats monotonically across upgrade tiers without NaN', () => {
    for (const id of CAR_IDS) {
      const base = computeEffectiveCarStats(id, { engine: 0, handling: 0, nitro: 0, armor: 0 });
      const maxed = computeEffectiveCarStats(id, {
        engine: UPGRADE_MAX_LEVEL,
        handling: UPGRADE_MAX_LEVEL,
        nitro: UPGRADE_MAX_LEVEL,
        armor: UPGRADE_MAX_LEVEL,
      });

      assert.ok(maxed.maxSpeed > base.maxSpeed, `${id} engine upgrade should increase maxSpeed`);
      assert.ok(
        maxed.acceleration > base.acceleration,
        `${id} engine upgrade should increase acceleration`
      );
      assert.ok(maxed.handling > base.handling, `${id} handling upgrade should increase handling`);
      assert.ok(
        maxed.nitroCapacity > base.nitroCapacity,
        `${id} nitro upgrade should increase nitroCapacity`
      );
      assert.ok(maxed.armor > base.armor, `${id} armor upgrade should increase armor`);
    }
  });
});

describe('GameState core state transitions', () => {
  it('initializes safely without browser localStorage and selects specter by default', () => {
    const gs = new GameState();
    const snap = gs.getSnapshot();
    assert.equal(snap.selectedCar, 'specter');
    assert.ok(Array.isArray(snap.ownedCars));
    assert.ok(snap.ownedCars.includes('specter'));
  });
});
