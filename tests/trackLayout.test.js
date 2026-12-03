import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRACK_CONFIG,
  sampleCenterline,
  nearestRoadPoint,
  trackCollision,
  analyzeLayout,
} from '../src/world/trackLayout.js';

const { samples, length } = sampleCenterline();
const wallDist = TRACK_CONFIG.ROAD_WIDTH / 2 + TRACK_CONFIG.RUNOFF;

describe('drift track layout', () => {
  it('is a closed, evenly sampled loop that fits inside the map bounds', () => {
    assert.ok(length > 700 && length < 1500, `lap length ${length.toFixed(0)} m`);
    const n = samples.length;
    const gaps = samples.map((s, i) => {
      const next = samples[(i + 1) % n];
      return Math.hypot(next.x - s.x, next.z - s.z);
    });
    assert.ok(Math.max(...gaps) < TRACK_CONFIG.STEP * 1.5, 'no gaps, including the loop seam');
    for (const s of samples) {
      assert.ok(Math.abs(s.x) + wallDist < TRACK_CONFIG.HALF_SIZE, 'inside map bounds (x)');
      assert.ok(Math.abs(s.z) + wallDist < TRACK_CONFIG.HALF_SIZE, 'inside map bounds (z)');
    }
  });

  it('has corners the barrier ribbon can follow and sections that never touch', () => {
    const { minRadius, minGap } = analyzeLayout(samples, length);
    assert.ok(minRadius > wallDist + 2, `tightest corner ${minRadius.toFixed(1)} m radius`);
    assert.ok(minGap > wallDist * 2 + 10, `distant sections ${minGap.toFixed(1)} m apart`);
  });
});

describe('drift track collision & road snap', () => {
  const s = samples[100];
  const side = { x: -s.tz, z: s.tx }; // lateral direction

  it('is clear on the asphalt and in the runoff', () => {
    assert.equal(trackCollision(samples, s.x, s.z, 1.65, wallDist), null);
    const x = s.x + side.x * (TRACK_CONFIG.ROAD_WIDTH / 2 + 2);
    const z = s.z + side.z * (TRACK_CONFIG.ROAD_WIDTH / 2 + 2);
    assert.equal(trackCollision(samples, x, z, 1.65, wallDist), null);
  });

  it('pushes the car back toward the track when it hits the barrier', () => {
    const x = s.x + side.x * wallDist;
    const z = s.z + side.z * wallDist;
    const col = trackCollision(samples, x, z, 1.65, wallDist);
    assert.ok(col?.hit);
    assert.ok(col.penetration > 1.5);
    assert.ok(col.normalX * side.x + col.normalZ * side.z < -0.9, 'normal points to the track');
    // Applying the push resolves the overlap
    assert.equal(
      trackCollision(samples, x + col.pushX * 1.01, z + col.pushZ * 1.01, 1.65, wallDist),
      null
    );
  });

  it('snaps to the centerline with a heading that faces the direction of travel', () => {
    const p = nearestRoadPoint(samples, s.x + side.x * 5, s.z + side.z * 5);
    assert.ok(Math.hypot(p.x - s.x, p.z - s.z) < TRACK_CONFIG.STEP);
    // heading 0 faces -Z: forward = (-sin h, -cos h)
    assert.ok(-Math.sin(p.heading) * s.tx - Math.cos(p.heading) * s.tz > 0.99);
  });
});
