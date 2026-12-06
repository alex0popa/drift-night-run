import { CITY_CONFIG } from '../engine/state.js';
import * as CarModels from './carModels.js';
import {
  RoadGraph,
  clamp,
  normalizeAngle,
  headingFromDir,
  hasLineOfSight,
} from './ai/roadGraph.js';
import { HeatSystem, UNIT_TYPE_SPECS } from './ai/heatSystem.js';
import { RoadblockManager } from './roadblocks.js';

const TRAFFIC_VARIANT_COUNT = Math.max(1, CarModels.TRAFFIC_VARIANT_COUNT ?? 3);

function dimCopSiren(cop) {
  const siren = cop?.rig?.lights?.siren;
  if (!siren) return;
  if (siren.red?.material) siren.red.material.emissiveIntensity = 0.08;
  if (siren.blue?.material) siren.blue.material.emissiveIntensity = 0.08;
  if (siren.light) siren.light.intensity = 0;
}

/**
 * Manages civilian road-graph traffic, free-roam police patrols,
 * Most-Wanted heat escalation (1-5), roadblocks, and pursuit tactics.
 */
export class AITrafficManager {
  /**
   * @param {import('three').Scene} scene
   * @param {object} city
   * @param {object} eventBus
   * @param {{ civilianCount?: number, patrolCount?: number, carMeshFactory?: Function }} [options]
   */
  constructor(scene, city, eventBus, options = {}) {
    this.scene = scene;
    this.city = city;
    this.eventBus = eventBus;
    this.civilianCount = options.civilianCount ?? 16;
    this.patrolCount = clamp(options.patrolCount ?? 3, 2, 4);

    this._carMeshFactory = options.carMeshFactory || CarModels.createCarMesh;
    this._pedestrianProvider = null;

    this.civilians = [];
    this.police = [];
    this.pursuitActive = false;

    this._nextId = 1;
    this._elapsed = 0;
    this._nightFactor = 1.0;
    this._bumpCooldown = 0;
    this._reinforceTimer = 0;
    this._missionPatrolCount = 0;

    this._roadGraph = new RoadGraph(city);
    this._heat = new HeatSystem(eventBus);
    this._roadblocks =
      options.roadblockManager ||
      new RoadblockManager(scene, city, eventBus, {
        carMeshFactory: this._carMeshFactory,
      });

    // Pre-allocated scratch buffers (zero per-frame heap allocations)
    this._arcTmp = {
      p0x: 0,
      p0z: 0,
      p1x: 0,
      p1z: 0,
      p2x: 0,
      p2z: 0,
      arcLen: 16,
      dot: 1,
      outUx: 0,
      outUz: -1,
    };
    this._posTmp = { x: 0, z: 0 };
    this._reanchorTmp = { fromIdx: 0, toIdx: 0, nextIdx: -1, inArc: false, arcT: 0 };
    this._pedsScratch = [];
    this._activeCopsScratch = [];
    this._minimapVehiclesPool = [];
    this._minimapVehiclesScratch = [];
    this._lastPlayerPos = { x: 0, z: 0, vx: 0, vz: 0, valid: false };

    this._spawnCivilians();
  }

  // -------------------------------------------------------------------------
  // Public v2 API & Backward-Compatible Methods
  // -------------------------------------------------------------------------

  setPedestrianProvider(fn) {
    this._pedestrianProvider = typeof fn === 'function' ? fn : null;
  }

  setFreeRoamPolice(enabled) {
    const next = Boolean(enabled);
    const wasEnabled = this._heat.freeRoamEnabled;
    this._heat.setFreeRoamEnabled(next);

    if (this._heat.inMissionPursuit) return;

    if (next && !wasEnabled) {
      if (this._heat.level === 0) {
        this._ensurePatrolUnits(this.patrolCount, null);
      }
    } else if (!next) {
      this._roadblocks.clear();
      this._clearList(this.police);
      this.pursuitActive = false;
    }
  }

  reportInfraction(type, payload = {}) {
    if (!type || this._heat.inMissionPursuit || !this._heat.freeRoamEnabled) return;
    if (this._heat.status === 'busted') return;

    const fallbackPos = this._lastPlayerPos.valid
      ? this._lastPlayerPos
      : this._heat.lastKnownPlayer;
    const px = typeof payload?.x === 'number' ? payload.x : fallbackPos.x;
    const pz = typeof payload?.z === 'number' ? payload.z : fallbackPos.z;
    const witnessed = this._isLocationWitnessedByPolice(px, pz, 80);

    const prevLevel = this._heat.level;
    const res = this._heat.addInfraction(type, {
      witnessed,
      playerState:
        payload?.playerState ||
        (fallbackPos.valid ? { x: px, z: pz, vx: fallbackPos.vx, vz: fallbackPos.vz } : null),
    });

    if (res.startedPursuit || res.escalated) {
      this._onHeatEscalated(prevLevel, this._heat.level, payload?.playerState || null);
    }
  }

  getHeatState() {
    let activeCount = 0;
    const countPursuing =
      this._heat.status === 'pursuit' ||
      this._heat.status === 'cooldown' ||
      this._heat.inMissionPursuit;
    if (countPursuing) {
      for (let i = 0; i < this.police.length; i++) {
        if (!this.police[i].disabled && this.police[i].pursuing) activeCount++;
      }
    }
    return this._heat.getSnapshot(activeCount, this._roadblocks.roadblocks.length);
  }

  getRoadblocksForMinimap() {
    return this._roadblocks.getForMinimap();
  }

  resetHeat() {
    this._roadblocks.clear();
    this._heat.resetHeat();
    this._reinforceTimer = 0;

    if (!this._heat.inMissionPursuit) {
      this._clearList(this.police);
      this.pursuitActive = false;
      if (this._heat.freeRoamEnabled) {
        this._ensurePatrolUnits(this.patrolCount, null);
      }
    }
  }

