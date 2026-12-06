import * as THREE from 'three';
import { CITY_CONFIG } from '../engine/state.js';
import * as CarModels from './carModels.js';
import { clamp, headingFromDir, hasLineOfSight } from './ai/roadGraph.js';

const ROAD_HALF_WIDTH = (CITY_CONFIG.ROAD_WIDTH || 16) * 0.5; // 8m

/**
 * Manages Most-Wanted roadblocks (parked police SUVs/cruisers, neon jersey barriers,
 * traffic cones, and heat 3+ spike strips) ahead of the player on predicted routes.
 */
export class RoadblockManager {
  constructor(scene, city, eventBus, options = {}) {
    this.scene = scene;
    this.city = city;
    this.eventBus = eventBus;
    this._carMeshFactory = options.carMeshFactory || CarModels.createCarMesh;

    this.roadblocks = [];
    this._spawnCooldown = 4.0;
    this._elapsed = 0;
    this._nightFactor = 1.0;
    this._spikeDragTimer = 0;
    this._hitCooldown = 0;
    this._sharedAssets = null;
  }

  _ensureSharedAssets() {
    if (this._sharedAssets) return this._sharedAssets;

    const barrierBodyGeo = new THREE.BoxGeometry(2.3, 0.78, 0.72);
    const barrierStripeGeo = new THREE.BoxGeometry(2.34, 0.16, 0.76);
    const coneGeo = new THREE.ConeGeometry(0.22, 0.62, 6);
    const coneBandGeo = new THREE.CylinderGeometry(0.14, 0.18, 0.14, 6);
    const spikeBaseGeo = new THREE.BoxGeometry(3.2, 0.08, 0.64);
    const spikeToothGeo = new THREE.ConeGeometry(0.07, 0.22, 4);
    const spikeCapGeo = new THREE.BoxGeometry(0.22, 0.18, 0.74);

    const barrierBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1a2234,
      roughness: 0.6,
      metalness: 0.35,
    });
    barrierBodyMat.userData.shared = true;

    const barrierStripeMat = new THREE.MeshStandardMaterial({
      color: 0xff2a85,
      emissive: 0xff2a85,
      emissiveIntensity: 2.2,
      roughness: 0.3,
    });
    barrierStripeMat.userData.shared = true;

    const coneBodyMat = new THREE.MeshStandardMaterial({
      color: 0xff5a00,
      roughness: 0.45,
      metalness: 0.1,
    });
    coneBodyMat.userData.shared = true;

    const coneBandMat = new THREE.MeshStandardMaterial({
      color: 0xffd066,
      emissive: 0xffb800,
      emissiveIntensity: 2.0,
      roughness: 0.25,
    });
    coneBandMat.userData.shared = true;

    const spikeBaseMat = new THREE.MeshStandardMaterial({
      color: 0x141821,
      roughness: 0.45,
      metalness: 0.7,
    });
    spikeBaseMat.userData.shared = true;

    const spikeToothMat = new THREE.MeshStandardMaterial({
      color: 0xd9e4f5,
      roughness: 0.2,
      metalness: 0.9,
    });
    spikeToothMat.userData.shared = true;

    const spikeCapMat = new THREE.MeshStandardMaterial({
      color: 0xff1e42,
      emissive: 0xff1e42,
      emissiveIntensity: 3.2,
      roughness: 0.2,
    });
    spikeCapMat.userData.shared = true;

    this._sharedAssets = {
      geos: [
        barrierBodyGeo,
        barrierStripeGeo,
        coneGeo,
        coneBandGeo,
        spikeBaseGeo,
        spikeToothGeo,
        spikeCapGeo,
      ],
      mats: [
        barrierBodyMat,
        barrierStripeMat,
        coneBodyMat,
        coneBandMat,
        spikeBaseMat,
        spikeToothMat,
        spikeCapMat,
      ],
      barrierBodyGeo,
      barrierStripeGeo,
      coneGeo,
      coneBandGeo,
      spikeBaseGeo,
      spikeToothGeo,
      spikeCapGeo,
      barrierBodyMat,
      barrierStripeMat,
      coneBodyMat,
      coneBandMat,
      spikeBaseMat,
      spikeToothMat,
      spikeCapMat,
    };
    return this._sharedAssets;
  }

  setNightFactor(nf) {
    this._nightFactor = clamp(Number(nf) || 0, 0, 1);
    for (let i = 0; i < this.roadblocks.length; i++) {
      const cars = this.roadblocks[i].cars;
      for (let j = 0; j < cars.length; j++) {
        const rig = cars[j].rig;
        if (rig && typeof rig.setNightFactor === 'function') {
          rig.setNightFactor(this._nightFactor);
        }
      }
    }
  }

  resetSpawnTimer(delay = 3.5) {
    this._spawnCooldown = delay;
  }

  update(dt, playerState, playerVehicle, pursuitActive, heatLevel, roadGraph, heatCfg) {
    this._elapsed += dt;
    if (this._hitCooldown > 0) {
      this._hitCooldown = Math.max(0, this._hitCooldown - dt);
    }

    // Ongoing punctured-tire subtle drag after hitting a spike strip
    if (
      this._spikeDragTimer > 0 &&
      playerState &&
      playerVehicle &&
      typeof playerVehicle.applyImpulse === 'function'
    ) {
      this._spikeDragTimer = Math.max(0, this._spikeDragTimer - dt);
      const spd = Math.hypot(playerState.vx || 0, playerState.vz || 0);
      if (spd > 6) {
        // Gentle sub-2.5 impulse magnitude so it slows car without re-triggering collision SFX
        const drag = Math.min(2.1, spd * 1.15 * dt);
        playerVehicle.applyImpulse(
          (-playerState.vx / spd) * drag,
          (-playerState.vz / spd) * drag,
          0
        );
      }
    }

    if (!pursuitActive || heatLevel < 2) {
      return;
    }

    // Animate sirens on parked roadblock cruisers + check spike strips & despawn
    const px = playerState?.x ?? 0;
    const pz = playerState?.z ?? 0;
    const pfx = playerState?.forward?.x ?? 0;
    const pfz = playerState?.forward?.z ?? -1;

    for (let i = this.roadblocks.length - 1; i >= 0; i--) {
      const rb = this.roadblocks[i];
      for (let c = 0; c < rb.cars.length; c++) {
        const rig = rb.cars[c].rig;
        if (rig && typeof rig.setSirenPhase === 'function') {
          rig.setSirenPhase(this._elapsed + rb.cars[c].sirenOffset);
        }
      }

      if (playerState) {
        // Spike strip detection
        if (rb.spike && !rb.spike.triggered) {
          const dx = px - rb.spike.x;
          const dz = pz - rb.spike.z;
          const along = dx * rb.ux + dz * rb.uz;
          const across = dx * rb.rx + dz * rb.rz;
          if (Math.abs(along) < 1.35 && Math.abs(across) < rb.spike.halfWidth + 0.9) {
            rb.spike.triggered = true;
            this._triggerSpikeHit(playerState, playerVehicle);
            if (rb.spike.mesh) {
              rb.spike.mesh.visible = false;
            }
          }
        }

        // Despawn if far away or passed well behind the player
        const toRbX = rb.x - px;
        const toRbZ = rb.z - pz;
        const dist = Math.hypot(toRbX, toRbZ);
        const fwdProj = toRbX * pfx + toRbZ * pfz;
        if (dist > 180 || (dist > 68 && fwdProj < -58)) {
          this._removeRoadblockAt(i);
          continue;
        }
      }
    }

    // Attempt spawning a new roadblock ahead on predicted route
    if (playerState && roadGraph && heatCfg && heatCfg.roadblocks) {
      const maxRb = heatLevel >= 4 ? 2 : 1;
      this._spawnCooldown -= dt;
      if (this._spawnCooldown <= 0 && this.roadblocks.length < maxRb) {
        const spawned = this._trySpawnAhead(playerState, heatLevel, heatCfg, roadGraph);
        this._spawnCooldown = spawned ? heatCfg.roadblockCooldown || 15 : 2.5;
      }
    }
  }

  _triggerSpikeHit(playerState, playerVehicle) {
    const vx = playerState.vx || 0;
    const vz = playerState.vz || 0;
    const spd = Math.hypot(vx, vz);
    const rx = -(playerState.forward?.z ?? -1);
    const rz = playerState.forward?.x ?? 0;
    const kickSide = Math.random() < 0.5 ? 1 : -1;

    const impX = -vx * 0.5 + rx * kickSide * Math.min(8, spd * 0.25 + 2.5);
    const impZ = -vz * 0.5 + rz * kickSide * Math.min(8, spd * 0.25 + 2.5);
    const dmg = 18;

    this._spikeDragTimer = 2.2;

    if (playerVehicle && typeof playerVehicle.applyImpulse === 'function') {
      playerVehicle.applyImpulse(impX, impZ, dmg);
    } else if (typeof playerState.applyImpulse === 'function') {
      playerState.applyImpulse(impX, impZ, dmg);
    }

    if (this.eventBus) {
      this.eventBus.emit('police:spikeHit', {});
    }
  }

  _trySpawnAhead(playerState, heatLevel, heatCfg, roadGraph) {
    const px = playerState.x;
    const pz = playerState.z;
    const pvx = playerState.vx || 0;
    const pvz = playerState.vz || 0;
    const speed = Math.hypot(pvx, pvz);

    let dirX = playerState.forward?.x ?? 0;
    let dirZ = playerState.forward?.z ?? -1;
    if (speed > 4.5) {
      dirX = pvx / speed;
      dirZ = pvz / speed;
    }

    let bestEdge = null;
    let bestScore = -Infinity;

    const edges = roadGraph.edges;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (e.fromIdx > e.toIdx) continue; // Check each undirected road segment once
      if (e.len < 30) continue; // Skip short roundabout/connector segments
      if ((e.width || CITY_CONFIG.ROAD_WIDTH) < 8.5) continue; // Skip narrow village streets

      const mx = e.midX;
      const mz = e.midZ;
      const dx = mx - px;
      const dz = mz - pz;
      const dist = Math.hypot(dx, dz);

      if (dist < 90 || dist > 160) continue;

      const align = (dx * dirX + dz * dirZ) / dist;
      if (align < 0.45) continue;

      // Keep minimum spacing from any existing roadblock
      let tooClose = false;
      for (let r = 0; r < this.roadblocks.length; r++) {
        const rb = this.roadblocks[r];
        if (Math.hypot(rb.x - mx, rb.z - mz) < 95) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      // Prefer segments strongly ahead along route, far enough into fog or occluded by a block
      const occluded = !hasLineOfSight(px, pz, mx, mz, this.city);
      const distPref = 1 - Math.abs(dist - 128) / 45;
      const score = align * 2.2 + distPref * 0.7 + (occluded ? 0.4 : 0);

      if (score > bestScore) {
        bestScore = score;
        bestEdge = e;
      }
    }

    if (!bestEdge) return false;

    this._createRoadblockAtSegment(bestEdge, px, pz, heatLevel, heatCfg);
    return true;
  }

  _createRoadblockAtSegment(edge, px, pz, heatLevel, heatCfg) {
    // Orient roadblock facing toward player approach direction along the road segment
    const toPlayerDot = (px - edge.midX) * edge.ux + (pz - edge.midZ) * edge.uz;
    const ux = toPlayerDot >= 0 ? -edge.ux : edge.ux;
    const uz = toPlayerDot >= 0 ? -edge.uz : edge.uz;
    const rx = -uz;
    const rz = ux;

    const cx = edge.midX;
    const cz = edge.midZ;
    const roadHeading = headingFromDir(ux, uz);

    const roadWidth = edge.width || CITY_CONFIG.ROAD_WIDTH;
    const halfW = roadWidth * 0.5;
    const widthScale = Math.min(1, halfW / ROAD_HALF_WIDTH);

    // Choose escape gap on left or right side of the road (scaled to real road width)
    const gapSide = Math.random() < 0.5 ? -1 : 1;
    const gapCenter = gapSide * 4.8 * widthScale;

    const group = this.scene ? new THREE.Group() : null;
    if (group) {
      group.name = 'Roadblock';
      group.position.set(cx, 0, cz);
      this.scene.add(group);
    }

    const assets = this.scene ? this._ensureSharedAssets() : null;

    const cars = [];
    const obstacles = []; // Solid collision circles/OBBs in world space: { x, z, radius, isBarrier }

    const maxCarsForWidth = halfW < 5.8 ? 2 : 4;
    const carCount = clamp(heatCfg.roadblockCars || 2, 2, maxCarsForWidth);
    const carModelId = heatLevel >= 3 ? 'police_suv' : 'police';

    // Car placement across the blocked side, clamped safely inside [-halfW + 1.4, +halfW - 1.4]
    const frontLatSlots = [
      -gapSide * Math.min(halfW - 1.5, 4.9 * widthScale),
      -gapSide * 0.3 * widthScale,
    ];
    const backLatSlots = [
      -gapSide * Math.min(halfW - 1.5, 3.4 * widthScale),
      -gapSide * Math.min(halfW - 1.5, 6.0 * widthScale),
    ];

    for (let i = 0; i < carCount; i++) {
      const isBackRow = i >= 2;
      const lat = isBackRow ? backLatSlots[i - 2] : frontLatSlots[i];
      const along = isBackRow ? 3.8 : i % 2 === 0 ? 0.35 : -0.35;

      const wx = cx + ux * along + rx * lat;
      const wz = cz + uz * along + rz * lat;
      // Angle parked cars across the road (~70 deg to road tangent)
      const angleOffset = (i % 2 === 0 ? 1.18 : -1.18) * gapSide;
      const carHeading = roadHeading + angleOffset;

      const rig = this._carMeshFactory(carModelId);
      rig?.setNightFactor?.(this._nightFactor);
      const carRadius = rig?.dimensions?.radius || 1.72;

      if (group && rig?.root) {
        rig.root.position.set(wx - cx, 0, wz - cz);
        rig.root.rotation.y = carHeading;
        group.add(rig.root);
      }

      cars.push({
        rig,
        x: wx,
        z: wz,
        radius: carRadius,
        sirenOffset: i * 0.95,
      });

      // Multi-circle representation along car's local forward axis for solid rectangular hull
      const cfx = -Math.sin(carHeading);
      const cfz = -Math.cos(carHeading);
      obstacles.push(
        { x: wx + cfx * 1.15, z: wz + cfz * 1.15, radius: 1.18, isBarrier: false },
        { x: wx - cfx * 1.15, z: wz - cfz * 1.15, radius: 1.18, isBarrier: false }
      );
    }

    // Place 2 glowing cyber barriers on the blocked flank (clamped inside carriageway)
    const barrierSlots = [
      { lat: -gapSide * Math.min(halfW - 1.4, 2.4 * widthScale), along: -2.0 },
      { lat: -gapSide * Math.min(halfW - 1.4, 5.6 * widthScale), along: -2.0 },
    ];

    for (let b = 0; b < barrierSlots.length; b++) {
      const slot = barrierSlots[b];
      const bx = cx + ux * slot.along + rx * slot.lat;
      const bz = cz + uz * slot.along + rz * slot.lat;

      if (group && assets) {
        const bGroup = new THREE.Group();
        const body = new THREE.Mesh(assets.barrierBodyGeo, assets.barrierBodyMat);
        body.position.y = 0.39;
        const stripe = new THREE.Mesh(assets.barrierStripeGeo, assets.barrierStripeMat);
        stripe.position.y = 0.64;
        bGroup.add(body, stripe);
        bGroup.position.set(bx - cx, 0, bz - cz);
        bGroup.rotation.y = roadHeading;
        group.add(bGroup);
      }

      obstacles.push({ x: bx, z: bz, radius: 1.25, isBarrier: true });
    }

    // Place decorative warning cones around the gap edge (no collision penalty for cones)
    if (group && assets) {
      const coneOffsets = [
        { lat: gapSide * 1.8, along: -2.4 },
        { lat: gapSide * 2.2, along: -0.6 },
        { lat: -gapSide * 6.8, along: -2.5 },
      ];
      for (let k = 0; k < coneOffsets.length; k++) {
        const co = coneOffsets[k];
        const cone = new THREE.Mesh(assets.coneGeo, assets.coneBodyMat);
        cone.position.set(ux * co.along + rx * co.lat, 0.31, uz * co.along + rz * co.lat);
        const band = new THREE.Mesh(assets.coneBandGeo, assets.coneBandMat);
        band.position.y = 0.08;
        cone.add(band);
        group.add(cone);
      }
    }

    // Heat 3+: place a spike strip only when road is wide enough to preserve a >=3.2m escape pass
    let spike = null;
    if (heatCfg.spikes && halfW >= 6.4) {
      const spikeLat = gapSide * 2.85 * widthScale;
      const spikeAlong = -0.8;
      const sx = cx + ux * spikeAlong + rx * spikeLat;
      const sz = cz + uz * spikeAlong + rz * spikeLat;

      let spikeMesh = null;
      if (group && assets) {
        spikeMesh = new THREE.Group();
        const base = new THREE.Mesh(assets.spikeBaseGeo, assets.spikeBaseMat);
        base.position.y = 0.04;
        spikeMesh.add(base);

        // 8 sharp teeth across the 3.2m strip
        for (let t = -3.5; t <= 3.5; t += 1.0) {
          const tooth = new THREE.Mesh(assets.spikeToothGeo, assets.spikeToothMat);
          tooth.position.set(t * 0.4, 0.17, 0);
          spikeMesh.add(tooth);
        }

        for (const endSign of [-1, 1]) {
          const cap = new THREE.Mesh(assets.spikeCapGeo, assets.spikeCapMat);
          cap.position.set(endSign * 1.62, 0.09, 0);
          spikeMesh.add(cap);
        }

        spikeMesh.position.set(sx - cx, 0, sz - cz);
        spikeMesh.rotation.y = roadHeading;
        group.add(spikeMesh);
      }

      spike = {
        x: sx,
        z: sz,
        halfWidth: 1.6,
        triggered: false,
        mesh: spikeMesh,
      };
    }

    const rb = {
      x: cx,
      z: cz,
      ux,
      uz,
      rx,
      rz,
      heading: roadHeading,
      width: ROAD_HALF_WIDTH * 2,
      gapSide,
      gapCenter,
      group,
      cars,
      obstacles,
      spike,
    };

    this.roadblocks.push(rb);

    if (this.eventBus) {
      this.eventBus.emit('police:roadblock', { x: cx, z: cz });
    }
  }

  /**
   * Resolves solid collisions between an entity (player or AI car) and active roadblocks.
   */
  resolveCollisions(entity, entityRadius, isPlayer, playerVehicle = null) {
    if (this.roadblocks.length === 0 || !entity) return false;
    let anyHit = false;
    let totalPushX = 0;
    let totalPushZ = 0;
    let maxImpact = 0;
    let bestImpX = 0;
    let bestImpZ = 0;

    let ex = entity.x;
    let ez = entity.z;
    const vx = entity.vx || 0;
    const vz = entity.vz || 0;

    for (let i = 0; i < this.roadblocks.length; i++) {
      const rb = this.roadblocks[i];
      // Fast coarse distance reject
      const cdx = ex - rb.x;
      const cdz = ez - rb.z;
      if (cdx * cdx + cdz * cdz > 25 * 25) continue;

      const obs = rb.obstacles;
      for (let j = 0; j < obs.length; j++) {
        const o = obs[j];
        const dx = ex - o.x;
        const dz = ez - o.z;
        const minDist = entityRadius + o.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= minDist * minDist) continue;

        const dist = Math.sqrt(d2);
        const nx = dist > 0.001 ? dx / dist : rb.ux;
        const nz = dist > 0.001 ? dz / dist : rb.uz;
        const overlap = minDist - dist;
        const pushX = nx * (overlap + 0.04);
        const pushZ = nz * (overlap + 0.04);

        ex += pushX;
        ez += pushZ;
        totalPushX += pushX;
        totalPushZ += pushZ;
        anyHit = true;

        const vn = vx * nx + vz * nz;
        if (vn < 0) {
          const impactSpeed = -vn;
          if (isPlayer) {
            if (impactSpeed > maxImpact) {
              maxImpact = impactSpeed;
              bestImpX = -1.28 * vn * nx - vx * 0.18;
              bestImpZ = -1.28 * vn * nz - vz * 0.18;
            }
          } else {
            entity.vx = (entity.vx || 0) - 1.15 * vn * nx;
            entity.vz = (entity.vz || 0) - 1.15 * vn * nz;
            if (typeof entity.speed === 'number') {
              entity.speed *= 0.65;
            }
          }
        }
      }
    }

    if (anyHit) {
      entity.x = ex;
      entity.z = ez;

      if (isPlayer) {
        if (playerVehicle && typeof playerVehicle.applyPositionOffset === 'function') {
          playerVehicle.applyPositionOffset(totalPushX, totalPushZ);
        } else if (entity.mesh?.position) {
          entity.mesh.position.x = ex;
          entity.mesh.position.z = ez;
        }

        if (maxImpact > 0.5) {
          const dmg = maxImpact > 10 ? (maxImpact - 10) * 0.75 : 0;
          if (playerVehicle && typeof playerVehicle.applyImpulse === 'function') {
            if (this._hitCooldown <= 0 || maxImpact > 8) {
              playerVehicle.applyImpulse(bestImpX, bestImpZ, dmg);
              this._hitCooldown = 0.14;
            }
          } else if (typeof entity.applyImpulse === 'function') {
            entity.applyImpulse(bestImpX, bestImpZ, dmg);
          }
        }
      }
    }

    return anyHit;
  }

  /**
   * Returns a matching roadblock if (x, z) is approaching one, so civilians can brake/reroute.
   */
  findRoadblockAhead(x, z, fx, fz, maxRange = 26) {
    for (let i = 0; i < this.roadblocks.length; i++) {
      const rb = this.roadblocks[i];
      const dx = rb.x - x;
      const dz = rb.z - z;
      const fwd = dx * fx + dz * fz;
      if (fwd > -2 && fwd < maxRange) {
        const lat = Math.abs(dx * -fz + dz * fx);
        if (lat < 10) return rb;
      }
    }
    return null;
  }

  getForMinimap() {
    const out = [];
    for (let i = 0; i < this.roadblocks.length; i++) {
      const rb = this.roadblocks[i];
      out.push({
        x: rb.x,
        z: rb.z,
        heading: rb.heading,
        width: rb.width,
      });
    }
    return out;
  }

  _removeRoadblockAt(idx) {
    const rb = this.roadblocks[idx];
    if (!rb) return;
    for (let i = 0; i < rb.cars.length; i++) {
      rb.cars[i].rig?.dispose?.();
    }
    if (rb.group && this.scene) {
      this.scene.remove(rb.group);
    }
    this.roadblocks.splice(idx, 1);
  }

  clear() {
    for (let i = this.roadblocks.length - 1; i >= 0; i--) {
      this._removeRoadblockAt(i);
    }
    this._spikeDragTimer = 0;
  }

  dispose() {
    this.clear();
    if (this._sharedAssets) {
      for (const g of this._sharedAssets.geos) g.dispose();
      for (const m of this._sharedAssets.mats) m.dispose();
      this._sharedAssets = null;
    }
  }
}
