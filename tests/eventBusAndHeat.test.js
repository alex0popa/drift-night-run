import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { EventBus } from '../src/engine/eventBus.js';
import { HEAT_LEVELS, HeatSystem, UNIT_TYPE_SPECS } from '../src/vehicles/ai/heatSystem.js';

describe('EventBus', () => {
  it('delivers events, supports once(), and allows unsubscribing during emit', () => {
    const bus = new EventBus();
    const calls = [];

    const unsub = bus.on('ping', (p) => {
      calls.push(`a:${p}`);
      unsub();
    });
    bus.on('ping', (p) => calls.push(`b:${p}`));
    bus.once('ping', (p) => calls.push(`once:${p}`));

    bus.emit('ping', 1);
    bus.emit('ping', 2);

    assert.deepEqual(calls, ['a:1', 'b:1', 'once:1', 'b:2']);
  });

  it('rejects non-function handlers with TypeError', () => {
    const bus = new EventBus();
    assert.throws(() => bus.on('bad', null), TypeError);
  });
});

describe('HeatSystem & HEAT_LEVELS', () => {
  it('escalates police speed and unit caps monotonically from Heat 1 to 5', () => {
    for (let lvl = 1; lvl <= 5; lvl++) {
      const cfg = HEAT_LEVELS[lvl];
      assert.ok(cfg, `Missing HEAT_LEVELS[${lvl}]`);
      assert.ok(cfg.minSpeed < cfg.maxSpeed);
      assert.ok(cfg.unitTypes.length > 0);
      for (const unitType of cfg.unitTypes) {
        const spec = UNIT_TYPE_SPECS[unitType];
        assert.ok(spec, `Unknown unit type ${unitType}`);
        assert.ok(spec.maxHealth > 0 && spec.mass > 0);
      }
      if (lvl > 1) {
        assert.ok(cfg.minSpeed > HEAT_LEVELS[lvl - 1].minSpeed);
        assert.ok(cfg.maxSpeed > HEAT_LEVELS[lvl - 1].maxSpeed);
        assert.ok(cfg.maxUnits >= HEAT_LEVELS[lvl - 1].maxUnits);
      }
    }
  });

  it('escalates heat on infractions and resets cleanly via resetHeat()', () => {
    const bus = new EventBus();
    const events = [];
    bus.on('police:heatChange', (payload) => events.push(payload));

    const heat = new HeatSystem(bus);
    assert.equal(heat.level, 0);
    assert.equal(heat.status, 'clear');

    heat.setFreeRoamEnabled(true);
    heat.addInfraction('pedestrian_hit', { witnessed: true });
    assert.ok(heat.level >= 1, 'Expected infraction to raise heat level');
    assert.equal(heat.status, 'pursuit');

    heat.bustProgress = 0.6;
    heat.resetHeat();
    assert.equal(heat.level, 0);
    assert.equal(heat.heat, 0);
    assert.equal(heat.bustProgress, 0);
    assert.equal(heat.status, 'patrol');
    assert.ok(events.length > 0);
  });
});