  /**
   * Activates or deactivates mission police pursuit.
   * Preserves full backward compatibility with MissionManager.
   */
  setPursuitActive(active, patrolCount = 3, playerState = null) {
    const isActive = Boolean(active);
    this._roadblocks.clear();
    this._clearList(this.police);

    this.pursuitActive = isActive;
    this._missionPatrolCount = isActive ? Math.max(1, patrolCount) : 0;
    this._heat.setMissionPursuit(isActive, playerState);

    if (!isActive) {
      if (this._heat.freeRoamEnabled) {
        this._ensurePatrolUnits(this.patrolCount, playerState);
      }
      return;
    }

    for (let i = 0; i < this._missionPatrolCount; i++) {
      this._spawnPoliceUnit({
        unitType: 'police',
        pursuing: true,
        playerState,
        maxSpeed: 39 + (i % 3) * 2.5,
        behindOnly: false,
        sirenOffset: i * 1.15,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Spawning & Respawning Helpers
  // -------------------------------------------------------------------------

  _getEdgeLaneOffset(edge) {
    return Math.max(
      1.35,
      Math.min(CITY_CONFIG.LANE_OFFSET, (edge?.width || CITY_CONFIG.ROAD_WIDTH) * 0.22)
    );
  }

  _spawnCivilians() {
    this._clearList(this.civilians);
    if (this._roadGraph.edges.length === 0) return;

    const sp = this.city?.spawnPoint || CITY_CONFIG.SPAWN_POINT;

    let attempts = 0;
    while (this.civilians.length < this.civilianCount && attempts < this.civilianCount * 10) {
      attempts++;
      const edge = this._roadGraph.edges[Math.floor(Math.random() * this._roadGraph.edges.length)];
      const laneOffset = this._getEdgeLaneOffset(edge);
      const uNode = this._roadGraph.getNode(edge.fromIdx);
      const t = 0.2 + Math.random() * 0.6;
      const x = uNode.x + edge.ux * (edge.len * t) + edge.rx * laneOffset;
      const z = uNode.z + edge.uz * (edge.len * t) + edge.rz * laneOffset;

      if (Math.hypot(x - sp.x, z - sp.z) < 26) continue;
      if (this._isNearOtherVehicle(x, z, 18)) continue;

      const variant = this.civilians.length % TRAFFIC_VARIANT_COUNT;
      const rig = this._carMeshFactory('traffic', { variant });
      if (rig && typeof rig.setNightFactor === 'function') {
        rig.setNightFactor(this._nightFactor);
      }
      if (this.scene && rig?.root) this.scene.add(rig.root);

      const heading = headingFromDir(edge.ux, edge.uz);
      if (rig?.root) {
        rig.root.position.set(x, 0, z);
        rig.root.rotation.y = heading;
      }

      const cruise = 11 + Math.random() * 6.5;
      const nextIdx = this._roadGraph.pickNextNeighborIndex(edge.fromIdx, edge.toIdx, 0.55);

      this.civilians.push({
        id: this._nextId++,
        type: 'civilian',
        rig,
        x,
        z,
        vx: edge.ux * cruise,
        vz: edge.uz * cruise,
        heading,
        speed: cruise,
        cruiseSpeed: cruise,
        prevNodeIdx: edge.fromIdx,
        currentNodeIdx: edge.fromIdx,
        targetNodeIdx: edge.toIdx,
        nextNodeIdx: nextIdx,
        inArc: false,
        arcT: 0,
        radius: rig?.dimensions?.radius || 1.62,
        wheelSpin: 0,
        stunTimer: 0,
        wasStunned: false,
        hitCooldown: 0,
        anchorX: x,
        anchorZ: z,
        stuckTimer: 0,
        recoverTimer: 0,
        recoverPhase: 0,
        recoverSteerSign: 1,
        yieldTimer: 0,
        bypassTimer: 0,
        bypassSide: 1,
        pullOverTimer: 0,
      });
    }
  }

  _isNearOtherVehicle(x, z, minDist) {
    const minD2 = minDist * minDist;
    for (let i = 0; i < this.civilians.length; i++) {
      const c = this.civilians[i];
      const dx = x - c.x;
      const dz = z - c.z;
      if (dx * dx + dz * dz < minD2) return true;
    }
    for (let i = 0; i < this.police.length; i++) {
      const p = this.police[i];
      const dx = x - p.x;
      const dz = z - p.z;
      if (dx * dx + dz * dz < minD2) return true;
    }
    return false;
  }

  _respawnCivilian(car, playerState) {
    if (this._roadGraph.edges.length === 0) return;
    const px = playerState?.x ?? CITY_CONFIG.SPAWN_POINT.x;
    const pz = playerState?.z ?? CITY_CONFIG.SPAWN_POINT.z;
    const pfx = playerState?.forward?.x ?? 0;
    const pfz = playerState?.forward?.z ?? -1;

    let chosenEdge = null;
    let chosenX = 0;
    let chosenZ = 0;

    for (let attempt = 0; attempt < 24; attempt++) {
      const edge = this._roadGraph.edges[Math.floor(Math.random() * this._roadGraph.edges.length)];
      const laneOffset = this._getEdgeLaneOffset(edge);
      const uNode = this._roadGraph.getNode(edge.fromIdx);
      const t = 0.22 + Math.random() * 0.56;
      const x = uNode.x + edge.ux * (edge.len * t) + edge.rx * laneOffset;
      const z = uNode.z + edge.uz * (edge.len * t) + edge.rz * laneOffset;

      const d = Math.hypot(x - px, z - pz);
      if (playerState) {
        const dot = ((x - px) * pfx + (z - pz) * pfz) / Math.max(d, 0.001);
        if (d < 74 && dot > 0.2) continue;
        if (d < 45) continue;
      }
      if (this._roadblocks.findRoadblockAhead(x, z, edge.ux, edge.uz, 25)) continue;
      if (this._isNearOtherVehicle(x, z, 15)) continue;

      chosenEdge = edge;
      chosenX = x;
      chosenZ = z;
      break;
    }

    if (!chosenEdge) {
      chosenEdge = this._roadGraph.edges[Math.floor(Math.random() * this._roadGraph.edges.length)];
      const laneOffset = this._getEdgeLaneOffset(chosenEdge);
      const uNode = this._roadGraph.getNode(chosenEdge.fromIdx);
      chosenX = uNode.x + chosenEdge.ux * (chosenEdge.len * 0.5) + chosenEdge.rx * laneOffset;
      chosenZ = uNode.z + chosenEdge.uz * (chosenEdge.len * 0.5) + chosenEdge.rz * laneOffset;
    }

    car.x = chosenX;
    car.z = chosenZ;
    car.heading = headingFromDir(chosenEdge.ux, chosenEdge.uz);
    car.speed = car.cruiseSpeed * 0.7;
    car.vx = chosenEdge.ux * car.speed;
    car.vz = chosenEdge.uz * car.speed;
    car.prevNodeIdx = chosenEdge.fromIdx;
    car.currentNodeIdx = chosenEdge.fromIdx;
    car.targetNodeIdx = chosenEdge.toIdx;
    car.nextNodeIdx = this._roadGraph.pickNextNeighborIndex(
      chosenEdge.fromIdx,
      chosenEdge.toIdx,
      0.55
    );
    car.inArc = false;
    car.arcT = 0;
    car.stunTimer = 0;
    car.wasStunned = false;
    car.anchorX = chosenX;
    car.anchorZ = chosenZ;
    car.stuckTimer = 0;
    car.recoverTimer = 0;
    car.recoverPhase = 0;
    car.yieldTimer = 0;
    car.bypassTimer = 0;
    car.pullOverTimer = 0;

    if (car.rig?.root) {
      car.rig.root.position.set(car.x, 0, car.z);
      car.rig.root.rotation.y = car.heading;
    }
  }

  _ensurePatrolUnits(count, playerState) {
    let activePatrols = 0;
    for (let i = 0; i < this.police.length; i++) {
      if (!this.police[i].disabled && !this.police[i].pursuing) activePatrols++;
    }
    while (activePatrols < count) {
      this._spawnPoliceUnit({
        unitType: 'police',
        pursuing: false,
        playerState,
        maxSpeed: 15 + Math.random() * 3,
        behindOnly: false,
        sirenOffset: this.police.length * 1.1,
      });
      activePatrols++;
    }
  }

  _pickSpawnEdgeForPolice(playerState, behindOnly = false) {
    const edges = this._roadGraph.edges;
    if (edges.length === 0) return null;

    const px = playerState?.x ?? CITY_CONFIG.SPAWN_POINT.x;
    const pz = playerState?.z ?? CITY_CONFIG.SPAWN_POINT.z;
    const pfx = playerState?.forward?.x ?? 0;
    const pfz = playerState?.forward?.z ?? -1;

    let bestEdge = null;
    let bestScore = -Infinity;

    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const d = Math.hypot(e.midX - px, e.midZ - pz);
      if (d < 68 || d > 145) continue;

      const dot = ((e.midX - px) * pfx + (e.midZ - pz) * pfz) / Math.max(d, 0.001);
      if (behindOnly && dot > 0.15) continue;

      const edgeLane = this._getEdgeLaneOffset(e);
      const laneX = e.midX + e.rx * edgeLane;
      const laneZ = e.midZ + e.rz * edgeLane;
      if (this._isNearOtherVehicle(laneX, laneZ, 12)) continue;

      const behindBonus = dot < -0.1 ? 1.5 : 0;
      const distPref = 1 - Math.abs(d - 98) / 55;
      const score = behindBonus + distPref + Math.random() * 0.45;
      if (score > bestScore) {
        bestScore = score;
        bestEdge = e;
      }
    }

    if (!bestEdge) {
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const d = Math.hypot(e.midX - px, e.midZ - pz);
        if (d >= 50) {
          bestEdge = e;
          break;
        }
      }
    }
    return bestEdge || edges[0];
  }

  _spawnPoliceUnit({
    unitType = 'police',
    pursuing = true,
    playerState = null,
    maxSpeed = 42,
    behindOnly = false,
    sirenOffset = 0,
  }) {
    const edge = this._pickSpawnEdgeForPolice(playerState, behindOnly);
    if (!edge) return null;

    const laneOffset = this._getEdgeLaneOffset(edge);
    const x = edge.midX + edge.rx * laneOffset;
    const z = edge.midZ + edge.rz * laneOffset;

    const rig = this._carMeshFactory(unitType);
    rig?.setNightFactor?.(this._nightFactor);
    if (this.scene && rig?.root) this.scene.add(rig.root);

    let heading = headingFromDir(edge.ux, edge.uz);
    if (pursuing && playerState) {
      heading = headingFromDir(playerState.x - x, playerState.z - z);
    }
    if (rig?.root) {
      rig.root.position.set(x, 0, z);
      rig.root.rotation.y = heading;
    }

    const spec = UNIT_TYPE_SPECS[unitType] || UNIT_TYPE_SPECS.police;
    const nextIdx = this._roadGraph.pickNextNeighborIndex(edge.fromIdx, edge.toIdx, 0.55);

    const cop = {
      id: this._nextId++,
      type: 'police',
      unitType,
      rig,
      x,
      z,
      vx: 0,
      vz: 0,
      heading,
      speed: pursuing ? 16 : 14,
      cruiseSpeed: 15,
      maxSpeed,
      mass: spec.mass,
      ramDamageMult: spec.ramDamageMult,
      health: spec.maxHealth,
      maxHealth: spec.maxHealth,
      disabled: false,
      pursuing,
      hasLOS: false,
      sirenOffset,
      repathTimer: 0,
      waypointX: playerState?.x ?? x,
      waypointZ: playerState?.z ?? z,
      radius: rig?.dimensions?.radius || (unitType === 'police_suv' ? 1.8 : 1.68),
      wheelSpin: 0,
      stunTimer: 0,
      wasStunned: false,
      hitCooldown: 0,
      lastHitByPlayerTimer: 0,
      wreckDespawnTimer: 18,
      prevNodeIdx: edge.fromIdx,
      currentNodeIdx: edge.fromIdx,
      targetNodeIdx: edge.toIdx,
      nextNodeIdx: nextIdx,
      inArc: false,
      arcT: 0,
      anchorX: x,
      anchorZ: z,
      stuckTimer: 0,
      recoverTimer: 0,
      recoverPhase: 0,
      recoverSteerSign: 1,
      yieldTimer: 0,
      bypassTimer: 0,
      bypassSide: 1,
      pullOverTimer: 0,
    };

    if (!pursuing) {
      dimCopSiren(cop);
    }

    this.police.push(cop);
    return cop;
  }

  _respawnPoliceBehindPlayer(cop, playerState) {
    const edge = this._pickSpawnEdgeForPolice(playerState, true);
    if (!edge) return;
    const laneOffset = this._getEdgeLaneOffset(edge);
    const x = edge.midX + edge.rx * laneOffset;
    const z = edge.midZ + edge.rz * laneOffset;
    const heading = playerState
      ? headingFromDir(playerState.x - x, playerState.z - z)
      : headingFromDir(edge.ux, edge.uz);

    cop.x = x;
    cop.z = z;
    cop.heading = heading;
    cop.speed = 18;
    cop.vx = -Math.sin(heading) * cop.speed;
    cop.vz = -Math.cos(heading) * cop.speed;
    cop.prevNodeIdx = edge.fromIdx;
    cop.currentNodeIdx = edge.fromIdx;
    cop.targetNodeIdx = edge.toIdx;
    cop.nextNodeIdx = this._roadGraph.pickNextNeighborIndex(edge.fromIdx, edge.toIdx, 0.55);
    cop.inArc = false;
    cop.arcT = 0;
    cop.stunTimer = 0;
    cop.wasStunned = false;
    cop.anchorX = x;
    cop.anchorZ = z;
    cop.stuckTimer = 0;
    cop.recoverTimer = 0;
    cop.recoverPhase = 0;
    cop.repathTimer = 0;

    if (cop.rig?.root) {
      cop.rig.root.position.set(x, 0, z);
      cop.rig.root.rotation.y = heading;
    }
  }

  // -------------------------------------------------------------------------
  // Main Per-Frame Update
  // -------------------------------------------------------------------------

  update(dt, playerState, playerVehicle = null) {
    if (!dt || dt <= 0) return;
    const clampedDt = Math.min(dt, 0.05);
    this._elapsed += clampedDt;

    if (this._bumpCooldown > 0) {
      this._bumpCooldown = Math.max(0, this._bumpCooldown - clampedDt);
    }
    this._heat.stepTimers(clampedDt);

    if (playerState) {
      this._lastPlayerPos.x = playerState.x;
      this._lastPlayerPos.z = playerState.z;
      this._lastPlayerPos.vx = playerState.vx || 0;
      this._lastPlayerPos.vz = playerState.vz || 0;
      this._lastPlayerPos.valid = true;
    }

    // Fetch pedestrians once per frame
    let peds = this._pedsScratch;
    peds.length = 0;
    if (this._pedestrianProvider) {
      try {
        const res = this._pedestrianProvider();
        if (Array.isArray(res)) {
          peds = res;
        }
      } catch {
        // Defensive: ignore transient provider errors
      }
    }

    // 1. Update civilians (lane pure-pursuit, intersection turns, ped braking, pull-over, watchdog)
    this._updateCivilians(clampedDt, playerState, peds);

    // 2. Update police (free-roam patrols / pursuit tactics / cooldown search / mission pursuit)
    if (this.police.length > 0 || this._heat.freeRoamEnabled) {
      this._updatePolice(clampedDt, playerState, peds);
    }

    // 3. Update roadblocks & spike strips
    const roadblockActive =
      !this._heat.inMissionPursuit &&
      this._heat.freeRoamEnabled &&
      this._heat.status === 'pursuit' &&
      this._heat.level >= 2;
    this._roadblocks.update(
      clampedDt,
      playerState,
      playerVehicle,
      roadblockActive || this._roadblocks.roadblocks.length > 0,
      this._heat.level,
      this._roadGraph,
      this._heat.level >= 1 ? this._heat.getLevelConfig(this._heat.level) : null
    );

    // 4. Resolve vehicle-vehicle & vehicle-roadblock collisions
    this._resolveVehicleCollisions(playerState, playerVehicle);
    if (playerState && this._roadblocks.roadblocks.length > 0) {
      this._roadblocks.resolveCollisions(playerState, 1.7, true, playerVehicle);
    }
  }

  // -------------------------------------------------------------------------
  // Road-Graph Driving (Civilians & Patrolling/Searching Police)
  // -------------------------------------------------------------------------

  _reanchorCar(car) {
    const curEdge = this._roadGraph.getEdge(car.currentNodeIdx, car.targetNodeIdx);
    const laneOffset = curEdge
      ? this._getEdgeLaneOffset(curEdge)
      : this.city?.isLargeMap
        ? 1.8
        : CITY_CONFIG.LANE_OFFSET;
    if (this._roadGraph.reanchor(car.x, car.z, car.heading, laneOffset, this._reanchorTmp)) {
      car.prevNodeIdx = this._reanchorTmp.fromIdx;
      car.currentNodeIdx = this._reanchorTmp.fromIdx;
      car.targetNodeIdx = this._reanchorTmp.toIdx;
      car.nextNodeIdx = this._reanchorTmp.nextIdx;
      car.inArc = false;
      car.arcT = 0;
    }
  }

  _updateCivilians(dt, playerState, peds) {
    for (let i = 0; i < this.civilians.length; i++) {
      const car = this.civilians[i];
      if (car.hitCooldown > 0) car.hitCooldown = Math.max(0, car.hitCooldown - dt);
      this._driveRoadGraphCar(car, dt, playerState, peds, false);
    }
  }

  _driveRoadGraphCar(car, dt, playerState, peds, isPoliceUnit) {
    // Handle post-collision stun
    if (car.stunTimer > 0) {
      car.stunTimer = Math.max(0, car.stunTimer - dt);
      const decay = Math.exp(-3.2 * dt);
      car.vx *= decay;
      car.vz *= decay;
      car.x += car.vx * dt;
      car.z += car.vz * dt;
      this._roadblocks.resolveCollisions(car, car.radius, false);
      this._resolveCityBoundsForAI(car, dt);
      car.wasStunned = true;
      if (car.rig) {
        car.rig.setBrakeLight(1);
        if (car.rig.root) {
          car.rig.root.position.set(car.x, 0, car.z);
          car.rig.root.rotation.y = car.heading;
        }
      }
      return;
    }

    if (car.wasStunned) {
      car.wasStunned = false;
      this._reanchorCar(car);
    }

    // Stuck watchdog progress check (requires 4.0m real displacement so corner oscillation cannot reset timer)
    const movedSq =
      (car.x - car.anchorX) * (car.x - car.anchorX) + (car.z - car.anchorZ) * (car.z - car.anchorZ);
    if (movedSq >= 16.0) {
      car.anchorX = car.x;
      car.anchorZ = car.z;
      car.stuckTimer = 0;
    } else {
      car.stuckTimer += dt;
    }

    // Stage 1 recovery (~2.8s stuck): re-anchor + reverse-turn maneuver
    if (car.stuckTimer >= 2.8 && car.recoverTimer <= 0) {
      this._reanchorCar(car);
      car.recoverTimer = 1.75;
      car.recoverPhase = 0.72;
      car.recoverSteerSign = car.id % 2 === 0 ? 1 : -1;
      car.bypassTimer = 2.4;
      car.bypassSide = car.recoverSteerSign;
      car.yieldTimer = 0;
    }

    // Stage 2 recovery (~5.2s stuck): respawn cleanly if far or out of forward camera view / occluded
    if (car.stuckTimer >= 5.2) {
      const canRespawnOutView = this._isOutOfPlayerViewOrFar(car.x, car.z, playerState, 70);
      if (!isPoliceUnit) {
        if (canRespawnOutView || car.stuckTimer >= 6.4) {
          this._respawnCivilian(car, playerState);
          return;
        }
      } else if (this._heat.status === 'cooldown') {
        // Unstick locally during cooldown rather than teleporting behind a hiding player
        car.stuckTimer = 0;
        this._reanchorCar(car);
      } else if (canRespawnOutView || car.stuckTimer >= 6.4) {
        this._respawnPoliceBehindPlayer(car, playerState);
        return;
      }
    }

    // Pull-over check for civilians when active siren pursuit is close behind
    if (!isPoliceUnit) {
      car.pullOverTimer = Math.max(0, car.pullOverTimer - dt);
      if (this.pursuitActive && this.police.length > 0) {
        for (let p = 0; p < this.police.length; p++) {
          const cop = this.police[p];
          if (cop.disabled || !cop.pursuing) continue;
          const dx = car.x - cop.x;
          const dz = car.z - cop.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < 32 * 32) {
            const cfx = -Math.sin(cop.heading);
            const cfz = -Math.cos(cop.heading);
            if (dx * cfx + dz * cfz > 0 || d2 < 20 * 20) {
              car.pullOverTimer = 1.4;
              break;
            }
          }
        }
      }
    }

    // On large maps (e.g. Ghisalba 2.6km), recycle civilians that drift far outside the player bubble
    if (this.city?.isLargeMap && playerState && !isPoliceUnit && car.type !== 'police') {
      const dpx = car.x - playerState.x;
      const dpz = car.z - playerState.z;
      if (dpx * dpx + dpz * dpz > 360 * 360) {
        const nodeCount = this._roadGraph.getNodeCount();
        if (nodeCount > 1) {
          let bestIdx = -1;
          for (let attempt = 0; attempt < 24; attempt++) {
            const candIdx = Math.floor(Math.random() * nodeCount);
            const node = this._roadGraph.getNode(candIdx);
            if (!node || node.neighborIndices.length === 0) continue;
            const d = Math.hypot(node.x - playerState.x, node.z - playerState.z);
            if (d >= 145 && d <= 290) {
              bestIdx = candIdx;
              break;
            }
          }
          if (bestIdx >= 0) {
            const node = this._roadGraph.getNode(bestIdx);
            const targetIdx =
              node.neighborIndices[Math.floor(Math.random() * node.neighborIndices.length)];
            const edge = this._roadGraph.getEdge(bestIdx, targetIdx);
            if (edge) {
              const laneOff = this._getEdgeLaneOffset(edge);
              const rx = node.x + edge.ux * Math.min(10, edge.len * 0.25) + edge.rx * laneOff;
              const rz = node.z + edge.uz * Math.min(10, edge.len * 0.25) + edge.rz * laneOff;
              if (!this._isNearOtherVehicle(rx, rz, 14)) {
                car.currentNodeIdx = bestIdx;
                car.targetNodeIdx = targetIdx;
                car.nextNodeIdx = -1;
                car.inArc = false;
                car.x = rx;
                car.z = rz;
                car.heading = headingFromDir(edge.ux, edge.uz);
                car.speed = car.cruiseSpeed * 0.7;
                car.vx = edge.ux * car.speed;
                car.vz = edge.uz * car.speed;
                if (car.rig?.root) {
                  car.rig.root.position.set(car.x, 0, car.z);
                  car.rig.root.rotation.y = car.heading;
                }
                return;
              }
            }
          }
        }
      }
    }

    if (car.bypassTimer > 0) {
      car.bypassTimer = Math.max(0, car.bypassTimer - dt);
    }

    // Validate road graph segment
    let edge = this._roadGraph.getEdge(car.currentNodeIdx, car.targetNodeIdx);
    if (!edge) {
      this._reanchorCar(car);
      edge = this._roadGraph.getEdge(car.currentNodeIdx, car.targetNodeIdx);
      if (!edge) return;
    }

    if (car.nextNodeIdx < 0) {
      car.nextNodeIdx = this._roadGraph.pickNextNeighborIndex(
        car.currentNodeIdx,
        car.targetNodeIdx,
        0.55
      );
    }

    const baseLaneOffset = this._getEdgeLaneOffset(edge);
    const maxLat = Math.max(
      0.5,
      (edge.width || CITY_CONFIG.ROAD_WIDTH) * 0.5 - (car.radius || 1.6)
    );
    let laneOffset = baseLaneOffset;
    if (!car.inArc) {
      if (car.pullOverTimer > 0) {
        laneOffset = Math.min(maxLat, baseLaneOffset + 2.2);
      } else if (car.bypassTimer > 0) {
        laneOffset = clamp(baseLaneOffset + car.bypassSide * 2.4, -maxLat, maxLat);
      }
    }

    let startNode = this._roadGraph.getNode(edge.fromIdx);
    let laneStartX = startNode.x + edge.rx * laneOffset;
    let laneStartZ = startNode.z + edge.rz * laneOffset;
    let relX = car.x - laneStartX;
    let relZ = car.z - laneStartZ;
    let s = relX * edge.ux + relZ * edge.uz;
    let latErr = relX * edge.rx + relZ * edge.rz;

    // Re-anchor if severely displaced off-lane
    if (!car.inArc && (Math.abs(latErr) > 7.2 || s < -12)) {
      this._reanchorCar(car);
      edge = this._roadGraph.getEdge(car.currentNodeIdx, car.targetNodeIdx);
      if (!edge) return;
      startNode = this._roadGraph.getNode(edge.fromIdx);
      laneStartX = startNode.x + edge.rx * laneOffset;
      laneStartZ = startNode.z + edge.rz * laneOffset;
      relX = car.x - laneStartX;
      relZ = car.z - laneStartZ;
      s = relX * edge.ux + relZ * edge.uz;
      latErr = relX * edge.rx + relZ * edge.rz;
    }

    const lookahead = clamp(5.5 + Math.abs(car.speed) * 0.36, 5.5, 11.5);
    let aimX = laneStartX + edge.ux * Math.min(edge.len - 4, Math.max(4, s + lookahead));
    let aimZ = laneStartZ + edge.uz * Math.min(edge.len - 4, Math.max(4, s + lookahead));
    let turnSpeedCap = car.cruiseSpeed;

    const hasArc =
      car.nextNodeIdx >= 0 &&
      this._roadGraph.computeIntersectionArc(
        car.currentNodeIdx,
        car.targetNodeIdx,
        car.nextNodeIdx,
        baseLaneOffset,
        this._arcTmp
      );

    if (!car.inArc && s >= edge.len - 8.2 && hasArc) {
      car.inArc = true;
      car.arcT = 0;
    }

    if (car.inArc && hasArc) {
      const arc = this._arcTmp;
      const tClosest = this._roadGraph.findClosestArcT(arc, car.x, car.z, car.arcT);
      car.arcT = tClosest;

      const distToEnd = Math.hypot(car.x - arc.p2x, car.z - arc.p2z);
      if (tClosest >= 0.91 || distToEnd < 3.4) {
        // Advance cleanly onto outgoing segment
        car.prevNodeIdx = car.currentNodeIdx;
        car.currentNodeIdx = car.targetNodeIdx;
        car.targetNodeIdx = car.nextNodeIdx;
        car.nextNodeIdx = this._roadGraph.pickNextNeighborIndex(
          car.currentNodeIdx,
          car.targetNodeIdx,
          0.55
        );
        car.inArc = false;
        car.arcT = 0;

        const nextEdge = this._roadGraph.getEdge(car.currentNodeIdx, car.targetNodeIdx);
        if (nextEdge) {
          const ns = this._roadGraph.getNode(nextEdge.fromIdx);
          aimX = ns.x + nextEdge.rx * baseLaneOffset + nextEdge.ux * (8 + lookahead);
          aimZ = ns.z + nextEdge.rz * baseLaneOffset + nextEdge.uz * (8 + lookahead);
        }
      } else {
        const tLook = tClosest + lookahead / Math.max(arc.arcLen, 4);
        if (tLook <= 1.0) {
          this._roadGraph.evalBezier(arc, tLook, this._posTmp);
          aimX = this._posTmp.x;
          aimZ = this._posTmp.z;
        } else {
          const extra = (tLook - 1.0) * arc.arcLen;
          aimX = arc.p2x + arc.outUx * extra;
          aimZ = arc.p2z + arc.outUz * extra;
        }
        if (arc.dot < 0.7) {
          const cross = edge.ux * arc.outUz - edge.uz * arc.outUx;
          turnSpeedCap = cross > 0 ? 11.2 : 13.5;
        }
      }
    } else if (!car.inArc) {
      // Straight lane mode
      const effLa = Math.abs(latErr) > 2.2 ? Math.min(lookahead, 4.8) : lookahead;
      const sTarget = Math.max(0, s) + effLa;
      const turnZone = edge.len - 8.2;
      if (sTarget <= turnZone || !hasArc) {
        aimX = laneStartX + edge.ux * Math.min(edge.len - 3.5, sTarget);
        aimZ = laneStartZ + edge.uz * Math.min(edge.len - 3.5, sTarget);
      } else {
        const overshoot = sTarget - turnZone;
        const tLook = clamp(overshoot / Math.max(this._arcTmp.arcLen, 4), 0, 1);
        this._roadGraph.evalBezier(this._arcTmp, tLook, this._posTmp);
        aimX = this._posTmp.x;
        aimZ = this._posTmp.z;
      }
      if (hasArc && this._arcTmp.dot < 0.7 && s > edge.len - 20) {
        const cross = edge.ux * this._arcTmp.outUz - edge.uz * this._arcTmp.outUx;
        turnSpeedCap = cross > 0 ? 11.4 : 13.8;
      }
    }

    // Block-corner guard: never aim through a building collider
    if (!hasLineOfSight(car.x, car.z, aimX, aimZ, this.city)) {
      const safeS = clamp(s, 6, edge.len - 6);
      const safeX = laneStartX + edge.ux * safeS;
      const safeZ = laneStartZ + edge.uz * safeS;
      if (hasLineOfSight(car.x, car.z, safeX, safeZ, this.city)) {
        aimX = safeX;
        aimZ = safeZ;
      } else {
        const nearPt = this.city?.getNearestRoadPoint?.(car.x, car.z);
        if (nearPt) {
          aimX = nearPt.x;
          aimZ = nearPt.z;
        }
      }
    }

    const desiredHeading = headingFromDir(aimX - car.x, aimZ - car.z);
    const angleDiff = normalizeAngle(desiredHeading - car.heading);

    // Steering & recovery maneuver
    let desiredSpeed = Math.min(car.cruiseSpeed, turnSpeedCap);
    let reverseActive = false;

    if (car.recoverTimer > 0) {
      car.recoverTimer = Math.max(0, car.recoverTimer - dt);
      if (car.recoverPhase > 0) {
        car.recoverPhase = Math.max(0, car.recoverPhase - dt);
        reverseActive = true;
        desiredSpeed = -6.0;
        const turnDelta = Math.abs(angleDiff) > 0.35 ? angleDiff : car.recoverSteerSign * 1.4;
        car.heading = normalizeAngle(car.heading + clamp(turnDelta, -3.8 * dt, 3.8 * dt));
      } else {
        desiredSpeed = 10.5;
        car.heading = normalizeAngle(car.heading + clamp(angleDiff, -4.2 * dt, 4.2 * dt));
      }
    } else {
      const maxTurn = (Math.abs(angleDiff) > 1.2 ? 4.1 : 3.6) * dt;
      car.heading = normalizeAngle(car.heading + clamp(angleDiff, -maxTurn, maxTurn));
      // Slow crawl when sharply misaligned so we pivot onto the lane instead of hitting a wall
      if (Math.abs(angleDiff) > 1.35 && car.speed < 5.0) {
        desiredSpeed = Math.min(desiredSpeed, 2.8);
      }
    }

    const fx = -Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    const rx = -fz;
    const rz = fx;

    if (car.pullOverTimer > 0 && !reverseActive) {
      // Pull aside and slow smoothly to a crawl (never full indefinite stall)
      desiredSpeed = Math.min(desiredSpeed, 3.0);
    }

    // Obstacle avoidance (skip yielding during active recovery reverse)
    let yielded = false;
    if (!reverseActive) {
      // 1. Crossing pedestrians
      if (peds.length > 0) {
        for (let p = 0; p < peds.length; p++) {
          const ped = peds[p];
          if (!ped || !ped.crossing) continue;
          const pdx = ped.x - car.x;
          const pdz = ped.z - car.z;
          const fwd = pdx * fx + pdz * fz;
          if (fwd > 0 && fwd < 14.5) {
            const lat = Math.abs(pdx * rx + pdz * rz);
            if (lat < 3.4) {
              const safeSpd = fwd < 5.5 ? 0 : car.cruiseSpeed * ((fwd - 5.5) / 9.0);
              if (safeSpd < desiredSpeed) {
                desiredSpeed = safeSpd;
                yielded = true;
              }
            }
          }
        }
      }

      // 2. Active roadblocks ahead -> brake and flip around cleanly if blocked
      const rbAhead = this._roadblocks.findRoadblockAhead(car.x, car.z, fx, fz, 24);
      if (rbAhead) {
        const dRb = Math.hypot(rbAhead.x - car.x, rbAhead.z - car.z);
        if (dRb < 16) {
          desiredSpeed = 0;
          yielded = true;
          if (car.yieldTimer > 1.0 && !isPoliceUnit) {
            // Clean U-turn onto opposite direction of segment
            const tmp = car.currentNodeIdx;
            car.currentNodeIdx = car.targetNodeIdx;
            car.targetNodeIdx = tmp;
            car.nextNodeIdx = this._roadGraph.pickNextNeighborIndex(
              car.currentNodeIdx,
              car.targetNodeIdx,
              0.55
            );
            car.inArc = false;
            car.recoverTimer = 1.2;
            car.recoverPhase = 0.4;
          }
        } else {
          desiredSpeed = Math.min(desiredSpeed, 5.0);
        }
      }

      // 3. Player vehicle avoidance
      if (playerState && car.bypassTimer <= 0) {
        const pdx = playerState.x - car.x;
        const pdz = playerState.z - car.z;
        const fwd = pdx * fx + pdz * fz;
        if (fwd > 0 && fwd < 16) {
          const latSigned = pdx * rx + pdz * rz;
          if (Math.abs(latSigned) < 3.4) {
            if (car.yieldTimer > 2.4) {
              car.bypassTimer = 2.2;
              car.bypassSide = latSigned >= 0 ? -1 : 1;
            } else {
              const safeSpd = fwd < 6.5 ? 0 : car.cruiseSpeed * ((fwd - 6.5) / 9.5);
              if (safeSpd < desiredSpeed) {
                desiredSpeed = safeSpd;
                yielded = true;
              }
            }
          }
        }
      }

      // 4. AI vehicle yield (heading-aware + deterministic priority tie-break)
      const yieldLimit = this._computeAIVehicleYield(car, fx, fz, rx, rz, desiredSpeed);
      if (yieldLimit < desiredSpeed) {
        desiredSpeed = yieldLimit;
        yielded = true;
      }
    }

    if (yielded && desiredSpeed < 2.0) {
      car.yieldTimer += dt;
    } else if (car.speed > 3.5) {
      car.yieldTimer = 0;
    }

    if (car.bypassTimer > 0 && !reverseActive && desiredSpeed < 4.5) {
      desiredSpeed = 5.5;
    }

    const braking = desiredSpeed < car.speed - 0.8;
    const rate = reverseActive ? 16 : braking ? 19 : 7.8;
    car.speed += clamp(desiredSpeed - car.speed, -rate * dt, rate * dt);
    if (!reverseActive) {
      car.speed = Math.max(0, car.speed);
    }

    car.vx = fx * car.speed;
    car.vz = fz * car.speed;
    car.x += car.vx * dt;
    car.z += car.vz * dt;

    this._roadblocks.resolveCollisions(car, car.radius, false);
    this._resolveCityBoundsForAI(car, dt);

    // Sync visual wheels & rig
    car.wheelSpin -= (car.speed * dt) / 0.33;
    if (car.rig) {
      const { fl, fr, rl, rr } = car.rig.wheels || {};
      const wheelSteer = clamp(reverseActive ? -angleDiff : angleDiff, -0.45, 0.45);
      if (fl) {
        fl.rotation.y = wheelSteer;
        if (fl.userData?.spinMesh) fl.userData.spinMesh.rotation.x = car.wheelSpin;
      }
      if (fr) {
        fr.rotation.y = wheelSteer;
        if (fr.userData?.spinMesh) fr.userData.spinMesh.rotation.x = car.wheelSpin;
      }
      if (rl?.userData?.spinMesh) rl.userData.spinMesh.rotation.x = car.wheelSpin;
      if (rr?.userData?.spinMesh) rr.userData.spinMesh.rotation.x = car.wheelSpin;

      car.rig.setBrakeLight(braking || Math.abs(car.speed) < 0.5 ? 1 : 0);
      if (car.rig.root) {
        car.rig.root.position.set(car.x, 0, car.z);
        car.rig.root.rotation.y = car.heading;
      }
    }
  }

  _computeAIVehicleYield(car, fx, fz, rx, rz, currentDesired) {
    let minSpd = currentDesired;
    if (car.bypassTimer > 0) return minSpd;

    // Check civilians and police uniformly
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? this.civilians : this.police;
      for (let j = 0; j < list.length; j++) {
        const other = list[j];
        if (other === car) continue;

        const odx = other.x - car.x;
        const odz = other.z - car.z;
        const distSq = odx * odx + odz * odz;
        if (distSq > 15 * 15) continue;

        const fwd = odx * fx + odz * fz;
        if (fwd <= 0 || fwd >= 14.5) continue;

        const latSigned = odx * rx + odz * rz;
        const lat = Math.abs(latSigned);
        if (lat >= 2.65) continue;

        const dist = Math.sqrt(distSq);
        const ofx = -Math.sin(other.heading);
        const ofz = -Math.cos(other.heading);
        const headingDot = fx * ofx + fz * ofz;

        // Active pursuing police with sirens always get yield unless timed out
        if (other.type === 'police' && other.pursuing && !other.disabled) {
          if (car.yieldTimer > 2.4) {
            car.bypassTimer = 2.0;
            car.bypassSide = latSigned >= 0 ? -1 : 1;
            continue;
          }
          const safeSpd = fwd < 7.0 ? 0 : car.cruiseSpeed * ((fwd - 7.0) / 7.5);
          if (safeSpd < minSpd) minSpd = safeSpd;
          continue;
        }

        if (headingDot > 0.55) {
          // Same-lane flow: queue smoothly behind slower/stopped vehicle
          if (other.speed < 0.9 && car.yieldTimer > 2.2) {
            car.bypassTimer = 2.2;
            car.bypassSide = latSigned >= 0 ? -1 : 1;
            continue;
          }
          const safeSpd =
            fwd < 5.6
              ? 0
              : Math.min(car.cruiseSpeed, Math.max(0, other.speed) + (fwd - 5.6) * 1.15);
          if (safeSpd < minSpd) minSpd = safeSpd;
        } else {
          // Crossing or angled vehicle: deterministic right-of-way prevents mutual deadlock
          const orx = -ofz;
          const orz = ofx;
          const otherFwdToMe = -odx * ofx + -odz * ofz;
          const otherLatToMe = Math.abs(-odx * orx + -odz * orz);
          const mutualSee = otherFwdToMe > 0 && otherLatToMe < 2.9;

          if (dist < 4.2) {
            // Very close physical threat: break ties deterministically if stuck yielding
            if (car.yieldTimer > 1.6 && car.id < other.id) {
              continue;
            }
            if (0 < minSpd) minSpd = 0;
          } else if (fwd < 10.5 && other.speed > 1.2) {
            if (mutualSee) {
              // Whoever is closer to the intersection point (smaller fwd) or has lower ID keeps right-of-way
              const iShouldYield =
                fwd > otherFwdToMe + 0.6 ||
                (Math.abs(fwd - otherFwdToMe) <= 0.6 && car.id > other.id);
              if (!iShouldYield) continue;
            }
            if (car.yieldTimer > 2.2) {
              car.bypassTimer = 1.8;
              car.bypassSide = latSigned >= 0 ? -1 : 1;
              continue;
            }
            const safeSpd = fwd < 5.5 ? 0 : car.cruiseSpeed * ((fwd - 5.5) / 5.0);
            if (safeSpd < minSpd) minSpd = safeSpd;
          }
        }
      }
    }

    return minSpd;
  }

