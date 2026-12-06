/**
 * Glassmorphism MenuManager: Editorial Title Screen with sky preview, Filterable Mission Selector,
 * Interactive Showroom Garage (6 cars sorted by price, +delta upgrades, live Paint Shop),
 * Pause Menu with Time-of-Day selector, Mission Result overlay, and Most Wanted BUSTED overlay.
 */

import {
  CAR_IDS,
  CAR_SPECS,
  LIVERIES,
  PAINT_FINISHES,
  PAINT_SWATCHES,
  TIME_MODES,
  UPGRADE_LABELS,
  UPGRADE_MAX_LEVEL,
  UPGRADE_STATS,
  computeEffectiveCarStats,
  createDefaultCustomization,
  isValidCarId,
} from '../engine/state.js';
import { MISSIONS, getNextMissionForMap } from '../missions/missionManager.js';
import { getAvailableMaps, getMapMeta } from '../world/maps/mapRegistry.js';

const SORTED_CAR_IDS = Object.freeze(
  [...CAR_IDS].sort((a, b) => (CAR_SPECS[a]?.price ?? 0) - (CAR_SPECS[b]?.price ?? 0))
);

const COLOR_SLOT_KEYS = Object.freeze({
  body: 'bodyColor',
  accent: 'accentColor',
  rims: 'rimColor',
});

const COLOR_SLOT_LABELS = Object.freeze({
  body: 'BODY PAINT',
  accent: 'ACCENT TRIM',
  rims: 'WHEEL RIMS',
});

const FILTER_OPTIONS = [
  { id: 'all', label: 'ALL' },
  { id: 'available', label: 'AVAILABLE' },
  { id: 'completed', label: 'COMPLETED' },
  { id: 'DELIVERY', label: 'DELIVERY' },
  { id: 'CHECKPOINT', label: 'CHECKPOINT' },
  { id: 'PICKUP', label: 'PICKUP' },
  { id: 'ESCAPE', label: 'ESCAPE' },
  { id: 'DRIFT', label: 'DRIFT' },
  { id: 'GAUNTLET', label: 'GAUNTLET' },
];

const HEAT_CHEVRON_SVG = `<svg viewBox="0 0 18 16" aria-hidden="true">
  <path fill="currentColor" d="M9 1l2.3 4.7 5.2.8-3.8 3.6.9 5.2L9 12.8 4.4 15.3l.9-5.2L1.5 6.5l5.2-.8L9 1z"/>
</svg>`;

function fmtNumber(n) {
  return Math.round(n || 0).toLocaleString('en-US');
}

