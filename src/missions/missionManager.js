/**
 * Progressive open-city MissionManager with 3D neon beacons, holographic pickups,
 * floating 3D directional arrow above the player car, pursuit/escape logic, and rewards.
 */

import * as THREE from 'three';
import { CITY_CONFIG } from '../engine/state.js';
import { GHISALBA_DATA } from '../world/maps/ghisalbaData.js';

const P = CITY_CONFIG.PALETTE;

function snapGhisalbaPoint(targetX, targetZ, extra = {}) {
  const nodes = GHISALBA_DATA.nodes;
  let best = nodes[0] || [0, 0];
  let bestD2 = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const dx = nodes[i][0] - targetX;
    const dz = nodes[i][1] - targetZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = nodes[i];
    }
  }
  return Object.freeze({ x: best[0], z: best[1], ...extra });
}

function snapGhisalbaStart(targetX, targetZ, towardX = null, towardZ = null) {
  const nodes = GHISALBA_DATA.nodes;
  let bestIdx = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const dx = nodes[i][0] - targetX;
    const dz = nodes[i][1] - targetZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  const [px, pz] = nodes[bestIdx] || [0, 0];

  // Align initial heading along an actual incident OSM road segment
  let heading = 0;
  let bestDot = -Infinity;
  const hasDir = typeof towardX === 'number' && typeof towardZ === 'number';
  const goalDx = hasDir ? towardX - px : 0;
  const goalDz = hasDir ? towardZ - pz : -1;
  const goalLen = Math.hypot(goalDx, goalDz) || 1;
  const gUx = goalDx / goalLen;
  const gUz = goalDz / goalLen;

  for (let i = 0; i < GHISALBA_DATA.segments.length; i++) {
    const [a, b] = GHISALBA_DATA.segments[i];
    let otherIdx = -1;
    if (a === bestIdx) otherIdx = b;
    else if (b === bestIdx) otherIdx = a;
    if (otherIdx < 0) continue;
    const dx = nodes[otherIdx][0] - px;
    const dz = nodes[otherIdx][1] - pz;
    const len = Math.hypot(dx, dz) || 1;
    const dot = (dx / len) * gUx + (dz / len) * gUz;
    if (dot > bestDot) {
      bestDot = dot;
      heading = Math.round(Math.atan2(-dx, -dz) * 1000) / 1000;
    }
  }
  return Object.freeze({ x: px, y: 0, z: pz, heading });
}