  // -------------------------------------------------------------------------
  // Police AI: Patrol Detection, Heat Escalation, Tactics & Cooldown
  // -------------------------------------------------------------------------

  _isLocationWitnessedByPolice(x, z, maxRange = 80) {
    for (let i = 0; i < this.police.length; i++) {
      const cop = this.police[i];
      if (cop.disabled) continue;
      const d = Math.hypot(x - cop.x, z - cop.z);
      if (d <= maxRange && hasLineOfSight(cop.x, cop.z, x, z, this.city)) {
        return true;
      }
    }
    return false;
  }

  _onHeatEscalated(prevLevel, newLevel, playerState) {
    this.pursuitActive = newLevel >= 1;
    const cfg = this._heat.getLevelConfig(newLevel);

    // Promote all non-disabled patrols to pursuing units
    for (let i = 0; i < this.police.length; i++) {
      const cop = this.police[i];
      if (cop.disabled) continue;
      cop.pursuing = true;
      const spec = UNIT_TYPE_SPECS[cop.unitType] || UNIT_TYPE_SPECS.police;
      const t = (i % 3) / 2;
      cop.maxSpeed = cfg.minSpeed + (cfg.maxSpeed - cfg.minSpeed) * t + spec.speedOffset;
    }

    // Count active pursuing units & check unit diversity
    let activeCount = 0;
    let hasSuv = false;
    let hasMuscle = false;
    for (let i = 0; i < this.police.length; i++) {
      const p = this.police[i];
      if (!p.disabled && p.pursuing) {
        activeCount++;
        if (p.unitType === 'police_suv') hasSuv = true;
        if (p.unitType === 'police_muscle') hasMuscle = true;
      }
    }

    // Spawn units up to new level cap, prioritizing unlocked unit types
    while (activeCount < cfg.maxUnits) {
      let unitType;
      if (newLevel >= 3 && !hasSuv) {
        unitType = 'police_suv';
        hasSuv = true;
      } else if (newLevel >= 4 && !hasMuscle) {
        unitType = 'police_muscle';
        hasMuscle = true;
      } else {
        unitType = this._heat.pickUnitType(newLevel, activeCount);
      }
      const spec = UNIT_TYPE_SPECS[unitType] || UNIT_TYPE_SPECS.police;
      const t = (activeCount % 3) / 2;
      const maxSpeed = cfg.minSpeed + (cfg.maxSpeed - cfg.minSpeed) * t + spec.speedOffset;
      this._spawnPoliceUnit({
        unitType,
        pursuing: true,
        playerState,
        maxSpeed,
        behindOnly: prevLevel > 0, // Reinforcements arrive out of forward view
        sirenOffset: activeCount * 0.95,
      });
      activeCount++;
    }

    if (prevLevel === 0 && newLevel >= 2) {
      this._roadblocks.resetSpawnTimer(3.0);
    } else if (prevLevel < 2 && newLevel >= 2) {
      this._roadblocks.resetSpawnTimer(3.5);
    }
  }

