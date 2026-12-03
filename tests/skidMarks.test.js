import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Minimal Three.js stub: only what SkidMarks touches.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three' && context.parentURL?.endsWith('/skidMarks.js')) {
      return { url: 'stub:three', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'stub:three') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export class Vector3 { set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
          export class Quaternion { setFromAxisAngle() { return this; } }
          export class Matrix4 { compose(p, q, s) { this.p = { x: p.x, z: p.z }; this.s = { z: s.z }; return this; } }
          export class PlaneGeometry { rotateX() {} dispose() {} }
          export class MeshBasicMaterial { dispose() {} }
          export class InstancedMesh {
            constructor(g, m, max) { this.geometry = g; this.material = m; this.max = max; this.count = 0; this.writes = []; this.instanceMatrix = {}; }
            setMatrixAt(i, m) { this.writes.push(i); }
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

let SkidMarks;
try {
  ({ SkidMarks } = await import('../src/world/skidMarks.js'));
} finally {
  hooks.deregister();
}

function makeMarks(max) {
  const added = [];
  const removed = [];
  const scene = { add: (o) => added.push(o), remove: (o) => removed.push(o) };
  const marks = new SkidMarks(scene, max);
  return { marks, mesh: added[0], removed };
}

describe('SkidMarks ring buffer', () => {
  it('stamps only after the wheel moved far enough and breaks the trail when inactive', () => {
    const { marks, mesh } = makeMarks(10);
    marks.addWheel('rl', 0, 0, true); // first point only anchors the trail
    marks.addWheel('rl', 0, 0.1, true); // too short
    assert.equal(mesh.count, 0);
    marks.addWheel('rl', 0, 1, true);
    assert.equal(mesh.count, 1);
    marks.addWheel('rl', 0, 2, false); // trail broken
    marks.addWheel('rl', 0, 3, true); // re-anchors, no stamp
    assert.equal(mesh.count, 1);
  });

  it('ignores teleport-sized jumps', () => {
    const { marks, mesh } = makeMarks(10);
    marks.addWheel('rl', 0, 0, true);
    marks.addWheel('rl', 0, 50, true);
    assert.equal(mesh.count, 0);
  });

  it('caps instances at maxSegments and overwrites the oldest first', () => {
    const { marks, mesh } = makeMarks(4);
    for (let i = 0; i < 7; i++) marks.stampAt(i, 0, 0);
    assert.equal(mesh.count, 4, 'never exceeds the pool size');
    assert.deepEqual(mesh.writes, [0, 1, 2, 3, 0, 1, 2], 'wraps around over the oldest slots');
  });

  it('clear() empties the pool and dispose() removes the mesh', () => {
    const { marks, mesh, removed } = makeMarks(4);
    marks.stampAt(0, 0, 0);
    marks.clear();
    assert.equal(mesh.count, 0);
    marks.dispose();
    assert.equal(removed[0], mesh);
  });
});
