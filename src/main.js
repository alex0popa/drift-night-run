/**
 * NEON DRIFT: NIGHT RUN — Main Application Bootstrap & Systems Integration
 * Wires together Engine, 3D World, Vehicle Physics & AI, Missions, Audio, HUD & Menus.
 */

import { eventBus } from './engine/eventBus.js';
import { GameState, UPGRADE_LABELS, isValidCarId } from './engine/state.js';
import { InputManager } from './engine/input.js';
import { AudioManager } from './engine/audio.js';
import { GameLoop } from './engine/gameLoop.js';

import { createSceneContext } from './world/sceneSetup.js';
import { buildCity } from './world/cityBuilder.js';
import { ParticleSystem } from './world/particles.js';
import { SkidMarks } from './world/skidMarks.js';
import { buildTrack } from './world/trackBuilder.js';
import { PedestrianManager } from './world/pedestrians.js';

import { PlayerVehicle } from './vehicles/playerVehicle.js';
import { AITrafficManager } from './vehicles/aiTraffic.js';
import { CameraController } from './vehicles/cameraController.js';

import { MissionManager } from './missions/missionManager.js';
import { HUDManager } from './ui/hud.js';
import { MenuManager } from './ui/menus.js';

// Security (JS-XSS-001): populate error message/details via textContent to prevent DOM XSS.
function showFatalError(message, details = '') {
  const root = document.getElementById('menu-root') || document.body;
  root.innerHTML = `
    <div style="
      position:fixed;inset:0;display:flex;align-items:center;justify-content:center;
      background:rgba(7,11,24,0.95);color:#eaf2ff;padding:24px;pointer-events:auto;z-index:9999;
      font-family:'Space Grotesk',system-ui,sans-serif;
    ">
      <div style="
        max-width:520px;width:100%;padding:28px;border-radius:16px;
        background:rgba(15,22,42,0.92);border:1px solid rgba(255,42,133,0.45);
        box-shadow:0 20px 60px rgba(0,0,0,0.65);
      ">
        <div style="color:#ff2a85;font-size:12px;letter-spacing:0.18em;font-weight:700;margin-bottom:8px">
          SYSTEM INITIALIZATION ERROR
        </div>
        <h2 style="font-size:22px;margin-bottom:10px">NEON DRIFT: NIGHT RUN</h2>
        <p data-fatal-msg style="color:#b8c7e6;line-height:1.5;margin-bottom:14px"></p>
        <pre data-fatal-details style="font-family:'JetBrains Mono',monospace;font-size:12px;color:#ff8fa8;background:rgba(0,0,0,0.35);padding:12px;border-radius:8px;overflow:auto;max-height:160px"></pre>
      </div>
    </div>
  `;
  const msgEl = root.querySelector('[data-fatal-msg]');
  if (msgEl) msgEl.textContent = String(message ?? '');
  const detailsEl = root.querySelector('[data-fatal-details]');
  if (detailsEl) {
    if (details) detailsEl.textContent = String(details);
    else detailsEl.remove();
  }
}

