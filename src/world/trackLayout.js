/**
 * Drift track layout: pure geometry (no Three.js) so it can be unit-tested in Node.
 * The circuit is a closed Catmull-Rom spline resampled at a fixed step; collision is a
 * distance-to-centerline test against a continuous barrier wall.
 */

export const TRACK_CONFIG = {
  ROAD_WIDTH: 16, // asphalt width (m)
  RUNOFF: 4, // gravel/grass between asphalt edge and barrier (m)
  STEP: 2.5, // centerline sample spacing (m)
  HALF_SIZE: 160, // map bounds half extent (m)
};

// Compact counter-clockwise technical circuit: three hairpins, chicanes and a return sweeper.
export const TRACK_CONTROL_POINTS = [
  [-100, 65],
  [-40, 65],
  [20, 65],
  [80, 65],
  [110, 65],
  [125, 59],
  [131, 44],
  [125, 29],
  [110, 23],
  [70, 23],
  [40, 19],
  [10, 27],
  [-25, 23],
  [-60, 24],
  [-75, 18],
  [-81, 3],
  [-75, -12],
  [-60, -18],
  [-25, -18],
  [10, -14],
  [40, -19],
  [70, -18],
  [85, -24],
  [91, -39],
  [85, -54],
  [70, -60],
  [35, -60],
  [-20, -65],
  [-80, -66],
  [-125, -47],
  [-142, -7],
  [-135, 38],
  [-118, 61],
];

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 *
      (2 * p1[0] +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 *
      (2 * p1[1] +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

/**
 * Samples the closed spline at ~uniform arc-length spacing.
 * @returns {{ samples: Array<{x:number,z:number,tx:number,tz:number,s:number}>, length: number }}
 *   `tx,tz` is the unit tangent (direction of travel); `s` the distance along the lap.
 */
export function sampleCenterline(points = TRACK_CONTROL_POINTS, step = TRACK_CONFIG.STEP) {
  const n = points.length;
  const dense = [];
  const sub = 24;
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    for (let k = 0; k < sub; k++) dense.push(catmullRom(p0, p1, p2, p3, k / sub));
  }

  // Arc-length table over the closed dense polyline
  const cum = [0];
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1];
    const b = dense[i % dense.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[cum.length - 1];
  const count = Math.max(8, Math.round(total / step));
  const ds = total / count;

  const samples = [];
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const target = i * ds;
    while (cum[seg + 1] < target) seg++;
    const a = dense[seg];
    const b = dense[(seg + 1) % dense.length];
    const f = (target - cum[seg]) / Math.max(cum[seg + 1] - cum[seg], 1e-9);
    samples.push({
      x: a[0] + (b[0] - a[0]) * f,
      z: a[1] + (b[1] - a[1]) * f,
      tx: 0,
      tz: 0,
      s: target,
    });
  }
  for (let i = 0; i < count; i++) {
    const a = samples[(i - 1 + count) % count];
    const b = samples[(i + 1) % count];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    samples[i].tx = dx / len;
    samples[i].tz = dz / len;
  }
  return { samples, length: total };
}

/** Nearest centerline sample (brute force: a few hundred samples, cheap enough per frame). */
export function nearestSample(samples, x, z) {
  let best = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const dx = x - samples[i].x;
    const dz = z - samples[i].z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = i;
    }
  }
  return { index: best, dist: Math.sqrt(bestD2) };
}

/** Same contract as the city's getNearestRoadPoint: vehicle heading 0 faces -Z. */
export function nearestRoadPoint(samples, x, z) {
  const { index } = nearestSample(samples, x, z);
  const s = samples[index];
  return { x: s.x, z: s.z, heading: Math.atan2(-s.tx, -s.tz), nodeId: `track-${index}` };
}

/**
 * Barrier collision: the wall sits `wallDist` from the centerline. Returns null when clear,
 * otherwise the same shape as the city's getCollision (normal points back toward the track).
 */
export function trackCollision(samples, x, z, radius, wallDist) {
  const { index, dist } = nearestSample(samples, x, z);
  const penetration = dist + radius - wallDist;
  if (penetration <= 0) return null;
  const s = samples[index];
  const inv = 1 / Math.max(dist, 1e-6);
  const nx = (s.x - x) * inv;
  const nz = (s.z - z) * inv;
  return {
    hit: true,
    normalX: nx,
    normalZ: nz,
    penetration,
    pushX: nx * penetration,
    pushZ: nz * penetration,
    type: 'wall',
  };
}

/** Diagnostics used by tests: minimum turn radius and closest approach of distant sections. */
export function analyzeLayout(samples, length) {
  const n = samples.length;
  let minRadius = Infinity;
  for (let i = 0; i < n; i++) {
    const a = samples[i];
    const b = samples[(i + 4) % n];
    const dot = Math.max(-1, Math.min(1, a.tx * b.tx + a.tz * b.tz));
    const ang = Math.acos(dot);
    const arc = (((b.s - a.s) % length) + length) % length;
    if (ang > 1e-3) minRadius = Math.min(minRadius, arc / ang);
  }
  let minGap = Infinity;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const arc = Math.min(samples[j].s - samples[i].s, length - (samples[j].s - samples[i].s));
      if (arc < 120) continue;
      minGap = Math.min(
        minGap,
        Math.hypot(samples[i].x - samples[j].x, samples[i].z - samples[j].z)
      );
    }
  }
  return { minRadius, minGap };
}
