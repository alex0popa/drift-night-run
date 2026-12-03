/**
 * Neon drift circuit: an asphalt ribbon with curbs, neon edge lines, gravel runoff and a
 * continuous barrier, built from the closed centerline in trackLayout.js.
 * Exposes the same surface as buildCity() (spawnPoint, mapBounds, getCollision,
 * getNearestRoadPoint, setNightFactor, update, dispose) so vehicles/HUD can swap worlds.
 */

import * as THREE from 'three';
import { TRACK_CONFIG, sampleCenterline, nearestRoadPoint, trackCollision } from './trackLayout.js';

const { ROAD_WIDTH, RUNOFF, HALF_SIZE } = TRACK_CONFIG;
const HALF_ROAD = ROAD_WIDTH / 2;
const CURB_WIDTH = 1.5;
const WALL_DIST = HALF_ROAD + RUNOFF;
const WALL_HEIGHT = 1.1;

/** Flat strip between lateral offsets `a` and `b` (m) from the centerline, at height y. */
function makeRibbon(samples, a, b, y, colorFn = null) {
  const n = samples.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const colors = colorFn ? new Float32Array((n + 1) * 2 * 3) : null;
  const indices = [];
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const nx = -s.tz;
    const nz = s.tx;
    const o = i * 6;
    positions.set([s.x + nx * a, y, s.z + nz * a, s.x + nx * b, y, s.z + nz * b], o);
    if (colors) {
      const c = colorFn(i);
      colors.set([c[0], c[1], c[2], c[0], c[1], c[2]], o);
    }
    if (i < n) {
      const v = i * 2;
      indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Vertical wall strip at lateral offset `off`, from y=0 to y=height. */
function makeWall(samples, off, height) {
  const n = samples.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const indices = [];
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const x = s.x - s.tz * off;
    const z = s.z + s.tx * off;
    positions.set([x, 0, z, x, height, z], i * 6);
    if (i < n) {
      const v = i * 2;
      indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function checkerTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 32;
  const ctx = c.getContext('2d');
  const cell = 16;
  for (let x = 0; x < c.width / cell; x++) {
    for (let y = 0; y < c.height / cell; y++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f7ff' : '#0a0d18';
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildTrack(scene) {
  const { samples, length } = sampleCenterline();
  const n = samples.length;

  const group = new THREE.Group();
  group.name = 'NeonDriftTrack';
  scene.add(group);

  const disposables = [];
  const track = (obj) => {
    disposables.push(obj);
    return obj;
  };
  const add = (geo, mat, name, renderOrder = 0) => {
    const mesh = new THREE.Mesh(track(geo), track(mat));
    mesh.name = name;
    mesh.renderOrder = renderOrder;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  // Ground, gravel runoff, asphalt
  const groundGeo = new THREE.PlaneGeometry(HALF_SIZE * 2.6, HALF_SIZE * 2.6);
  groundGeo.rotateX(-Math.PI / 2);
  add(groundGeo, new THREE.MeshStandardMaterial({ color: 0x3f6b4a, roughness: 1 }), 'TrackGround');

  const gravelMat = new THREE.MeshStandardMaterial({ color: 0xb9ab8a, roughness: 1 });
  add(makeRibbon(samples, HALF_ROAD, WALL_DIST, 0.01), gravelMat, 'TrackGravelL');
  add(makeRibbon(samples, -HALF_ROAD, -WALL_DIST, 0.01), gravelMat, 'TrackGravelR');

  const asphaltMat = new THREE.MeshStandardMaterial({
    color: 0x4a4f5e,
    roughness: 0.78,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  add(makeRibbon(samples, -HALF_ROAD, HALF_ROAD, 0.02), asphaltMat, 'TrackAsphalt');

  // Red/white curbs on both edges
  const curbMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.7,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const curbColor = (i) => (Math.floor(i / 2) % 2 === 0 ? [0.9, 0.12, 0.2] : [0.92, 0.94, 1]);
  add(makeRibbon(samples, HALF_ROAD, HALF_ROAD + CURB_WIDTH, 0.035, curbColor), curbMat, 'CurbL');
  add(makeRibbon(samples, -HALF_ROAD, -HALF_ROAD - CURB_WIDTH, 0.035, curbColor), curbMat, 'CurbR');

  // Neon edge lines (cyan left / magenta right) just inside the asphalt
  const offset = { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 };
  const cyanMat = new THREE.MeshBasicMaterial({ color: 0x00f0ff, ...offset });
  const magentaMat = new THREE.MeshBasicMaterial({ color: 0xff2a85, ...offset });
  add(makeRibbon(samples, HALF_ROAD - 0.9, HALF_ROAD - 0.45, 0.04), cyanMat, 'EdgeL');
  add(makeRibbon(samples, -HALF_ROAD + 0.9, -HALF_ROAD + 0.45, 0.04), magentaMat, 'EdgeR');

  // Barrier walls with a neon cap
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xc4cbdb, roughness: 0.85 });
  add(makeWall(samples, WALL_DIST, WALL_HEIGHT), wallMat, 'WallL');
  add(makeWall(samples, -WALL_DIST, WALL_HEIGHT), wallMat, 'WallR');
  add(makeRibbon(samples, WALL_DIST - 0.25, WALL_DIST + 0.25, WALL_HEIGHT + 0.02), cyanMat, 'CapL');
  add(
    makeRibbon(samples, -WALL_DIST - 0.25, -WALL_DIST + 0.25, WALL_HEIGHT + 0.02),
    magentaMat,
    'CapR'
  );

  // Start / finish line and gantry at sample 0
  const start = samples[0];
  const startYaw = Math.atan2(start.tx, start.tz);
  const lineGeo = new THREE.PlaneGeometry(ROAD_WIDTH, 3);
  lineGeo.rotateX(-Math.PI / 2);
  const lineMat = new THREE.MeshBasicMaterial({ map: track(checkerTexture()), ...offset });
  const line = add(lineGeo, lineMat, 'StartLine', 1);
  line.position.set(start.x, 0.045, start.z);
  line.rotation.y = startYaw;

  const gantry = new THREE.Group();
  gantry.position.set(start.x, 0, start.z);
  gantry.rotation.y = startYaw;
  const postGeo = track(new THREE.BoxGeometry(0.8, 9, 0.8));
  const postMat = track(new THREE.MeshStandardMaterial({ color: 0x252d48, roughness: 0.7 }));
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(side * (HALF_ROAD + CURB_WIDTH + 1), 4.5, 0);
    gantry.add(post);
  }
  const beam = new THREE.Mesh(
    track(new THREE.BoxGeometry(ROAD_WIDTH + CURB_WIDTH * 2 + 3, 1.2, 0.9)),
    postMat
  );
  beam.position.set(0, 9, 0);
  gantry.add(beam);
  const banner = new THREE.Mesh(
    track(new THREE.BoxGeometry(ROAD_WIDTH, 0.35, 0.95)),
    track(new THREE.MeshBasicMaterial({ color: 0xff2a85 }))
  );
  banner.position.set(0, 9, 0);
  gantry.add(banner);
  group.add(gantry);

  // Floodlight poles outside the barrier (instanced)
  const poleSpacing = 45;
  const poleCount = Math.floor(length / poleSpacing);
  const poleGeo = track(new THREE.CylinderGeometry(0.25, 0.35, 14, 6));
  poleGeo.translate(0, 7, 0);
  const headGeo = track(new THREE.BoxGeometry(2.4, 0.5, 1.2));
  const poleMat = track(new THREE.MeshStandardMaterial({ color: 0x1a2038, roughness: 0.8 }));
  const headMat = track(new THREE.MeshBasicMaterial({ color: 0xbfe9ff }));
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, poleCount);
  const heads = new THREE.InstancedMesh(headGeo, headMat, poleCount);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < poleCount; i++) {
    const s = samples[Math.floor((i * poleSpacing) / (length / n))];
    const side = i % 2 === 0 ? 1 : -1;
    const off = side * (WALL_DIST + 3);
    pos.set(s.x - s.tz * off, 0, s.z + s.tx * off);
    m.compose(pos, q.identity(), one);
    poles.setMatrixAt(i, m);
    pos.y = 14.2;
    q.setFromAxisAngle(up, Math.atan2(s.tx, s.tz));
    m.compose(pos, q, one);
    heads.setMatrixAt(i, m);
  }
  poles.name = 'TrackPoles';
  heads.name = 'TrackLights';
  poles.frustumCulled = false;
  heads.frustumCulled = false;
  group.add(poles, heads);
  track(poles);
  track(heads);

  // Neon intensity follows the day/night cycle (basic materials ignore scene lights)
  const neon = [
    [cyanMat, new THREE.Color(0x00f0ff)],
    [magentaMat, new THREE.Color(0xff2a85)],
    [headMat, new THREE.Color(0xbfe9ff)],
  ];
  function setNightFactor(nightFactor) {
    const nf = Math.max(0, Math.min(1, Number.isFinite(nightFactor) ? nightFactor : 1));
    for (const [mat, base] of neon) mat.color.copy(base).multiplyScalar(0.45 + 0.55 * nf);
  }

  function getCollision(x, z, radius) {
    return trackCollision(samples, x, z, radius, WALL_DIST);
  }

  function getNearestRoadPoint(x, z) {
    return nearestRoadPoint(samples, x, z);
  }

  const spawnSample = samples[n - 4];
  const spawnPoint = {
    x: spawnSample.x,
    y: 0,
    z: spawnSample.z,
    heading: Math.atan2(-spawnSample.tx, -spawnSample.tz),
  };

  const mapBounds = {
    minX: -HALF_SIZE,
    maxX: HALF_SIZE,
    minZ: -HALF_SIZE,
    maxZ: HALF_SIZE,
    halfSize: HALF_SIZE,
  };

  group.visible = false;

  function dispose() {
    scene.remove(group);
    for (const d of disposables) d.dispose?.();
  }

  return {
    // Same shape as the city world
    colliders: [],
    roadNodes: new Map(),
    roadIntersections: [],
    blocks: [],
    spawnPoint,
    mapBounds,
    getCollision,
    getNearestRoadPoint,
    setNightFactor,
    update() {},
    setVisible(visible) {
      group.visible = Boolean(visible);
    },
    dispose,
    // Track-specific (minimap)
    minimapPath: samples.map((s) => [s.x, s.z]),
    roadWidth: ROAD_WIDTH,
    length,
  };
}