  _disableCop(cop) {
    if (!cop || cop.disabled) return;
    cop.disabled = true;
    cop.pursuing = false;
    cop.hasLOS = false;
    cop.speed = 0;
    cop.wreckDespawnTimer = 18;
    dimCopSiren(cop);

    if (cop.rig) {
      cop.rig.setBrakeLight(0);
      if (typeof cop.rig.setDamage === 'function') {
        cop.rig.setDamage(1);
      }
    }

    this._heat.unitsDisabled += 1;

    if (!this._heat.inMissionPursuit && this._heat.level >= 1) {
      const prevLevel = this._heat.level;
      const res = this._heat.addHeat(0.35);
      if (res.escalated) {
        this._onHeatEscalated(prevLevel, this._heat.level, null);
      }
    }

    if (this.eventBus) {
      this.eventBus.emit('police:unitDisabled', { x: cop.x, z: cop.z });
    }
  }

  _updatePolice(dt, playerState, peds) {
    const px = playerState?.x ?? 0;
    const pz = playerState?.z ?? 0;
    const pvx = playerState?.vx ?? 0;
    const pvz = playerState?.vz ?? 0;
    const pSpeedKmh = playerState ? (playerState.speedKmh ?? Math.hypot(pvx, pvz) * 3.6) : 0;
    const pfx = playerState?.forward?.x ?? 0;
    const pfz = playerState?.forward?.z ?? -1;
    const prx = -pfz;
    const prz = pfx;

    const inPursuitOrCooldown =
      this._heat.inMissionPursuit ||
      this._heat.status === 'pursuit' ||
      this._heat.status === 'cooldown';

    this.pursuitActive = inPursuitOrCooldown && this._heat.status !== 'busted';

    // Collect active pursuing units for tactical role assignment (zero allocations)
    const activeCops = this._activeCopsScratch;
    activeCops.length = 0;
    for (let i = 0; i < this.police.length; i++) {
      const c = this.police[i];
      if (!c.disabled && c.pursuing) activeCops.push(c);
    }

    let anyLOS = false;
    let closeBustCount = 0;
    let nearestCopDist = Infinity;

    const playerNodeIdx = playerState ? this._roadGraph.findNearestNodeIndex(px, pz) : -1;
    const searchTargetIdx = this._heat.lastKnownPlayer.valid
      ? this._roadGraph.findNearestNodeIndex(
          this._heat.lastKnownPlayer.x,
          this._heat.lastKnownPlayer.z
        )
      : playerNodeIdx;

    for (let i = this.police.length - 1; i >= 0; i--) {
      const cop = this.police[i];
      if (cop.hitCooldown > 0) cop.hitCooldown = Math.max(0, cop.hitCooldown - dt);
      if (cop.lastHitByPlayerTimer > 0)
        cop.lastHitByPlayerTimer = Math.max(0, cop.lastHitByPlayerTimer - dt);

      // 1. Disabled wrecks
      if (cop.disabled) {
        if (cop.stunTimer > 0) {
          cop.stunTimer = Math.max(0, cop.stunTimer - dt);
          const decay = Math.exp(-3.4 * dt);
          cop.vx *= decay;
          cop.vz *= decay;
          cop.x += cop.vx * dt;
          cop.z += cop.vz * dt;
          this._resolveCityBoundsForAI(cop, dt);
          if (cop.rig?.root) {
            cop.rig.root.position.set(cop.x, 0, cop.z);
            cop.rig.root.rotation.y = cop.heading;
          }
        }
        cop.wreckDespawnTimer -= dt;
        if (
          cop.wreckDespawnTimer <= 0 &&
          this._isOutOfPlayerViewOrFar(cop.x, cop.z, playerState, 90)
        ) {
          this._removePoliceAt(i);
        }
        continue;
      }

      // 2. Idle free-roam patrol units (level 0)
      if (!cop.pursuing) {
        dimCopSiren(cop);
        this._driveRoadGraphCar(cop, dt, playerState, peds, true);

        if (playerState && this._heat.freeRoamEnabled && this._heat.level === 0) {
          const dx = px - cop.x;
          const dz = pz - cop.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 72 && hasLineOfSight(cop.x, cop.z, px, pz, this.city)) {
            const cfx = -Math.sin(cop.heading);
            const cfz = -Math.cos(cop.heading);
            const viewDot = (dx * cfx + dz * cfz) / Math.max(dist, 0.001);
            const noticed = dist < 34 || viewDot > -0.25;
            if (noticed && pSpeedKmh > 120) {
              const rate = pSpeedKmh > 165 && dist < 48 ? 2.4 : 1.15;
              const prevLevel = this._heat.level;
              const res = this._heat.addInfraction('speeding', {
                witnessed: true,
                amountOverride: rate * dt,
                playerState,
              });
              if (res.startedPursuit) {
                this._onHeatEscalated(prevLevel, this._heat.level, playerState);
              }
            }
          }
        }
        continue;
      }

      // 3. Active pursuing units
      if (this._heat.status === 'busted') {
        if (cop.rig) cop.rig.setSirenPhase(this._elapsed + cop.sirenOffset);
        continue;
      }

      if (cop.rig) {
        cop.rig.setSirenPhase(this._elapsed + cop.sirenOffset);
      }

      if (!playerState) continue;

      const dxToPlayer = px - cop.x;
      const dzToPlayer = pz - cop.z;
      const distToPlayer = Math.hypot(dxToPlayer, dzToPlayer);
      if (distToPlayer < nearestCopDist) nearestCopDist = distToPlayer;

      cop.hasLOS = distToPlayer < 115 && hasLineOfSight(cop.x, cop.z, px, pz, this.city);
      if (cop.hasLOS || distToPlayer < 17) {
        anyLOS = true;
      }

      if (distToPlayer < 8.0 && pSpeedKmh < 25) {
        closeBustCount++;
      }

      // Stunned / knocked cop
      if (cop.stunTimer > 0) {
        cop.stunTimer = Math.max(0, cop.stunTimer - dt);
        const decay = Math.exp(-2.8 * dt);
        cop.vx *= decay;
        cop.vz *= decay;
        cop.x += cop.vx * dt;
        cop.z += cop.vz * dt;
        const wallImpact = this._resolveCityBoundsForAI(cop, dt);
        if (cop.lastHitByPlayerTimer > 0 && wallImpact > 9) {
          cop.health -= (wallImpact - 8) * 3.0;
          if (cop.health <= 0) {
            this._disableCop(cop);
            continue;
          }
        }
        if (cop.rig?.root) {
          cop.rig.root.position.set(cop.x, 0, cop.z);
          cop.rig.root.rotation.y = cop.heading;
        }
        continue;
      }

      // During cooldown, once a unit reaches last known area, sweep roads via road-graph cruising
      const isCooldown = this._heat.status === 'cooldown';
      if (isCooldown && this._heat.lastKnownPlayer.valid) {
        const dLast = Math.hypot(
          cop.x - this._heat.lastKnownPlayer.x,
          cop.z - this._heat.lastKnownPlayer.z
        );
        if (dLast < 38) {
          this._driveRoadGraphCar(cop, dt, playerState, peds, true);
          continue;
        }
      }

      // Police stuck watchdog (requires 4.0m displacement)
      const movedSq =
        (cop.x - cop.anchorX) * (cop.x - cop.anchorX) +
        (cop.z - cop.anchorZ) * (cop.z - cop.anchorZ);
      if (movedSq >= 16.0) {
        cop.anchorX = cop.x;
        cop.anchorZ = cop.z;
        cop.stuckTimer = 0;
      } else {
        cop.stuckTimer += dt;
      }

      if (cop.stuckTimer >= 2.8 && cop.recoverTimer <= 0) {
        cop.recoverTimer = 1.45;
        cop.recoverPhase = 0.6;
        cop.recoverSteerSign = cop.id % 2 === 0 ? 1 : -1;
        cop.repathTimer = 0;
      }

      if (cop.stuckTimer >= 5.6) {
        if (isCooldown) {
          // Do not teleport cops near player while in cooldown
          cop.stuckTimer = 0;
          cop.recoverTimer = 1.5;
          cop.recoverPhase = 0.65;
        } else if (this._isOutOfPlayerViewOrFar(cop.x, cop.z, playerState, 55)) {
          this._respawnPoliceBehindPlayer(cop, playerState);
          continue;
        }
      }

      // Tactical role & waypoint selection
      const roleIndex = activeCops.indexOf(cop);
      const heatLvl = this._heat.inMissionPursuit ? 2 : Math.max(1, this._heat.level);

      cop.repathTimer -= dt;
      if (cop.repathTimer <= 0) {
        cop.repathTimer = 0.25;

        if (!isCooldown && cop.hasLOS && distToPlayer < 52) {
          let tacX = px + pvx * clamp(distToPlayer / 48, 0.1, 0.5);
          let tacZ = pz + pvz * clamp(distToPlayer / 48, 0.1, 0.5);

          // Check head-on intercept opportunity at heat 4-5
          const aheadOfPlayerDot = (cop.x - px) * pfx + (cop.z - pz) * pfz;
          const facingPlayerDot = -Math.sin(cop.heading) * pfx + -Math.cos(cop.heading) * pfz;
          if (heatLvl >= 4 && aheadOfPlayerDot > 20 && facingPlayerDot < -0.35) {
            // Head-on block/ram into predicted player lane
            tacX = px + pvx * 0.45;
            tacZ = pz + pvz * 0.45;
          } else if (
            (cop.unitType === 'police_muscle' || (heatLvl >= 3 && roleIndex % 3 === 1)) &&
            distToPlayer < 26
          ) {
            // PIT maneuver: aim at rear quarter panel on closest side
            const side = (cop.x - px) * prx + (cop.z - pz) * prz >= 0 ? 1 : -1;
            tacX = px - pfx * 2.1 + prx * side * 1.9 + pvx * 0.12;
            tacZ = pz - pfz * 2.1 + prz * side * 1.9 + pvz * 0.12;
          } else if (heatLvl >= 2 && activeCops.length >= 2 && distToPlayer < 24) {
            if (
              heatLvl >= 3 &&
              activeCops.length >= 3 &&
              roleIndex === 2 &&
              cop.speed > pSpeedKmh / 3.6 - 2
            ) {
              // Box front
              tacX = px + pvx * 0.15 + pfx * 6.5;
              tacZ = pz + pvz * 0.15 + pfz * 6.5;
            } else if (roleIndex % 2 === 1) {
              // Flank left/right
              const flankSide = roleIndex === 1 ? -1 : 1;
              tacX = px + pfx * 1.2 + prx * flankSide * 2.9 + pvx * 0.12;
              tacZ = pz + pfz * 1.2 + prz * flankSide * 2.9 + pvz * 0.12;
            }
          }

          if (hasLineOfSight(cop.x, cop.z, tacX, tacZ, this.city)) {
            cop.waypointX = tacX;
            cop.waypointZ = tacZ;
          } else {
            this._setCopGraphWaypoint(cop, playerNodeIdx, px, pz);
          }
        } else {
          // Follow road graph toward player (or last known position during cooldown)
          const goalNodeIdx = isCooldown ? searchTargetIdx : playerNodeIdx;
          const gx =
            isCooldown && this._heat.lastKnownPlayer.valid ? this._heat.lastKnownPlayer.x : px;
          const gz =
            isCooldown && this._heat.lastKnownPlayer.valid ? this._heat.lastKnownPlayer.z : pz;
          this._setCopGraphWaypoint(cop, goalNodeIdx, gx, gz);
        }
      }

      // Separation force from other police when not closely boxing
      let sepX = 0;
      let sepZ = 0;
      if (distToPlayer > 11) {
        for (let j = 0; j < activeCops.length; j++) {
          const other = activeCops[j];
          if (other === cop) continue;
          const sdx = cop.x - other.x;
          const sdz = cop.z - other.z;
          const sd = Math.hypot(sdx, sdz);
          if (sd > 0.01 && sd < 8.5) {
            const push = (8.5 - sd) / 8.5;
            sepX += (sdx / sd) * push * 8;
            sepZ += (sdz / sd) * push * 8;
          }
        }
      }

      let aimX = cop.waypointX + sepX;
      let aimZ = cop.waypointZ + sepZ;
      if (!hasLineOfSight(cop.x, cop.z, aimX, aimZ, this.city)) {
        aimX = cop.waypointX;
        aimZ = cop.waypointZ;
      }

      const desiredHeading = headingFromDir(aimX - cop.x, aimZ - cop.z);
      const angleDiff = normalizeAngle(desiredHeading - cop.heading);

      let targetSpeed;
      let reverseActive = false;
      if (cop.recoverTimer > 0) {
        cop.recoverTimer = Math.max(0, cop.recoverTimer - dt);
        if (cop.recoverPhase > 0) {
          cop.recoverPhase = Math.max(0, cop.recoverPhase - dt);
          reverseActive = true;
          targetSpeed = -6.5;
          cop.heading = normalizeAngle(
            cop.heading + clamp(angleDiff || cop.recoverSteerSign * 0.6, -3.5 * dt, 3.5 * dt)
          );
        } else {
          targetSpeed = 14;
          cop.heading = normalizeAngle(cop.heading + clamp(angleDiff, -4.0 * dt, 4.0 * dt));
        }
      } else {
        const maxTurn = 3.45 * dt;
        cop.heading = normalizeAngle(cop.heading + clamp(angleDiff, -maxTurn, maxTurn));

        // Modest rubber banding + corner speed safety
        const catchupBonus = isCooldown
          ? -4
          : distToPlayer > 85
            ? 6.0
            : distToPlayer > 50
              ? 2.5
              : 0;
        const cornerFactor = 1 - clamp(Math.abs(angleDiff) / 1.4, 0, 0.58);
        targetSpeed = Math.max(8, (cop.maxSpeed + catchupBonus) * cornerFactor);
        if (Math.abs(angleDiff) > 1.4 && cop.speed < 6) {
          targetSpeed = 4.5;
        }
      }

      const accel = reverseActive ? 20 : targetSpeed > cop.speed ? 23 : 27;
      cop.speed += clamp(targetSpeed - cop.speed, -accel * dt, accel * dt);
      if (!reverseActive) cop.speed = Math.max(0, cop.speed);

      const fx = -Math.sin(cop.heading);
      const fz = -Math.cos(cop.heading);
      cop.vx = fx * cop.speed;
      cop.vz = fz * cop.speed;
      cop.x += cop.vx * dt;
      cop.z += cop.vz * dt;

      this._roadblocks.resolveCollisions(cop, cop.radius, false);
      const wallImpact = this._resolveCityBoundsForAI(cop, dt);
      if (cop.lastHitByPlayerTimer > 0 && wallImpact > 9) {
        cop.health -= (wallImpact - 8) * 3.0;
        if (cop.health <= 0) {
          this._disableCop(cop);
          continue;
        }
      }

      cop.wheelSpin -= (cop.speed * dt) / 0.35;
      if (cop.rig) {
        const { fl, fr, rl, rr } = cop.rig.wheels || {};
        const wheelSteer = clamp(reverseActive ? -angleDiff : angleDiff, -0.45, 0.45);
        if (fl) {
          fl.rotation.y = wheelSteer;
          if (fl.userData?.spinMesh) fl.userData.spinMesh.rotation.x = cop.wheelSpin;
        }
        if (fr) {
          fr.rotation.y = wheelSteer;
          if (fr.userData?.spinMesh) fr.userData.spinMesh.rotation.x = cop.wheelSpin;
        }
        if (rl?.userData?.spinMesh) rl.userData.spinMesh.rotation.x = cop.wheelSpin;
        if (rr?.userData?.spinMesh) rr.userData.spinMesh.rotation.x = cop.wheelSpin;

        cop.rig.setBrakeLight(targetSpeed < cop.speed - 2 ? 1 : 0);
        if (cop.rig.root) {
          cop.rig.root.position.set(cop.x, 0, cop.z);
          cop.rig.root.rotation.y = cop.heading;
        }
      }
    }

