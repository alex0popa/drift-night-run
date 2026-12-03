/**
 * Pooled tyre skid marks: one InstancedMesh used as a ring buffer, so memory/draw cost is
 * constant (1 draw call) and the oldest marks are overwritten once `maxSegments` is reached.
 */

import * as THREE from 'three';

const MIN_SEGMENT = 0.35; // m between stamped quads
const MAX_SEGMENT = 3.5; // longer jump = teleport/respawn -> start a new trail
const MARK_Y = 0.02; // just above the road surface (y = 0)

export class SkidMarks {
  constructor(scene, maxSegments = 500) {
    this._scene = scene;
    this._max = maxSegments;
    this._next = 0;
    this._used = 0;
    this._last = new Map(); // wheel id -> { x, z } of the last stamped point

    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({
      color: 0x05060a,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this._mesh = new THREE.InstancedMesh(geometry, material, maxSegments);
    this._mesh.name = 'SkidMarks';
    this._mesh.count = 0;
    this._mesh.frustumCulled = false;
    this._scene.add(this._mesh);

    this._pos = new THREE.Vector3();
    this._scale = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._matrix = new THREE.Matrix4();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  /**
   * Call every frame per wheel. While `active`, stamps a quad whenever the wheel has moved
   * far enough from its last stamp; when inactive the trail is broken.
   */
  addWheel(id, x, z, active, width = 0.28) {
    if (!active) {
      this._last.delete(id);
      return;
    }
    const last = this._last.get(id);
    if (!last) {
      this._last.set(id, { x, z });
      return;
    }
    const dx = x - last.x;
    const dz = z - last.z;
    const len = Math.hypot(dx, dz);
    if (len < MIN_SEGMENT) return;
    if (len > MAX_SEGMENT) {
      last.x = x;
      last.z = z;
      return;
    }
    this._stamp((x + last.x) / 2, (z + last.z) / 2, Math.atan2(dx, dz), width, len * 1.08);
    last.x = x;
    last.z = z;
  }

  /** Stamps a quad of the given length centred on (x, z), e.g. for a stationary burnout. */
  stampAt(x, z, heading, length = 0.8, width = 0.28) {
    this._stamp(x, z, heading, width, length);
  }

  _stamp(x, z, yaw, width, length) {
    this._pos.set(x, MARK_Y, z);
    this._quat.setFromAxisAngle(this._up, yaw);
    this._scale.set(width, 1, length);
    this._matrix.compose(this._pos, this._quat, this._scale);
    this._mesh.setMatrixAt(this._next, this._matrix);
    this._next = (this._next + 1) % this._max;
    this._used = Math.min(this._used + 1, this._max);
    this._mesh.count = this._used;
    this._mesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    this._next = 0;
    this._used = 0;
    this._mesh.count = 0;
    this._last.clear();
  }

  dispose() {
    this._scene.remove(this._mesh);
    this._mesh.geometry.dispose();
    this._mesh.material.dispose();
    this._mesh.dispose?.();
  }
}