export const MISSIONS = Object.freeze([
  Object.freeze({
    id: 'm1_express_delivery',
    title: 'Midnight Courier',
    subtitle: 'Express Downtown Drop',
    type: 'delivery',
    typeLabel: 'EXPRESS DELIVERY',
    difficulty: 'EASY',
    repRequired: 0,
    rewardCredits: 450,
    rewardRep: 60,
    timeLimit: 44,
    preferredTime: 23.0,
    description:
      'Blast across downtown avenues and deliver the encrypted drive before the signal window closes.',
    startPoint: Object.freeze({ x: 0, y: 0, z: 120, heading: 0 }),
    targets: Object.freeze([Object.freeze({ x: 120, z: -120, radius: 11, label: 'Drop Zone' })]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'm2_neon_circuit',
    title: 'Neon Sprint',
    subtitle: '8-Gate Avenue Run',
    type: 'checkpoint',
    typeLabel: 'CHECKPOINT RACE',
    difficulty: 'MEDIUM',
    repRequired: 0,
    rewardCredits: 650,
    rewardRep: 85,
    timeLimit: 72,
    preferredTime: null,
    description:
      'Thread 8 sequential high-speed gates through the glowing midtown grid without losing momentum.',
    startPoint: Object.freeze({ x: -60, y: 0, z: 120, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -60, z: 0, radius: 11 }),
      Object.freeze({ x: -60, z: -120, radius: 11 }),
      Object.freeze({ x: 60, z: -120, radius: 11 }),
      Object.freeze({ x: 120, z: -60, radius: 11 }),
      Object.freeze({ x: 120, z: 60, radius: 11 }),
      Object.freeze({ x: 60, z: 120, radius: 11 }),
      Object.freeze({ x: 0, z: 60, radius: 11 }),
      Object.freeze({ x: 0, z: -60, radius: 12 }),
    ]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'm3_data_drop',
    title: 'Ghost Packets',
    subtitle: '5-Core Open Sweep',
    type: 'pickup',
    typeLabel: 'DATA RECOVERY',
    difficulty: 'MEDIUM',
    repRequired: 100,
    rewardCredits: 900,
    rewardRep: 115,
    timeLimit: 88,
    preferredTime: null,
    description:
      'Locate and recover 5 scattered holographic data cores across the city in any order.',
    startPoint: Object.freeze({ x: 0, y: 0, z: 60, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -120, z: 60, radius: 10 }),
      Object.freeze({ x: -120, z: -120, radius: 10 }),
      Object.freeze({ x: 0, z: -120, radius: 10 }),
      Object.freeze({ x: 120, z: -60, radius: 10 }),
      Object.freeze({ x: 120, z: 120, radius: 10 }),
    ]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'm4_heat_escape',
    title: 'Redline Escape',
    subtitle: 'Shake 3 NCPD Interceptors',
    type: 'escape',
    typeLabel: 'PURSUIT ESCAPE',
    difficulty: 'HARD',
    repRequired: 200,
    rewardCredits: 1250,
    rewardRep: 150,
    timeLimit: 45,
    preferredTime: null,
    escapeDistance: 85,
    escapeHoldTime: 8,
    description:
      '3 AI police interceptors have locked onto your transponders. Hold >85m separation for 8s or survive 45s.',
    startPoint: Object.freeze({ x: 0, y: 0, z: 0, heading: 0 }),
    targets: Object.freeze([]),
    patrolCount: 3,
  }),
  Object.freeze({
    id: 'm5_hyper_circuit',
    title: 'Overdrive Loop',
    subtitle: '12-Gate Perimeter Blitz',
    type: 'checkpoint',
    typeLabel: 'HYPER CIRCUIT',
    difficulty: 'HARD',
    repRequired: 350,
    rewardCredits: 1650,
    rewardRep: 185,
    timeLimit: 108,
    preferredTime: null,
    description:
      'Full-throttle 12-checkpoint street circuit spanning the outer neon ring and downtown core.',
    startPoint: Object.freeze({ x: -180, y: 0, z: 120, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -180, z: 0, radius: 11 }),
      Object.freeze({ x: -180, z: -120, radius: 11 }),
      Object.freeze({ x: -120, z: -180, radius: 11 }),
      Object.freeze({ x: 0, z: -180, radius: 11 }),
      Object.freeze({ x: 120, z: -180, radius: 11 }),
      Object.freeze({ x: 180, z: -120, radius: 11 }),
      Object.freeze({ x: 180, z: 0, radius: 11 }),
      Object.freeze({ x: 180, z: 120, radius: 11 }),
      Object.freeze({ x: 120, z: 180, radius: 11 }),
      Object.freeze({ x: 0, z: 180, radius: 11 }),
      Object.freeze({ x: 0, z: 60, radius: 11 }),
      Object.freeze({ x: 0, z: -60, radius: 12 }),
    ]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'm6_blackout_run',
    title: 'Blackout Run',
    subtitle: '3 Caches + Extraction Under Heat',
    type: 'escape_delivery',
    typeLabel: 'HEIST & EXTRACT',
    difficulty: 'EXTREME',
    repRequired: 500,
    rewardCredits: 2400,
    rewardRep: 250,
    timeLimit: 115,
    preferredTime: 23.5,
    description:
      'Snatch 3 black-box caches while pursued by 4 NCPD interceptors, then blast into the southern extraction zone.',
    startPoint: Object.freeze({ x: -120, y: 0, z: 120, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -120, z: -120, radius: 10 }),
      Object.freeze({ x: 60, z: -120, radius: 10 }),
      Object.freeze({ x: 120, z: 60, radius: 10 }),
    ]),
    extractionPoint: Object.freeze({ x: 0, z: 180, radius: 13 }),
    patrolCount: 4,
  }),
  Object.freeze({
    id: 'm7_sunset_drift',
    title: 'Sunset Drift Trial',
    subtitle: '2,500 PT Golden-Hour Slide',
    type: 'drift',
    typeLabel: 'DRIFT TRIAL',
    difficulty: 'HARD',
    repRequired: 600,
    rewardCredits: 1950,
    rewardRep: 220,
    timeLimit: 75,
    preferredTime: 18.4,
    targetDriftScore: 2500,
    description:
      'Link high-angle drifts across the sunset avenues and bank 2,500 drift points before dusk settles.',
    startPoint: Object.freeze({ x: 0, y: 0, z: 120, heading: 0 }),
    targets: Object.freeze([]),
    policeCount: 0,
  }),
  Object.freeze({
    id: 'm8_daylight_rush',
    title: 'Daylight Express',
    subtitle: '2-Stage Midday Rush',
    type: 'delivery',
    typeLabel: 'MULTI DELIVERY',
    difficulty: 'HARD',
    repRequired: 750,
    rewardCredits: 2250,
    rewardRep: 260,
    timeLimit: 54,
    preferredTime: 13.0,
    description:
      'High-noon priority courier run: hit two consecutive downtown drop-off zones under an aggressive clock.',
    startPoint: Object.freeze({ x: -120, y: 0, z: 180, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -60, z: -120, radius: 11, label: 'Midtown Tech Hub' }),
      Object.freeze({ x: 180, z: 60, radius: 12, label: 'East Harbor Tower' }),
    ]),
    policeCount: 0,
  }),
  Object.freeze({
    id: 'm9_neon_gauntlet',
    title: 'Neon Gauntlet',
    subtitle: '8-Gate Night Pursuit Run',
    type: 'checkpoint',
    typeLabel: 'GAUNTLET',
    difficulty: 'EXTREME',
    repRequired: 950,
    rewardCredits: 2800,
    rewardRep: 320,
    timeLimit: 72,
    preferredTime: 22.0,
    description:
      'Thread 8 high-speed perimeter gates at midnight throttle while 2 NCPD interceptors attempt to box you in.',
    startPoint: Object.freeze({ x: -180, y: 0, z: 180, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -180, z: 0, radius: 11 }),
      Object.freeze({ x: -180, z: -180, radius: 11 }),
      Object.freeze({ x: 0, z: -180, radius: 11 }),
      Object.freeze({ x: 180, z: -180, radius: 11 }),
      Object.freeze({ x: 180, z: 0, radius: 11 }),
      Object.freeze({ x: 180, z: 180, radius: 11 }),
      Object.freeze({ x: 0, z: 180, radius: 11 }),
      Object.freeze({ x: -120, z: 180, radius: 12 }),
    ]),
    policeCount: 2,
  }),
  Object.freeze({
    id: 'm10_apex_grand_tour',
    title: 'Apex Grand Tour',
    subtitle: '4-Sector Dawn Extraction',
    type: 'pickup',
    typeLabel: 'APEX PICKUP',
    difficulty: 'EXTREME',
    repRequired: 1200,
    rewardCredits: 3500,
    rewardRep: 400,
    timeLimit: 85,
    preferredTime: 5.8,
    description:
      'Sweep all four city quadrants at first light to recover 4 encrypted data cores with 3 NCPD units on your tail.',
    startPoint: Object.freeze({ x: 0, y: 0, z: 0, heading: 0 }),
    targets: Object.freeze([
      Object.freeze({ x: -120, z: -120, radius: 10 }),
      Object.freeze({ x: 120, z: -120, radius: 10 }),
      Object.freeze({ x: 120, z: 120, radius: 10 }),
      Object.freeze({ x: -120, z: 120, radius: 10 }),
    ]),
    policeCount: 3,
  }),
  // -------------------------------------------------------------------------
  // GHISALBA (BG) — Real OSM Map Contracts
  // -------------------------------------------------------------------------
  Object.freeze({
    id: 'g1_ss498_sprint',
    mapId: 'ghisalba',
    title: 'Corriere SS498',
    subtitle: 'Sprint Sud → Nord su Via Provinciale',
    type: 'delivery',
    typeLabel: 'EXPRESS DELIVERY',
    difficulty: 'EASY',
    repRequired: 0,
    rewardCredits: 550,
    rewardRep: 75,
    timeLimit: 70,
    preferredTime: 14.0,
    description:
      'Attraversa Ghisalba da sud a nord lungo la SS498 e consegna il pacco prima che scada il timer.',
    startPoint: snapGhisalbaStart(120, 680, -80, -680),
    targets: Object.freeze([snapGhisalbaPoint(-80, -680, { radius: 14, label: 'Drop Nord' })]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'g2_circuito_ghisalba',
    mapId: 'ghisalba',
    title: 'Circuito di Ghisalba',
    subtitle: '6 Gate tra Centro, Rotonde e Zona Industriale',
    type: 'checkpoint',
    typeLabel: 'CHECKPOINT RACE',
    difficulty: 'MEDIUM',
    repRequired: 0,
    rewardCredits: 850,
    rewardRep: 110,
    timeLimit: 110,
    preferredTime: 17.8,
    description:
      'Completa un anello ad alta velocità attorno a Piazza Garibaldi, la zona artigianale e la periferia est.',
    startPoint: snapGhisalbaStart(0, 60, 0, -320),
    targets: Object.freeze([
      snapGhisalbaPoint(0, -320, { radius: 14 }),
      snapGhisalbaPoint(420, -240, { radius: 14 }),
      snapGhisalbaPoint(520, 220, { radius: 14 }),
      snapGhisalbaPoint(160, 520, { radius: 14 }),
      snapGhisalbaPoint(-320, 260, { radius: 14 }),
      snapGhisalbaPoint(0, 0, { radius: 15 }),
    ]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'g3_parco_serio_sweep',
    mapId: 'ghisalba',
    title: 'Recupero sul Serio',
    subtitle: '5 Core sparsi per il paese',
    type: 'pickup',
    typeLabel: 'DATA RECOVERY',
    difficulty: 'MEDIUM',
    repRequired: 80,
    rewardCredits: 1050,
    rewardRep: 135,
    timeLimit: 125,
    preferredTime: null,
    description:
      'Recupera 5 pacchetti dati in ordine libero tra il centro storico, la SS498 e le strade verso il fiume Serio.',
    startPoint: snapGhisalbaStart(0, 0, -480, -120),
    targets: Object.freeze([
      snapGhisalbaPoint(-480, -120, { radius: 13 }),
      snapGhisalbaPoint(-120, -560, { radius: 13 }),
      snapGhisalbaPoint(480, -180, { radius: 13 }),
      snapGhisalbaPoint(360, 480, { radius: 13 }),
      snapGhisalbaPoint(-340, 420, { radius: 13 }),
    ]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'g4_fuga_rotonde',
    mapId: 'ghisalba',
    title: 'Fuga dalle Rotonde',
    subtitle: 'Semina 3 Volanti sulla Provinciale',
    type: 'escape',
    typeLabel: 'PURSUIT ESCAPE',
    difficulty: 'HARD',
    repRequired: 150,
    rewardCredits: 1450,
    rewardRep: 180,
    timeLimit: 55,
    preferredTime: 22.5,
    escapeDistance: 105,
    escapeHoldTime: 8,
    description:
      '3 pattuglie ti stanno braccando in centro a Ghisalba. Guadagna >105m di vantaggio per 8s o resisti 55s.',
    startPoint: snapGhisalbaStart(0, 0, -480, -120),
    targets: Object.freeze([]),
    patrolCount: 3,
  }),
  Object.freeze({
    id: 'g5_drift_industriale',
    mapId: 'ghisalba',
    title: 'Drift Zona Industriale',
    subtitle: '2.800 Punti Drift al Tramonto',
    type: 'drift',
    typeLabel: 'DRIFT CHALLENGE',
    difficulty: 'MEDIUM',
    repRequired: 100,
    rewardCredits: 1150,
    rewardRep: 145,
    timeLimit: 75,
    preferredTime: 18.4,
    targetDriftScore: 2800,
    description:
      'Sfrutta gli ampi rettilinei e le curve della zona industriale di Ghisalba per totalizzare 2.800 punti drift.',
    startPoint: snapGhisalbaStart(320, 320),
    targets: Object.freeze([]),
    patrolCount: 0,
  }),
  Object.freeze({
    id: 'g6_gauntlet_bassa',
    mapId: 'ghisalba',
    title: 'Gauntlet della Bassa',
    subtitle: '6 Gate Notturni con Inseguimento',
    type: 'checkpoint',
    typeLabel: 'GAUNTLET',
    difficulty: 'EXTREME',
    repRequired: 300,
    rewardCredits: 2600,
    rewardRep: 300,
    timeLimit: 120,
    preferredTime: 23.0,
    description:
      'Attraversa tutto il territorio di Ghisalba a tutto gas di notte mentre 2 intercettori cercano di fermarti.',
    startPoint: snapGhisalbaStart(-100, 720, -420, 260),
    targets: Object.freeze([
      snapGhisalbaPoint(-420, 260, { radius: 14 }),
      snapGhisalbaPoint(-480, -340, { radius: 14 }),
      snapGhisalbaPoint(40, -720, { radius: 14 }),
      snapGhisalbaPoint(560, -280, { radius: 14 }),
      snapGhisalbaPoint(480, 440, { radius: 14 }),
      snapGhisalbaPoint(0, 0, { radius: 15 }),
    ]),
    policeCount: 2,
  }),
]);

const MISSION_MAP = new Map(MISSIONS.map((m) => [m.id, m]));

/**
 * Returns the next unlocked mission on the SAME map as `missionId`, or null.
 */
export function getNextMissionForMap(missionId, reputation = 0) {
  const current = MISSION_MAP.get(missionId);
  if (!current) return null;
  const targetMapId = current.mapId || 'neon_city';
  const sameMap = MISSIONS.filter((m) => (m.mapId || 'neon_city') === targetMapId);
  const idx = sameMap.findIndex((m) => m.id === missionId);
  if (idx < 0 || idx + 1 >= sameMap.length) return null;
  const candidate = sameMap[idx + 1];
  return reputation >= candidate.repRequired ? candidate : null;
}

function dist2D(ax, az, bx, bz) {
  const dx = ax - bx;
  const dz = az - bz;
  return Math.hypot(dx, dz);
}

/**
 * Creates a tall luminous cylindrical beacon with rotating ground rings.
 */
function createBeaconVisual(colorHex, radius = 6.5, height = 42) {
  const group = new THREE.Group();

  // Tall translucent vertical beam
  const beamGeo = new THREE.CylinderGeometry(radius * 0.42, radius * 0.72, height, 24, 1, true);
  const beamMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.24,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.y = height * 0.5;
  group.add(beam);

  // Inner bright core pillar
  const coreGeo = new THREE.CylinderGeometry(0.45, 0.9, height * 0.92, 12, 1, true);
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  core.position.y = height * 0.46;
  group.add(core);

  // Outer ground ring
  const outerRingGeo = new THREE.RingGeometry(radius * 0.78, radius, 36);
  outerRingGeo.rotateX(-Math.PI / 2);
  const outerRingMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
  outerRing.position.y = 0.22;
  group.add(outerRing);

  // Elevated rotating dashed-feel torus
  const torusGeo = new THREE.TorusGeometry(radius * 0.86, 0.18, 8, 32);
  torusGeo.rotateX(Math.PI / 2);
  const torusMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const torus = new THREE.Mesh(torusGeo, torusMat);
  torus.position.y = 1.6;
  group.add(torus);

  group.userData = {
    kind: 'beacon',
    beam,
    outerRing,
    torus,
    baseRadius: radius,
  };
  return group;
}

/**
 * Creates a rotating holographic data core pickup with a slim tall locator beam.
 */
function createPickupVisual(colorHex = P.magenta) {
  const group = new THREE.Group();

  // Holographic octahedron core
  const octGeo = new THREE.OctahedronGeometry(1.45, 0);
  const octMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const oct = new THREE.Mesh(octGeo, octMat);
  oct.position.y = 2.1;
  group.add(oct);

  // Wireframe outer shell
  const wireGeo = new THREE.OctahedronGeometry(2.05, 0);
  const wireMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    wireframe: true,
    transparent: true,
    opacity: 0.65,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const wire = new THREE.Mesh(wireGeo, wireMat);
  wire.position.y = 2.1;
  group.add(wire);

  // Slim locator pillar so players spot it across city blocks
  const pillarGeo = new THREE.CylinderGeometry(0.35, 1.1, 34, 14, 1, true);
  const pillarMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const pillar = new THREE.Mesh(pillarGeo, pillarMat);
  pillar.position.y = 17;
  group.add(pillar);

  // Ground halo ring
  const ringGeo = new THREE.RingGeometry(2.8, 3.8, 28);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.22;
  group.add(ring);

  group.userData = {
    kind: 'pickup',
    oct,
    wire,
    ring,
    pillar,
  };
  return group;
}

/**
 * Creates a clean floating 3D neon chevron arrow oriented toward -Z in local space.
 */
function createGuideArrowMesh() {
  const group = new THREE.Group();

  // Arrowhead cone pointing along -Z
  const headGeo = new THREE.ConeGeometry(0.58, 1.35, 4);
  headGeo.rotateX(-Math.PI / 2);
  headGeo.rotateZ(Math.PI / 4);
  const headMat = new THREE.MeshBasicMaterial({
    color: P.cyan,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const head = new THREE.Mesh(headGeo, headMat);
  head.position.z = -0.55;
  group.add(head);

  // Arrow shaft
  const shaftGeo = new THREE.BoxGeometry(0.32, 0.18, 0.95);
  const shaftMat = new THREE.MeshBasicMaterial({
    color: P.cyan,
    transparent: true,
    opacity: 0.75,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shaft = new THREE.Mesh(shaftGeo, shaftMat);
  shaft.position.z = 0.42;
  group.add(shaft);

  // Crisp inner white highlight
  const coreGeo = new THREE.ConeGeometry(0.24, 0.78, 4);
  coreGeo.rotateX(-Math.PI / 2);
  coreGeo.rotateZ(Math.PI / 4);
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  core.position.z = -0.45;
  group.add(core);

  group.visible = false;
  group.userData = { headMat, shaftMat };
  return group;
}

function disposeObject3D(obj) {
  if (!obj) return;
  obj.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material.dispose();
      }
    }
  });
}

export class MissionManager {
  /**
   * @param {THREE.Scene} scene
   * @param {object} city
   * @param {import('../engine/eventBus.js').EventBus} eventBus
   * @param {import('../engine/state.js').GameState} gameState
   * @param {object} [particles]
   */
  constructor(scene, city, eventBus, gameState, particles = null) {
    this._scene = scene;
    this._city = city;
    this._bus = eventBus;
    this._state = gameState;
    this._particles = particles;

    this._active = null;
    this._markerRoot = new THREE.Group();
    this._markerRoot.name = 'MissionMarkers';
    this._scene.add(this._markerRoot);

    this._guideArrow = createGuideArrowMesh();
    this._guideArrow.name = 'MissionGuideArrow';
    this._scene.add(this._guideArrow);

    this._animTime = 0;
    this._bustProgress = 0;
    this._driftBonusAccum = 0;
    this._lastPlayerPos = { x: 0, z: 0 };

    // Subscribe to police & drift events
    this._unsubs = [];
    if (this._bus) {
      this._unsubs.push(
        this._bus.on('police:bustProgress', (payload) => {
          this._bustProgress = Math.max(0, Math.min(1, payload?.progress ?? 0));
        }),
        this._bus.on('police:caught', () => {
          if (this._active && !this._active.finished) {
            this._failMission('BUSTED BY NCPD');
          }
        }),
        this._bus.on('player:drift', (payload) => {
          if (this._active && !this._active.finished && payload?.scoreDelta > 0) {
            this._driftBonusAccum += payload.scoreDelta;
            if (this._active.mission.type === 'drift') {
              const target = this._active.mission.targetDriftScore || 2500;
              this._active.driftScore = Math.min(
                target,
                (this._active.driftScore || 0) + payload.scoreDelta
              );
            }
          }
        })
      );
    }
  }

  _getPoliceCount(mission) {
    return Math.max(0, mission?.policeCount ?? mission?.patrolCount ?? 0);
  }

  setCity(city) {
    this._city = city;
  }

  /**
   * Returns missions for the active (or specified) map enriched with player progression state.
   * @param {string | null} [mapId]
   */
  getMissions(mapId = null) {
    const targetMapId = mapId || this._city?.id || 'neon_city';
    const snap = this._state
      ? this._state.getSnapshot()
      : { reputation: 0, completedMissions: [], bestTimes: {} };
    return MISSIONS.filter((m) => (m.mapId || 'neon_city') === targetMapId).map((m) => ({
      ...m,
      unlocked: snap.reputation >= m.repRequired,
      completed: snap.completedMissions.includes(m.id),
      bestTime: snap.bestTimes[m.id] ?? null,
    }));
  }

  /**
   * Starts a mission by ID, placing the player at startPoint, spawning 3D beacons, and activating police if needed.
   */
  startMission(missionId, playerVehicle, aiTraffic) {
    const mission = MISSION_MAP.get(missionId);
    if (!mission) {
      console.warn(`[MissionManager] Unknown mission id: ${missionId}`);
      return false;
    }
    const activeMapId = this._city?.id || 'neon_city';
    const missionMapId = mission.mapId || 'neon_city';
    if (missionMapId !== activeMapId) {
      console.warn(
        `[MissionManager] Mission ${missionId} belongs to map "${missionMapId}", active map is "${activeMapId}"`
      );
      return false;
    }

    this._clearMarkers();
    this._bustProgress = 0;
    this._driftBonusAccum = 0;

    // Reset player to mission start
    if (playerVehicle && mission.startPoint) {
      playerVehicle.reset(mission.startPoint);
    }

    // Build runtime state
    const runtime = {
      mission,
      aiTraffic: aiTraffic || null,
      elapsedTime: 0,
      timeRemaining: mission.timeLimit,
      finished: false,
      currentIndex: 0,
      pickups: [],
      extractionActive: false,
      extractionMesh: null,
      beaconMesh: null,
      nextPreviewMesh: null,
      escapeTimer: 0,
      driftScore: 0,
      lastDriftMilestone: 0,
      nearestPoliceDist: Infinity,
    };

    if (mission.type === 'delivery' || mission.type === 'checkpoint') {
      this._spawnSequentialBeacon(runtime);
    } else if (mission.type === 'pickup' || mission.type === 'escape_delivery') {
      const color = mission.type === 'escape_delivery' ? P.amber : P.magenta;
      for (let i = 0; i < mission.targets.length; i++) {
        const t = mission.targets[i];
        const mesh = createPickupVisual(color);
        mesh.position.set(t.x, 0, t.z);
        this._markerRoot.add(mesh);
        runtime.pickups.push({
          x: t.x,
          z: t.z,
          radius: t.radius || 10,
          collected: false,
          mesh,
        });
      }
    }

    this._active = runtime;

    // Configure police pursuit (supports both policeCount and legacy patrolCount)
    const activePoliceCount = this._getPoliceCount(mission);
    if (aiTraffic) {
      const pState = playerVehicle ? playerVehicle.getState() : mission.startPoint;
      if (activePoliceCount > 0) {
        aiTraffic.setPursuitActive(true, activePoliceCount, pState);
      } else {
        aiTraffic.setPursuitActive(false);
      }
    }

    if (this._bus) {
      this._bus.emit('mission:start', {
        mission,
        preferredTime: typeof mission.preferredTime === 'number' ? mission.preferredTime : null,
      });
    }
    return true;
  }

  /**
   * Spawns the active beacon and optional preview beacon for sequential checkpoint or delivery stages.
   */
  _spawnSequentialBeacon(runtime) {
    if (runtime.beaconMesh) {
      this._markerRoot.remove(runtime.beaconMesh);
      disposeObject3D(runtime.beaconMesh);
      runtime.beaconMesh = null;
    }
    if (runtime.nextPreviewMesh) {
      this._markerRoot.remove(runtime.nextPreviewMesh);
      disposeObject3D(runtime.nextPreviewMesh);
      runtime.nextPreviewMesh = null;
    }

    const targets = runtime.mission.targets;
    const idx = runtime.currentIndex;
    if (idx < targets.length) {
      const isMulti = targets.length > 1;
      const isFinal = isMulti && idx === targets.length - 1;
      const t = targets[idx];
      const color = isFinal ? P.lime : P.cyan;
      const radius =
        runtime.mission.type === 'delivery' ? (isFinal ? 7.2 : 6.5) : isFinal ? 7.2 : 6.0;
      const beacon = createBeaconVisual(color, radius, 44);
      beacon.position.set(t.x, 0, t.z);
      this._markerRoot.add(beacon);
      runtime.beaconMesh = beacon;
    }

    // Subtle secondary preview ring for the following checkpoint / drop-off
    if (idx + 1 < targets.length) {
      const next = targets[idx + 1];
      const preview = createBeaconVisual(P.purple, 4.4, 24);
      preview.position.set(next.x, 0, next.z);
      preview.userData.beam.material.opacity = 0.1;
      preview.userData.outerRing.material.opacity = 0.4;
      this._markerRoot.add(preview);
      runtime.nextPreviewMesh = preview;
    }
  }

  _activateExtractionZone(runtime) {
    if (runtime.extractionActive || !runtime.mission.extractionPoint) return;
    runtime.extractionActive = true;
    const ep = runtime.mission.extractionPoint;
    const beacon = createBeaconVisual(P.lime, 7.5, 48);
    beacon.position.set(ep.x, 0, ep.z);
    this._markerRoot.add(beacon);
    runtime.extractionMesh = beacon;
  }

  abortMission(aiTraffic) {
    const traffic = aiTraffic || this._active?.aiTraffic;
    if (traffic) {
      traffic.setPursuitActive(false);
    }
    this._clearMarkers();
    this._active = null;
    this._bustProgress = 0;
    this._driftBonusAccum = 0;
    this._guideArrow.visible = false;
  }

  _clearMarkers() {
    while (this._markerRoot.children.length > 0) {
      const child = this._markerRoot.children[0];
      this._markerRoot.remove(child);
      disposeObject3D(child);
    }
  }

  /**
   * Main per-frame mission update.
   */
  update(dt, playerState, aiTraffic) {
    this._animTime += dt;

    if (!this._active || this._active.finished || !playerState) {
      this._guideArrow.visible = false;
      return;
    }

    this._lastPlayerPos.x = playerState.x;
    this._lastPlayerPos.z = playerState.z;

    const r = this._active;
    const m = r.mission;
    const traffic = aiTraffic || r.aiTraffic;

    r.elapsedTime += dt;
    r.timeRemaining = Math.max(0, r.timeRemaining - dt);

    // Animate active 3D markers
    this._animateMarkers(this._animTime);

    // Track nearest police if pursuit is active on this mission
    const activePoliceCount = this._getPoliceCount(m);
    if (activePoliceCount > 0 && traffic) {
      r.nearestPoliceDist = traffic.getNearestPoliceDistance(playerState.x, playerState.z);
    } else {
      r.nearestPoliceDist = Infinity;
    }

    // Evaluate mission type logic
    if (m.type === 'delivery') {
      const t = m.targets[r.currentIndex];
      if (t && dist2D(playerState.x, playerState.z, t.x, t.z) <= (t.radius || 11)) {
        r.currentIndex += 1;
        const isDone = r.currentIndex >= m.targets.length;
        this._emitBurst(t.x, t.z, isDone ? P.lime : P.cyan);

        if (this._bus && !isDone) {
          const next = m.targets[r.currentIndex];
          this._bus.emit('mission:progress', {
            missionId: m.id,
            current: r.currentIndex,
            total: m.targets.length,
            label: next?.label
              ? `DROP ${r.currentIndex}/${m.targets.length} · NEXT: ${next.label.toUpperCase()}`
              : `DROP-OFF ${r.currentIndex}/${m.targets.length} COMPLETE`,
            x: t.x,
            z: t.z,
          });
        }

        if (isDone) {
          this._completeMission();
          return;
        }
        this._spawnSequentialBeacon(r);
      }

      if (r.timeRemaining <= 0) {
        this._failMission('DELIVERY WINDOW EXPIRED');
        return;
      }
    } else if (m.type === 'checkpoint') {
      const t = m.targets[r.currentIndex];
      if (t && dist2D(playerState.x, playerState.z, t.x, t.z) <= (t.radius || 11)) {
        r.currentIndex += 1;
        this._emitBurst(t.x, t.z, r.currentIndex >= m.targets.length ? P.lime : P.cyan);

        if (this._bus) {
          this._bus.emit('mission:progress', {
            missionId: m.id,
            current: r.currentIndex,
            total: m.targets.length,
            label: `CHECKPOINT ${r.currentIndex}/${m.targets.length}`,
            x: t.x,
            z: t.z,
          });
        }

        if (r.currentIndex >= m.targets.length) {
          this._completeMission();
          return;
        }
        this._spawnSequentialBeacon(r);
      }

      if (r.timeRemaining <= 0) {
        this._failMission('TIME EXPIRED');
        return;
      }
    } else if (m.type === 'pickup') {
      let collectedCount = 0;
      for (let i = 0; i < r.pickups.length; i++) {
        const pk = r.pickups[i];
        if (pk.collected) {
          collectedCount += 1;
          continue;
        }
        if (dist2D(playerState.x, playerState.z, pk.x, pk.z) <= pk.radius) {
          pk.collected = true;
          collectedCount += 1;
          this._markerRoot.remove(pk.mesh);
          disposeObject3D(pk.mesh);
          pk.mesh = null;
          this._emitBurst(pk.x, pk.z, P.magenta);

          if (this._bus) {
            this._bus.emit('mission:progress', {
              missionId: m.id,
              current: collectedCount,
              total: r.pickups.length,
              label: `DATA CORE ${collectedCount}/${r.pickups.length}`,
              x: pk.x,
              z: pk.z,
            });
          }
        }
      }

      if (collectedCount >= r.pickups.length) {
        this._completeMission();
        return;
      }
      if (r.timeRemaining <= 0) {
        this._failMission('DATA SIGNAL LOST');
        return;
      }
    } else if (m.type === 'escape') {
      const safeDist = m.escapeDistance || 85;
      const holdTime = m.escapeHoldTime || 8;
      if (r.nearestPoliceDist >= safeDist) {
        r.escapeTimer = Math.min(holdTime, r.escapeTimer + dt);
      } else {
        // Decay slowly when police close back in
        r.escapeTimer = Math.max(0, r.escapeTimer - dt * 1.4);
      }

      if (r.escapeTimer >= holdTime || r.timeRemaining <= 0) {
        this._emitBurst(playerState.x, playerState.z, P.lime);
        this._completeMission();
        return;
      }
    } else if (m.type === 'escape_delivery') {
      let collectedCount = 0;
      for (let i = 0; i < r.pickups.length; i++) {
        const pk = r.pickups[i];
        if (pk.collected) {
          collectedCount += 1;
          continue;
        }
        if (dist2D(playerState.x, playerState.z, pk.x, pk.z) <= pk.radius) {
          pk.collected = true;
          collectedCount += 1;
          this._markerRoot.remove(pk.mesh);
          disposeObject3D(pk.mesh);
          pk.mesh = null;
          this._emitBurst(pk.x, pk.z, P.amber);

          if (this._bus) {
            this._bus.emit('mission:progress', {
              missionId: m.id,
              current: collectedCount,
              total: r.pickups.length + 1,
              label:
                collectedCount >= r.pickups.length
                  ? 'ALL CACHES SECURED — REACH EXTRACTION!'
                  : `CACHE ${collectedCount}/${r.pickups.length}`,
              x: pk.x,
              z: pk.z,
            });
          }
        }
      }

      if (collectedCount >= r.pickups.length && !r.extractionActive) {
        this._activateExtractionZone(r);
      }

      if (r.extractionActive && m.extractionPoint) {
        const ep = m.extractionPoint;
        if (dist2D(playerState.x, playerState.z, ep.x, ep.z) <= (ep.radius || 13)) {
          this._emitBurst(ep.x, ep.z, P.lime);
          this._completeMission();
          return;
        }
      }

      if (r.timeRemaining <= 0) {
        this._failMission('EXTRACTION WINDOW CLOSED');
        return;
      }
    } else if (m.type === 'drift') {
      const target = m.targetDriftScore || 2500;
      const milestone = Math.floor((r.driftScore / Math.max(1, target)) * 4);
      if (milestone > r.lastDriftMilestone && milestone < 4) {
        r.lastDriftMilestone = milestone;
        if (this._bus) {
          this._bus.emit('mission:progress', {
            missionId: m.id,
            current: Math.round(r.driftScore),
            total: target,
            label: `DRIFT ${milestone * 25}% · ${Math.round(r.driftScore).toLocaleString('en-US')} PT`,
            x: playerState.x,
            z: playerState.z,
          });
        }
      }

      if (r.driftScore >= target) {
        this._emitBurst(playerState.x, playerState.z, P.magenta);
        this._completeMission();
        return;
      }
      if (r.timeRemaining <= 0) {
        this._failMission('DRIFT SCORE TARGET MISSED');
        return;
      }
    }

    // Update floating 3D guide arrow above player car
    this._updateGuideArrow(playerState);
  }

  _animateMarkers(t) {
    for (let i = 0; i < this._markerRoot.children.length; i++) {
      const obj = this._markerRoot.children[i];
      const ud = obj.userData;
      if (!ud) continue;

      if (ud.kind === 'beacon') {
        const pulse = 1 + Math.sin(t * 4.2) * 0.08;
        ud.outerRing.scale.set(pulse, 1, pulse);
        ud.torus.rotation.z = t * 1.4;
        ud.torus.position.y = 1.4 + Math.sin(t * 3.0) * 0.45;
      } else if (ud.kind === 'pickup') {
        const bob = 2.2 + Math.sin(t * 3.6 + i) * 0.45;
        ud.oct.position.y = bob;
        ud.wire.position.y = bob;
        ud.oct.rotation.y = t * 2.1;
        ud.oct.rotation.x = t * 1.1;
        ud.wire.rotation.y = -t * 1.5;
        const ringPulse = 1 + Math.sin(t * 4.5 + i) * 0.12;
        ud.ring.scale.set(ringPulse, 1, ringPulse);
      }
    }
  }

  _getCurrentTargetPoint(playerState) {
    const r = this._active;
    if (!r) return null;
    const m = r.mission;

    if (m.type === 'delivery' || m.type === 'checkpoint') {
      const t = m.targets[r.currentIndex];
      if (!t) return null;
      const isMultiFinal = m.targets.length > 1 && r.currentIndex === m.targets.length - 1;
      return { x: t.x, z: t.z, color: isMultiFinal ? P.lime : P.cyan };
    }
    if (m.type === 'pickup' || (m.type === 'escape_delivery' && !r.extractionActive)) {
      let nearest = null;
      let bestDist = Infinity;
      const px = playerState ? playerState.x : this._lastPlayerPos.x;
      const pz = playerState ? playerState.z : this._lastPlayerPos.z;
      for (let i = 0; i < r.pickups.length; i++) {
        const pk = r.pickups[i];
        if (pk.collected) continue;
        const d = dist2D(px, pz, pk.x, pk.z);
        if (d < bestDist) {
          bestDist = d;
          nearest = pk;
        }
      }
      if (!nearest) return null;
      return {
        x: nearest.x,
        z: nearest.z,
        color: m.type === 'escape_delivery' ? P.amber : P.magenta,
      };
    }
    if (m.type === 'escape_delivery' && r.extractionActive && m.extractionPoint) {
      return { x: m.extractionPoint.x, z: m.extractionPoint.z, color: P.lime };
    }
    return null;
  }

  _updateGuideArrow(playerState) {
    const target = this._getCurrentTargetPoint(playerState);
    if (!target) {
      this._guideArrow.visible = false;
      return;
    }

    const dx = target.x - playerState.x;
    const dz = target.z - playerState.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 10) {
      this._guideArrow.visible = false;
      return;
    }

    this._guideArrow.visible = true;
    this._guideArrow.position.set(
      playerState.x,
      (playerState.y || 0) + 3.15 + Math.sin(this._animTime * 4.5) * 0.16,
      playerState.z
    );
    // Local arrow points along -Z, so rotate around Y by atan2(-dx, -dz)
    this._guideArrow.rotation.y = Math.atan2(-dx, -dz);

    const { headMat, shaftMat } = this._guideArrow.userData;
    if (headMat) headMat.color.setHex(target.color);
    if (shaftMat) shaftMat.color.setHex(target.color);
  }

  _emitBurst(x, z, color) {
    if (this._particles && typeof this._particles.emitBurst === 'function') {
      this._particles.emitBurst({ x, y: 1.5, z }, color, 28);
    }
  }

  _completeMission() {
    const r = this._active;
    if (!r || r.finished) return;
    r.finished = true;

    const m = r.mission;
    const elapsedTime = Number(r.elapsedTime.toFixed(2));
    const timeBonus = Math.round(r.timeRemaining * 4);
    const driftBonus = Math.min(400, Math.floor(this._driftBonusAccum / 30));
    const driftScore =
      m.type === 'drift' ? Math.round(r.driftScore || 0) : Math.round(this._driftBonusAccum);
    const creditsEarned = m.rewardCredits + timeBonus + driftBonus;
    const repEarned = m.rewardRep;

    if (r.aiTraffic) {
      r.aiTraffic.setPursuitActive(false);
    }
    this._clearMarkers();
    this._guideArrow.visible = false;

    let isNewBest = false;
    if (this._state) {
      isNewBest = this._state.recordMissionComplete(m.id, elapsedTime);
      this._state.addRewards({ credits: creditsEarned, reputation: repEarned });
    }

    this._active = null;

    if (this._bus) {
      this._bus.emit('mission:complete', {
        mission: m,
        elapsedTime,
        creditsEarned,
        repEarned,
        timeBonus,
        driftBonus,
        driftScore,
        isNewBest,
      });
    }
  }

  _failMission(reason) {
    const r = this._active;
    if (!r || r.finished) return;
    r.finished = true;

    const m = r.mission;
    const elapsedTime = Number(r.elapsedTime.toFixed(2));

    if (r.aiTraffic) {
      r.aiTraffic.setPursuitActive(false);
    }
    this._clearMarkers();
    this._guideArrow.visible = false;
    this._active = null;

    if (this._bus) {
      this._bus.emit('mission:fail', {
        mission: m,
        reason,
        elapsedTime,
      });
    }
  }

  /**
   * Returns snapshot of the active mission for HUD & minimap rendering, or null in free roam.
   */
  getActiveMissionState(playerState = null) {
    const r = this._active;
    if (!r || r.finished) return null;

    const m = r.mission;
    const policeCount = this._getPoliceCount(m);
    const hasPursuit = policeCount > 0;

    let objectiveText = '';
    let progressCurrent = 0;
    let progressTotal = 1;
    let progressRatio = 0;
    let escapeProgress;
    let driftTarget;
    let driftCurrent;
    const allTargets = [];

    if (m.type === 'delivery') {
      const cur = m.targets[r.currentIndex];
      const nxt = m.targets[r.currentIndex + 1];
      const stageSuffix =
        m.targets.length > 1 ? ` (${r.currentIndex + 1}/${m.targets.length})` : '';
      objectiveText = cur?.label
        ? `Deliver to ${cur.label}${stageSuffix}`
        : `Deliver package to Drop Zone${stageSuffix}`;
      progressCurrent = r.currentIndex;
      progressTotal = m.targets.length;
      progressRatio = progressCurrent / Math.max(1, progressTotal);
      if (cur) allTargets.push({ x: cur.x, z: cur.z, type: 'delivery' });
      if (nxt) allTargets.push({ x: nxt.x, z: nxt.z, type: 'next_checkpoint' });
    } else if (m.type === 'checkpoint') {
      objectiveText = `Checkpoint ${r.currentIndex + 1} of ${m.targets.length}`;
      progressCurrent = r.currentIndex;
      progressTotal = m.targets.length;
      progressRatio = progressCurrent / Math.max(1, progressTotal);
      const cur = m.targets[r.currentIndex];
      if (cur) allTargets.push({ x: cur.x, z: cur.z, type: 'checkpoint' });
      const nxt = m.targets[r.currentIndex + 1];
      if (nxt) allTargets.push({ x: nxt.x, z: nxt.z, type: 'next_checkpoint' });
    } else if (m.type === 'pickup') {
      let done = 0;
      for (const pk of r.pickups) {
        if (pk.collected) {
          done += 1;
        } else {
          allTargets.push({ x: pk.x, z: pk.z, type: 'pickup' });
        }
      }
      objectiveText = `Recover Data Cores (${done}/${r.pickups.length})`;
      progressCurrent = done;
      progressTotal = r.pickups.length;
      progressRatio = progressCurrent / Math.max(1, progressTotal);
    } else if (m.type === 'escape') {
      const holdTime = m.escapeHoldTime || 8;
      escapeProgress = Math.max(0, Math.min(1, r.escapeTimer / holdTime));
      objectiveText =
        r.nearestPoliceDist >= (m.escapeDistance || 85)
          ? 'Evading! Hold distance to lose Heat'
          : 'Outrun NCPD interceptors (>85m)';
      progressCurrent = Math.round(escapeProgress * 100);
      progressTotal = 100;
      progressRatio = escapeProgress;
    } else if (m.type === 'escape_delivery') {
      let done = 0;
      for (const pk of r.pickups) {
        if (pk.collected) {
          done += 1;
        } else {
          allTargets.push({ x: pk.x, z: pk.z, type: 'pickup' });
        }
      }
      if (!r.extractionActive) {
        objectiveText = `Grab Data Caches (${done}/${r.pickups.length}) & evade police`;
        progressCurrent = done;
        progressTotal = r.pickups.length + 1;
      } else {
        objectiveText = 'Reach the Extraction Zone!';
        progressCurrent = r.pickups.length;
        progressTotal = r.pickups.length + 1;
        if (m.extractionPoint) {
          allTargets.push({ x: m.extractionPoint.x, z: m.extractionPoint.z, type: 'extraction' });
        }
      }
      progressRatio = progressCurrent / Math.max(1, progressTotal);
    } else if (m.type === 'drift') {
      driftTarget = m.targetDriftScore || 2500;
      driftCurrent = Math.min(driftTarget, Math.round(r.driftScore || 0));
      progressRatio = Math.max(0, Math.min(1, driftCurrent / Math.max(1, driftTarget)));
      progressCurrent = driftCurrent;
      progressTotal = driftTarget;
      objectiveText = `Chain drifts to hit ${driftTarget.toLocaleString('en-US')} pts`;
    }

    const activeTarget = this._getCurrentTargetPoint(playerState);

    return {
      id: m.id,
      title: m.title,
      type: m.type,
      typeLabel: m.typeLabel,
      objectiveText,
      timeRemaining: r.timeRemaining,
      elapsedTime: r.elapsedTime,
      progressCurrent,
      progressTotal,
      progressRatio,
      driftTarget,
      driftCurrent,
      targetPoint: activeTarget ? { x: activeTarget.x, z: activeTarget.z } : null,
      allTargets,
      escapeProgress,
      bustProgress: this._bustProgress,
      nearestPoliceDist: r.nearestPoliceDist,
      hasPursuit,
      policeCount,
    };
  }

  dispose() {
    for (const unsub of this._unsubs) {
      if (typeof unsub === 'function') unsub();
    }
    this._unsubs = [];
    this._clearMarkers();
    if (this._markerRoot.parent) this._markerRoot.parent.remove(this._markerRoot);
    if (this._guideArrow.parent) this._guideArrow.parent.remove(this._guideArrow);
    disposeObject3D(this._guideArrow);
    this._active = null;
  }
}