function bootstrap() {
  const canvas = document.getElementById('game-canvas');
  const hudRoot = document.getElementById('hud-root');
  const menuRoot = document.getElementById('menu-root');

  if (!canvas || !hudRoot || !menuRoot) {
    showFatalError('Required DOM containers (#game-canvas, #hud-root, #menu-root) are missing.');
    return;
  }

  // 1. Core Engine Systems
  const gameState = new GameState(eventBus);
  const snap = gameState.getSnapshot();
  const input = new InputManager();
  const audio = new AudioManager(snap.settings.muted, snap.settings.masterVolume);

  // 2. 3D Scene, City & Particles
  const sceneContext = createSceneContext(canvas, {
    quality: snap.settings.quality,
    timeMode: snap.settings.timeMode,
  });
  const city = buildCity(sceneContext.scene);
  const track = buildTrack(sceneContext.scene);
  const particles = new ParticleSystem(sceneContext.scene);
  const skidMarks = new SkidMarks(sceneContext.scene);

  // 3. Player Vehicle, AI Traffic & Camera
  const playerVehicle = new PlayerVehicle(
    sceneContext.scene,
    city,
    particles,
    eventBus,
    snap.selectedCar,
    gameState.getEffectiveCarStats(snap.selectedCar)
  );
  playerVehicle.skidMarks = skidMarks;
  const aiTraffic = new AITrafficManager(sceneContext.scene, city, eventBus, {
    civilianCount: 16,
  });
  const pedestrians = new PedestrianManager(sceneContext.scene, city, eventBus, { count: 120 });
  aiTraffic.setPedestrianProvider(() => pedestrians.getObstacles());
  const cameraController = new CameraController(sceneContext.camera);

  let driveCameraMode = snap.settings.cameraMode || 'chase';
  cameraController.setMode(driveCameraMode);
  cameraController.snapToTarget(playerVehicle.getState());

  // 4. Missions, HUD & Menus
  const missionManager = new MissionManager(
    sceneContext.scene,
    city,
    eventBus,
    gameState,
    particles
  );
  const hudManager = new HUDManager(hudRoot, city, eventBus);
  const menuManager = new MenuManager(menuRoot, eventBus, gameState);

  // 5. High-level Game Mode State Machine
  // Modes: 'title' | 'freeroam' | 'track' | 'mission' | 'missions' | 'garage' | 'paused' | 'result'
  let mode = 'title';
  let returnMode = 'title'; // Where to return when closing 'missions' or 'garage' via Esc
  let lastMissionId = null;
  let previewingCarId = null;
  let driftScoreBuffer = 0;
  let lastMenuTimeKey = '';
  let currentWorld = 'city'; // 'city' | 'track' (drift circuit)

  function syncTimeOfDay(nightFactor, forceMenuSync = false) {
    if (typeof city.setNightFactor === 'function') city.setNightFactor(nightFactor);
    track.setNightFactor(nightFactor);
    if (typeof particles.setNightFactor === 'function') particles.setNightFactor(nightFactor);
    if (typeof playerVehicle.setNightFactor === 'function')
      playerVehicle.setNightFactor(nightFactor);
    if (typeof aiTraffic.setNightFactor === 'function') aiTraffic.setNightFactor(nightFactor);
    pedestrians.setNightFactor(nightFactor);

    const timeInfo = sceneContext.getTimeInfo();
    const key = `${timeInfo.formatted}|${timeInfo.mode}|${timeInfo.phase}`;
    if (forceMenuSync || key !== lastMenuTimeKey) {
      lastMenuTimeKey = key;
      if (typeof menuManager.setTimeInfo === 'function') {
        menuManager.setTimeInfo(timeInfo);
      }
    }
    return timeInfo;
  }

  function applyTimeMode(nextMode, showFeedback = true) {
    if (currentWorld === 'track') {
      // Track is fixed to daytime: only remember the choice for the city
      gameState.setTimeMode(nextMode);
      if (showFeedback) hudManager.showToast('DRIFT TRACK IS DAYTIME ONLY', 'amber', 1.8);
      return sceneContext.getTimeInfo();
    }
    sceneContext.setTimeMode(nextMode);
    const savedMode = gameState.setTimeMode(nextMode);
    const nightFactor = sceneContext.updateTimeOfDay(0);
    const timeInfo = syncTimeOfDay(nightFactor, true);
    const currentScreen = menuManager.getCurrentScreen();
    if (currentScreen !== 'none' && currentScreen !== 'title' && currentScreen !== 'pause') {
      menuManager.refresh();
    }
    if (showFeedback && isDrivingMode(mode)) {
      const label = savedMode === 'auto' ? `AUTO (${timeInfo.phase})` : savedMode.toUpperCase();
      hudManager.showToast(`SKY: ${label}`, 'cyan', 1.8);
    }
    return timeInfo;
  }

  function handleCycleTimeMode() {
    if (currentWorld === 'track') {
      hudManager.showToast('DRIFT TRACK IS DAYTIME ONLY', 'amber', 1.8);
      return;
    }
    applyTimeMode(sceneContext.cycleTimeMode(), true);
  }

  // Initial synchronization across all 3D modules & menus
  syncTimeOfDay(sceneContext.updateTimeOfDay(0), true);

  function restoreEquippedCarIfPreviewing() {
    if (previewingCarId !== null) {
      const equipped = gameState.getSnapshot().selectedCar;
      playerVehicle.setCar(equipped, gameState.getEffectiveCarStats(equipped));
      previewingCarId = null;
    }
  }

  function isDrivingMode(m) {
    return m === 'freeroam' || m === 'track' || m === 'mission';
  }

  /** Driving mode to resume in: active mission, the drift track, or city free roam. */
  function cruiseMode() {
    if (missionManager.getActiveMissionState()) return 'mission';
    return currentWorld === 'track' ? 'track' : 'freeroam';
  }

  /** Swaps the active driving world (city <-> drift track) and respawns the player there. */
  function enterWorld(next) {
    if (next === currentWorld) return;
    currentWorld = next;
    const onTrack = next === 'track';
    const world = onTrack ? track : city;
    city.setVisible(!onTrack);
    track.setVisible(onTrack);
    aiTraffic.setSuspended(onTrack);
    pedestrians.setSuspended(onTrack);
    if (onTrack) aiTraffic.setFreeRoamPolice(false);
    playerVehicle.city = world;
    playerVehicle.reset(world.spawnPoint);
    particles.clear();
    skidMarks.clear();
    // The circuit is always daytime (clear view, no rain); the city restores the saved sky setting
    sceneContext.setTimeMode(onTrack ? 'day' : gameState.getSnapshot().settings.timeMode);
    syncTimeOfDay(sceneContext.updateTimeOfDay(0), true);
    if (onTrack) hudManager.setWorld(world, 'DRIFT TRACK', 'Esc to pause · R to reset');
    else hudManager.setWorld(world);
    cameraController.snapToTarget(playerVehicle.getState());
  }

  function setMode(nextMode, screenData = null) {
    const prevMode = mode;

    // Leaving garage -> restore actual equipped car if user was previewing an unowned car
    if (prevMode === 'garage' && nextMode !== 'garage') {
      restoreEquippedCarIfPreviewing();
    }

    // Track return destination when opening sub-menus
    if (nextMode === 'missions' || nextMode === 'garage') {
      if (isDrivingMode(prevMode)) {
        returnMode = prevMode;
      } else if (prevMode === 'paused') {
        returnMode = cruiseMode();
      } else if (prevMode === 'title') {
        returnMode = 'title';
      } else if (prevMode === 'result' || prevMode === 'busted') {
        returnMode = currentWorld === 'track' ? 'track' : 'freeroam';
      }
    }

    // Abort active mission cleanly if returning to title or entering garage showroom
    if ((nextMode === 'title' || nextMode === 'garage') && missionManager.getActiveMissionState()) {
      missionManager.abortMission(aiTraffic);
    }

    // Never enter 'mission' mode without an active mission
    if (nextMode === 'mission' && !missionManager.getActiveMissionState()) {
      nextMode = 'freeroam';
    }

    // Driving worlds: the drift track only for 'track'; city for everything city-based
    if (nextMode === 'track') enterWorld('track');
    else if (nextMode === 'freeroam' || nextMode === 'mission' || nextMode === 'title') {
      enterWorld('city');
    }

    mode = nextMode;
    input.setDrivingActive(isDrivingMode(mode));

    if (!isDrivingMode(mode)) {
      input.clearVirtualControls();
      playerVehicle.clearTransientState();
    }

    // Most Wanted free-roam police: active only while cruising (kept alive through pause/busted).
    if (mode === 'freeroam') {
      aiTraffic.setFreeRoamPolice(true);
    } else if (
      mode === 'title' ||
      mode === 'track' ||
      mode === 'garage' ||
      mode === 'missions' ||
      mode === 'result'
    ) {
      aiTraffic.setFreeRoamPolice(false);
    }

    // Configure Camera, HUD & Menu overlay per mode
    switch (mode) {
      case 'title':
        cameraController.setMode('orbit');
        hudManager.setVisible(false);
        menuManager.showScreen('title');
        break;

      case 'garage':
        cameraController.setMode('garage');
        hudManager.setVisible(false);
        menuManager.showScreen('garage');
        break;

      case 'missions':
        hudManager.setVisible(false);
        menuManager.showScreen('missions', { missions: missionManager.getMissions() });
        break;

      case 'track':
      case 'freeroam':
        cameraController.setMode(driveCameraMode);
        menuManager.showScreen('none');
        hudManager.setVisible(true);
        if (!isDrivingMode(prevMode) && prevMode !== 'paused') {
          cameraController.snapToTarget(playerVehicle.getState());
        }
        break;

      case 'mission':
        cameraController.setMode(driveCameraMode);
        menuManager.showScreen('none');
        hudManager.setVisible(true);
        if (!isDrivingMode(prevMode) && prevMode !== 'paused') {
          cameraController.snapToTarget(playerVehicle.getState());
        }
        break;

      case 'paused':
        hudManager.setVisible(true);
        menuManager.showScreen('pause', {
          inMission: Boolean(missionManager.getActiveMissionState()),
          ...(screenData || {}),
        });
        break;

      case 'result':
        hudManager.setVisible(false);
        menuManager.showScreen('result', screenData);
        break;

      case 'busted':
        hudManager.setVisible(false);
        menuManager.showScreen('busted', screenData);
        break;

      default:
        break;
    }

    eventBus.emit('game:modeChange', { mode });
  }

  function launchMission(missionId) {
    if (!missionId) return;
    restoreEquippedCarIfPreviewing();
    lastMissionId = missionId;
    // Missions own the police: drop any free-roam heat before the contract configures pursuit.
    aiTraffic.setFreeRoamPolice(false);
    enterWorld('city'); // contracts always run in the city (no-op when already there)
    const started = missionManager.startMission(missionId, playerVehicle, aiTraffic);
    if (started) {
      particles.clear();
      skidMarks.clear();
      setMode('mission');
      cameraController.snapToTarget(playerVehicle.getState());
    }
  }

  function handleToggleMute() {
    const muted = audio.toggleMute();
    gameState.updateSettings({ muted });
    if (menuManager.getCurrentScreen() !== 'none') {
      menuManager.refresh();
    }
    if (isDrivingMode(mode)) {
      hudManager.showToast(muted ? 'AUDIO MUTED' : 'AUDIO ENABLED', muted ? 'amber' : 'cyan', 1.6);
    }
  }

  function handleCycleCamera() {
    driveCameraMode = cameraController.cycleMode();
    gameState.updateSettings({ cameraMode: driveCameraMode });
    hudManager.showToast(`CAMERA: ${driveCameraMode.toUpperCase()}`, 'cyan', 1.5);
  }

  function handleResetVehicle() {
    playerVehicle.resetToRoad();
    cameraController.snapToTarget(playerVehicle.getState());
    hudManager.showToast('VEHICLE RECOVERED TO ROAD', 'amber', 1.8);
  }

  // 6. Wire EventBus Listeners (UI Intents + Gameplay Audio/FX)
  const unsubs = [
    // UI navigation intents
    eventBus.on('ui:freeRoam', () => {
      audio.unlock();
      audio.playUIClick();
      if (missionManager.getActiveMissionState()) {
        missionManager.abortMission(aiTraffic);
      }
      setMode(mode === 'garage' && currentWorld === 'track' ? 'track' : 'freeroam');
      hudManager.showToast('FREE ROAM · PRESS N FOR CONTRACTS', 'cyan', 2.4);
    }),

    eventBus.on('ui:driftTrack', () => {
      audio.unlock();
      audio.playUIClick();
      if (missionManager.getActiveMissionState()) {
        missionManager.abortMission(aiTraffic);
      }
      setMode('track');
      hudManager.showToast('DRIFT TRACK · ESC TO PAUSE', 'cyan', 2.4);
    }),

    eventBus.on('ui:openScreen', ({ screen } = {}) => {
      audio.unlock();
      audio.playUIClick();
      if (!screen) return;
      if (screen === 'title') setMode('title');
      else if (screen === 'missions') setMode('missions');
      else if (screen === 'garage') setMode('garage');
      else if (screen === 'pause') setMode('paused');
    }),

    eventBus.on('ui:startMission', ({ missionId } = {}) => {
      audio.unlock();
      audio.playUIClick();
      launchMission(missionId);
    }),

    eventBus.on('ui:resume', () => {
      audio.unlock();
      audio.playUIClick();
      setMode(cruiseMode());
    }),

    eventBus.on('ui:restartMission', () => {
      audio.unlock();
      audio.playUIClick();
      const active = missionManager.getActiveMissionState();
      const targetId = active?.id || lastMissionId;
      if (targetId) {
        launchMission(targetId);
      }
    }),

    eventBus.on('ui:abortMission', () => {
      audio.unlock();
      audio.playUIClick();
      missionManager.abortMission(aiTraffic);
      setMode('freeroam');
      hudManager.showToast('CONTRACT ABORTED', 'amber', 2.0);
    }),

    // Garage intents
    eventBus.on('ui:previewCar', ({ carId } = {}) => {
      audio.unlock();
      audio.playUIClick();
      if (!isValidCarId(carId)) return;
      previewingCarId = carId;
      playerVehicle.setCar(carId, gameState.getEffectiveCarStats(carId));
    }),

    eventBus.on('ui:selectCar', ({ carId } = {}) => {
      audio.unlock();
      audio.playUIClick();
      if (!carId) return;
      if (gameState.selectCar(carId)) {
        previewingCarId = null;
        playerVehicle.setCar(carId, gameState.getEffectiveCarStats(carId));
        menuManager.refresh();
      }
    }),

    eventBus.on('ui:buyCar', ({ carId } = {}) => {
      audio.unlock();
      if (!carId) return;
      if (gameState.buyCar(carId)) {
        audio.playPurchase();
        previewingCarId = null;
        playerVehicle.setCar(carId, gameState.getEffectiveCarStats(carId));
        menuManager.refresh();
      } else {
        audio.playUIClick();
      }
    }),

    eventBus.on('ui:customizeCar', ({ carId, customization } = {}) => {
      audio.unlock();
      if (!carId || !customization) return;
      gameState.setCustomization(carId, customization); // emits garage:customize
    }),

    eventBus.on('ui:resetCustomization', ({ carId } = {}) => {
      audio.unlock();
      audio.playUIClick();
      if (!carId) return;
      gameState.resetCustomization(carId);
      menuManager.refresh();
    }),

    eventBus.on('garage:customize', ({ carId, customization } = {}) => {
      if (carId && carId === playerVehicle.carId && customization) {
        playerVehicle.applyCustomization(customization);
      }
    }),

    eventBus.on('ui:upgradeCar', ({ carId, stat } = {}) => {
      audio.unlock();
      if (!carId || !stat) return;
      if (gameState.upgradeCar(carId, stat)) {
        audio.playPurchase();
        if (gameState.getSnapshot().selectedCar === carId) {
          playerVehicle.setCar(carId, gameState.getEffectiveCarStats(carId));
        }
        menuManager.refresh();
        const label = UPGRADE_LABELS[stat] || stat;
        hudManager.showToast(`UPGRADED: ${label.toUpperCase()}`, 'lime', 1.8);
      } else {
        audio.playUIClick();
      }
    }),

    // Settings intents
    eventBus.on('ui:toggleMute', () => {
      audio.unlock();
      handleToggleMute();
    }),

    eventBus.on('ui:setQuality', ({ quality } = {}) => {
      audio.unlock();
      audio.playUIClick();
      const normalized = quality === 'medium' ? 'medium' : 'high';
      sceneContext.setQuality(normalized);
      gameState.updateSettings({ quality: normalized });
      menuManager.refresh();
    }),

    eventBus.on('ui:cycleTime', () => {
      audio.unlock();
      audio.playUIClick();
      handleCycleTimeMode();
    }),

    eventBus.on('ui:setTimeMode', ({ mode: targetTimeMode } = {}) => {
      audio.unlock();
      audio.playUIClick();
      if (targetTimeMode) {
        applyTimeMode(targetTimeMode, true);
      }
    }),

    // HUD / touch driving intents
    eventBus.on('ui:cycleCamera', () => {
      audio.unlock();
      audio.playUIClick();
      if (isDrivingMode(mode)) {
        handleCycleCamera();
      }
    }),

    eventBus.on('ui:resetVehicle', () => {
      audio.unlock();
      audio.playUIClick();
      if (isDrivingMode(mode)) {
        handleResetVehicle();
      }
    }),

    eventBus.on('ui:virtualInput', ({ control, pressed } = {}) => {
      if (pressed) audio.unlock();
      if (isDrivingMode(mode)) {
        input.setVirtualControl(control, Boolean(pressed));
      } else {
        input.clearVirtualControls();
      }
    }),

    eventBus.on('ui:clearVirtualInput', () => {
      input.clearVirtualControls();
    }),

    // Gameplay feedback events
    eventBus.on('player:collision', (payload) => {
      const intensity = payload?.intensity ?? 0.5;
      cameraController.addShake(intensity);
      audio.playCollision(intensity);
      if ((payload?.type === 'block' || payload?.type === 'wall') && intensity > 0.45) {
        aiTraffic.reportInfraction('property', payload);
      }
    }),

    // Pedestrians & Most Wanted pursuit feedback
    eventBus.on('pedestrian:hit', (payload) => {
      cameraController.addShake(0.25);
      audio.playCollision(0.3);
      aiTraffic.reportInfraction('pedestrian_hit', payload);
    }),

    eventBus.on('police:pursuitStart', ({ level } = {}) => {
      if (isDrivingMode(mode)) hudManager.flashWarning('PURSUIT IN PROGRESS', 'danger', 2.4);
      if (level) gameState.recordMaxHeat(level);
    }),

    eventBus.on('police:heatChange', ({ level, prevLevel } = {}) => {
      if (level > (prevLevel || 0)) {
        gameState.recordMaxHeat(level);
        if (isDrivingMode(mode) && level > 1) {
          hudManager.showToast(`HEAT LEVEL ${level}`, 'magenta', 2.0);
        }
      }
    }),

    eventBus.on('police:roadblock', () => {
      if (isDrivingMode(mode)) hudManager.flashWarning('ROADBLOCK AHEAD', 'danger', 2.4);
    }),

    eventBus.on('police:spikeHit', () => {
      cameraController.addShake(0.6);
      if (isDrivingMode(mode)) hudManager.flashWarning('SPIKE STRIP HIT', 'amber', 2.2);
    }),

    eventBus.on('police:unitDisabled', () => {
      if (isDrivingMode(mode)) hudManager.showToast('UNIT DISABLED', 'lime', 1.6);
    }),

    eventBus.on('police:evaded', ({ level = 1, bounty = 0 } = {}) => {
      gameState.addRewards({ credits: bounty, reputation: level * 25 });
      gameState.recordPursuit('evaded', level);
      if (isDrivingMode(mode)) hudManager.showToast(`PURSUIT EVADED · +${bounty} CR`, 'lime', 3.0);
    }),

    eventBus.on('police:caught', (payload) => {
      if (!payload?.freeRoam || mode !== 'freeroam') return; // missions handle their own bust
      const level = payload.level || 1;
      const fine = gameState.chargeCredits(payload.fine || 0);
      gameState.recordPursuit('busted', level);
      aiTraffic.resetHeat();
      audio.playMissionFail();
      setMode('busted', { level, fine });
    }),

    eventBus.on('player:drift', (payload) => {
      if (payload?.scoreDelta > 0) {
        driftScoreBuffer += payload.scoreDelta;
        if (driftScoreBuffer >= 100) {
          gameState.addDriftScore(driftScoreBuffer);
          driftScoreBuffer = 0;
        }
      }
    }),

    eventBus.on('mission:start', ({ mission, preferredTime } = {}) => {
      audio.playMissionStart();
      if (typeof preferredTime === 'number' && Number.isFinite(preferredTime)) {
        sceneContext.setTimeOfDay(preferredTime);
        syncTimeOfDay(sceneContext.getTimeInfo().nightFactor, true);
      }
      if (mission?.title) {
        hudManager.showToast(`CONTRACT ACTIVE: ${mission.title.toUpperCase()}`, 'cyan', 2.8);
      }
    }),

    eventBus.on('mission:progress', (payload) => {
      const label = payload?.label || '';
      if (label.toLowerCase().includes('core') || label.toLowerCase().includes('cache')) {
        audio.playPickup();
      } else {
        audio.playCheckpoint();
      }
      if (label) {
        hudManager.showToast(label.toUpperCase(), 'magenta', 1.8);
      }
    }),

    eventBus.on('mission:complete', (payload) => {
      audio.playMissionComplete();
      if (driftScoreBuffer > 0) {
        gameState.addDriftScore(driftScoreBuffer);
        driftScoreBuffer = 0;
      }
      setMode('result', { success: true, ...(payload || {}) });
    }),

    eventBus.on('mission:fail', (payload) => {
      audio.playMissionFail();
      setMode('result', { success: false, ...(payload || {}) });
    }),
  ];

  // 7. Main Game Loop
  const loop = new GameLoop(
    (dt, elapsed) => {
      // Global hotkeys
      if (input.consumeAction('mute')) {
        audio.unlock();
        handleToggleMute();
      }

      if (input.consumeAction('cycleTime')) {
        audio.unlock();
        handleCycleTimeMode();
      }

      if (input.consumeAction('pause')) {
        if (isDrivingMode(mode)) {
          setMode('paused');
        } else if (mode === 'paused') {
          setMode(cruiseMode());
        } else if (mode === 'missions' || mode === 'garage') {
          setMode(returnMode);
        }
      }

      // Driving-only hotkeys
      if (isDrivingMode(mode)) {
        if (input.consumeAction('camera')) {
          handleCycleCamera();
        }

        if (input.consumeAction('reset')) {
          handleResetVehicle();
        }

        if (input.consumeAction('missions') && mode !== 'track') {
          setMode('missions');
        }
      }

      // Mode-specific simulation
      if (isDrivingMode(mode)) {
        const nightFactor = sceneContext.updateTimeOfDay(dt);
        const timeInfo = syncTimeOfDay(nightFactor);

        const onTrack = mode === 'track';
        playerVehicle.update(dt, input, true);
        let playerState = playerVehicle.getState();

        // The drift track has no traffic, pedestrians, police or contracts
        let aiVehicles = [];
        if (!onTrack) {
          aiTraffic.update(dt, playerState, playerVehicle);
          playerState = playerVehicle.getState();
          missionManager.update(dt, playerState, aiTraffic);
          aiVehicles = aiTraffic.getVehiclesForMinimap();
          pedestrians.update(dt, { playerState, vehicles: aiVehicles });
        }
        (onTrack ? track : city).update(dt, elapsed);
        particles.update(dt, playerState);

        cameraController.update(dt, playerState, false);
        sceneContext.updateShadowFocus(playerState.x, playerState.z);

        const missionState = onTrack ? null : missionManager.getActiveMissionState(playerState);
        const policeIntensity = onTrack
          ? 0
          : aiTraffic.getPoliceIntensity(playerState.x, playerState.z);

        audio.update(dt, {
          active: true,
          speedRatio: playerState.speedRatio,
          rpm: playerState.rpm,
          isDrifting: playerState.isDrifting,
          driftIntensity: playerState.driftIntensity,
          isNitro: playerState.isNitro,
          policeIntensity,
        });

        hudManager.update(dt, {
          playerState,
          missionState,
          trafficVehicles: aiVehicles,
          heatState: aiTraffic.getHeatState(),
          roadblocks: onTrack ? [] : aiTraffic.getRoadblocksForMinimap(),
          pedestrians: onTrack ? [] : pedestrians.getPedestriansForMinimap(),
          gameState: gameState.getSnapshot(),
          fps: loop.getFPS(),
          muted: audio.isMuted(),
          cameraMode: cameraController.getMode(),
          timeInfo,
        });
      } else if (mode === 'title' || mode === 'garage') {
        const nightFactor = sceneContext.updateTimeOfDay(dt);
        syncTimeOfDay(nightFactor);

        const playerState = playerVehicle.getState();
        city.update(dt, elapsed);
        aiTraffic.update(dt, null);
        pedestrians.update(dt, { playerState: null, vehicles: aiTraffic.getVehiclesForMinimap() });
        particles.update(dt, playerState);
        cameraController.update(dt, playerState, true);
        sceneContext.updateShadowFocus(playerState.x, playerState.z);
        audio.update(dt, { active: false });
      } else {
        // 'paused' | 'missions' | 'result': freeze world physics, keep audio silent
        audio.update(dt, { active: false });
      }

      input.endFrame();
    },
    (dt) => {
      sceneContext.render(dt);
    }
  );

  // Pause simulation & silence audio if WebGL context is lost
  sceneContext.setContextCallbacks({
    onLost: () => {
      loop.pause();
      audio.update(0, { active: false });
    },
    onRestored: () => {
      loop.resume();
    },
  });

  // Start on Title screen with live orbiting Neon Dusk skyline
  setMode('title');
  loop.start();

  // Clean teardown on page unload
  window.addEventListener('beforeunload', () => {
    loop.stop();
    for (const unsub of unsubs) {
      if (typeof unsub === 'function') unsub();
    }
    if (driftScoreBuffer > 0) {
      gameState.addDriftScore(driftScoreBuffer);
      driftScoreBuffer = 0;
    }
    hudManager.dispose();
    menuManager.dispose();
    missionManager.dispose();
    aiTraffic.dispose();
    pedestrians.dispose();
    playerVehicle.dispose();
    particles.dispose();
    skidMarks.dispose();
    track.dispose();
    city.dispose();
    audio.dispose();
    input.dispose();
    sceneContext.dispose();
  });
}

try {
  bootstrap();
} catch (err) {
  console.error('[NEON DRIFT] Fatal bootstrap error:', err);
  showFatalError(
    'Failed to initialize the 3D WebGL engine. Please ensure hardware acceleration and WebGL are enabled in your browser.',
    err?.stack || String(err)
  );
}
