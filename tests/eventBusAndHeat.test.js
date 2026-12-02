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

  it('transitions pursuit -> cooldown -> evaded when LOS is lost and awards bounty', () => {
    const bus = new EventBus();
    const evadedEvents = [];
    bus.on('police:evaded', (p) => evadedEvents.push(p));

    const heat = new HeatSystem(bus);
    heat.setFreeRoamEnabled(true);
    heat.addInfraction('pedestrian_hit', { witnessed: true });
    assert.equal(heat.status, 'pursuit');

    // Lose LOS for > 3s -> enters cooldown
    heat.updatePursuitLifecycle(3.2, {
      anyLOS: false,
      closeBustCount: 0,
      playerSpeedKmh: 120,
      nearestCopDist: 150,
      playerState: { x: 0, z: 0 },
    });
    assert.equal(heat.status, 'cooldown');

    // Stay out of sight until evadeProgress reaches 1
    let evaded = false;
    for (let i = 0; i < 40 && !evaded; i++) {
      const res = heat.updatePursuitLifecycle(0.5, {
        anyLOS: false,
        closeBustCount: 0,
        playerSpeedKmh: 120,
        nearestCopDist: 150,
        playerState: { x: 0, z: 0 },
      });
      evaded = res.evaded;
    }

    assert.equal(evaded, true);
    assert.equal(heat.level, 0);
    assert.equal(heat.status, 'patrol');
    assert.equal(evadedEvents.length, 1);
    assert.ok(evadedEvents[0].bounty > 0);
  });

  it('triggers busted when pinned at low speed and isolates inMissionPursuit from free-roam heat', () => {
    const bus = new EventBus();
    const caughtEvents = [];
    bus.on('police:caught', (p) => caughtEvents.push(p));

    const heat = new HeatSystem(bus);
    heat.setFreeRoamEnabled(true);
    heat.addInfraction('police_hit');

    let busted = false;
    for (let i = 0; i < 20 && !busted; i++) {
      const res = heat.updatePursuitLifecycle(0.25, {
        anyLOS: true,
        closeBustCount: 2,
        playerSpeedKmh: 5,
        nearestCopDist: 4,
        playerState: { x: 0, z: 0 },
      });
      busted = res.busted;
    }

    assert.equal(busted, true);
    assert.equal(heat.status, 'busted');
    assert.equal(caughtEvents.length, 1);
    assert.equal(caughtEvents[0].freeRoam, true);
    assert.ok(caughtEvents[0].fine > 0);

    // Mission pursuit hides free-roam heat in snapshot
    const missionHeat = new HeatSystem(bus);
    missionHeat.setFreeRoamEnabled(true);
    missionHeat.addInfraction('police_hit');
    missionHeat.setMissionPursuit(true);
    const snap = missionHeat.getSnapshot(3, 0);
    assert.equal(snap.inMissionPursuit, true);
    assert.equal(snap.level, 0);
    assert.equal(snap.heat, 0);
  });
});
