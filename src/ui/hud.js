/**
 * Glassmorphism HUDManager: dual-arc SVG RPM & speed telemetry, gear & segmented nitro bar,
 * live drift combo badge, day/sunset/night sky widget, Most Wanted heat/pursuit/cooldown/busted layer,
 * center warning banner, red bust edge-vignette, mission tracker, high-contrast 2D Canvas minimap
 * (with pedestrians, roadblocks, and police vision cones), toasts & quick controls.
 */

import { CITY_CONFIG } from '../engine/state.js';

const RPM_ARC_LENGTH = 213.6; // Half-circle arc length for r=68
const SPEED_ARC_LENGTH = 172.8; // Half-circle arc length for r=55
const TRAIL_MAX = 12;

const HEAT_CHEVRON_SVG = `<svg viewBox="0 0 18 16" aria-hidden="true">
  <path fill="currentColor" d="M9 1l2.3 4.7 5.2.8-3.8 3.6.9 5.2L9 12.8 4.4 15.3l.9-5.2L1.5 6.5l5.2-.8L9 1z"/>
</svg>`;

const TIME_ICONS = {
  sun: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
    <circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none"/>
    <path d="M12 2v2.4M12 19.6V22M4.93 4.93l1.7 1.7M17.37 17.37l1.7 1.7M2 12h2.4M19.6 12H22M4.93 19.07l1.7-1.7M17.37 6.63l1.7-1.7"/>
  </svg>`,
  sunset: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
    <path d="M17 16a5 5 0 0 0-10 0" fill="currentColor" fill-opacity="0.35"/>
    <path d="M12 5v2.5M4.9 9.5l1.8 1.4M19.1 9.5l-1.8 1.4M3 16h18M6 19.5h12"/>
  </svg>`,
  moon: `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
    <path d="M20.2 14.8A8.5 8.5 0 0 1 9.2 3.8a8.5 8.5 0 1 0 11 11Z"/>
  </svg>`,
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function formatTimer(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  const mm = String(mins).padStart(2, '0');
  const ss = String(whole).padStart(2, '0');
  return `${mm}:${ss}.${tenths}`;
}

function formatNumber(n) {
  return Math.round(n || 0).toLocaleString('en-US');
}

function computeVirtualGear(playerState) {
  if (!playerState) return 'N';
  const speedKmh = playerState.speedKmh || 0;
  if (speedKmh < 2) return 'N';

  const fwd = playerState.forward;
  if (fwd && typeof playerState.vx === 'number' && typeof playerState.vz === 'number') {
    const forwardVel = playerState.vx * fwd.x + playerState.vz * fwd.z;
    if (forwardVel < -1.2) return 'R';
  }

  const ratio = clamp(playerState.speedRatio || 0, 0, 1.2);
  if (ratio < 0.18) return '1';
  if (ratio < 0.36) return '2';
  if (ratio < 0.54) return '3';
  if (ratio < 0.72) return '4';
  if (ratio < 0.9) return '5';
  return '6';
}

function resolveTimeMeta(timeInfo) {
  const rawPhase = String(timeInfo?.phase || '').toUpperCase();
  const rawMode = String(timeInfo?.mode || 'auto').toUpperCase();
  const formatted =
    typeof timeInfo?.formatted === 'string' && timeInfo.formatted ? timeInfo.formatted : '22:00';

  let nightFactor =
    typeof timeInfo?.nightFactor === 'number' ? clamp(timeInfo.nightFactor, 0, 1) : null;
  if (nightFactor === null) {
    if (rawPhase === 'DAY') nightFactor = 0.0;
    else if (rawPhase === 'SUNSET' || rawPhase === 'DAWN' || rawPhase === 'DUSK')
      nightFactor = 0.52;
    else nightFactor = 1.0;
  }

  let phase = rawPhase;
  if (!phase) {
    if (nightFactor < 0.25) phase = 'DAY';
    else if (nightFactor < 0.72) phase = 'SUNSET';
    else phase = 'NIGHT';
  }

  let iconKey = 'moon';
  if (phase === 'DAY' || nightFactor < 0.25) iconKey = 'sun';
  else if (phase === 'SUNSET' || phase === 'DAWN' || phase === 'DUSK' || nightFactor < 0.72)
    iconKey = 'sunset';

  const mode = ['AUTO', 'DAY', 'SUNSET', 'NIGHT'].includes(rawMode) ? rawMode : 'AUTO';

  return { formatted, phase, mode, nightFactor, iconKey };
}

function isPoliceType(type) {
  return type === 'police' || type === 'police_suv' || type === 'police_muscle';
}

export class HUDManager {
  /**
   * @param {HTMLElement} containerEl
   * @param {object} city
   * @param {import('../engine/eventBus.js').EventBus} eventBus
   */
  constructor(containerEl, city, eventBus) {
    this._container = containerEl;
    this._city = city;
    this._bus = eventBus;
    this._visible = false;
    this._pulseTime = 0;
    this._controlsCollapsed = false;
    this._toasts = [];
    this._nitroDepletedLatch = false;
    this._warningRemaining = 0;
    this._activePointers = new Map();

    // Write-only-on-change DOM property cache
    this._cache = Object.create(null);

    this._reducedMotionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    // Fixed-size circular trail buffer for zero-GC minimap motion trail
    this._trail = Array.from({ length: TRAIL_MAX }, () => ({ x: 0, z: 0 }));
    this._trailHead = 0;
    this._trailCount = 0;
    this._trailSampleTimer = 0;

    this._buildDOM();
    this._initMinimap();
    this._bindEvents();
    this.setVisible(false);
  }

  _setText(key, el, value) {
    const str = String(value);
    if (this._cache[key] === str) return;
    this._cache[key] = str;
    el.textContent = str;
  }

  _setHtml(key, el, html) {
    if (this._cache[key] === html) return;
    this._cache[key] = html;
    el.innerHTML = html;
  }

  _setStyle(key, el, prop, value) {
    if (this._cache[key] === value) return;
    this._cache[key] = value;
    el.style[prop] = value;
  }

  _setCssVar(key, el, varName, value) {
    if (this._cache[key] === value) return;
    this._cache[key] = value;
    el.style.setProperty(varName, value);
  }

  _setClass(key, el, className, active) {
    const bool = Boolean(active);
    if (this._cache[key] === bool) return;
    this._cache[key] = bool;
    el.classList.toggle(className, bool);
  }

  _setAttr(key, el, attr, value) {
    const str = String(value);
    if (this._cache[key] === str) return;
    this._cache[key] = str;
    el.setAttribute(attr, str);
  }

  _buildDOM() {
    const starsHtml = Array.from(
      { length: 5 },
      (_, i) => `
      <span class="mw-star" data-mw-star="${i}">${HEAT_CHEVRON_SVG}</span>
    `
    ).join('');

    this._container.innerHTML = `
      <div class="hud-shell hud-hidden" data-hud-shell>
        <!-- Full-screen Bust Edge Vignette -->
        <div class="bust-vignette" data-bust-vignette aria-hidden="true"></div>

        <!-- Center Tactical Warning Banner (Roadblocks / Spike Strips) -->
        <div class="hud-warning-banner" data-warning-banner role="status" aria-live="assertive">
          <div class="hud-warning-eyebrow" data-warning-eyebrow>NCPD TACTICAL ALERT</div>
          <div class="hud-warning-title" data-warning-text>ROADBLOCK AHEAD</div>
          <div class="hud-warning-sub" data-warning-sub></div>
        </div>

        <!-- TOP LEFT: Mission Tracker / Free Roam + Fallback Bust Warning -->
        <div class="hud-top-left">
          <div class="glass-panel freeroam-badge" data-freeroam-badge>
            <span class="freeroam-dot"></span>
            <div class="freeroam-text">
              <span class="freeroam-title">FREE ROAM</span>
              <span class="freeroam-sub">Press N for Contracts</span>
            </div>
          </div>

          <div class="glass-panel mission-card" data-mission-card style="display:none">
            <div class="mission-card-eyebrow">
              <span data-mission-type>MISSION</span>
              <span class="mono mission-counter-val" data-mission-counter>0/1</span>
            </div>
            <div class="mission-card-title" data-mission-title>Midnight Courier</div>
            <div class="mission-card-obj" data-mission-obj>Reach destination</div>
            <div class="mission-pursuit-chip" data-mission-pursuit style="display:none">
              <span class="mission-pursuit-dot"></span>
              <span class="mono" data-mission-police-dist>NCPD PURSUIT</span>
            </div>
            <div class="mission-progress-wrap">
              <div class="mission-progress-bar">
                <div class="mission-progress-fill" data-mission-fill></div>
              </div>
            </div>
          </div>

          <div class="bust-alert" data-bust-alert>
            <div class="bust-alert-label">
              <span>NCPD BUSTING</span>
              <span class="mono" data-bust-pct>0%</span>
            </div>
            <div class="bust-bar-track">
              <div class="bust-bar-fill" data-bust-fill></div>
            </div>
          </div>
        </div>

        <!-- TOP CENTER: Timer & Waypoint Direction + Most Wanted Heat & Pursuit Bar -->
        <div class="hud-top-center">
          <div class="glass-panel timer-pill" data-timer-pill>
            <span class="timer-value" data-timer-val>00:00.0</span>
            <div class="waypoint-indicator" data-waypoint-box>
              <span class="waypoint-arrow-icon" data-waypoint-arrow aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                  <path d="M12 2L20 20L12 15.5L4 20L12 2Z" />
                </svg>
              </span>
              <span class="waypoint-dist" data-waypoint-dist>0m</span>
            </div>
          </div>

          <div class="glass-panel mw-heat-card mw-hidden" data-mw-card>
            <div class="mw-header">
              <div class="mw-heat-group">
                <span class="mw-heat-label" data-mw-heat-level>HEAT 0</span>
                <div class="mw-stars" aria-label="Heat level">${starsHtml}</div>
              </div>
              <span class="mw-status-pill" data-mw-status-badge>PATROL</span>
            </div>

            <div class="mw-stage-strip">
              <div class="mw-stage-steps">
                <span class="mw-stage-step" data-mw-stage="pursuit" data-stage="pursuit">PURSUIT</span>
                <span class="mw-stage-sep" aria-hidden="true">▸</span>
                <span class="mw-stage-step" data-mw-stage="cooldown" data-stage="cooldown">COOLDOWN</span>
                <span class="mw-stage-sep" aria-hidden="true">▸</span>
                <span class="mw-stage-step" data-mw-stage="busted" data-stage="busted">BUSTED</span>
              </div>
              <span class="mono" data-mw-bar-label>0%</span>
            </div>

            <div class="mw-bar-track">
              <div class="mw-bar-fill" data-mw-bar-fill data-mode="patrol"></div>
            </div>

            <div class="mw-counters">
              <div class="mw-counter-chip" data-mw-units-chip>
                <span>UNITS</span>
                <span class="mono" data-mw-units>0</span>
              </div>
              <div class="mw-counter-chip" data-mw-disabled-chip>
                <span>DISABLED</span>
                <span class="mono" data-mw-disabled>0</span>
              </div>
              <div class="mw-counter-chip" data-mw-blocks-chip>
                <span>BLOCKS</span>
                <span class="mono" data-mw-roadblocks>0</span>
              </div>
            </div>
          </div>
        </div>

        <!-- TOP RIGHT: Sky Cycle Widget, Credits, Rep, Audio, Camera, FPS, Menu -->
        <div class="hud-top-right">
          <div class="hud-top-bar">
            <button
              type="button"
              class="glass-panel time-cycle-btn"
              data-btn-time
              data-phase="NIGHT"
              title="Cycle Time of Day (T)"
            >
              <span class="time-icon" data-time-icon aria-hidden="true">${TIME_ICONS.moon}</span>
              <span class="mono time-clock" data-time-clock>22:00</span>
              <span class="time-divider"></span>
              <span class="time-mode-pill" data-time-mode>AUTO</span>
              <span class="kbd time-kbd">T</span>
            </button>

            <div class="glass-panel stat-chip credits">
              <span class="stat-chip-label">CR</span>
              <span class="mono stat-chip-val" data-credits>500</span>
            </div>
            <div class="glass-panel stat-chip rep">
              <span class="stat-chip-label">REP</span>
              <span class="mono stat-chip-val" data-rep>0</span>
            </div>
          </div>

          <div class="hud-meta-row">
            <span class="meta-pill mono" data-fps>60 FPS</span>
            <button type="button" class="hud-action-btn" data-cam-mode data-btn-camera title="Cycle Camera (C)">CHASE</button>
            <button type="button" class="hud-action-btn" data-btn-reset title="Reset Vehicle to Road (R)">RESET</button>
            <button type="button" class="hud-action-btn" data-btn-mute title="Toggle Audio (M)">SFX ON</button>
            <button type="button" class="hud-action-btn" data-btn-missions title="Missions (N)">MISSIONS</button>
            <button type="button" class="hud-action-btn" data-btn-pause title="Pause (Esc)">MENU</button>
          </div>
        </div>

        <!-- BOTTOM LEFT: High-Contrast 2D Canvas Minimap -->
        <div class="hud-bottom-left">
          <div class="glass-panel minimap-wrap">
            <div class="minimap-header">
              <span data-minimap-title>NEON DISTRICT</span>
              <span class="minimap-north">▲ N</span>
            </div>
            <div class="minimap-frame">
              <span class="minimap-compass-n" aria-hidden="true">N</span>
              <canvas class="minimap-canvas" width="368" height="368" data-minimap></canvas>
            </div>
          </div>
        </div>

        <!-- BOTTOM CENTER: Toast Stack & Collapsible Controls Hint -->
        <div class="hud-bottom-center">
          <div class="toast-stack" data-toast-stack></div>
          <div class="controls-strip" data-controls-strip>
            <div class="controls-keys">
              <span class="key-hint"><span class="kbd">WASD</span> Drive</span>
              <span class="key-hint"><span class="kbd">SPACE</span> Drift</span>
              <span class="key-hint"><span class="kbd">SHIFT</span> Nitro</span>
              <span class="key-hint"><span class="kbd">C</span> Cam</span>
              <span class="key-hint"><span class="kbd">R</span> Reset</span>
              <span class="key-hint"><span class="kbd">N</span> Contracts</span>
              <span class="key-hint"><span class="kbd">ESC</span> Pause</span>
            </div>
            <button type="button" class="controls-toggle" data-btn-controls>HIDE</button>
          </div>
        </div>

        <!-- BOTTOM RIGHT: Animated Drift Combo + Dual-Arc Telemetry + Segmented Nitro -->
        <div class="hud-bottom-right">
          <div class="drift-badge" data-drift-badge>
            <div class="drift-badge-main">
              <span class="drift-tag-group">
                <span class="drift-dot"></span>
                <span class="drift-label">DRIFT</span>
              </span>
              <span class="drift-score-group">
                <span class="drift-mult" data-drift-mult>1.0x</span>
                <span class="drift-points" data-drift-pts>+0</span>
              </span>
            </div>
            <div class="drift-combo-track">
              <div class="drift-combo-fill" data-drift-bar></div>
            </div>
          </div>

          <div class="glass-panel speedo-card" data-speedo-card>
            <div class="speedo-top">
              <div class="speedo-arc-wrap">
                <svg class="speedo-svg" viewBox="0 0 164 96">
                  <defs>
                    <linearGradient id="rpmGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stop-color="#00f0ff" />
                      <stop offset="62%" stop-color="#9b4dff" />
                      <stop offset="100%" stop-color="#ff2a85" />
                    </linearGradient>
                    <linearGradient id="spdGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stop-color="#38bdf8" />
                      <stop offset="70%" stop-color="#00f0ff" />
                      <stop offset="100%" stop-color="#ffffff" />
                    </linearGradient>
                  </defs>
                  <path class="speedo-ticks" d="M 6 82 A 76 76 0 0 1 158 82" />
                  <path class="speedo-track" d="M 14 82 A 68 68 0 0 1 150 82" />
                  <path
                    class="speedo-redline-zone"
                    d="M 14 82 A 68 68 0 0 1 150 82"
                    stroke-dasharray="40 213.6"
                    stroke-dashoffset="-173.6"
                  />
                  <path
                    class="speedo-fill"
                    d="M 14 82 A 68 68 0 0 1 150 82"
                    stroke-dasharray="${RPM_ARC_LENGTH}"
                    stroke-dashoffset="${RPM_ARC_LENGTH}"
                    data-rpm-arc
                  />
                  <path class="speedo-spd-track" d="M 27 82 A 55 55 0 0 1 137 82" />
                  <path
                    class="speedo-spd-fill"
                    d="M 27 82 A 55 55 0 0 1 137 82"
                    stroke-dasharray="${SPEED_ARC_LENGTH}"
                    stroke-dashoffset="${SPEED_ARC_LENGTH}"
                    data-speed-arc
                  />
                </svg>
                <div class="speedo-readout">
                  <span class="speedo-num" data-speed-val>0</span>
                  <span class="speedo-unit">KM/H</span>
                </div>
              </div>

              <div class="gear-box" data-gear-box>
                <span class="gear-label">GEAR</span>
                <span class="gear-val" data-gear-val>N</span>
              </div>
            </div>

            <div class="nitro-row" data-nitro-row>
              <div class="nitro-header">
                <span class="nitro-title-group">
                  <span>NITRO</span>
                  <span class="nitro-state-badge" data-nitro-state>READY</span>
                </span>
                <span class="mono" data-nitro-pct>100%</span>
              </div>
              <div class="nitro-track">
                <div class="nitro-fill" data-nitro-fill></div>
                <div class="nitro-segments" aria-hidden="true"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- TOUCH CONTROLS OVERLAY (mobile / coarse pointer devices) -->
        <div class="touch-controls" data-touch-controls aria-label="Touch Driving Controls">
          <div class="touch-cluster touch-left">
            <button type="button" class="touch-btn touch-steer" data-touch-control="left" aria-label="Steer Left">
              <span class="touch-arrow" aria-hidden="true">◀</span>
            </button>
            <button type="button" class="touch-btn touch-steer" data-touch-control="right" aria-label="Steer Right">
              <span class="touch-arrow" aria-hidden="true">▶</span>
            </button>
          </div>
          <div class="touch-cluster touch-right">
            <div class="touch-row touch-row-actions">
              <button type="button" class="touch-btn touch-drift" data-touch-control="handbrake" aria-label="Drift">DRIFT</button>
              <button type="button" class="touch-btn touch-nitro" data-touch-control="nitro" aria-label="Nitro">NITRO</button>
            </div>
            <div class="touch-row touch-row-pedals">
              <button type="button" class="touch-btn touch-brake" data-touch-control="brake" aria-label="Brake or Reverse">BRAKE</button>
              <button type="button" class="touch-btn touch-gas" data-touch-control="throttle" aria-label="Accelerate">GAS</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const q = (sel) => this._container.querySelector(sel);
    this._els = {
      shell: q('[data-hud-shell]'),
      bustVignette: q('[data-bust-vignette]'),
      warningBanner: q('[data-warning-banner]'),
      warningEyebrow: q('[data-warning-eyebrow]'),
      warningText: q('[data-warning-text]'),
      warningSub: q('[data-warning-sub]'),
      freeroamBadge: q('[data-freeroam-badge]'),
      missionCard: q('[data-mission-card]'),
      missionType: q('[data-mission-type]'),
      missionCounter: q('[data-mission-counter]'),
      missionTitle: q('[data-mission-title]'),
      missionObj: q('[data-mission-obj]'),
      missionPursuit: q('[data-mission-pursuit]'),
      missionPoliceDist: q('[data-mission-police-dist]'),
      missionFill: q('[data-mission-fill]'),
      bustAlert: q('[data-bust-alert]'),
      bustPct: q('[data-bust-pct]'),
      bustFill: q('[data-bust-fill]'),
      timerPill: q('[data-timer-pill]'),
      timerVal: q('[data-timer-val]'),
      waypointBox: q('[data-waypoint-box]'),
      waypointArrow: q('[data-waypoint-arrow]'),
      waypointDist: q('[data-waypoint-dist]'),
      mwCard: q('[data-mw-card]'),
      mwHeatLevel: q('[data-mw-heat-level]'),
      mwStars: Array.from(this._container.querySelectorAll('[data-mw-star]')),
      mwStatusBadge: q('[data-mw-status-badge]'),
      mwStagePursuit: q('[data-mw-stage="pursuit"]'),
      mwStageCooldown: q('[data-mw-stage="cooldown"]'),
      mwStageBusted: q('[data-mw-stage="busted"]'),
      mwBarLabel: q('[data-mw-bar-label]'),
      mwBarFill: q('[data-mw-bar-fill]'),
      mwUnitsChip: q('[data-mw-units-chip]'),
      mwDisabledChip: q('[data-mw-disabled-chip]'),
      mwBlocksChip: q('[data-mw-blocks-chip]'),
      mwUnits: q('[data-mw-units]'),
      mwDisabled: q('[data-mw-disabled]'),
      mwRoadblocks: q('[data-mw-roadblocks]'),
      btnTime: q('[data-btn-time]'),
      timeIcon: q('[data-time-icon]'),
      timeClock: q('[data-time-clock]'),
      timeMode: q('[data-time-mode]'),
      credits: q('[data-credits]'),
      rep: q('[data-rep]'),
      fps: q('[data-fps]'),
      camMode: q('[data-cam-mode]'),
      btnCamera: q('[data-btn-camera]'),
      btnReset: q('[data-btn-reset]'),
      btnMute: q('[data-btn-mute]'),
      btnMissions: q('[data-btn-missions]'),
      btnPause: q('[data-btn-pause]'),
      touchControls: q('[data-touch-controls]'),
      minimap: q('[data-minimap]'),
      toastStack: q('[data-toast-stack]'),
      controlsStrip: q('[data-controls-strip]'),
      btnControls: q('[data-btn-controls]'),
      driftBadge: q('[data-drift-badge]'),
      driftPts: q('[data-drift-pts]'),
      driftMult: q('[data-drift-mult]'),
      driftBar: q('[data-drift-bar]'),
      speedoCard: q('[data-speedo-card]'),
      rpmArc: q('[data-rpm-arc]'),
      speedArc: q('[data-speed-arc]'),
      speedVal: q('[data-speed-val]'),
      gearBox: q('[data-gear-box]'),
      gearVal: q('[data-gear-val]'),
      nitroRow: q('[data-nitro-row]'),
      nitroState: q('[data-nitro-state]'),
      nitroPct: q('[data-nitro-pct]'),
      nitroFill: q('[data-nitro-fill]'),
    };
  }

  _bindEvents() {
    this._onClick = (e) => {
      const target = e.target.closest('button');
      if (!target) return;

      if (target === this._els.btnTime) {
        this._bus?.emit('ui:cycleTime');
      } else if (target === this._els.btnCamera) {
        this._bus?.emit('ui:cycleCamera');
      } else if (target === this._els.btnReset) {
        this._bus?.emit('ui:resetVehicle');
      } else if (target === this._els.btnMute) {
        this._bus?.emit('ui:toggleMute');
      } else if (target === this._els.btnMissions) {
        this._bus?.emit('ui:openScreen', { screen: 'missions' });
      } else if (target === this._els.btnPause) {
        this._bus?.emit('ui:openScreen', { screen: 'pause' });
      } else if (target === this._els.btnControls) {
        this._controlsCollapsed = !this._controlsCollapsed;
        this._els.controlsStrip.classList.toggle('collapsed', this._controlsCollapsed);
        this._els.btnControls.textContent = this._controlsCollapsed ? 'KEYS' : 'HIDE';
      }
    };
    this._container.addEventListener('click', this._onClick);

    const tc = this._els.touchControls;
    if (tc) {
      this._onTouchPointerDown = (e) => {
        const btn = e.target.closest('[data-touch-control]');
        if (!btn) return;
        e.preventDefault();
        const control = btn.dataset.touchControl;
        if (!control) return;
        if (this._activePointers.has(e.pointerId)) {
          this._releaseTouchPointer(e.pointerId);
        }
        try {
          btn.setPointerCapture(e.pointerId);
        } catch (_) {
          // Synthetic or unsupported pointer capture
        }
        this._activePointers.set(e.pointerId, { control, el: btn });
        btn.classList.add('is-pressed');
        this._bus?.emit('ui:virtualInput', { control, pressed: true });
      };

      this._onTouchPointerEnd = (e) => {
        this._releaseTouchPointer(e.pointerId);
      };

      this._onTouchContextMenu = (e) => {
        e.preventDefault();
      };

      this._onTouchWindowBlur = () => {
        this._clearAllTouchPointers();
      };

      this._onTouchVisibility = () => {
        if (document.hidden) this._clearAllTouchPointers();
      };

      tc.addEventListener('pointerdown', this._onTouchPointerDown, { passive: false });
      tc.addEventListener('lostpointercapture', this._onTouchPointerEnd);
      tc.addEventListener('contextmenu', this._onTouchContextMenu);
      window.addEventListener('pointerup', this._onTouchPointerEnd);
      window.addEventListener('pointercancel', this._onTouchPointerEnd);
      window.addEventListener('blur', this._onTouchWindowBlur);
      document.addEventListener('visibilitychange', this._onTouchVisibility);
    }
  }

  _releaseTouchPointer(pointerId) {
    const entry = this._activePointers.get(pointerId);
    if (!entry) return;
    this._activePointers.delete(pointerId);

    let sameElHeld = false;
    let sameControlHeld = false;
    for (const active of this._activePointers.values()) {
      if (active.el === entry.el) sameElHeld = true;
      if (active.control === entry.control) sameControlHeld = true;
    }

    if (!sameElHeld) {
      entry.el.classList.remove('is-pressed');
    }
    if (!sameControlHeld) {
      this._bus?.emit('ui:virtualInput', { control: entry.control, pressed: false });
    }
  }

  _clearAllTouchPointers() {
    if (this._activePointers.size === 0) return;
    for (const entry of this._activePointers.values()) {
      entry.el.classList.remove('is-pressed');
    }
    this._activePointers.clear();
    this._bus?.emit('ui:clearVirtualInput');
  }

  setCity(city) {
    this._city = city;
    this._trailHead = 0;
    this._trailCount = 0;
    this._currentStreetName = '';
    this._streetQueryTimer = 0;
    this._buildStaticMinimap();
  }

  _initMinimap() {
    this._mapCanvas = this._els.minimap;
    this._mapCtx = this._mapCanvas.getContext('2d');
    this._mapSize = this._mapCanvas.width; // 368px internal resolution for crisp 2x rendering
    this._mapPad = 14;

    // Cache static minimap vision-cone gradients once (avoid per-frame allocations)
    if (this._mapCtx) {
      const mctx = this._mapCtx;
      this._gradPoliceRed = mctx.createLinearGradient(0, 0, 0, -22);
      this._gradPoliceRed.addColorStop(0, 'rgba(255, 30, 66, 0.38)');
      this._gradPoliceRed.addColorStop(1, 'rgba(30, 144, 255, 0)');

      this._gradPoliceBlue = mctx.createLinearGradient(0, 0, 0, -22);
      this._gradPoliceBlue.addColorStop(0, 'rgba(30, 144, 255, 0.38)');
      this._gradPoliceBlue.addColorStop(1, 'rgba(30, 144, 255, 0)');

      this._gradPolicePatrol = mctx.createLinearGradient(0, 0, 0, -22);
      this._gradPolicePatrol.addColorStop(0, 'rgba(56, 189, 248, 0.28)');
      this._gradPolicePatrol.addColorStop(1, 'rgba(56, 189, 248, 0)');

      this._gradPlayerCone = mctx.createLinearGradient(0, 0, 0, -34);
      this._gradPlayerCone.addColorStop(0, 'rgba(0, 240, 255, 0.28)');
      this._gradPlayerCone.addColorStop(1, 'rgba(0, 240, 255, 0)');
    }

    this._buildStaticMinimap();
  }

  _buildStaticMinimap() {
    const titleEl = this._container.querySelector('[data-minimap-title]');
    if (titleEl) {
      titleEl.textContent =
        this._city?.id === 'neon_city' || !this._city?.name
          ? 'NEON DISTRICT'
          : String(this._city.name).toUpperCase();
    }
    this._boundsHalf = this._city?.mapBounds?.halfSize || CITY_CONFIG.WORLD_HALF_SIZE;
    this._isLargeMap = Boolean(this._city?.isLargeMap || this._boundsHalf > 320);
    this._radarHalfSpan = 220; // 440m x 440m live radar window on large maps

    const hasGraphRoads =
      Array.isArray(this._city?.roadSegments) && this._city.roadSegments.length > 0;

    // Pre-render static high-contrast road map onto an offscreen canvas
    const staticSize = this._isLargeMap ? 1024 : this._mapSize;
    const staticPad = this._isLargeMap ? 24 : this._mapPad;
    this._staticMapSize = staticSize;
    this._staticMapPad = staticPad;

    this._staticMap = document.createElement('canvas');
    this._staticMap.width = staticSize;
    this._staticMap.height = staticSize;
    const ctx = this._staticMap.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = this._isLargeMap ? '#08111b' : '#050914';
    ctx.fillRect(0, 0, staticSize, staticSize);

    const usable = staticSize - staticPad * 2;
    const scale = usable / (this._boundsHalf * 2);
    const toPx = (v) => staticPad + (v + this._boundsHalf) * scale;

    if (hasGraphRoads) {
      // Optional water features (e.g. Serio river)
      const waterPolys = this._city?.waterPolygons;
      if (Array.isArray(waterPolys) && waterPolys.length > 0) {
        ctx.fillStyle = 'rgba(20, 92, 138, 0.55)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.4)';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < waterPolys.length; i++) {
          const poly = waterPolys[i];
          if (!Array.isArray(poly) || poly.length < 3) continue;
          ctx.beginPath();
          ctx.moveTo(toPx(poly[0][0]), toPx(poly[0][1]));
          for (let j = 1; j < poly.length; j++) {
            ctx.lineTo(toPx(poly[j][0]), toPx(poly[j][1]));
          }
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }

      // Building footprints / urban blocks
      const blocks = this._city?.blocks;
      if (Array.isArray(blocks) && blocks.length > 0) {
        ctx.fillStyle = 'rgba(24, 38, 64, 0.85)';
        ctx.strokeStyle = 'rgba(110, 165, 220, 0.22)';
        ctx.lineWidth = 0.8;
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          if (typeof b.cx === 'number' && typeof b.halfW === 'number') {
            ctx.save();
            ctx.translate(toPx(b.cx), toPx(b.cz));
            if (b.angle) ctx.rotate(b.angle);
            const w = Math.max(1.5, b.halfW * 2 * scale);
            const h = Math.max(1.5, b.halfD * 2 * scale);
            ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
            ctx.restore();
          } else if (typeof b.minX === 'number') {
            const x1 = toPx(b.minX);
            const y1 = toPx(b.minZ);
            const w = Math.max(1.5, (b.maxX - b.minX) * scale);
            const h = Math.max(1.5, (b.maxZ - b.minZ) * scale);
            ctx.fillRect(x1, y1, w, h);
          }
        }
      }

      // Road segments (base asphalt then subtle centerline on arterials)
      const segs = this._city.roadSegments;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#223454';
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        ctx.lineWidth = Math.max(2.6, (s.width || 12) * scale);
        ctx.beginPath();
        ctx.moveTo(toPx(s.x1), toPx(s.z1));
        ctx.lineTo(toPx(s.x2), toPx(s.z2));
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(0, 240, 255, 0.32)';
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s.roadClass !== 'primary' && s.roadClass !== 'secondary') continue;
        ctx.lineWidth = Math.max(1.2, (s.width || 14) * scale * 0.18);
        ctx.beginPath();
        ctx.moveTo(toPx(s.x1), toPx(s.z1));
        ctx.lineTo(toPx(s.x2), toPx(s.z2));
        ctx.stroke();
      }
    } else {
      const roadW = Math.max(7, CITY_CONFIG.ROAD_WIDTH * scale);
      ctx.fillStyle = '#1b2848';
      const gridCount = CITY_CONFIG.GRID_COUNT;
      const cell = CITY_CONFIG.CELL_SIZE;
      const first = toPx(-3 * cell);
      const last = toPx(3 * cell);
      const span = last - first;

      for (let i = 0; i <= gridCount; i++) {
        const coord = (i - 3) * cell;
        const p = toPx(coord);
        ctx.fillRect(p - roadW * 0.5, first - roadW * 0.5, roadW, span + roadW);
        ctx.fillRect(first - roadW * 0.5, p - roadW * 0.5, span + roadW, roadW);
      }

      ctx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 6]);
      for (let i = 0; i <= gridCount; i++) {
        const p = toPx((i - 3) * cell);
        ctx.beginPath();
        ctx.moveTo(p, first);
        ctx.lineTo(p, last);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(first, p);
        ctx.lineTo(last, p);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const blocks = this._city?.blocks;
      ctx.fillStyle = '#0b1224';
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.26)';
      ctx.lineWidth = 1.1;

      if (Array.isArray(blocks) && blocks.length > 0) {
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          const x1 = toPx(b.minX);
          const y1 = toPx(b.minZ);
          const w = (b.maxX - b.minX) * scale;
          const h = (b.maxZ - b.minZ) * scale;
          ctx.fillRect(x1, y1, w, h);
          ctx.strokeRect(x1 + 0.5, y1 + 0.5, w - 1, h - 1);
        }
      } else {
        const halfBlock = CITY_CONFIG.BLOCK_SIZE * 0.5;
        for (let bx = 0; bx < gridCount; bx++) {
          for (let bz = 0; bz < gridCount; bz++) {
            const cx = (bx - 2.5) * cell;
            const cz = (bz - 2.5) * cell;
            const x1 = toPx(cx - halfBlock);
            const y1 = toPx(cz - halfBlock);
            const s = CITY_CONFIG.BLOCK_SIZE * scale;
            ctx.fillRect(x1, y1, s, s);
            ctx.strokeRect(x1 + 0.5, y1 + 0.5, s - 1, s - 1);
          }
        }
      }
    }

    ctx.strokeStyle = 'rgba(255, 42, 133, 0.36)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(staticPad, staticPad, usable, usable);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    const mid = staticSize * 0.5;
    ctx.fillRect(mid - 1, staticSize - staticPad, 2, 5);
    ctx.fillRect(staticPad - 5, mid - 1, 5, 2);
    ctx.fillRect(staticSize - staticPad, mid - 1, 5, 2);
  }

  setVisible(visible) {
    this._visible = Boolean(visible);
    this._setClass('shellHidden', this._els.shell, 'hud-hidden', !this._visible);
    if (!this._visible) {
      this._clearAllTouchPointers();
      this._warningRemaining = 0;
      this._setClass('warnVis', this._els.warningBanner, 'visible', false);
      this._setClass('vignetteActive', this._els.bustVignette, 'is-busting', false);
      this._setCssVar('vignetteAlpha', this._els.bustVignette, '--bust-alpha', '0');
    }
  }

  /**
   * Shows a transient glassmorphism toast notification.
   */
  showToast(message, accent = 'cyan', duration = 2.4) {
    if (!message) return;
    const el = document.createElement('div');
    el.className = `toast toast-${accent}`;
    el.textContent = message;
    this._els.toastStack.appendChild(el);

    while (this._els.toastStack.children.length > 3) {
      this._els.toastStack.removeChild(this._els.toastStack.firstChild);
    }

    const entry = { el, remaining: duration, exiting: false };
    this._toasts.push(entry);
  }

  /**
   * Displays a dramatic center-top tactical warning banner (e.g., ROADBLOCK AHEAD / SPIKE STRIP).
   * @param {string} text
   * @param {'danger'|'amber'|{ accent?: string, duration?: number, eyebrow?: string, subtext?: string }} [accentOrOptions='danger']
   * @param {number} [duration=2.4]
   */
  flashWarning(text, accentOrOptions = 'danger', duration = 2.4) {
    if (!text) return;
    const opts =
      typeof accentOrOptions === 'object' && accentOrOptions !== null
        ? accentOrOptions
        : { accent: accentOrOptions, duration };

    const msg = String(text).trim();
    const upper = msg.toUpperCase();
    const accent = opts.accent === 'amber' || upper.includes('SPIKE') ? 'amber' : 'danger';
    const dur =
      typeof opts.duration === 'number' && Number.isFinite(opts.duration)
        ? Math.max(0.6, opts.duration)
        : 2.4;

    let subtext = typeof opts.subtext === 'string' ? opts.subtext : '';
    if (!subtext) {
      if (upper.includes('SPIKE')) subtext = 'EVADE STRIP TO PROTECT TIRES';
      else if (upper.includes('ROADBLOCK')) subtext = 'NCPD BARRICADE AHEAD — FIND A GAP';
      else if (upper.includes('HEAT')) subtext = 'POLICE RESPONSE ESCALATED';
    }

    const eyebrow =
      typeof opts.eyebrow === 'string' && opts.eyebrow ? opts.eyebrow : 'NCPD TACTICAL ALERT';

    this._warningRemaining = dur;
    this._setText('warnEyebrow', this._els.warningEyebrow, eyebrow);
    this._setText('warnText', this._els.warningText, msg);
    this._setText('warnSub', this._els.warningSub, subtext);
    this._setStyle('warnSubDisp', this._els.warningSub, 'display', subtext ? 'block' : 'none');
    this._setClass('warnAmber', this._els.warningBanner, 'is-amber', accent === 'amber');
    this._setClass('warnVis', this._els.warningBanner, 'visible', true);
  }

  _updateWarning(dt) {
    if (this._warningRemaining <= 0) return;
    this._warningRemaining -= dt;
    if (this._warningRemaining <= 0) {
      this._warningRemaining = 0;
      this._setClass('warnVis', this._els.warningBanner, 'visible', false);
    }
  }

  _updateToasts(dt) {
    for (let i = this._toasts.length - 1; i >= 0; i--) {
      const t = this._toasts[i];
      t.remaining -= dt;
      if (t.remaining <= 0.22 && !t.exiting) {
        t.exiting = true;
        t.el.classList.add('toast-exit');
      }
      if (t.remaining <= 0) {
        if (t.el.parentNode) t.el.parentNode.removeChild(t.el);
        this._toasts.splice(i, 1);
      }
    }
  }

  _updateTimeWidget(timeInfo) {
    const meta = resolveTimeMeta(timeInfo);
    const isDaylight = meta.nightFactor < 0.45;

    this._setClass('shellDay', this._els.shell, 'is-daylight', isDaylight);
    this._setHtml('timeIcon', this._els.timeIcon, TIME_ICONS[meta.iconKey] || TIME_ICONS.moon);
    this._setText('timeClock', this._els.timeClock, meta.formatted);
    this._setText('timeMode', this._els.timeMode, meta.mode);
    this._setAttr('timePhase', this._els.btnTime, 'data-phase', meta.phase);
  }

  _updateMostWanted(heatState, missionState, roadblocks) {
    const hasHeatObj = Boolean(heatState && typeof heatState === 'object');
    const level = clamp(Math.round(heatState?.level ?? 0), 0, 5);
    const heat = clamp(heatState?.heat ?? 0, 0, 1);
    const rawStatus = String(heatState?.status || 'clear').toLowerCase();
    const status = ['clear', 'patrol', 'pursuit', 'cooldown', 'busted'].includes(rawStatus)
      ? rawStatus
      : 'clear';
    const bustProgress = clamp(heatState?.bustProgress ?? missionState?.bustProgress ?? 0, 0, 1);
    const evadeProgress = clamp(
      heatState?.evadeProgress ?? missionState?.escapeProgress ?? 0,
      0,
      1
    );
    const unitsActive = Math.max(0, Math.round(heatState?.unitsActive ?? 0));
    const unitsDisabled = Math.max(0, Math.round(heatState?.unitsDisabled ?? 0));
    const roadblocksActive = Math.max(
      0,
      Math.round(heatState?.roadblocksActive ?? (Array.isArray(roadblocks) ? roadblocks.length : 0))
    );
    const inMissionPursuit = Boolean(heatState?.inMissionPursuit);

    const showMW =
      hasHeatObj &&
      (level > 0 || status !== 'clear' || heat > 0.02 || bustProgress > 0.02 || inMissionPursuit);

    this._setClass('mwHidden', this._els.mwCard, 'mw-hidden', !showMW);

    // Edge vignette pulse as bust progress rises
    const bustGlow = status === 'busted' ? 1 : bustProgress;
    if (bustGlow > 0.02) {
      this._setClass('vignetteActive', this._els.bustVignette, 'is-busting', true);
      const alpha = (clamp(bustGlow, 0, 1) * 0.72).toFixed(2);
      this._setCssVar('vignetteAlpha', this._els.bustVignette, '--bust-alpha', alpha);
    } else {
      this._setClass('vignetteActive', this._els.bustVignette, 'is-busting', false);
      this._setCssVar('vignetteAlpha', this._els.bustVignette, '--bust-alpha', '0');
    }

    if (!showMW) {
      // Legacy mission bust bar fallback when heatState isn't provided
      const showLegacyBust = bustProgress > 0.02;
      this._setClass('bustAlertVis', this._els.bustAlert, 'visible', showLegacyBust);
      if (showLegacyBust) {
        const pct = Math.round(bustProgress * 100);
        this._setText('bustPct', this._els.bustPct, `${pct}%`);
        this._setStyle('bustFillW', this._els.bustFill, 'width', `${pct}%`);
      }
      return;
    }

    // Hide duplicate legacy bust bar when unified Most Wanted card is active
    this._setClass('bustAlertVis', this._els.bustAlert, 'visible', false);

    this._setClass('mwPatrol', this._els.mwCard, 'is-patrol', status === 'patrol');
    this._setClass('mwPursuit', this._els.mwCard, 'is-pursuit', status === 'pursuit');
    this._setClass('mwCooldown', this._els.mwCard, 'is-cooldown', status === 'cooldown');
    this._setClass('mwBusted', this._els.mwCard, 'is-busted', status === 'busted');

    this._setText('mwHeatLvl', this._els.mwHeatLevel, `HEAT ${level}`);

    for (let i = 0; i < this._els.mwStars.length; i++) {
      this._setClass(`mwStar${i}`, this._els.mwStars[i], 'is-active', i < level);
    }

    let badgeLabel = 'PATROL';
    if (status === 'busted' || bustProgress > 0.98) badgeLabel = 'BUSTED';
    else if (status === 'cooldown') badgeLabel = 'COOLDOWN';
    else if (status === 'pursuit' || inMissionPursuit) badgeLabel = 'PURSUIT';
    this._setText('mwStatusBadge', this._els.mwStatusBadge, badgeLabel);

    const stageIsBusted = status === 'busted' || bustProgress > 0.02;
    const stageIsCooldown = !stageIsBusted && status === 'cooldown';
    const stageIsPursuit =
      !stageIsBusted &&
      !stageIsCooldown &&
      (status === 'pursuit' || status === 'patrol' || inMissionPursuit);

    this._setClass('mwStPursuit', this._els.mwStagePursuit, 'is-current', stageIsPursuit);
    this._setClass('mwStCooldown', this._els.mwStageCooldown, 'is-current', stageIsCooldown);
    this._setClass('mwStBusted', this._els.mwStageBusted, 'is-current', stageIsBusted);

    let barMode = 'patrol';
    let barPct = Math.round(heat * 100);
    let barText = `HEAT ${barPct}%`;

    if (stageIsBusted) {
      barMode = 'busted';
      barPct = Math.round((status === 'busted' ? 1 : bustProgress) * 100);
      barText = status === 'busted' ? 'BUSTED · 100%' : `BUSTING ${barPct}%`;
    } else if (stageIsCooldown) {
      barMode = 'cooldown';
      barPct = Math.round(evadeProgress * 100);
      barText = `EVADING ${barPct}%`;
    } else if (status === 'pursuit' || inMissionPursuit) {
      barMode = 'pursuit';
      barPct = level >= 5 ? 100 : Math.round(heat * 100);
      barText = level >= 5 ? 'MAX HEAT' : `NEXT HEAT ${barPct}%`;
    } else {
      barMode = 'patrol';
      barPct = Math.round(heat * 100);
      barText = `SCAN ${barPct}%`;
    }

    this._setAttr('mwBarMode', this._els.mwBarFill, 'data-mode', barMode);
    this._setStyle('mwBarW', this._els.mwBarFill, 'width', `${clamp(barPct, 0, 100)}%`);
    this._setText('mwBarLabel', this._els.mwBarLabel, barText);

    this._setText('mwUnitsVal', this._els.mwUnits, unitsActive);
    this._setText('mwDisabledVal', this._els.mwDisabled, unitsDisabled);
    this._setText('mwBlocksVal', this._els.mwRoadblocks, roadblocksActive);

    this._setClass(
      'mwUnitsAlert',
      this._els.mwUnitsChip,
      'is-alert',
      unitsActive > 0 && (status === 'pursuit' || inMissionPursuit)
    );
    this._setClass('mwDisabledKO', this._els.mwDisabledChip, 'is-ko', unitsDisabled > 0);
    this._setClass('mwBlocksAlert', this._els.mwBlocksChip, 'is-alert', roadblocksActive > 0);
  }

  _samplePlayerTrail(dt, playerState) {
    if (!playerState) return;
    if ((playerState.speed || 0) < 3) {
      this._trailCount = 0;
      this._trailSampleTimer = 0;
      return;
    }
    this._trailSampleTimer += dt;
    if (this._trailSampleTimer >= 0.065) {
      this._trailSampleTimer = 0;
      const slot = this._trail[this._trailHead];
      slot.x = playerState.x;
      slot.z = playerState.z;
      this._trailHead = (this._trailHead + 1) % TRAIL_MAX;
      if (this._trailCount < TRAIL_MAX) this._trailCount += 1;
    }
  }

  /**
   * Main per-frame HUD update.
   * Accepts update(dt, hudState) or single-argument update(hudState).
   * All fields in hudState are optional.
   */
  update(dtOrState, maybeState) {
    let dt = 0.016;
    let state = maybeState;
    if (typeof dtOrState === 'object' && dtOrState !== null) {
      state = dtOrState;
    } else if (typeof dtOrState === 'number' && Number.isFinite(dtOrState)) {
      dt = dtOrState;
    }
    const {
      playerState,
      missionState,
      trafficVehicles,
      roadblocks,
      pedestrians,
      heatState,
      gameState,
      fps,
      muted,
      cameraMode,
      timeInfo,
    } = state || {};

    this._pulseTime += dt;
    this._updateToasts(dt);
    this._updateWarning(dt);

    if (!this._visible) return;

    // 0. Day / Sunset / Night Cycle Widget & Daylight Readability Adaptation
    this._updateTimeWidget(timeInfo);

    // 1. Speedometer, Dual Arc (RPM + Speed), Gear, Segmented Nitro & Live Drift Combo
    if (playerState) {
      const speedKmh = Math.max(0, Math.round(playerState.speedKmh || 0));
      this._setText('speedVal', this._els.speedVal, speedKmh);

      const gear = computeVirtualGear(playerState);
      this._setText('gearVal', this._els.gearVal, gear);
      const rpm = clamp(playerState.rpm ?? playerState.speedRatio ?? 0, 0, 1);
      this._setClass(
        'gearRedline',
        this._els.gearBox,
        'is-redline',
        rpm > 0.88 && gear !== 'N' && gear !== 'R'
      );
      this._setClass('gearReverse', this._els.gearBox, 'is-reverse', gear === 'R');

      const rpmOffset = (RPM_ARC_LENGTH * (1 - rpm)).toFixed(1);
      this._setStyle('rpmArc', this._els.rpmArc, 'strokeDashoffset', rpmOffset);

      const spdRatio = clamp(playerState.speedRatio ?? 0, 0, 1);
      const spdOffset = (SPEED_ARC_LENGTH * (1 - spdRatio)).toFixed(1);
      this._setStyle('spdArc', this._els.speedArc, 'strokeDashoffset', spdOffset);
      this._setClass(
        'speedoOverdrive',
        this._els.speedoCard,
        'is-overdrive',
        Boolean(playerState.isNitro) || (playerState.speedRatio || 0) > 1.02
      );

      const nitroRatio = clamp(playerState.nitroRatio ?? 0, 0, 1);
      if (nitroRatio <= 0.015) this._nitroDepletedLatch = true;
      else if (nitroRatio >= 0.2) this._nitroDepletedLatch = false;

      const isBoosting = Boolean(playerState.isNitro);
      const isRecharging = !isBoosting && (this._nitroDepletedLatch || nitroRatio < 0.16);
      this._setStyle('nitroW', this._els.nitroFill, 'width', `${(nitroRatio * 100).toFixed(1)}%`);
      this._setText('nitroPct', this._els.nitroPct, `${Math.round(nitroRatio * 100)}%`);
      this._setClass('nitroAct', this._els.nitroRow, 'nitro-active', isBoosting);
      this._setClass('nitroRech', this._els.nitroRow, 'nitro-recharging', isRecharging);
      this._setText(
        'nitroState',
        this._els.nitroState,
        isBoosting ? 'BOOSTING' : isRecharging ? 'RECHARGING' : 'READY'
      );

      const drifting = Boolean(playerState.isDrifting && (playerState.driftScoreCurrent || 0) > 5);
      this._setClass('driftActive', this._els.driftBadge, 'active', drifting);
      if (drifting) {
        const pts = Math.round(playerState.driftScoreCurrent || 0);
        const mult = (1 + Math.min(3, (playerState.driftIntensity || 0) * 1.6 + pts / 600)).toFixed(
          1
        );
        const barPct = clamp(
          18 + (playerState.driftIntensity || 0) * 62 + Math.min(20, pts / 40),
          18,
          100
        );
        this._setText('driftPts', this._els.driftPts, `+${formatNumber(pts)}`);
        this._setText('driftMult', this._els.driftMult, `${mult}x`);
        this._setStyle('driftBarW', this._els.driftBar, 'width', `${barPct.toFixed(0)}%`);
      }

      this._samplePlayerTrail(dt, playerState);
    }

    // 2. Top-Right Player Stats & Meta
    if (gameState) {
      const snap =
        typeof gameState.getSnapshot === 'function' ? gameState.getSnapshot() : gameState;
      this._setText('credits', this._els.credits, formatNumber(snap.credits));
      this._setText('rep', this._els.rep, formatNumber(snap.reputation));
    }
    if (typeof fps === 'number' && Number.isFinite(fps)) {
      this._setText('fps', this._els.fps, `${Math.round(fps)} FPS`);
    }
    if (cameraMode) {
      this._setText('camMode', this._els.camMode, String(cameraMode).toUpperCase());
    }
    if (typeof muted === 'boolean') {
      this._setText('muteBtn', this._els.btnMute, muted ? 'SFX OFF' : 'SFX ON');
    }

    // 3. Most Wanted Heat / Pursuit / Cooldown / Bust Layer
    this._updateMostWanted(heatState, missionState, roadblocks);

    // 4. Mission Tracker, Timer & Waypoint
    if (missionState) {
      this._setStyle('freeDisp', this._els.freeroamBadge, 'display', 'none');
      this._setStyle('missDisp', this._els.missionCard, 'display', 'block');

      const isDrift = missionState.type === 'drift';
      const isPursuit =
        missionState.type === 'escape' ||
        missionState.type === 'escape_delivery' ||
        Boolean(missionState.hasPursuit) ||
        (missionState.policeCount || 0) > 0;

      this._setClass('missPursuit', this._els.missionCard, 'is-pursuit', isPursuit);
      this._setClass('missDrift', this._els.missionCard, 'is-drift', isDrift);

      let typeLabel = missionState.typeLabel || 'ACTIVE MISSION';
      if (isPursuit && missionState.type !== 'escape' && missionState.type !== 'escape_delivery') {
        typeLabel = `${missionState.typeLabel || 'GAUNTLET'} · PURSUIT`;
      } else if (isPursuit) {
        typeLabel = 'PURSUIT ACTIVE';
      } else if (isDrift) {
        typeLabel = 'DRIFT TRIAL';
      }
      this._setText('missType', this._els.missionType, typeLabel);
      this._setText('missTitle', this._els.missionTitle, missionState.title || '');
      this._setText('missObj', this._els.missionObj, missionState.objectiveText || '');

      if (
        isPursuit &&
        typeof missionState.nearestPoliceDist === 'number' &&
        Number.isFinite(missionState.nearestPoliceDist)
      ) {
        this._setStyle('missPurDisp', this._els.missionPursuit, 'display', 'inline-flex');
        this._setText(
          'missPolDist',
          this._els.missionPoliceDist,
          `NCPD · ${Math.round(missionState.nearestPoliceDist)}m`
        );
      } else {
        this._setStyle('missPurDisp', this._els.missionPursuit, 'display', 'none');
      }

      if (missionState.type === 'escape') {
        const escPct = Math.round((missionState.escapeProgress || 0) * 100);
        this._setText('missCount', this._els.missionCounter, `EVADE ${escPct}%`);
        this._setStyle('missFillW', this._els.missionFill, 'width', `${escPct}%`);
      } else if (isDrift) {
        const cur = missionState.driftCurrent ?? missionState.progressCurrent ?? 0;
        const tot = Math.max(1, missionState.driftTarget ?? missionState.progressTotal ?? 2500);
        const ratio = missionState.progressRatio ?? clamp(cur / tot, 0, 1);
        this._setText(
          'missCount',
          this._els.missionCounter,
          `${formatNumber(cur)} / ${formatNumber(tot)} PT`
        );
        this._setStyle(
          'missFillW',
          this._els.missionFill,
          'width',
          `${(clamp(ratio, 0, 1) * 100).toFixed(1)}%`
        );
      } else {
        const cur = missionState.progressCurrent || 0;
        const tot = Math.max(1, missionState.progressTotal || 1);
        const ratio = missionState.progressRatio ?? clamp(cur / tot, 0, 1);
        this._setText('missCount', this._els.missionCounter, `${cur}/${tot}`);
        this._setStyle(
          'missFillW',
          this._els.missionFill,
          'width',
          `${(clamp(ratio, 0, 1) * 100).toFixed(1)}%`
        );
      }

      this._setClass('timerVis', this._els.timerPill, 'visible', true);
      this._setText('timerVal', this._els.timerVal, formatTimer(missionState.timeRemaining));
      const critical = missionState.type !== 'escape' && (missionState.timeRemaining ?? 99) <= 10;
      this._setClass('timerCrit', this._els.timerPill, 'critical', critical);

      if (missionState.targetPoint && playerState) {
        const dx = missionState.targetPoint.x - playerState.x;
        const dz = missionState.targetPoint.z - playerState.z;
        const dist = Math.hypot(dx, dz);

        const h = playerState.heading || 0;
        const fx = -Math.sin(h);
        const fz = -Math.cos(h);
        const rx = Math.cos(h);
        const rz = -Math.sin(h);

        const localForward = dx * fx + dz * fz;
        const localRight = dx * rx + dz * rz;
        const angleDeg = Math.atan2(localRight, localForward) * (180 / Math.PI);

        this._setClass('wpVis', this._els.waypointBox, 'visible', true);
        this._setStyle(
          'wpRot',
          this._els.waypointArrow,
          'transform',
          `rotate(${angleDeg.toFixed(1)}deg)`
        );
        this._setText('wpDist', this._els.waypointDist, `${Math.round(dist)}m`);
      } else {
        this._setClass('wpVis', this._els.waypointBox, 'visible', false);
      }
    } else {
      this._setStyle('freeDisp', this._els.freeroamBadge, 'display', 'flex');
      this._setStyle('missDisp', this._els.missionCard, 'display', 'none');
      this._setStyle('missPurDisp', this._els.missionPursuit, 'display', 'none');
      this._setClass('timerVis', this._els.timerPill, 'visible', false);
      this._setClass('timerCrit', this._els.timerPill, 'critical', false);
      this._setClass('wpVis', this._els.waypointBox, 'visible', false);
    }

    // 5. 2D Canvas Minimap
    this._renderMinimap(playerState, missionState, trafficVehicles, roadblocks, pedestrians);
  }

  _renderMinimap(playerState, missionState, trafficVehicles, roadblocks, pedestrians) {
    const ctx = this._mapCtx;
    if (!ctx) return;

    const size = this._mapSize;
    const pad = this._mapPad;
    const usable = size - pad * 2;
    const reduceMotion = Boolean(this._reducedMotionQuery?.matches);

    let scale;
    let toPxX;
    let toPxY;

    if (this._isLargeMap && playerState) {
      const halfSpan = this._radarHalfSpan || 220;
      const cx = playerState.x;
      const cz = playerState.z;
      scale = usable / (halfSpan * 2);
      const mid = size * 0.5;
      toPxX = (wx) => mid + (wx - cx) * scale;
      toPxY = (wz) => mid + (wz - cz) * scale;

      // Clear background and blit cropped region from high-res static map
      ctx.fillStyle = '#08111b';
      ctx.fillRect(0, 0, size, size);

      const sSize = this._staticMapSize || this._staticMap.width;
      const sPad = this._staticMapPad || 24;
      const sUsable = sSize - sPad * 2;
      const sScale = sUsable / (this._boundsHalf * 2);
      const sx = sPad + (cx - halfSpan + this._boundsHalf) * sScale;
      const sy = sPad + (cz - halfSpan + this._boundsHalf) * sScale;
      const sw = halfSpan * 2 * sScale;
      const sh = sw;

      ctx.save();
      ctx.beginPath();
      ctx.rect(pad, pad, usable, usable);
      ctx.clip();
      ctx.drawImage(this._staticMap, sx, sy, sw, sh, pad, pad, usable, usable);

      // Street name labels inside visible radar window (screen-space deduplicated for crispness)
      const labels = this._city?.roadLabels;
      if (Array.isArray(labels) && labels.length > 0) {
        ctx.font = '600 10px "Space Grotesk", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const placed = [];
        const minLabelDistX = 76;
        const minLabelDistY = 22;

        for (let i = 0; i < labels.length && placed.length < 7; i++) {
          const lb = labels[i];
          const lx = toPxX(lb.x);
          const ly = toPxY(lb.z);
          if (lx < pad + 32 || lx > size - pad - 32 || ly < pad + 18 || ly > size - pad - 32) {
            continue;
          }
          let overlaps = false;
          for (let j = 0; j < placed.length; j++) {
            if (
              Math.abs(lx - placed[j][0]) < minLabelDistX &&
              Math.abs(ly - placed[j][1]) < minLabelDistY
            ) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) continue;
          placed.push([lx, ly]);

          const shortName = lb.name.length > 18 ? `${lb.name.slice(0, 17)}…` : lb.name;
          const tw = ctx.measureText(shortName).width;
          ctx.fillStyle = 'rgba(5, 10, 22, 0.72)';
          ctx.fillRect(lx - tw * 0.5 - 4, ly - 7, tw + 8, 14);
          ctx.fillStyle = lb.priority >= 3 ? '#7ee8ff' : 'rgba(218, 232, 255, 0.85)';
          ctx.fillText(shortName, lx, ly + 0.5);
        }
      }

      // Landmarks (e.g. Chiesa di San Lorenzo) — deduplicated in screen space to prevent overlaps
      const landmarks = this._city?.landmarks;
      if (Array.isArray(landmarks) && landmarks.length > 0) {
        ctx.font = '700 10px "Space Grotesk", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const placedLm = [];
        for (let i = 0; i < landmarks.length; i++) {
          const lm = landmarks[i];
          const lx = toPxX(lm.x);
          const ly = toPxY(lm.z);
          if (lx < pad + 12 || lx > size - pad - 12 || ly < pad + 12 || ly > size - pad - 24) {
            continue;
          }
          let overlaps = false;
          for (let j = 0; j < placedLm.length; j++) {
            const prev = placedLm[j];
            if (
              (prev.cat === lm.cat && Math.hypot(lx - prev.lx, ly - prev.ly) < 42) ||
              (Math.abs(lx - prev.lx) < 64 && Math.abs(ly - prev.ly) < 18)
            ) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) continue;
          placedLm.push({ lx, ly, cat: lm.cat });

          // Golden landmark marker
          ctx.fillStyle = '#ffb800';
          ctx.beginPath();
          ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          const lbl = lm.name || 'Chiesa';
          const tw = ctx.measureText(lbl).width;
          ctx.fillStyle = 'rgba(24, 16, 6, 0.82)';
          ctx.fillRect(lx - tw * 0.5 - 5, ly - 19, tw + 10, 14);
          ctx.fillStyle = '#ffd56b';
          ctx.fillText(lbl, lx, ly - 11.5);
        }
      }
    } else {
      scale = usable / (this._boundsHalf * 2);
      toPxX = (v) => pad + (v + this._boundsHalf) * scale;
      toPxY = toPxX;
      // Blit pre-rendered static city grid
      ctx.drawImage(this._staticMap, 0, 0);
    }

    // 1. Pedestrians (tiny dots on sidewalks/crosswalks)
    if (Array.isArray(pedestrians) && pedestrians.length > 0) {
      ctx.fillStyle = 'rgba(220, 236, 255, 0.48)';
      ctx.beginPath();
      for (let i = 0; i < pedestrians.length; i++) {
        const p = pedestrians[i];
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
        const px = toPxX(p.x);
        const py = toPxY(p.z);
        if (px < pad - 4 || px > size - pad + 4 || py < pad - 4 || py > size - pad + 4) continue;
        ctx.moveTo(px + 1.45, py);
        ctx.arc(px, py, 1.45, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    // 2. Roadblocks (red tactical barricade bars)
    if (Array.isArray(roadblocks) && roadblocks.length > 0) {
      for (let i = 0; i < roadblocks.length; i++) {
        const rb = roadblocks[i];
        if (!rb || !Number.isFinite(rb.x) || !Number.isFinite(rb.z)) continue;
        const rx = toPxX(rb.x);
        const ry = toPxY(rb.z);
        if (rx < pad - 20 || rx > size - pad + 20 || ry < pad - 20 || ry > size - pad + 20)
          continue;
        const barW = Math.max(10, (rb.width || 14) * scale);
        const heading = rb.heading || 0;

        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(-heading);

        // Soft hazard halo
        ctx.fillStyle = 'rgba(255, 30, 66, 0.34)';
        ctx.fillRect(-barW * 0.5 - 2, -3.5, barW + 4, 7);

        // Crisp red barricade bar
        ctx.fillStyle = '#ff1e42';
        ctx.fillRect(-barW * 0.5, -1.8, barW, 3.6);

        // Amber end caps
        ctx.fillStyle = '#ffb800';
        ctx.fillRect(-barW * 0.5, -1.8, 2.5, 3.6);
        ctx.fillRect(barW * 0.5 - 2.5, -1.8, 2.5, 3.6);
        ctx.restore();
      }
    }

    // 3. AI Traffic & Police (with directional vision cone & red/blue pulse)
    if (Array.isArray(trafficVehicles)) {
      const flashRed = reduceMotion ? true : Math.floor(this._pulseTime * 9) % 2 === 0;
      for (let i = 0; i < trafficVehicles.length; i++) {
        const v = trafficVehicles[i];
        if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.z)) continue;
        const vx = toPxX(v.x);
        const vy = toPxY(v.z);
        if (vx < pad - 24 || vx > size - pad + 24 || vy < pad - 24 || vy > size - pad + 24)
          continue;

        if (isPoliceType(v.type)) {
          const heading = v.heading || 0;
          const pursuing = v.pursuing !== false;

          // Small police vision cone
          ctx.save();
          ctx.translate(vx, vy);
          ctx.rotate(-heading);
          const coneLen = 22;
          ctx.beginPath();
          ctx.moveTo(0, -2);
          ctx.lineTo(-9, -coneLen);
          ctx.lineTo(9, -coneLen);
          ctx.closePath();
          ctx.fillStyle = pursuing
            ? flashRed
              ? this._gradPoliceRed
              : this._gradPoliceBlue
            : this._gradPolicePatrol;
          ctx.fill();
          ctx.restore();

          // Pulsing red/blue beacon halo + dot
          ctx.save();
          ctx.beginPath();
          ctx.arc(vx, vy, 9.5, 0, Math.PI * 2);
          ctx.fillStyle = flashRed ? 'rgba(255, 30, 66, 0.34)' : 'rgba(30, 144, 255, 0.34)';
          ctx.fill();

          ctx.beginPath();
          ctx.arc(vx, vy, 4.6, 0, Math.PI * 2);
          ctx.fillStyle = flashRed ? '#ff1e42' : '#1e90ff';
          ctx.fill();

          if (reduceMotion) {
            ctx.beginPath();
            ctx.arc(vx + 2, vy, 2.2, 0, Math.PI * 2);
            ctx.fillStyle = '#1e90ff';
            ctx.fill();
          }
          ctx.restore();
        } else {
          ctx.fillStyle = 'rgba(190, 210, 245, 0.52)';
          ctx.beginPath();
          ctx.arc(vx, vy, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 4. Mission targets / beacons with smooth dual-wave pulse (clamped to radar edge if off-screen)
    if (missionState && Array.isArray(missionState.allTargets)) {
      const phase1 = reduceMotion ? 0.25 : (this._pulseTime * 1.15) % 1;
      const phase2 = reduceMotion ? 0.65 : (this._pulseTime * 1.15 + 0.5) % 1;
      const minEdge = pad + 8;
      const maxEdge = size - pad - 8;

      for (let i = 0; i < missionState.allTargets.length; i++) {
        const t = missionState.allTargets[i];
        if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.z)) continue;
        const rawTx = toPxX(t.x);
        const rawTy = toPxY(t.z);
        const isOffRadar =
          this._isLargeMap &&
          (rawTx < minEdge || rawTx > maxEdge || rawTy < minEdge || rawTy > maxEdge);
        const tx = isOffRadar ? Math.max(minEdge, Math.min(maxEdge, rawTx)) : rawTx;
        const ty = isOffRadar ? Math.max(minEdge, Math.min(maxEdge, rawTy)) : rawTy;

        let color = '#00f0ff';
        if (t.type === 'pickup') color = '#ff2a85';
        else if (t.type === 'extraction') color = '#39ff14';
        else if (t.type === 'next_checkpoint') color = 'rgba(155, 77, 255, 0.78)';

        const isSecondary = t.type === 'next_checkpoint';
        if (!isSecondary) {
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;

          ctx.beginPath();
          ctx.arc(tx, ty, 6 + phase1 * 12, 0, Math.PI * 2);
          ctx.globalAlpha = (1 - phase1) * 0.75;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(tx, ty, 6 + phase2 * 12, 0, Math.PI * 2);
          ctx.globalAlpha = (1 - phase2) * 0.65;
          ctx.stroke();
          ctx.restore();
        }

        ctx.beginPath();
        ctx.arc(tx, ty, isSecondary ? 3.8 : 5.8, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();

        if (!isSecondary) {
          ctx.beginPath();
          ctx.arc(tx, ty, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
        }
      }
    }

    // 5. Player trail & directional cone + chevron
    if (playerState) {
      if (this._trailCount > 1) {
        ctx.save();
        for (let i = 0; i < this._trailCount; i++) {
          const idx = (this._trailHead - 1 - i + TRAIL_MAX) % TRAIL_MAX;
          const pt = this._trail[idx];
          const alpha = (1 - i / this._trailCount) * 0.34;
          const radius = Math.max(1.2, 3.6 * (1 - i / this._trailCount));
          ctx.fillStyle = `rgba(0, 240, 255, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(toPxX(pt.x), toPxY(pt.z), radius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      const px = toPxX(playerState.x);
      const py = toPxY(playerState.z);
      const heading = playerState.heading || 0;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-heading);

      ctx.beginPath();
      ctx.moveTo(0, -2);
      ctx.lineTo(-14, -34);
      ctx.lineTo(14, -34);
      ctx.closePath();
      ctx.fillStyle = this._gradPlayerCone;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(7.5, 7.5);
      ctx.lineTo(0, 3.5);
      ctx.lineTo(-7.5, 7.5);
      ctx.closePath();
      ctx.fillStyle = '#00f0ff';
      ctx.shadowColor = '#00f0ff';
      ctx.shadowBlur = 11;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(3.5, 3);
      ctx.lineTo(0, 1);
      ctx.lineTo(-3.5, 3);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.shadowBlur = 0;
      ctx.fill();
      ctx.restore();
    }

    if (this._isLargeMap && playerState) {
      // Live current street name banner at bottom of radar
      this._streetQueryTimer = (this._streetQueryTimer || 0) - 0.016;
      if (this._streetQueryTimer <= 0 && typeof this._city?.getNearestRoadPoint === 'function') {
        this._streetQueryTimer = 0.25;
        const nearest = this._city.getNearestRoadPoint(playerState.x, playerState.z);
        this._currentStreetName = nearest?.streetName || this._city?.name || '';
      }

      if (this._currentStreetName) {
        ctx.font = '700 11px "Space Grotesk", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = this._currentStreetName.toUpperCase();
        const tw = Math.min(usable - 16, ctx.measureText(label).width + 16);
        const bx = size * 0.5 - tw * 0.5;
        const by = size - pad - 22;
        ctx.fillStyle = 'rgba(5, 10, 22, 0.86)';
        ctx.fillRect(bx, by, tw, 18);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, by + 0.5, tw - 1, 17);
        ctx.fillStyle = '#eaf6ff';
        ctx.fillText(label, size * 0.5, by + 9.5, usable - 22);
      }

      ctx.restore();
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(pad, pad, usable, usable);
    }
  }

  dispose() {
    this._clearAllTouchPointers();
    if (this._onClick) {
      this._container.removeEventListener('click', this._onClick);
    }
    const tc = this._els?.touchControls;
    if (tc) {
      if (this._onTouchPointerDown) tc.removeEventListener('pointerdown', this._onTouchPointerDown);
      if (this._onTouchPointerEnd) {
        tc.removeEventListener('lostpointercapture', this._onTouchPointerEnd);
      }
      if (this._onTouchContextMenu) tc.removeEventListener('contextmenu', this._onTouchContextMenu);
    }
    if (this._onTouchPointerEnd) {
      window.removeEventListener('pointerup', this._onTouchPointerEnd);
      window.removeEventListener('pointercancel', this._onTouchPointerEnd);
    }
    if (this._onTouchWindowBlur) window.removeEventListener('blur', this._onTouchWindowBlur);
    if (this._onTouchVisibility)
      document.removeEventListener('visibilitychange', this._onTouchVisibility);
    this._toasts = [];
    this._cache = Object.create(null);
    this._container.innerHTML = '';
  }
}