    // Reposition distant stragglers and reinforce disabled units ONLY while player is actively spotted (anyLOS === true)
    if (playerState && anyLOS && this._heat.status === 'pursuit') {
      for (let i = 0; i < this.police.length; i++) {
        const cop = this.police[i];
        if (cop.disabled || !cop.pursuing) continue;
        const d = Math.hypot(px - cop.x, pz - cop.z);
        if (d > 195 && this._isOutOfPlayerViewOrFar(cop.x, cop.z, playerState, 120)) {
          this._respawnPoliceBehindPlayer(cop, playerState);
        }
      }
    }

    // Reinforce disabled police units only while player is actively spotted (anyLOS === true)
    if (
      !this._heat.inMissionPursuit &&
      this._heat.freeRoamEnabled &&
      this._heat.status === 'pursuit' &&
      this._heat.level >= 1 &&
      anyLOS
    ) {
      const cfg = this._heat.getLevelConfig(this._heat.level);
      let activePursuers = 0;
      for (let i = 0; i < this.police.length; i++) {
        if (!this.police[i].disabled && this.police[i].pursuing) activePursuers++;
      }
      if (activePursuers < cfg.maxUnits) {
        this._reinforceTimer += dt;
        if (this._reinforceTimer >= cfg.reinforceDelay) {
          this._reinforceTimer = 0;
          const unitType = this._heat.pickUnitType(
            this._heat.level,
            activePursuers + this._heat.unitsDisabled
          );
          const spec = UNIT_TYPE_SPECS[unitType] || UNIT_TYPE_SPECS.police;
          const maxSpeed = cfg.minSpeed + (cfg.maxSpeed - cfg.minSpeed) * 0.5 + spec.speedOffset;
          this._spawnPoliceUnit({
            unitType,
            pursuing: true,
            playerState,
            maxSpeed,
            behindOnly: true,
            sirenOffset: this.police.length * 0.9,
          });
        }
      } else {
        this._reinforceTimer = 0;
      }
    }

