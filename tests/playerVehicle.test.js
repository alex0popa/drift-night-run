import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Minimal stubs for browser-only Three.js and procedural 3D car mesh factory
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three' && context.parentURL?.endsWith('/playerVehicle.js')) {
      return { url: 'stub:three', shortCircuit: true };
    }
    if (specifier === './carModels.js' && context.parentURL?.endsWith('/playerVehicle.js')) {
      return { url: 'stub:carModels', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'stub:three') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export class Vector3 {
            constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
            set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
          }
        `,
      };
    }
    if (url === 'stub:carModels') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const makeWheel = () => ({ rotation: { y: 0 }, userData: { spinMesh: { rotation: { x: 0 } } } });
          export function createCarMesh() {
            return {
              root: { position: { set() {} }, rotation: { y: 0 } },
              wheelRadius: 0.35,
              dimensions: { radius: 1.65 },
              wheels: { fl: makeWheel(), fr: makeWheel(), rl: makeWheel(), rr: makeWheel() },
              wheelPoints: { rl: { x: -0.9, y: 0.3, z: 1.3 }, rr: { x: 0.9, y: 0.3, z: 1.3 } },
              exhaustPoints: [{ x: -0.4, y: 0.35, z: 2.0 }, { x: 0.4, y: 0.35, z: 2.0 }],
              setBrakeLight() {},
              setNitroGlow() {},
              setBodyMotion() {},
              setDamage() {},
              setNightFactor() {},
              dispose() {},
            };
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

let PlayerVehicle;
try {
  ({ PlayerVehicle } = await import('../src/vehicles/playerVehicle.js'));
} finally {
  hooks.deregister();
}
const { CAR_IDS, CAR_SPECS } = await import('../src/engine/state.js');
const { EventBus } = await import('../src/engine/eventBus.js');

function createHarness(carId = 'specter', { city = null, particles = null } = {}) {
  const bus = new EventBus();
  const mockCity = city || {
    spawnPoint: { x: 0, y: 0, z: 0, heading: 0 },
    mapBounds: { halfSize: 5000 },
    getCollision: () => ({ hit: false }),
    getNearestRoadPoint: () => ({ x: 0, z: 0, heading: 0 }),
  };
  const smokeCalls = [];
  const mockParticles = particles || {
    emitDriftSmoke: (_pos, _vel, intensity) => smokeCalls.push(intensity),
    emitNitroFlame: () => {},
    emitSparks: () => {},
  };
  const car = new PlayerVehicle(null, mockCity, mockParticles, bus, carId);
  return { car, bus, smokeCalls };
}

function stepCar(car, seconds, input, dt = 1 / 60) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    car.update(dt, input, true);
  }
}

describe('PlayerVehicle acceleration & top speed', () => {
  it('reaches advertised maxSpeed across all 6 cars without NaN or overshoot', () => {
    for (const id of CAR_IDS) {
      const { car } = createHarness(id);
      stepCar(car, 14, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false });
      const target = CAR_SPECS[id].maxSpeed;
      assert.ok(Number.isFinite(car.speed), `${id} speed must remain finite`);
      assert.ok(
        car.vForward >= target * 0.98 && car.vForward <= target + 0.5,
        `${id} reached ${car.vForward.toFixed(2)} m/s, expected ~${target} m/s`
      );
    }
  });
});

describe('PlayerVehicle drift physics & scoring', () => {
  it('initiates a controllable high-speed drift and exits cleanly on release', () => {
    const { car } = createHarness('specter');
    // Launch to ~35 m/s
    car.vz = -35;
    car.vForward = 35;

    // Initiate & hold handbrake drift
    stepCar(car, 1.0, { throttle: 1, brake: 0, steer: 1, handbrake: true, nitro: false });
    assert.equal(car.isDrifting, true, 'Car should register drift at high speed');
    assert.ok(
      Math.abs(car.driftAngle) > 0.16 && Math.abs(car.driftAngle) < 1.1,
      `Slip angle should be controllable (got ${car.driftAngle.toFixed(3)} rad)`
    );
    assert.ok(car.driftScoreCurrent > 0, 'Drift should accumulate positive score');

    // Release steer & handbrake -> exits drift cleanly
    stepCar(car, 1.0, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false });
    assert.equal(car.isDrifting, false, 'Car should exit drift cleanly after release');
    assert.ok(Math.abs(car.driftAngle) < 0.1, 'Slip angle should damp back near zero');
  });

  it('accumulates drift score consistently at 60 FPS and 120 FPS (framerate-independent)', () => {
    const runAtDt = (dt) => {
      const { car } = createHarness('specter');
      car.vz = -32;
      car.vForward = 32;
      stepCar(car, 1.2, { throttle: 1, brake: 0, steer: 1, handbrake: true, nitro: false }, dt);
      return car.driftScoreCurrent;
    };

    const score60 = runAtDt(1 / 60);
    const score120 = runAtDt(1 / 120);
    assert.ok(score60 > 50 && score120 > 50, `Expected non-zero scores (${score60}, ${score120})`);
    const ratio = score120 / score60;
    assert.ok(
      ratio > 0.85 && ratio < 1.15,
      `120 FPS score (${score120}) diverged too far from 60 FPS (${score60})`
    );
  });

  it('damps smoothly without velocity snap when Nitro ends mid-drift', () => {
    const { car } = createHarness('specter');
    // Accelerate with Nitro well above base maxSpeed (48 m/s)
    car.vz = -62;
    car.vForward = 62;

    // Establish drift with Nitro active
    stepCar(car, 0.35, { throttle: 1, brake: 0, steer: 1, handbrake: true, nitro: true });
    const vBeforeRelease = car.vForward;
    assert.ok(vBeforeRelease > CAR_SPECS.specter.maxSpeed, 'Should be above base maxSpeed');

    // Release Nitro on the next frame while still drifting with throttle held
    car.update(1 / 60, { throttle: 1, brake: 0, steer: 1, handbrake: false, nitro: false }, true);
    const singleFrameDrop = vBeforeRelease - car.vForward;
    assert.ok(
      singleFrameDrop < 2.5,
      `Unexpected single-frame speed snap of -${singleFrameDrop.toFixed(2)} m/s when Nitro ended mid-drift`
    );
  });
});

describe('PlayerVehicle handbrake, burnout & pause safety', () => {
  it('brings car to a full stop when holding handbrake alone in reverse or at low forward speed', () => {
    // Reverse case
    const { car: revCar } = createHarness('specter');
    revCar.vz = 15; // heading = 0 => forward is -Z, so +Z is reverse (-15 m/s)
    revCar.vForward = -15;
    stepCar(revCar, 2.0, { throttle: 0, brake: 0, steer: 0, handbrake: true, nitro: false });
    assert.equal(revCar.vForward, 0, 'Handbrake should stop reverse motion cleanly');

    // Slow forward creep case (<= 3 m/s)
    const { car: slowCar } = createHarness('specter');
    slowCar.vz = -2.5;
    slowCar.vForward = 2.5;
    stepCar(slowCar, 0.5, { throttle: 0, brake: 0, steer: 0, handbrake: true, nitro: false });
    assert.equal(slowCar.vForward, 0, 'Handbrake should stop slow forward creep cleanly');
  });

  it('performs stationary burnout with smoke, blocks nitro, and gives launch kick on release', () => {
    const { car, smokeCalls } = createHarness('specter');
    const nitroStart = car.nitro;

    // Hold throttle + brake + nitro from standstill
    stepCar(car, 0.6, { throttle: 1, brake: 1, steer: 0, handbrake: false, nitro: true });
    assert.equal(car.isBurnout, true);
    assert.equal(car.isNitro, false, 'Nitro must not activate during stationary burnout');
    assert.ok(car.nitro >= nitroStart, 'Nitro should not drain during burnout');
    assert.ok(car.rpm > 0.8, `Expected high burnout RPM (got ${car.rpm.toFixed(2)})`);
    assert.ok(Math.abs(car.vForward) < 0.2, 'Car should stay stationary during burnout');
    assert.ok(
      smokeCalls.some((intensity) => intensity === 1.1),
      'Burnout should emit heavy tire smoke'
    );

    // Release brake with throttle held -> launch kick fires
    car.update(1 / 60, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false }, true);
    assert.equal(car.isBurnout, false);
    assert.ok(
      car.vForward > 1.5,
      `Expected launch kick on burnout release (got ${car.vForward.toFixed(2)} m/s)`
    );
  });

  it('clears armed burnout launch kick when leaving driving mode (clearTransientState)', () => {
    const { car } = createHarness('specter');
    stepCar(car, 0.8, { throttle: 1, brake: 1, steer: 0, handbrake: false, nitro: false });
    assert.equal(car.isBurnout, true);

    // Simulate entering pause menu
    car.clearTransientState();
    assert.equal(car.isBurnout, false);

    // Resume holding only throttle: should accelerate normally without stored launch kick
    car.update(1 / 60, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false }, true);
    assert.ok(
      car.vForward < 0.5,
      `Stored launch kick should not fire after pause (got ${car.vForward.toFixed(2)} m/s)`
    );
  });
});

describe('PlayerVehicle collisions & impulse hardening', () => {
  it('cancels drift and suppresses exit boost on hard wall impact', () => {
    let triggerWall = false;
    const wallCity = {
      spawnPoint: { x: 0, y: 0, z: 0, heading: 0 },
      mapBounds: { halfSize: 5000 },
      getCollision: () => {
        if (!triggerWall) return { hit: false };
        triggerWall = false;
        return { hit: true, pushX: 0, pushZ: 1, normalX: 0, normalZ: 1, type: 'block' };
      },
      getNearestRoadPoint: () => ({ x: 0, z: 0, heading: 0 }),
    };

    const { car } = createHarness('specter', { city: wallCity });
    car.vz = -30;
    car.vForward = 30;
    stepCar(car, 0.9, { throttle: 1, brake: 0, steer: 1, handbrake: true, nitro: false });
    assert.equal(car.isDrifting, true);

    const preImpactVForward = car.vForward;
    triggerWall = true;
    car.update(1 / 60, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false }, true);
    assert.equal(car.isDrifting, false, 'Hard wall hit must cancel active drift');
    assert.equal(car._driftHoldTime, 0, 'Hard wall hit must reset drift hold time');
    assert.ok(
      car.vForward < preImpactVForward,
      `Hard wall hit must suppress drift exit boost (before=${preImpactVForward.toFixed(2)}, after=${car.vForward.toFixed(2)})`
    );
  });

  it('ignores non-finite impulses and updates kinematics immediately for valid impulses', () => {
    const { car } = createHarness('specter');
    const initialHealth = car.health;

    car.applyImpulse(Number.NaN, 5, 10);
    car.applyImpulse(5, Number.POSITIVE_INFINITY, 10);
    assert.equal(car.vx, 0);
    assert.equal(car.vz, 0);
    assert.equal(car.health, initialHealth);

    car.applyImpulse(0, -10, 15);
    assert.equal(car.vForward, 10);
    assert.equal(car.speed, 10);
    assert.equal(car.health, initialHealth - 15);
  });
});

describe('PlayerVehicle high-speed cornering grip loss', () => {
  it('chirps and slides a little when turning hard near top speed, but not at low speed', () => {
    const steerHard = { throttle: 1, brake: 0, steer: 1, handbrake: false, nitro: false };

    const fast = createHarness('specter');
    fast.car.vz = -45;
    fast.car.vForward = 45;
    stepCar(fast.car, 1.0, steerHard);
    assert.ok(fast.car._cornerSlide > 0.2, 'tyres should lose grip at speed');
    assert.ok(fast.smokeCalls.length > 0, 'should emit tyre smoke');
    assert.ok(Math.abs(fast.car.driftAngle) < 0.6, 'slide stays mild, not a spin-out');

    const slow = createHarness('specter');
    slow.car.vz = -15;
    slow.car.vForward = 15;
    stepCar(slow.car, 1.0, steerHard);
    assert.equal(slow.car._cornerSlide, 0);
    assert.equal(slow.smokeCalls.length, 0);
  });
});

describe('PlayerVehicle skid marks', () => {
  function withSpyMarks(car) {
    const calls = { wheel: [], stamp: 0 };
    car.skidMarks = {
      addWheel: (id, _x, _z, active) => calls.wheel.push({ id, active }),
      stampAt: () => calls.stamp++,
    };
    return calls;
  }

  it('lays rear-wheel marks while drifting and breaks the trail when driving straight', () => {
    const { car } = createHarness('specter');
    const calls = withSpyMarks(car);
    car.vz = -35;
    car.vForward = 35;
    stepCar(car, 1.0, { throttle: 1, brake: 0, steer: 1, handbrake: true, nitro: false });
    assert.ok(
      calls.wheel.some((c) => c.id === 'rl' && c.active),
      'rl should mark while drifting'
    );
    assert.ok(
      calls.wheel.some((c) => c.id === 'rr' && c.active),
      'rr should mark while drifting'
    );

    calls.wheel.length = 0;
    stepCar(car, 2.0, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false });
    assert.ok(calls.wheel.length > 0);
    assert.ok(
      calls.wheel.slice(-5).every((c) => !c.active),
      'no marks once the drift ended'
    );
  });

  it('stamps burnout patches only a few times, then stops', () => {
    const { car } = createHarness('specter');
    const calls = withSpyMarks(car);
    stepCar(car, 4.0, { throttle: 1, brake: 1, steer: 0, handbrake: false, nitro: false });
    assert.ok(calls.stamp > 0, 'burnout leaves marks');
    assert.ok(calls.stamp <= 14, 'burnout marks are capped');
  });
});