function fmtTime(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '--:--';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

function fmtHourClock(hourFloat) {
  if (typeof hourFloat !== 'number' || !Number.isFinite(hourFloat)) return '';
  const wrapped = ((hourFloat % 24) + 24) % 24;
  const hh = Math.floor(wrapped);
  const mm = Math.floor((wrapped - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function intToHex(colorInt) {
  const safe = Number.isInteger(colorInt) ? Math.max(0, Math.min(0xffffff, colorInt)) : 0;
  return `#${safe.toString(16).padStart(6, '0')}`;
}

function hexToInt(hexStr) {
  if (typeof hexStr !== 'string') return null;
  const clean = hexStr.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return parseInt(clean, 16);
}

function getMissionCategoryBadge(m) {
  if (m.type === 'escape_delivery' || m.typeLabel === 'GAUNTLET') return 'GAUNTLET';
  if (m.type === 'delivery') return 'DELIVERY';
  if (m.type === 'checkpoint') return 'CHECKPOINT';
  if (m.type === 'pickup') return 'PICKUP';
  if (m.type === 'escape') return 'ESCAPE';
  if (m.type === 'drift') return 'DRIFT';
  return 'CONTRACT';
}

function getMissionTimeBadge(m) {
  if (typeof m.preferredTime !== 'number' || !Number.isFinite(m.preferredTime)) {
    return { key: 'DYNAMIC', label: 'DYNAMIC' };
  }
  const t = ((m.preferredTime % 24) + 24) % 24;
  const clock = fmtHourClock(t);
  if (t >= 4.5 && t < 7.5) return { key: 'DAWN', label: `DAWN · ${clock}` };
  if (t >= 7.5 && t < 16.5) return { key: 'DAY', label: `DAY · ${clock}` };
  if (t >= 16.5 && t < 20.5) return { key: 'SUNSET', label: `SUNSET · ${clock}` };
  return { key: 'NIGHT', label: `NIGHT · ${clock}` };
}

function computeGarageMetrics(spec, upgrades) {
  const stats = computeEffectiveCarStats(spec.id, upgrades);
  const { maxSpeed, acceleration, handling, nitroCapacity, armor } = stats;

  return {
    speedVal: Math.round(maxSpeed * 3.6),
    speedPct: Math.min(100, Math.round((maxSpeed / 88) * 100)),
    accelVal: Math.min(100, Math.round((acceleration / 52) * 100)),
    accelPct: Math.min(100, Math.round((acceleration / 52) * 100)),
    handlingVal: Math.min(100, Math.round((handling / 1.72) * 100)),
    handlingPct: Math.min(100, Math.round((handling / 1.72) * 100)),
    nitroVal: Math.round(nitroCapacity),
    nitroPct: Math.min(100, Math.round((nitroCapacity / 225) * 100)),
    armorVal: Math.round(armor),
    armorPct: Math.min(100, Math.round((armor / 265) * 100)),
  };
}

export class MenuManager {
  /**
   * @param {HTMLElement} containerEl
   * @param {import('../engine/eventBus.js').EventBus} eventBus
   * @param {import('../engine/state.js').GameState} gameState
   */
  constructor(containerEl, eventBus, gameState) {
    this._container = containerEl;
    this._bus = eventBus;
    this._state = gameState;

    this._currentScreen = 'none';
    this._screenData = null;
    this._garageCarId = gameState?.getSnapshot()?.selectedCar || 'specter';
    this._garageTab = 'upgrades'; // 'upgrades' | 'paint'
    this._missionFilter = 'all';
    this._timeInfo = null;
    this._localTimeMode = gameState?.getSnapshot()?.settings?.timeMode || 'auto';
    this._hoverUpgradeStat = null;
    this._lastColorEmit = { carId: '', slot: '', value: -1 };

    this._onClick = this._handleClick.bind(this);
    this._onInput = this._handleInput.bind(this);
    this._onChange = this._handleChange.bind(this);
    this._onMouseOver = this._handleMouseOver.bind(this);
    this._onMouseOut = this._handleMouseOut.bind(this);
    this._onFocusIn = this._handleFocusIn.bind(this);
    this._onFocusOut = this._handleFocusOut.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);

    this._container.addEventListener('click', this._onClick);
    this._container.addEventListener('input', this._onInput);
    this._container.addEventListener('change', this._onChange);
    this._container.addEventListener('mouseover', this._onMouseOver);
    this._container.addEventListener('mouseout', this._onMouseOut);
    this._container.addEventListener('focusin', this._onFocusIn);
    this._container.addEventListener('focusout', this._onFocusOut);
    window.addEventListener('keydown', this._onKeyDown);
  }

  /**
   * Updates sky/time telemetry displayed on Title and Pause screens without rebuilding DOM.
   * @param {{ formatted?: string, phase?: string, mode?: string, nightFactor?: number }} timeInfo
   */
  setTimeInfo(timeInfo) {
    this._timeInfo = timeInfo || null;
    if (timeInfo?.mode && TIME_MODES.includes(String(timeInfo.mode).toLowerCase())) {
      this._localTimeMode = String(timeInfo.mode).toLowerCase();
    }
    if (this._currentScreen === 'title' || this._currentScreen === 'pause') {
      this._syncTimeInfoInPlace();
    }
  }

  _syncTimeInfoInPlace() {
    const timeMeta = this._getActiveTimeMeta();
    const clockEl = this._container.querySelector('[data-sky-clock]');
    if (clockEl) {
      clockEl.textContent =
        clockEl.dataset.skyClock === 'pause'
          ? `${timeMeta.formatted} · ${timeMeta.phase}`
          : `SKY · ${timeMeta.formatted}`;
    }
    const modeBtns = this._container.querySelectorAll('.time-seg-btn[data-mode]');
    for (let i = 0; i < modeBtns.length; i++) {
      const btn = modeBtns[i];
      btn.classList.toggle('active', btn.dataset.mode === timeMeta.mode);
    }
  }

  _getActiveTimeMeta() {
    const src = this._screenData?.timeInfo || this._timeInfo;
    const snapMode = this._state?.getSnapshot()?.settings?.timeMode;
    const rawMode = String(src?.mode || snapMode || this._localTimeMode || 'auto').toLowerCase();
    const mode = TIME_MODES.includes(rawMode) ? rawMode : 'auto';
    const formatted =
      src?.formatted || (mode === 'day' ? '13:00' : mode === 'sunset' ? '18:25' : '22:00');
    const phase = String(src?.phase || mode).toUpperCase();
    return { mode, formatted, phase };
  }

  _getCustomization(carId) {
    if (typeof this._state?.getCustomization === 'function') {
      return this._state.getCustomization(carId);
    }
    return createDefaultCustomization(carId);
  }

  _isCustomizationModified(carId, custom) {
    const def = createDefaultCustomization(carId);
    return (
      custom.bodyColor !== def.bodyColor ||
      custom.accentColor !== def.accentColor ||
      custom.rimColor !== def.rimColor ||
      custom.finish !== def.finish ||
      custom.livery !== def.livery ||
      Boolean(custom.underglow) !== Boolean(def.underglow)
    );
  }

  getCurrentScreen() {
    return this._currentScreen;
  }

  showScreen(screenName, data = null) {
    this._currentScreen = screenName || 'none';
    this._screenData = data;
    this._hoverUpgradeStat = null;

    if (data?.timeInfo) {
      this._timeInfo = data.timeInfo;
      if (data.timeInfo.mode && TIME_MODES.includes(String(data.timeInfo.mode).toLowerCase())) {
        this._localTimeMode = String(data.timeInfo.mode).toLowerCase();
      }
    }

    if (this._currentScreen === 'garage') {
      const snap = this._state.getSnapshot();
      if (!isValidCarId(this._garageCarId)) {
        this._garageCarId = snap.selectedCar || 'specter';
      }
    }

    this.refresh();
  }

  refresh() {
    if (this._currentScreen === 'none') {
      this._container.innerHTML = '';
      return;
    }

    switch (this._currentScreen) {
      case 'title':
        this._renderTitle();
        break;
      case 'missions':
        this._renderMissions();
        break;
      case 'garage':
        if (!this._trySyncGarageInPlace()) {
          this._renderGarage();
        }
        break;
      case 'pause':
        this._renderPause();
        break;
      case 'result':
        this._renderResult();
        break;
      case 'busted':
        this._renderBusted();
        break;
      default:
        this._container.innerHTML = '';
        break;
    }
  }

  _handleKeyDown(e) {
    if (this._currentScreen !== 'garage') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const target = e.target;
    if (target instanceof HTMLElement) {
      const tag = target.tagName;
      if (
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable ||
        (tag === 'INPUT' &&
          target.type !== 'color' &&
          target.type !== 'button' &&
          target.type !== 'checkbox')
      ) {
        return;
      }
    }

    if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      e.preventDefault();
      const idx = SORTED_CAR_IDS.indexOf(this._garageCarId);
      const baseIdx = idx >= 0 ? idx : 0;
      const step = e.code === 'ArrowLeft' ? -1 : 1;
      const nextId =
        SORTED_CAR_IDS[(baseIdx + step + SORTED_CAR_IDS.length) % SORTED_CAR_IDS.length];
      this._selectGarageCar(nextId);
      return;
    }

    if (e.code === 'Tab') {
      e.preventDefault();
      this._switchGarageTab(this._garageTab === 'upgrades' ? 'paint' : 'upgrades', true);
    }
  }

  _selectGarageCar(carId) {
    if (!isValidCarId(carId)) return;
    this._garageCarId = carId;
    this._hoverUpgradeStat = null;
    this._lastColorEmit = { carId: '', slot: '', value: -1 };

    if (this._state.isCarOwned(carId)) {
      this._bus?.emit('ui:selectCar', { carId });
    } else {
      this._bus?.emit('ui:previewCar', { carId });
    }

    // Only re-render if synchronous refresh from main.js didn't already update for carId
    const panel = this._container.querySelector('.garage-panel');
    if (!panel || panel.dataset.garageCarId !== carId) {
      this._renderGarage();
    }
  }

  _switchGarageTab(tab, moveFocus = false) {
    const normalized = tab === 'paint' ? 'paint' : 'upgrades';
    if (this._garageTab === normalized && this._container.querySelector('.garage-panel')) {
      return;
    }
    this._garageTab = normalized;
    this._hoverUpgradeStat = null;
    this._renderGarage();
    if (moveFocus) {
      const activeBtn = this._container.querySelector(`.garage-mode-tab[data-tab="${normalized}"]`);
      if (activeBtn instanceof HTMLElement) {
        activeBtn.focus();
      }
    }
  }

  _emitCustomize(carId, partial) {
    if (!carId || !partial || typeof partial !== 'object') return;
    this._bus?.emit('ui:customizeCar', { carId, customization: partial });
    this._syncPaintControls(carId, partial);
  }

  _handleInput(e) {
    if (this._currentScreen !== 'garage') return;
    const inputEl = e.target.closest('[data-color-input]');
    if (!inputEl) return;

    const slot = inputEl.dataset.colorInput;
    const key =
      typeof slot === 'string' && Object.hasOwn(COLOR_SLOT_KEYS, slot)
        ? COLOR_SLOT_KEYS[slot]
        : null;
    const carId = this._garageCarId;
    if (!key || !this._state.isCarOwned(carId)) return;

    const colorInt = hexToInt(inputEl.value);
    if (colorInt === null) return;

    this._lastColorEmit = { carId, slot, value: colorInt };
    this._emitCustomize(carId, { [key]: colorInt });
  }

  _handleChange(e) {
    if (this._currentScreen !== 'garage') return;
    const inputEl = e.target.closest('[data-color-input]');
    if (!inputEl) return;

    const slot = inputEl.dataset.colorInput;
    const key =
      typeof slot === 'string' && Object.hasOwn(COLOR_SLOT_KEYS, slot)
        ? COLOR_SLOT_KEYS[slot]
        : null;
    const carId = this._garageCarId;
    if (!key || !this._state.isCarOwned(carId)) return;

    const colorInt = hexToInt(inputEl.value);
    if (colorInt === null) return;

    if (
      this._lastColorEmit.carId === carId &&
      this._lastColorEmit.slot === slot &&
      this._lastColorEmit.value === colorInt
    ) {
      return;
    }

    this._lastColorEmit = { carId, slot, value: colorInt };
    this._emitCustomize(carId, { [key]: colorInt });
  }

  _handleMouseOver(e) {
    if (this._currentScreen !== 'garage') return;
    const card = e.target.closest('[data-upgrade-stat]');
    const stat = card ? card.dataset.upgradeStat : null;
    if (stat && stat !== this._hoverUpgradeStat) {
      this._hoverUpgradeStat = stat;
      this._updateGaragePreview();
    }
  }

  _handleMouseOut(e) {
    if (this._currentScreen !== 'garage' || !this._hoverUpgradeStat) return;
    const fromCard = e.target.closest('[data-upgrade-stat]');
    const toCard =
      e.relatedTarget instanceof Element ? e.relatedTarget.closest('[data-upgrade-stat]') : null;
    if (fromCard && fromCard !== toCard) {
      this._hoverUpgradeStat = toCard ? toCard.dataset.upgradeStat : null;
      this._updateGaragePreview();
    }
  }

  _handleFocusIn(e) {
    if (this._currentScreen !== 'garage') return;
    const card = e.target.closest('[data-upgrade-stat]');
    const stat = card ? card.dataset.upgradeStat : null;
    if (stat && stat !== this._hoverUpgradeStat) {
      this._hoverUpgradeStat = stat;
      this._updateGaragePreview();
    }
  }

  _handleFocusOut(e) {
    if (this._currentScreen !== 'garage' || !this._hoverUpgradeStat) return;
    const fromCard = e.target.closest('[data-upgrade-stat]');
    const toCard =
      e.relatedTarget instanceof Element ? e.relatedTarget.closest('[data-upgrade-stat]') : null;
    if (fromCard && fromCard !== toCard) {
      this._hoverUpgradeStat = toCard ? toCard.dataset.upgradeStat : null;
      this._updateGaragePreview();
    }
  }

  _handleClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;

    switch (action) {
      case 'freeroam':
        this._bus?.emit('ui:freeRoam');
        break;
      case 'open-screen': {
        const screen = btn.dataset.screen;
        if (screen === 'garage') {
          this._garageCarId = this._state.getSnapshot().selectedCar || 'specter';
        }
        this._bus?.emit('ui:openScreen', { screen });
        break;
      }
      case 'filter-missions': {
        this._missionFilter = btn.dataset.filter || 'all';
        this._renderMissions();
        break;
      }
      case 'start-mission': {
        const missionId = btn.dataset.missionId;
        if (missionId) {
          this._bus?.emit('ui:startMission', { missionId });
        }
        break;
      }
      case 'resume':
        this._bus?.emit('ui:resume');
        break;
      case 'restart-mission':
        this._bus?.emit('ui:restartMission');
        break;
      case 'abort-mission':
        this._bus?.emit('ui:abortMission');
        break;
      case 'garage-tab': {
        this._selectGarageCar(btn.dataset.carId);
        break;
      }
      case 'garage-step-car': {
        const dir = Number(btn.dataset.dir) < 0 ? -1 : 1;
        const idx = SORTED_CAR_IDS.indexOf(this._garageCarId);
        const baseIdx = idx >= 0 ? idx : 0;
        const nextId =
          SORTED_CAR_IDS[(baseIdx + dir + SORTED_CAR_IDS.length) % SORTED_CAR_IDS.length];
        this._selectGarageCar(nextId);
        break;
      }
      case 'garage-subtab': {
        this._switchGarageTab(btn.dataset.tab, false);
        break;
      }
      case 'select-car': {
        const carId = btn.dataset.carId;
        if (carId) {
          this._bus?.emit('ui:selectCar', { carId });
        }
        break;
      }
      case 'buy-car': {
        const carId = btn.dataset.carId;
        if (carId) {
          this._bus?.emit('ui:buyCar', { carId });
        }
        break;
      }
      case 'upgrade-car': {
        const carId = btn.dataset.carId;
        const stat = btn.dataset.stat;
        if (carId && stat) {
          this._bus?.emit('ui:upgradeCar', { carId, stat });
        }
        break;
      }
      case 'paint-swatch': {
        const carId = this._garageCarId;
        if (!this._state.isCarOwned(carId)) break;
        const slot = btn.dataset.slot;
        const key =
          typeof slot === 'string' && Object.hasOwn(COLOR_SLOT_KEYS, slot)
            ? COLOR_SLOT_KEYS[slot]
            : null;
        const colorInt = Number(btn.dataset.color);
        if (key && Number.isInteger(colorInt) && colorInt >= 0 && colorInt <= 0xffffff) {
          this._emitCustomize(carId, { [key]: colorInt });
        }
        break;
      }
      case 'paint-finish': {
        const carId = this._garageCarId;
        if (!this._state.isCarOwned(carId)) break;
        const finish = btn.dataset.finish;
        if (PAINT_FINISHES.includes(finish)) {
          this._emitCustomize(carId, { finish });
        }
        break;
      }
      case 'paint-livery': {
        const carId = this._garageCarId;
        if (!this._state.isCarOwned(carId)) break;
        const livery = btn.dataset.livery;
        if (LIVERIES.includes(livery)) {
          this._emitCustomize(carId, { livery });
        }
        break;
      }
      case 'paint-underglow': {
        const carId = this._garageCarId;
        if (!this._state.isCarOwned(carId)) break;
        const curr = this._getCustomization(carId);
        const nextVal = !curr.underglow;
        this._emitCustomize(carId, { underglow: nextVal });
        break;
      }
      case 'reset-customization': {
        const carId = this._garageCarId;
        if (!this._state.isCarOwned(carId)) break;
        this._lastColorEmit = { carId: '', slot: '', value: -1 };
        this._bus?.emit('ui:resetCustomization', { carId });
        this._syncPaintControls(carId, createDefaultCustomization(carId));
        break;
      }
      case 'toggle-mute':
        this._bus?.emit('ui:toggleMute');
        break;
      case 'set-quality': {
        const quality = btn.dataset.quality;
        if (quality) {
          this._bus?.emit('ui:setQuality', { quality });
        }
        break;
      }
      case 'cycle-time': {
        const curIdx = TIME_MODES.indexOf(this._localTimeMode);
        this._localTimeMode = TIME_MODES[(curIdx + 1) % TIME_MODES.length];
        if (this._timeInfo) {
          this._timeInfo = { ...this._timeInfo, mode: this._localTimeMode };
        }
        this._bus?.emit('ui:cycleTime');
        if (this._currentScreen === 'title' || this._currentScreen === 'pause') {
          this._syncTimeInfoInPlace();
        }
        break;
      }
      case 'set-time-mode': {
        const mode = String(btn.dataset.mode || '').toLowerCase();
        if (TIME_MODES.includes(mode)) {
          this._localTimeMode = mode;
          if (this._timeInfo) {
            this._timeInfo = { ...this._timeInfo, mode };
          }
          this._bus?.emit('ui:setTimeMode', { mode });
          if (this._currentScreen === 'title' || this._currentScreen === 'pause') {
            this._syncTimeInfoInPlace();
          }
        }
        break;
      }
      case 'select-map': {
        const mapId = String(btn.dataset.mapId || '');
        if (mapId) {
          this._bus?.emit('ui:selectMap', { mapId });
        }
        break;
      }
      default:
        break;
    }
  }

  _renderTitle() {
    const snap = this._state.getSnapshot();
    const car = CAR_SPECS[snap.selectedCar] || CAR_SPECS.specter;
    const activeMap = getMapMeta(snap.selectedMap);
    const availableMaps = getAvailableMaps();
    const mapMissions = MISSIONS.filter((m) => (m.mapId || 'neon_city') === activeMap.id);
    const completed = mapMissions.filter((m) => snap.completedMissions.includes(m.id)).length;
    const totalMissions = mapMissions.length;
    const timeMeta = this._getActiveTimeMeta();

    const modeButtonsHtml = TIME_MODES.map(
      (m) => `
      <button
        type="button"
        class="time-seg-btn ${timeMeta.mode === m ? 'active' : ''}"
        data-action="set-time-mode"
        data-mode="${m}"
      >${m.toUpperCase()}</button>
    `
    ).join('');

    const mapButtonsHtml = availableMaps
      .map(
        (mp) => `
      <button
        type="button"
        class="time-seg-btn ${activeMap.id === mp.id ? 'active' : ''}"
        data-action="select-map"
        data-map-id="${escapeHtml(mp.id)}"
        title="${escapeHtml(mp.description)}"
      >${escapeHtml(mp.name)} · ${escapeHtml(mp.sizeLabel)}</button>
    `
      )
      .join('');

    this._container.innerHTML = `
      <div class="menu-overlay title-screen">
        <div class="title-block">
          <div class="title-eyebrow">OPEN-CITY STREET RACING · ${escapeHtml(activeMap.region.toUpperCase())}</div>
          <h1 class="title-logo">
            NEON DRIFT
            <span>NIGHT RUN</span>
          </h1>
          <p class="title-desc">
            ${escapeHtml(activeMap.description)}
          </p>

          <div class="glass-panel title-pilot-bar">
            <div class="stat-chip credits" style="padding:0">
              <span class="stat-chip-label">CR</span>
              <span class="mono stat-chip-val">${fmtNumber(snap.credits)}</span>
            </div>
            <div class="stat-chip rep" style="padding:0">
              <span class="stat-chip-label">REP</span>
              <span class="mono stat-chip-val">${fmtNumber(snap.reputation)}</span>
            </div>
            <div class="stat-chip" style="padding:0">
              <span class="stat-chip-label">RIDE</span>
              <span class="mono">${escapeHtml(car.name)}</span>
            </div>
            <div class="stat-chip" style="padding:0">
              <span class="stat-chip-label">MISSIONS</span>
              <span class="mono" style="color:var(--lime)">${completed}/${totalMissions}</span>
            </div>
          </div>

          <div class="glass-panel title-sky-bar">
            <span class="stat-chip-label" style="padding:0 6px;letter-spacing:0.12em">MAP</span>
            <div class="time-seg-group" role="group" aria-label="Select Map">
              ${mapButtonsHtml}
            </div>
          </div>

          <div class="glass-panel title-sky-bar">
            <button type="button" class="btn btn-sm" data-action="cycle-time" title="Cycle Time of Day (T)">
              <span data-sky-clock="title">SKY · ${escapeHtml(timeMeta.formatted)}</span>
            </button>
            <div class="time-seg-group" role="group" aria-label="Time of Day">
              ${modeButtonsHtml}
            </div>
          </div>

          <div class="title-actions">
            <button type="button" class="btn btn-primary btn-lg" data-action="freeroam">
              PLAY / FREE ROAM
            </button>
            <button type="button" class="btn btn-accent btn-lg" data-action="open-screen" data-screen="missions">
              MISSIONS (${completed}/${totalMissions})
            </button>
            <button type="button" class="btn btn-lg" data-action="open-screen" data-screen="garage">
              GARAGE
            </button>
          </div>

          <div class="title-controls">
            <span class="key-hint"><span class="kbd">W A S D</span> Drive</span>
            <span class="key-hint"><span class="kbd">SPACE</span> Drift</span>
            <span class="key-hint"><span class="kbd">SHIFT</span> Nitro</span>
            <span class="key-hint"><span class="kbd">T</span> Sky Cycle</span>
            <span class="key-hint"><span class="kbd">C</span> Camera</span>
            <span class="key-hint"><span class="kbd">M</span> Audio</span>
          </div>
        </div>
      </div>
    `;
  }

  _renderMissions() {
    const snap = this._state.getSnapshot();
    const allMissions = Array.isArray(this._screenData?.missions)
      ? this._screenData.missions
      : MISSIONS.map((m) => ({
          ...m,
          unlocked: snap.reputation >= m.repRequired,
          completed: snap.completedMissions.includes(m.id),
          bestTime: snap.bestTimes[m.id] ?? null,
        }));

    const completedCount = allMissions.filter((m) => m.completed).length;

    const filtered = allMissions.filter((m) => {
      if (this._missionFilter === 'all') return true;
      if (this._missionFilter === 'available') return m.unlocked;
      if (this._missionFilter === 'completed') return m.completed;
      return getMissionCategoryBadge(m) === this._missionFilter;
    });

    const filtersHtml = FILTER_OPTIONS.map((opt) => {
      const label = opt.id === 'all' ? `ALL (${allMissions.length})` : opt.label;
      return `
        <button
          type="button"
          class="filter-pill ${this._missionFilter === opt.id ? 'active' : ''}"
          data-action="filter-missions"
          data-filter="${opt.id}"
        >${label}</button>
      `;
    }).join('');

    const cardsHtml =
      filtered.length > 0
        ? filtered
            .map((m) => {
              const lockedClass = m.unlocked ? '' : 'locked';
              const doneClass = m.completed ? 'completed' : '';
              const catBadge = getMissionCategoryBadge(m);
              const timeBadge = getMissionTimeBadge(m);
              const policeCount = m.policeCount ?? m.patrolCount ?? 0;

              const specs = [`${m.timeLimit}s`];
              if (m.type === 'drift') {
                specs.push(`${fmtNumber(m.targetDriftScore || 2500)} PT`);
              } else if (m.type === 'checkpoint') {
                specs.push(`${m.targets.length} GATES`);
              } else if (m.type === 'pickup' || m.type === 'escape_delivery') {
                specs.push(`${m.targets.length} CORES`);
              } else if (m.type === 'delivery' && m.targets.length > 1) {
                specs.push(`${m.targets.length} DROPS`);
              }

              const specsHtml = [
                ...specs.map((s) => `<span class="mission-spec-pill">${escapeHtml(s)}</span>`),
                policeCount > 0
                  ? `<span class="mission-spec-pill is-police">${policeCount} NCPD</span>`
                  : '',
              ].join('');

              const bestHtml = m.bestTime
                ? `<span class="mission-best">BEST ${fmtTime(m.bestTime)}</span>`
                : `<span class="mono" style="color:var(--text-dim)">${m.timeLimit}s LIMIT</span>`;

              const actionBtn = m.unlocked
                ? `<button type="button" class="btn btn-primary btn-sm" data-action="start-mission" data-mission-id="${escapeHtml(m.id)}">
                ${m.completed ? 'REPLAY CONTRACT' : 'LAUNCH MISSION'}
              </button>`
                : `<button type="button" class="btn btn-sm" disabled>
                LOCKED · ${m.repRequired} REP
              </button>`;

              return `
            <article class="mission-item ${lockedClass} ${doneClass}">
              <div>
                <div class="mission-item-top">
                  <div class="mission-badges-left">
                    <span class="badge badge-type-${escapeHtml(catBadge)}">${escapeHtml(catBadge)}</span>
                    <span class="badge badge-time-${escapeHtml(timeBadge.key)}">${escapeHtml(timeBadge.label)}</span>
                  </div>
                  <span class="badge badge-diff-${escapeHtml(m.difficulty)}">${escapeHtml(m.difficulty)}</span>
                </div>
                <h3>
                  <span>${escapeHtml(m.title)}</span>
                  ${m.completed ? '<span class="mission-done-tag">✓ DONE</span>' : ''}
                </h3>
                <p class="mission-item-desc">${escapeHtml(m.description)}</p>
                <div class="mission-specs-row">${specsHtml}</div>
              </div>
              <div>
                <div class="mission-meta">
                  <div class="mission-rewards">
                    <span class="reward-cr">+${fmtNumber(m.rewardCredits)} CR</span>
                    <span class="reward-rep">+${m.rewardRep} REP</span>
                  </div>
                  ${bestHtml}
                </div>
                <div style="margin-top:10px;display:grid">${actionBtn}</div>
              </div>
            </article>
          `;
            })
            .join('')
        : `<div class="glass-panel" style="grid-column:1/-1;padding:28px;text-align:center;color:var(--text-muted)">
          No contracts match the selected filter.
        </div>`;

    this._container.innerHTML = `
      <div class="menu-overlay with-scrim">
        <section class="glass-panel-strong missions-panel">
          <header class="panel-header">
            <div class="panel-title-group">
              <h2>CITY CONTRACTS</h2>
              <p>Complete street contracts across day, sunset, and night to earn Credits & unlock higher-tier runs.</p>
            </div>
            <div class="panel-header-right">
              <div class="glass-panel stat-chip credits">
                <span class="stat-chip-label">CR</span>
                <span class="mono stat-chip-val">${fmtNumber(snap.credits)}</span>
              </div>
              <div class="glass-panel stat-chip rep">
                <span class="stat-chip-label">REP</span>
                <span class="mono stat-chip-val">${fmtNumber(snap.reputation)}</span>
              </div>
              <button type="button" class="btn btn-sm" data-action="open-screen" data-screen="garage">GARAGE</button>
              <button type="button" class="btn btn-sm" data-action="freeroam">FREE ROAM</button>
              <button type="button" class="btn btn-sm" data-action="open-screen" data-screen="title">BACK</button>
            </div>
          </header>

          <div class="mission-filters">
            <div class="filter-pills">${filtersHtml}</div>
            <span class="mono missions-progress-pill">${completedCount}/${allMissions.length} COMPLETED</span>
          </div>

          <div class="missions-grid">
            ${cardsHtml}
          </div>
        </section>
      </div>
    `;
  }

  _getGarageStatRowsData(carId, hoverStat = null) {
    const spec = isValidCarId(carId) ? CAR_SPECS[carId] : CAR_SPECS.specter;
    const up = this._state.getUpgrades(carId);
    const base = computeGarageMetrics(spec, { engine: 0, handling: 0, nitro: 0, armor: 0 });
    const curr = computeGarageMetrics(spec, up);

    const nextUp = { ...up };
    const canPreview = Boolean(hoverStat && (up[hoverStat] ?? 0) < UPGRADE_MAX_LEVEL);
    if (canPreview) {
      nextUp[hoverStat] = (nextUp[hoverStat] ?? 0) + 1;
    }
    const next = computeGarageMetrics(spec, nextUp);

    return [
      {
        key: 'speed',
        label: 'Top Speed',
        basePct: base.speedPct,
        currPct: curr.speedPct,
        nextPct: next.speedPct,
        val: curr.speedVal,
        installedDelta: curr.speedVal - base.speedVal,
        previewDelta: next.speedVal - curr.speedVal,
      },
      {
        key: 'accel',
        label: 'Accel',
        basePct: base.accelPct,
        currPct: curr.accelPct,
        nextPct: next.accelPct,
        val: curr.accelVal,
        installedDelta: curr.accelVal - base.accelVal,
        previewDelta: next.accelVal - curr.accelVal,
      },
      {
        key: 'handling',
        label: 'Handling',
        basePct: base.handlingPct,
        currPct: curr.handlingPct,
        nextPct: next.handlingPct,
        val: curr.handlingVal,
        installedDelta: curr.handlingVal - base.handlingVal,
        previewDelta: next.handlingVal - curr.handlingVal,
      },
      {
        key: 'nitro',
        label: 'Nitro',
        basePct: base.nitroPct,
        currPct: curr.nitroPct,
        nextPct: next.nitroPct,
        val: curr.nitroVal,
        installedDelta: curr.nitroVal - base.nitroVal,
        previewDelta: next.nitroVal - curr.nitroVal,
      },
      {
        key: 'armor',
        label: 'Chassis',
        basePct: base.armorPct,
        currPct: curr.armorPct,
        nextPct: next.armorPct,
        val: curr.armorVal,
        installedDelta: curr.armorVal - base.armorVal,
        previewDelta: next.armorVal - curr.armorVal,
      },
    ];
  }

  _updateGaragePreview() {
    const rows = this._getGarageStatRowsData(this._garageCarId, this._hoverUpgradeStat);
    for (const r of rows) {
      const baseEl = this._container.querySelector(`[data-stat-base="${r.key}"]`);
      const bonusEl = this._container.querySelector(`[data-stat-bonus="${r.key}"]`);
      const valEl = this._container.querySelector(`[data-stat-val="${r.key}"]`);
      const deltaEl = this._container.querySelector(`[data-stat-delta="${r.key}"]`);
      if (!bonusEl || !deltaEl) continue;

      if (baseEl) baseEl.style.width = `${r.basePct}%`;
      if (valEl) valEl.textContent = String(r.val);

      const targetPct = r.previewDelta > 0 ? r.nextPct : r.currPct;
      const bonusWidth = Math.max(0, targetPct - r.basePct);
      bonusEl.style.left = `${r.basePct}%`;
      bonusEl.style.width = `${bonusWidth}%`;

      if (r.previewDelta > 0) {
        deltaEl.textContent = `+${r.previewDelta}`;
        deltaEl.classList.remove('is-empty');
      } else if (r.installedDelta > 0) {
        deltaEl.textContent = `+${r.installedDelta}`;
        deltaEl.classList.remove('is-empty');
      } else {
        deltaEl.textContent = '—';
        deltaEl.classList.add('is-empty');
      }
    }
  }

  _syncPaintControls(carId, overridePartial = null) {
    const panel = this._container.querySelector('.garage-panel');
    if (!panel || this._currentScreen !== 'garage' || this._garageTab !== 'paint') return;

    const custom = { ...this._getCustomization(carId), ...(overridePartial || {}) };

    for (const [slot, key] of Object.entries(COLOR_SLOT_KEYS)) {
      const currentInt = custom[key];
      const hex = intToHex(currentInt);

      const readout = panel.querySelector(`[data-color-hex="${slot}"]`);
      if (readout) readout.textContent = hex.toUpperCase();

      const swatches = panel.querySelectorAll(`[data-action="paint-swatch"][data-slot="${slot}"]`);
      let matchedSwatch = false;
      swatches.forEach((el) => {
        const isActive = Number(el.dataset.color) === currentInt;
        if (isActive) matchedSwatch = true;
        el.classList.toggle('active', isActive);
        el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });

      const customWrap = panel.querySelector(`[data-custom-wrap="${slot}"]`);
      if (customWrap) customWrap.classList.toggle('active', !matchedSwatch);

      const colorInput = panel.querySelector(`[data-color-input="${slot}"]`);
      if (colorInput && document.activeElement !== colorInput) {
        colorInput.value = hex;
      }

      const customDot = panel.querySelector(`[data-custom-dot="${slot}"]`);
      if (customDot) {
        customDot.style.background = !matchedSwatch ? hex : '';
      }
    }

    panel.querySelectorAll('[data-action="paint-finish"]').forEach((el) => {
      const isActive = el.dataset.finish === custom.finish;
      el.classList.toggle('active', isActive);
      el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    panel.querySelectorAll('[data-action="paint-livery"]').forEach((el) => {
      const isActive = el.dataset.livery === custom.livery;
      el.classList.toggle('active', isActive);
      el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    const underglowBtn = panel.querySelector('[data-action="paint-underglow"]');
    if (underglowBtn) {
      underglowBtn.setAttribute('aria-checked', custom.underglow ? 'true' : 'false');
    }

    const resetBtn = panel.querySelector('[data-action="reset-customization"]');
    if (resetBtn) {
      resetBtn.disabled = !this._isCustomizationModified(carId, custom);
    }

    // Update car selector color dot in place
    const activeTabDot = panel.querySelector(`.car-tab[data-car-id="${carId}"] .car-tab-dot`);
    if (activeTabDot) {
      activeTabDot.style.background = intToHex(custom.bodyColor);
      activeTabDot.style.boxShadow = `0 0 6px ${intToHex(custom.accentColor)}`;
    }
  }

  _trySyncGarageInPlace() {
    const panel = this._container.querySelector('.garage-panel');
    if (!panel) return false;
    const carId = this._garageCarId;
    const owned = this._state.isCarOwned(carId);
    if (
      panel.dataset.garageCarId !== carId ||
      panel.dataset.garageTab !== this._garageTab ||
      panel.dataset.garageOwned !== (owned ? '1' : '0')
    ) {
      return false;
    }

    const snap = this._state.getSnapshot();
    const spec = isValidCarId(carId) ? CAR_SPECS[carId] : CAR_SPECS.specter;
    const equipped = snap.selectedCar === carId;

    const crEl = panel.querySelector('[data-garage-credits]');
    if (crEl) crEl.textContent = fmtNumber(snap.credits);
    const repEl = panel.querySelector('[data-garage-rep]');
    if (repEl) repEl.textContent = fmtNumber(snap.reputation);

    // Update car tabs
    for (const id of SORTED_CAR_IDS) {
      const c = CAR_SPECS[id];
      const isOwned = this._state.isCarOwned(id);
      const isEq = snap.selectedCar === id;
      const tabEl = panel.querySelector(`.car-tab[data-car-id="${id}"]`);
      if (!tabEl) continue;

      tabEl.classList.toggle('active', id === carId);
      tabEl.classList.toggle('is-equipped', isEq);
      tabEl.classList.toggle('is-owned', isOwned && !isEq);
      tabEl.classList.toggle('is-locked', !isOwned);
      tabEl.setAttribute('aria-pressed', id === carId ? 'true' : 'false');

      const statusEl = tabEl.querySelector('.car-tab-status');
      if (statusEl) {
        statusEl.textContent = isEq
          ? 'EQUIPPED'
          : isOwned
            ? 'OWNED'
            : snap.reputation < c.repRequired
              ? `LOCKED · ${c.repRequired} REP`
              : `${fmtNumber(c.price)} CR`;
      }

      const dotEl = tabEl.querySelector('.car-tab-dot');
      if (dotEl) {
        const cust = isOwned ? this._getCustomization(id) : null;
        const bodyHex = intToHex(cust ? cust.bodyColor : c.bodyColor);
        const accHex = intToHex(cust ? cust.accentColor : c.accentColor);
        dotEl.style.background = bodyHex;
        dotEl.style.boxShadow = `0 0 6px ${accHex}`;
      }
    }

    // Update status pill & primary CTA
    const pillEl = panel.querySelector('[data-garage-status-pill]');
    if (pillEl) {
      pillEl.className = `car-status-pill ${equipped ? 'is-equipped' : owned ? 'is-owned' : 'is-locked'}`;
      pillEl.textContent = equipped
        ? 'EQUIPPED'
        : owned
          ? 'OWNED'
          : snap.reputation < spec.repRequired
            ? `LOCKED · ${spec.repRequired} REP · ${fmtNumber(spec.price)} CR`
            : `LOCKED · ${fmtNumber(spec.price)} CR`;
    }

    const ctaWrap = panel.querySelector('[data-garage-primary-cta]');
    if (ctaWrap) {
      ctaWrap.innerHTML = this._buildGaragePrimaryButtonHtml(carId, spec, owned, equipped);
    }

    this._updateGaragePreview();

    if (this._garageTab === 'upgrades') {
      const up = this._state.getUpgrades(carId);
      for (const stat of UPGRADE_STATS) {
        const card = panel.querySelector(`.upgrade-card[data-upgrade-stat="${stat}"]`);
        if (!card) continue;
        const lvl = up[stat] ?? 0;
        const check = this._state.canUpgrade(carId, stat);
        const lvEl = card.querySelector('[data-upgrade-level]');
        if (lvEl) lvEl.textContent = `LV ${lvl}/${UPGRADE_MAX_LEVEL}`;
        const pips = card.querySelectorAll('.pip');
        pips.forEach((pip, idx) => pip.classList.toggle('filled', idx < lvl));
        const btn = card.querySelector('[data-action="upgrade-car"]');
        if (btn) {
          btn.disabled = !check.ok;
          btn.className = `btn btn-sm ${check.ok ? 'btn-primary' : ''}`;
          if (lvl >= UPGRADE_MAX_LEVEL) {
            btn.textContent = 'MAXED';
          } else {
            const cost = this._state.getUpgradeCost(carId, stat);
            btn.textContent = owned ? `UPGRADE · ${fmtNumber(cost)} CR` : 'OWN CAR FIRST';
          }
        }
      }
    } else if (owned) {
      this._syncPaintControls(carId);
    }

    return true;
  }

  _buildGaragePrimaryButtonHtml(carId, spec, owned, equipped) {
    if (owned) {
      return equipped
        ? `<button type="button" class="btn btn-primary" data-action="freeroam">DRIVE THIS CAR</button>`
        : `<button type="button" class="btn btn-primary" data-action="select-car" data-car-id="${carId}">EQUIP VEHICLE</button>`;
    }
    const check = this._state.canBuyCar(carId);
    const label = check.ok
      ? `PURCHASE · ${fmtNumber(spec.price)} CR`
      : `${check.reason.toUpperCase()} (${fmtNumber(spec.price)} CR)`;
    return `
      <button type="button" class="btn btn-amber" data-action="buy-car" data-car-id="${carId}" ${check.ok ? '' : 'disabled'}>
        ${escapeHtml(label)}
      </button>
    `;
  }

  _buildColorSlotHtml(slot, currentInt) {
    const swatches = PAINT_SWATCHES[slot] || [];
    const hex = intToHex(currentInt);
    const label = COLOR_SLOT_LABELS[slot] || slot.toUpperCase();
    const isPreset = swatches.includes(currentInt);

    const swatchesHtml = swatches
      .map((swatchInt) => {
        const swatchHex = intToHex(swatchInt);
        const active = swatchInt === currentInt;
        return `
        <button
          type="button"
          class="paint-swatch-btn ${active ? 'active' : ''}"
          data-action="paint-swatch"
          data-slot="${slot}"
          data-color="${swatchInt}"
          style="background:${swatchHex}"
          aria-label="${escapeHtml(label)} color ${swatchHex.toUpperCase()}"
          aria-pressed="${active ? 'true' : 'false'}"
          title="${swatchHex.toUpperCase()}"
        ></button>
      `;
      })
      .join('');

    return `
      <div class="paint-group">
        <div class="paint-group-header">
          <span class="paint-group-label">${escapeHtml(label)}</span>
          <span class="paint-hex-readout" data-color-hex="${slot}">${hex.toUpperCase()}</span>
        </div>
        <div class="swatch-grid">
          ${swatchesHtml}
          <label class="paint-custom-wrap ${!isPreset ? 'active' : ''}" data-custom-wrap="${slot}" title="Pick custom ${escapeHtml(label.toLowerCase())}">
            <span class="paint-custom-dot" data-custom-dot="${slot}" ${!isPreset ? `style="background:${hex}"` : ''}></span>
            <span>CUSTOM</span>
            <input
              type="color"
              class="paint-color-input"
              data-color-input="${slot}"
              value="${hex}"
              aria-label="Custom ${escapeHtml(label.toLowerCase())} color"
            />
          </label>
        </div>
      </div>
    `;
  }

  _buildPaintShopHtml(carId, spec, owned) {
    if (!owned) {
      const snap = this._state.getSnapshot();
      const check = this._state.canBuyCar(carId);
      const repNeeded = Math.max(0, spec.repRequired - snap.reputation);
      const repNote =
        repNeeded > 0
          ? `Earn ${fmtNumber(repNeeded)} more REP (${spec.repRequired} REP required)`
          : `Unlock requirement met (${spec.repRequired} REP)`;

      return `
        <div class="garage-tab-panel" role="tabpanel" id="garage-tabpanel-paint" aria-labelledby="garage-tab-paint">
          <div class="paint-locked-teaser">
            <span class="paint-locked-eyebrow">PAINT SHOP LOCKED</span>
            <h4 class="paint-locked-title">Buy ${escapeHtml(spec.name)} to Customize</h4>
            <p class="paint-locked-desc">
              Purchase this vehicle to unlock full custom paint swatches, custom hex picker,
              5 surface finishes (gloss, metallic, matte, pearl, chrome), 5 racing liveries, and neon underglow.
            </p>
            <div class="mono" style="font-size:0.72rem;color:var(--amber)">
              ${escapeHtml(repNote)} · ${fmtNumber(spec.price)} CR
            </div>
            ${
              check.ok
                ? `<button type="button" class="btn btn-amber btn-sm" style="margin-top:4px" data-action="buy-car" data-car-id="${carId}">
                    PURCHASE NOW · ${fmtNumber(spec.price)} CR
                  </button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    const custom = this._getCustomization(carId);
    const modified = this._isCustomizationModified(carId, custom);

    const finishesHtml = PAINT_FINISHES.map((fin) => {
      const active = fin === custom.finish;
      return `
        <button
          type="button"
          class="paint-chip ${active ? 'active' : ''}"
          data-action="paint-finish"
          data-finish="${fin}"
          aria-pressed="${active ? 'true' : 'false'}"
        >${fin.toUpperCase()}</button>
      `;
    }).join('');

    const liveriesHtml = LIVERIES.map((liv) => {
      const active = liv === custom.livery;
      return `
        <button
          type="button"
          class="paint-chip ${active ? 'active' : ''}"
          data-action="paint-livery"
          data-livery="${liv}"
          aria-pressed="${active ? 'true' : 'false'}"
        >${liv.toUpperCase()}</button>
      `;
    }).join('');

    return `
      <div class="garage-tab-panel" role="tabpanel" id="garage-tabpanel-paint" aria-labelledby="garage-tab-paint">
        <div class="paint-shop">
          ${this._buildColorSlotHtml('body', custom.bodyColor)}
          ${this._buildColorSlotHtml('accent', custom.accentColor)}
          ${this._buildColorSlotHtml('rims', custom.rimColor)}

          <div class="paint-group">
            <div class="paint-group-header">
              <span class="paint-group-label">FINISH</span>
            </div>
            <div class="chip-row" role="group" aria-label="Paint finish">
              ${finishesHtml}
            </div>
          </div>

          <div class="paint-group">
            <div class="paint-group-header">
              <span class="paint-group-label">LIVERY</span>
            </div>
            <div class="chip-row" role="group" aria-label="Livery pattern">
              ${liveriesHtml}
            </div>
          </div>

          <div class="paint-footer-row">
            <button
              type="button"
              class="toggle-switch"
              role="switch"
              aria-checked="${custom.underglow ? 'true' : 'false'}"
              data-action="paint-underglow"
            >
              <span class="toggle-track" aria-hidden="true"><span class="toggle-thumb"></span></span>
              <span>NEON UNDERGLOW</span>
            </button>

            <button
              type="button"
              class="btn btn-sm"
              data-action="reset-customization"
              ${modified ? '' : 'disabled'}
            >RESET STOCK</button>
          </div>
        </div>
      </div>
    `;
  }

  _buildUpgradesTabHtml(carId, owned, up) {
    const boostHints = {
      engine: '+9% SPD · +11% ACC',
      handling: '+10% GRIP · +9% DRIFT',
      nitro: '+18% CAP · +4% BOOST',
      armor: '+20% CHASSIS',
    };

    const upgradesHtml = UPGRADE_STATS.map((stat) => {
      const lvl = up[stat] ?? 0;
      const check = this._state.canUpgrade(carId, stat);
      const pips = Array.from(
        { length: UPGRADE_MAX_LEVEL },
        (_, idx) => `<span class="pip ${idx < lvl ? 'filled' : ''}"></span>`
      ).join('');

      let btnText = 'MAXED';
      if (lvl < UPGRADE_MAX_LEVEL) {
        const cost = this._state.getUpgradeCost(carId, stat);
        btnText = owned ? `UPGRADE · ${fmtNumber(cost)} CR` : 'OWN CAR FIRST';
      }

      return `
        <div class="upgrade-card" data-upgrade-stat="${stat}">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <span class="upgrade-name">${escapeHtml(UPGRADE_LABELS[stat])}</span>
            <span class="mono" data-upgrade-level style="font-size:0.68rem;color:var(--cyan)">LV ${lvl}/${UPGRADE_MAX_LEVEL}</span>
          </div>
          <div class="upgrade-boost-hint">${lvl < UPGRADE_MAX_LEVEL ? boostHints[stat] : 'MAX TIER INSTALLED'}</div>
          <div class="upgrade-pips">${pips}</div>
          <button
            type="button"
            class="btn btn-sm ${check.ok ? 'btn-primary' : ''}"
            data-action="upgrade-car"
            data-car-id="${carId}"
            data-stat="${stat}"
            ${check.ok ? '' : 'disabled'}
          >${btnText}</button>
        </div>
      `;
    }).join('');

    return `
      <div class="garage-tab-panel" role="tabpanel" id="garage-tabpanel-upgrades" aria-labelledby="garage-tab-upgrades">
        <div class="upgrade-section-title">
          <span>PERFORMANCE UPGRADES</span>
          <span class="mono" style="color:var(--emerald);font-size:0.64rem">+DELTA ON HOVER</span>
        </div>
        <div class="upgrade-grid">${upgradesHtml}</div>
      </div>
    `;
  }

  _renderGarage() {
    const prevPanel = this._container.querySelector('.garage-panel');
    const preserveScroll =
      prevPanel && prevPanel.dataset.garageCarId === this._garageCarId ? prevPanel.scrollTop : 0;

    const snap = this._state.getSnapshot();
    const carId = isValidCarId(this._garageCarId) ? this._garageCarId : 'specter';
    this._garageCarId = carId;

    const spec = CAR_SPECS[carId];
    const owned = this._state.isCarOwned(carId);
    const equipped = snap.selectedCar === carId;
    const up = this._state.getUpgrades(carId);
    const carIndex = Math.max(0, SORTED_CAR_IDS.indexOf(carId));

    const tabsHtml = SORTED_CAR_IDS.map((id) => {
      const c = CAR_SPECS[id];
      const isOwned = this._state.isCarOwned(id);
      const isEq = snap.selectedCar === id;
      const cust = isOwned ? this._getCustomization(id) : null;
      const dotBg = intToHex(cust ? cust.bodyColor : c.bodyColor);
      const dotGlow = intToHex(cust ? cust.accentColor : c.accentColor);

      const status = isEq
        ? 'EQUIPPED'
        : isOwned
          ? 'OWNED'
          : snap.reputation < c.repRequired
            ? `LOCKED · ${c.repRequired} REP`
            : `${fmtNumber(c.price)} CR`;

      const stateClass = isEq ? 'is-equipped' : isOwned ? 'is-owned' : 'is-locked';
      const ariaState = isEq
        ? 'Equipped'
        : isOwned
          ? 'Owned'
          : `Locked, ${c.repRequired} REP, ${fmtNumber(c.price)} CR`;

      return `
        <button
          type="button"
          class="car-tab ${id === carId ? 'active' : ''} ${stateClass}"
          data-action="garage-tab"
          data-car-id="${id}"
          aria-pressed="${id === carId ? 'true' : 'false'}"
          aria-label="${escapeHtml(c.name)} — ${escapeHtml(ariaState)}"
        >
          <span class="car-tab-top">
            <span class="car-tab-dot" style="background:${dotBg};box-shadow:0 0 6px ${dotGlow}"></span>
            <span class="car-tab-name">${escapeHtml(c.name.split(' ')[0])}</span>
          </span>
          <span class="car-tab-status">${status}</span>
        </button>
      `;
    }).join('');

    let statusPillHtml = '';
    if (equipped) {
      statusPillHtml = `<span class="car-status-pill is-equipped" data-garage-status-pill>EQUIPPED</span>`;
    } else if (owned) {
      statusPillHtml = `<span class="car-status-pill is-owned" data-garage-status-pill>OWNED</span>`;
    } else if (snap.reputation < spec.repRequired) {
      statusPillHtml = `<span class="car-status-pill is-locked" data-garage-status-pill>LOCKED · ${spec.repRequired} REP · ${fmtNumber(spec.price)} CR</span>`;
    } else {
      statusPillHtml = `<span class="car-status-pill is-locked" data-garage-status-pill>LOCKED · ${fmtNumber(spec.price)} CR</span>`;
    }

    const primaryBtnHtml = this._buildGaragePrimaryButtonHtml(carId, spec, owned, equipped);

    const statRows = this._getGarageStatRowsData(carId, this._hoverUpgradeStat);
    const statsHtml = statRows
      .map((r) => {
        const bonusPct = Math.max(0, (r.previewDelta > 0 ? r.nextPct : r.currPct) - r.basePct);
        const deltaNum = r.previewDelta > 0 ? r.previewDelta : r.installedDelta;
        const deltaText = deltaNum > 0 ? `+${deltaNum}` : '—';
        return `
        <div class="stat-bar-row">
          <span class="stat-bar-label">${escapeHtml(r.label)}</span>
          <div class="stat-bar-track">
            <div class="stat-bar-base" data-stat-base="${r.key}" style="width:${r.basePct}%"></div>
            <div class="stat-bar-bonus" data-stat-bonus="${r.key}" style="left:${r.basePct}%;width:${bonusPct}%"></div>
          </div>
          <span class="stat-bar-val" data-stat-val="${r.key}">${r.val}</span>
          <span class="stat-bar-delta ${deltaNum > 0 ? '' : 'is-empty'}" data-stat-delta="${r.key}">${deltaText}</span>
        </div>
      `;
      })
      .join('');

    const subTabContentHtml =
      this._garageTab === 'paint'
        ? this._buildPaintShopHtml(carId, spec, owned)
        : this._buildUpgradesTabHtml(carId, owned, up);

    this._container.innerHTML = `
      <div class="menu-overlay garage-screen">
        <div class="garage-viewport-hud" aria-hidden="true">
          <div class="garage-showroom-eyebrow">SHOWROOM FLOOR · ${carIndex + 1}/${SORTED_CAR_IDS.length}</div>
          <div class="garage-showroom-name">${escapeHtml(spec.name)}</div>
          <div class="garage-keys-strip">
            <span class="key-hint"><span class="kbd">←</span><span class="kbd">→</span> Switch Car</span>
            <span class="key-hint"><span class="kbd">TAB</span> Upgrades / Paint</span>
            <span class="key-hint"><span class="kbd">ESC</span> Exit</span>
          </div>
        </div>

        <aside
          class="glass-panel-strong garage-panel"
          data-garage-car-id="${escapeHtml(carId)}"
          data-garage-tab="${escapeHtml(this._garageTab)}"
          data-garage-owned="${owned ? '1' : '0'}"
          aria-label="Neon Garage"
        >
          <header class="panel-header" style="padding-bottom:10px">
            <div class="panel-title-group">
              <h2 style="font-size:1.24rem">NEON GARAGE</h2>
              <p>Live 3D tuning &amp; custom paint shop</p>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <div class="glass-panel stat-chip credits">
                <span class="stat-chip-label">CR</span>
                <span class="mono stat-chip-val" data-garage-credits>${fmtNumber(snap.credits)}</span>
              </div>
              <div class="glass-panel stat-chip rep">
                <span class="stat-chip-label">REP</span>
                <span class="mono stat-chip-val" data-garage-rep>${fmtNumber(snap.reputation)}</span>
              </div>
            </div>
          </header>

          <div class="car-selector-bar">
            <button
              type="button"
              class="car-nav-btn"
              data-action="garage-step-car"
              data-dir="-1"
              aria-label="Previous car"
              title="Previous Car (←)"
            >‹</button>
            <div class="car-selector-meta">
              <span>FLEET <span class="mono">${carIndex + 1}/${SORTED_CAR_IDS.length}</span></span>
              <span>·</span>
              <span>SORTED BY PRICE</span>
            </div>
            <button
              type="button"
              class="car-nav-btn"
              data-action="garage-step-car"
              data-dir="1"
              aria-label="Next car"
              title="Next Car (→)"
            >›</button>
          </div>

          <div class="car-tabs" role="group" aria-label="Vehicle selector">${tabsHtml}</div>

          <div>
            <div class="car-info-head">
              <div>
                <div class="car-tagline">${escapeHtml(spec.tagline)}</div>
                <h3>${escapeHtml(spec.name)}</h3>
              </div>
              ${statusPillHtml}
            </div>
            <p class="car-desc" style="margin-top:4px">${escapeHtml(spec.description)}</p>
          </div>

          <div class="stats-list">${statsHtml}</div>

          <div style="display:grid" data-garage-primary-cta>${primaryBtnHtml}</div>

          <div class="garage-mode-tabs" role="tablist" aria-label="Garage sections">
            <button
              type="button"
              id="garage-tab-upgrades"
              class="garage-mode-tab ${this._garageTab === 'upgrades' ? 'active' : ''}"
              role="tab"
              aria-selected="${this._garageTab === 'upgrades' ? 'true' : 'false'}"
              aria-controls="garage-tabpanel-upgrades"
              data-action="garage-subtab"
              data-tab="upgrades"
            >
              <span>UPGRADES</span>
            </button>
            <button
              type="button"
              id="garage-tab-paint"
              class="garage-mode-tab ${this._garageTab === 'paint' ? 'active' : ''}"
              role="tab"
              aria-selected="${this._garageTab === 'paint' ? 'true' : 'false'}"
              aria-controls="garage-tabpanel-paint"
              data-action="garage-subtab"
              data-tab="paint"
            >
              <span>PAINT SHOP</span>
            </button>
          </div>

          ${subTabContentHtml}

          <div class="garage-nav-footer">
            <button type="button" class="btn btn-accent" data-action="open-screen" data-screen="missions">MISSIONS</button>
            <button type="button" class="btn" data-action="open-screen" data-screen="title">TITLE</button>
          </div>
        </aside>
      </div>
    `;

    if (preserveScroll > 0) {
      const nextPanel = this._container.querySelector('.garage-panel');
      if (nextPanel) nextPanel.scrollTop = preserveScroll;
    }
  }

  _renderPause() {
    const snap = this._state.getSnapshot();
    const inMission = Boolean(this._screenData?.inMission);
    const muted = Boolean(snap.settings?.muted);
    const quality = snap.settings?.quality === 'medium' ? 'medium' : 'high';
    const nextQuality = quality === 'high' ? 'medium' : 'high';
    const timeMeta = this._getActiveTimeMeta();

    const timeModeBtns = TIME_MODES.map(
      (m) => `
      <button
        type="button"
        class="time-seg-btn ${timeMeta.mode === m ? 'active' : ''}"
        data-action="set-time-mode"
        data-mode="${m}"
      >${m.toUpperCase()}</button>
    `
    ).join('');

    this._container.innerHTML = `
      <div class="menu-overlay with-scrim">
        <section class="glass-panel-strong center-card">
          <h2>PAUSED</h2>

          <div class="pause-actions">
            <button type="button" class="btn btn-primary" data-action="resume">RESUME DRIVE</button>
            ${inMission ? `<button type="button" class="btn btn-amber" data-action="restart-mission">RESTART MISSION</button>` : ''}
            ${inMission ? `<button type="button" class="btn btn-danger" data-action="abort-mission">ABORT TO FREE ROAM</button>` : ''}
            <button type="button" class="btn btn-accent" data-action="open-screen" data-screen="missions">MISSION SELECT</button>
            <button type="button" class="btn" data-action="open-screen" data-screen="garage">GARAGE & UPGRADES</button>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px">
            <div class="settings-row settings-row-col">
              <div class="settings-row-top">
                <span>Time of Day</span>
                <span class="mono" data-sky-clock="pause" style="font-size:0.75rem;color:var(--cyan)">${escapeHtml(timeMeta.formatted)} · ${escapeHtml(timeMeta.phase)}</span>
              </div>
              <div class="time-mode-selector" role="group" aria-label="Sky Time Mode">
                ${timeModeBtns}
              </div>
            </div>

            <div class="settings-row">
              <span>Synthesizer Audio</span>
              <button type="button" class="btn btn-sm ${muted ? '' : 'btn-primary'}" data-action="toggle-mute">
                ${muted ? 'MUTED' : 'ENABLED'}
              </button>
            </div>

            <div class="settings-row">
              <span>Graphics Quality</span>
              <button type="button" class="btn btn-sm" data-action="set-quality" data-quality="${nextQuality}">
                ${quality.toUpperCase()}
              </button>
            </div>
          </div>

          <button type="button" class="btn btn-sm" data-action="open-screen" data-screen="title">
            RETURN TO TITLE
          </button>
        </section>
      </div>
    `;
  }

  _renderResult() {
    const d = this._screenData || {};
    const success = Boolean(d.success);
    const mission = d.mission || {};
    const snap = this._state.getSnapshot();

    const nextMission = mission.id ? getNextMissionForMap(mission.id, snap.reputation) : null;

    const driftMetricHtml =
      mission.type === 'drift' && typeof d.driftScore === 'number'
        ? `
        <div class="result-metric" style="grid-column: 1 / -1">
          <span class="result-metric-label">DRIFT SCORE ACHIEVED</span>
          <span class="result-metric-val" style="color:var(--magenta)">${fmtNumber(d.driftScore)} PT</span>
        </div>
      `
        : '';

    const metricsHtml = success
      ? `
        <div class="result-metrics">
          <div class="result-metric">
            <span class="result-metric-label">CLEAR TIME ${d.isNewBest ? '★ NEW BEST' : ''}</span>
            <span class="result-metric-val" style="color:var(--cyan)">${fmtTime(d.elapsedTime)}</span>
          </div>
          <div class="result-metric">
            <span class="result-metric-label">CREDITS EARNED</span>
            <span class="result-metric-val" style="color:var(--amber)">+${fmtNumber(d.creditsEarned)} CR</span>
          </div>
          <div class="result-metric">
            <span class="result-metric-label">REPUTATION</span>
            <span class="result-metric-val" style="color:var(--lime)">+${fmtNumber(d.repEarned)} REP</span>
          </div>
          <div class="result-metric">
            <span class="result-metric-label">DRIFT / TIME BONUS</span>
            <span class="result-metric-val">+${fmtNumber((d.driftBonus || 0) + (d.timeBonus || 0))} CR</span>
          </div>
          ${driftMetricHtml}
        </div>
      `
      : `
        <div class="result-metrics">
          <div class="result-metric" style="grid-column: 1 / -1">
            <span class="result-metric-label">FAILURE REASON</span>
            <span class="result-metric-val" style="color:var(--danger)">${escapeHtml(d.reason || 'MISSION FAILED')}</span>
          </div>
        </div>
      `;

    this._container.innerHTML = `
      <div class="menu-overlay with-scrim">
        <section class="glass-panel-strong center-card result-card ${success ? 'result-win' : 'result-fail'}">
          <div>
            <div class="result-status">${success ? 'CONTRACT COMPLETED' : 'CONTRACT FAILED'}</div>
            <h2 style="margin-top:6px">${escapeHtml(mission.title || 'NIGHT RUN')}</h2>
          </div>

          ${metricsHtml}

          <div class="result-actions">
            ${
              success && nextMission
                ? `<button type="button" class="btn btn-primary" data-action="start-mission" data-mission-id="${escapeHtml(nextMission.id)}">NEXT MISSION</button>`
                : `<button type="button" class="btn btn-primary" data-action="restart-mission">RETRY</button>`
            }
            <button type="button" class="btn btn-accent" data-action="open-screen" data-screen="missions">MISSIONS</button>
            <button type="button" class="btn" data-action="open-screen" data-screen="garage">GARAGE</button>
            <button type="button" class="btn" data-action="freeroam">FREE ROAM</button>
          </div>
        </section>
      </div>
    `;
  }

  _renderBusted() {
    const d = this._screenData || {};
    const level = Math.max(0, Math.min(5, Math.round(d.level ?? 0)));
    const fine = Math.max(0, Math.round(d.fine ?? 0));
    const snap = this._state.getSnapshot();

    const starsHtml = Array.from(
      { length: 5 },
      (_, idx) => `
      <span class="mw-star ${idx < level ? 'is-active' : ''}">
        ${HEAT_CHEVRON_SVG}
      </span>
    `
    ).join('');

    this._container.innerHTML = `
      <div class="menu-overlay busted-overlay" role="dialog" aria-modal="true" aria-labelledby="busted-title">
        <section class="glass-panel-strong center-card busted-card">
          <div>
            <div class="busted-eyebrow">NCPD INTERCEPT · IMPOUND NOTICE</div>
            <h2 id="busted-title" class="busted-stamp">BUSTED</h2>
            <p class="busted-sub">
              Your vehicle was boxed in by pursuit units. Impound release fee settled from street credits.
            </p>
          </div>

          <div class="busted-heat-row" aria-label="Heat level ${level} of 5">
            <span class="mw-heat-label">HEAT ${level}</span>
            <span class="mw-stars">${starsHtml}</span>
          </div>

          <div class="result-metrics">
            <div class="result-metric">
              <span class="result-metric-label">IMPOUND FINE</span>
              <span class="result-metric-val" style="color:var(--danger)">-${fmtNumber(fine)} CR</span>
            </div>
            <div class="result-metric">
              <span class="result-metric-label">REMAINING CREDITS</span>
              <span class="result-metric-val" style="color:var(--amber)">${fmtNumber(snap.credits)} CR</span>
            </div>
          </div>

          <div class="busted-actions">
            <button type="button" class="btn btn-primary btn-lg busted-continue-btn" data-action="freeroam">
              CONTINUE
            </button>
            <button type="button" class="btn btn-accent" data-action="open-screen" data-screen="garage">
              GARAGE
            </button>
            <button type="button" class="btn" data-action="open-screen" data-screen="title">
              MAIN MENU
            </button>
          </div>
        </section>
      </div>
    `;
  }

  dispose() {
    if (this._onClick) this._container.removeEventListener('click', this._onClick);
    if (this._onInput) this._container.removeEventListener('input', this._onInput);
    if (this._onChange) this._container.removeEventListener('change', this._onChange);
    if (this._onMouseOver) this._container.removeEventListener('mouseover', this._onMouseOver);
    if (this._onMouseOut) this._container.removeEventListener('mouseout', this._onMouseOut);
    if (this._onFocusIn) this._container.removeEventListener('focusin', this._onFocusIn);
    if (this._onFocusOut) this._container.removeEventListener('focusout', this._onFocusOut);
    if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
    this._container.innerHTML = '';
  }
}