    // Advance HeatSystem lifecycle (cooldown / evaded / bust / caught)
    if (playerState) {
      const lifecycle = this._heat.updatePursuitLifecycle(dt, {
        anyLOS,
        closeBustCount,
        playerSpeedKmh: pSpeedKmh,
        nearestCopDist,
        playerState,
      });

      if (lifecycle.evaded) {
        this._onPursuitEvaded(playerState);
      }
    }
  }

  _setCopGraphWaypoint(cop, goalNodeIdx, fallbackX, fallbackZ) {
    const copNodeIdx = this._roadGraph.findNearestNodeIndex(cop.x, cop.z);
    if (copNodeIdx >= 0 && goalNodeIdx >= 0 && copNodeIdx !== goalNodeIdx) {
      const copNode = this._roadGraph.getNode(copNodeIdx);
      const distToCopNode = Math.hypot(copNode.x - cop.x, copNode.z - cop.z);
      // If not yet at copNode and line of sight to copNode is clear, head into intersection first
      // to avoid cutting across a block corner toward the next node!
      if (distToCopNode > 11 && hasLineOfSight(cop.x, cop.z, copNode.x, copNode.z, this.city)) {
        cop.waypointX = copNode.x;
        cop.waypointZ = copNode.z;
        return;
      }
      const nextIdx = this._roadGraph.findNextNodeIndex(copNodeIdx, goalNodeIdx);
      const nextNode = this._roadGraph.getNode(nextIdx);
      if (nextNode) {
        if (hasLineOfSight(cop.x, cop.z, nextNode.x, nextNode.z, this.city)) {
          cop.waypointX = nextNode.x;
          cop.waypointZ = nextNode.z;
          return;
        }
        cop.waypointX = copNode.x;
        cop.waypointZ = copNode.z;
        return;
      }
    }

    if (hasLineOfSight(cop.x, cop.z, fallbackX, fallbackZ, this.city)) {
      cop.waypointX = fallbackX;
      cop.waypointZ = fallbackZ;
    } else {
      const nearPt = this.city?.getNearestRoadPoint?.(cop.x, cop.z);
      if (nearPt) {
        cop.waypointX = nearPt.x;
        cop.waypointZ = nearPt.z;
      } else {
        cop.waypointX = fallbackX;
        cop.waypointZ = fallbackZ;
      }
    }
  }

  _onPursuitEvaded(playerState) {
    this.pursuitActive = false;
    this._roadblocks.clear();
    this._reinforceTimer = 0;

    // Keep up to `patrolCount` cops calmly patrolling (respawn far if needed), remove extras
    let keptPatrols = 0;
    for (let i = this.police.length - 1; i >= 0; i--) {
      const cop = this.police[i];
      if (cop.disabled) continue;
      if (
        this._heat.freeRoamEnabled &&
        keptPatrols < this.patrolCount &&
        cop.unitType === 'police'
      ) {
        cop.pursuing = false;
        cop.hasLOS = false;
        cop.maxSpeed = 16;
        cop.cruiseSpeed = 15;
        cop.health = cop.maxHealth;
        dimCopSiren(cop);
        if (!this._isOutOfPlayerViewOrFar(cop.x, cop.z, playerState, 65)) {
          this._respawnPoliceBehindPlayer(cop, playerState);
        } else {
          this._reanchorCar(cop);
        }
        keptPatrols++;
      } else {
        this._removePoliceAt(i);
      }
    }

    if (this._heat.freeRoamEnabled) {
      this._ensurePatrolUnits(this.patrolCount, playerState);
    }
  }

  _isOutOfPlayerViewOrFar(x, z, playerState, minDist = 70) {
    if (!playerState) return true;
    const dx = x - playerState.x;
    const dz = z - playerState.z;
    const dist = Math.hypot(dx, dz);
    if (dist > minDist) return true;
    if (dist > 28 && !hasLineOfSight(playerState.x, playerState.z, x, z, this.city)) {
      return true;
    }
    if (dist < 30) return false;
    const pfx = playerState.forward?.x ?? 0;
    const pfz = playerState.forward?.z ?? -1;
    const dot = (dx * pfx + dz * pfz) / dist;
    return dot < 0.25;
  }

  // -------------------------------------------------------------------------
  // City Bounds & Vehicle-Vehicle Collisions
  // -------------------------------------------------------------------------

  _resolveCityBoundsForAI(car, dt = 0.016) {
    let maxImpact = 0;
    if (this.city && typeof this.city.getCollision === 'function') {
      const drag = Math.exp(-2.4 * dt);
      for (let iter = 0; iter < 3; iter++) {
        const col = this.city.getCollision(car.x, car.z, car.radius);
        if (!col || !col.hit) break;
        car.x += col.pushX;
        car.z += col.pushZ;

        const vn = car.vx * col.normalX + car.vz * col.normalZ;
        if (vn < 0) {
          if (-vn > maxImpact) maxImpact = -vn;
          car.vx -= 1.18 * vn * col.normalX;
          car.vz -= 1.18 * vn * col.normalZ;
          car.vx *= drag;
          car.vz *= drag;

          // Update scalar speed from tangential projection (frame-rate independent, no 0.72^n stall)
          if (car.stunTimer > 0) {
            car.speed = Math.hypot(car.vx, car.vz);
          } else {
            const fx = -Math.sin(car.heading);
            const fz = -Math.cos(car.heading);
            car.speed = Math.max(0, car.vx * fx + car.vz * fz);

            // Gently slide heading along wall tangent so car doesn't nose-grind into block corners
            const fDotN = fx * col.normalX + fz * col.normalZ;
            if (fDotN < -0.15) {
              const tx1 = -col.normalZ;
              const tz1 = col.normalX;
              const sign = fx * tx1 + fz * tz1 >= 0 ? 1 : -1;
              const tangentHeading = headingFromDir(tx1 * sign, tz1 * sign);
              const diff = normalizeAngle(tangentHeading - car.heading);
              car.heading = normalizeAngle(car.heading + clamp(diff, -4.5 * dt, 4.5 * dt));
            }
          }
        }
      }
    }

    const bound = (this.city?.mapBounds?.halfSize ?? CITY_CONFIG.WORLD_HALF_SIZE) - car.radius;
    car.x = clamp(car.x, -bound, bound);
    car.z = clamp(car.z, -bound, bound);
    return maxImpact;
  }

  _resolveVehicleCollisions(playerState, playerVehicle) {
    const civCount = this.civilians.length;
    const polCount = this.police.length;
    const total = civCount + polCount;

    // 1. Player vs AI collisions first (so AI pushed by player gets separated from other AI cleanly)
    if (playerState) {
      const playerRadius = 1.7;
      const pvx = playerState.vx || 0;
      const pvz = playerState.vz || 0;
      const pfx = playerState.forward?.x ?? 0;
      const pfz = playerState.forward?.z ?? -1;
      const prx = -pfz;
      const prz = pfx;

      for (let i = 0; i < total; i++) {
        const ai = i < civCount ? this.civilians[i] : this.police[i - civCount];
        const dx = ai.x - playerState.x;
        const dz = ai.z - playerState.z;
        const distSq = dx * dx + dz * dz;
        const minDist = playerRadius + ai.radius;
        if (distSq >= minDist * minDist) continue;

        const dist = Math.sqrt(distSq);
        const nx = dist > 0.001 ? dx / dist : 1;
        const nz = dist > 0.001 ? dz / dist : 0;
        const overlap = minDist - dist;

        // Push AI out immediately
        ai.x += nx * (overlap + 0.15);
        ai.z += nz * (overlap + 0.15);

        const relVx = pvx - ai.vx;
        const relVz = pvz - ai.vz;
        const impactSpeed = Math.max(4, relVx * nx + relVz * nz);
        const massFactor = ai.type === 'police' ? 1 / (ai.mass || 1) : 1.0;

        // Knock AI back
        const knock = Math.min(20, impactSpeed * 0.85 * massFactor);
        ai.vx += nx * knock;
        ai.vz += nz * knock;
        if (!ai.disabled) {
          ai.stunTimer = ai.type === 'police' ? 0.32 : 0.72;
        }

        this._resolveCityBoundsForAI(ai, 0.016);
        if (ai.rig?.root) {
          ai.rig.root.position.set(ai.x, 0, ai.z);
        }

        // Counter-impulse & PIT lateral spin on player
        const ramMult =
          ai.type === 'police' && ai.pursuing && !ai.disabled ? ai.ramDamageMult || 1.0 : 1.0;
        let impX = -nx * Math.min(15, impactSpeed * 0.45 * (ai.mass || 1));
        let impZ = -nz * Math.min(15, impactSpeed * 0.45 * (ai.mass || 1));
        const dmg = impactSpeed > 12 ? (impactSpeed - 12) * 0.45 * ramMult : 0;

        // PIT maneuver: pursuing cop striking player's rear quarter panel kicks tail laterally
        if (ai.type === 'police' && ai.pursuing && !ai.disabled && impactSpeed > 7) {
          const fwdDot = dx * pfx + dz * pfz;
          const latVal = dx * prx + dz * prz;
          if (fwdDot < -0.3 && Math.abs(latVal) > 0.65) {
            const pushSide = latVal > 0 ? -1 : 1;
            const pitKick = Math.min(7.5, impactSpeed * 0.32) * ramMult;
            impX += prx * pushSide * pitKick;
            impZ += prz * pushSide * pitKick;
          }
        }

        if (playerVehicle && typeof playerVehicle.applyImpulse === 'function') {
          playerVehicle.applyImpulse(impX, impZ, dmg);
        } else if (typeof playerState.applyImpulse === 'function') {
          playerState.applyImpulse(impX, impZ, dmg);
        } else if (this._bumpCooldown <= 0 && this.eventBus) {
          this._bumpCooldown = 0.2;
          this.eventBus.emit('player:collision', {
            intensity: clamp(impactSpeed / 26, 0.15, 1),
            x: playerState.x,
            z: playerState.z,
            type: ai.type,
          });
        }

        // Cop damage & disabling + free-roam infraction triggers
        if (ai.type === 'police' && !ai.disabled) {
          if (impactSpeed > 10.5) {
            ai.health -= (impactSpeed - 9.5) * 2.55;
            ai.lastHitByPlayerTimer = 1.6;
            if (ai.health <= 0) {
              this._disableCop(ai);
            }
          }
          if (ai.hitCooldown <= 0) {
            ai.hitCooldown = 1.2;
            this.reportInfraction('police_hit', {
              x: playerState.x,
              z: playerState.z,
              playerState,
            });
          }
        } else if (ai.type === 'civilian' && ai.hitCooldown <= 0 && impactSpeed > 6.0) {
          ai.hitCooldown = 1.2;
          this.reportInfraction('civilian_hit', {
            x: playerState.x,
            z: playerState.z,
            playerState,
          });
        }
      }
    }

    // 2. Pairwise AI-AI soft separation (3 passes keep car-wall-car sandwiches resolved cleanly)
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < total; i++) {
        const a = i < civCount ? this.civilians[i] : this.police[i - civCount];
        for (let j = i + 1; j < total; j++) {
          const b = j < civCount ? this.civilians[j] : this.police[j - civCount];

          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const minDist = a.radius + b.radius;
          const d2 = dx * dx + dz * dz;
          if (d2 >= minDist * minDist) continue;

          const dist = Math.sqrt(d2);
          const nx = dist > 0.001 ? dx / dist : 1;
          const nz = dist > 0.001 ? dz / dist : 0;
          const overlap = minDist - dist;

          let weightA = 0.5;
          let weightB = 0.5;
          if (a.type === 'police' && b.type === 'civilian') {
            weightA = a.disabled ? 0.15 : 0.25;
            weightB = 1 - weightA;
          } else if (b.type === 'police' && a.type === 'civilian') {
            weightB = b.disabled ? 0.15 : 0.25;
            weightA = 1 - weightB;
          } else if (a.disabled && !b.disabled) {
            weightA = 0.15;
            weightB = 0.85;
          } else if (b.disabled && !a.disabled) {
            weightB = 0.15;
            weightA = 0.85;
          }

          a.x -= nx * (overlap * weightA + 0.02);
          a.z -= nz * (overlap * weightA + 0.02);
          b.x += nx * (overlap * weightB + 0.02);
          b.z += nz * (overlap * weightB + 0.02);

          if (pass === 0) {
            const relVn = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
            if (relVn > 0) {
              const impulse = relVn * 0.65;
              if (!a.disabled) {
                a.vx -= nx * impulse * weightA;
                a.vz -= nz * impulse * weightA;
                a.speed = Math.max(0, a.speed - impulse * weightA * 0.6);
              }
              if (!b.disabled) {
                b.vx += nx * impulse * weightB;
                b.vz += nz * impulse * weightB;
                b.speed = Math.max(0, b.speed - impulse * weightB * 0.6);
              }
              if (relVn > 11) {
                if (a.type === 'civilian' && b.type === 'police' && !b.disabled) {
                  a.stunTimer = Math.max(a.stunTimer, 0.35);
                } else if (b.type === 'civilian' && a.type === 'police' && !a.disabled) {
                  b.stunTimer = Math.max(b.stunTimer, 0.35);
                }
              }
            }
          }

          this._resolveCityBoundsForAI(a, 0.016);
          this._resolveCityBoundsForAI(b, 0.016);
          if (a.rig?.root) a.rig.root.position.set(a.x, 0, a.z);
          if (b.rig?.root) b.rig.root.position.set(b.x, 0, b.z);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Night Factor, Audio Intensity, Minimap & Cleanup
  // -------------------------------------------------------------------------

  setNightFactor(nightFactor) {
    const nf = clamp(Number(nightFactor) || 0, 0, 1);
    if (Math.abs(nf - this._nightFactor) < 0.002) return;
    this._nightFactor = nf;

    for (let i = 0; i < this.civilians.length; i++) {
      const rig = this.civilians[i].rig;
      if (rig && typeof rig.setNightFactor === 'function') {
        rig.setNightFactor(nf);
      }
    }
    for (let i = 0; i < this.police.length; i++) {
      const rig = this.police[i].rig;
      if (rig && typeof rig.setNightFactor === 'function') {
        rig.setNightFactor(nf);
      }
    }
    this._roadblocks.setNightFactor(nf);
  }

  getNearestPoliceDistance(x, z) {
    if (!this.pursuitActive || this.police.length === 0) return Infinity;
    let best = Infinity;
    for (let i = 0; i < this.police.length; i++) {
      const p = this.police[i];
      if (p.disabled || !p.pursuing) continue;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < best) best = d;
    }
    return best;
  }

  getPoliceIntensity(x, z) {
    const dist = this.getNearestPoliceDistance(x, z);
    if (!Number.isFinite(dist)) return 0;
    return clamp(1 - (dist - 15) / 95, 0, 1);
  }

  getVehiclesForMinimap() {
    const out = this._minimapVehiclesScratch;
    const pool = this._minimapVehiclesPool;
    let count = 0;

    for (let i = 0; i < this.civilians.length; i++) {
      const c = this.civilians[i];
      let entry = pool[count];
      if (!entry) {
        entry = {
          x: 0,
          z: 0,
          vx: 0,
          vz: 0,
          heading: 0,
          radius: 1.65,
          type: 'civilian',
          pursuing: false,
          disabled: false,
        };
        pool[count] = entry;
      }
      entry.x = c.x;
      entry.z = c.z;
      entry.vx = c.vx || 0;
      entry.vz = c.vz || 0;
      entry.heading = c.heading;
      entry.radius = c.radius || 1.65;
      entry.type = 'civilian';
      entry.pursuing = false;
      entry.disabled = false;
      out[count++] = entry;
    }
    for (let i = 0; i < this.police.length; i++) {
      const p = this.police[i];
      let entry = pool[count];
      if (!entry) {
        entry = {
          x: 0,
          z: 0,
          vx: 0,
          vz: 0,
          heading: 0,
          radius: 1.7,
          type: 'police',
          pursuing: false,
          disabled: false,
        };
        pool[count] = entry;
      }
      entry.x = p.x;
      entry.z = p.z;
      entry.vx = p.vx || 0;
      entry.vz = p.vz || 0;
      entry.heading = p.heading;
      entry.radius = p.radius || 1.7;
      entry.type = 'police';
      entry.pursuing = Boolean(p.pursuing && !p.disabled);
      entry.disabled = Boolean(p.disabled);
      out[count++] = entry;
    }
    out.length = count;
    return out;
  }

  reset() {
    this._roadblocks.clear();
    this._clearList(this.police);
    this.pursuitActive = false;
    this._heat.setMissionPursuit(false);
    this._heat.resetHeat();
    this._spawnCivilians();
    if (this._heat.freeRoamEnabled) {
      this._ensurePatrolUnits(this.patrolCount, null);
    }
  }

  _removePoliceAt(idx) {
    const cop = this.police[idx];
    if (!cop) return;
    if (cop.rig?.root && this.scene) {
      this.scene.remove(cop.rig.root);
    }
    cop.rig?.dispose?.();
    this.police.splice(idx, 1);
  }

  _clearList(list) {
    for (let i = 0; i < list.length; i++) {
      const rig = list[i].rig;
      if (rig?.root && this.scene) {
        this.scene.remove(rig.root);
      }
      rig?.dispose?.();
    }
    list.length = 0;
  }

  dispose() {
    this._clearList(this.civilians);
    this._clearList(this.police);
    this._roadblocks.dispose();
  }
}
