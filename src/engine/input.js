/**
 * Keyboard InputManager with layout-independent e.code tracking,
 * just-pressed edge detection, semantic driving accessors, and blur safety.
 */

const PREVENT_DEFAULT_CODES = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const ACTION_BINDINGS = {
  interact: ['KeyE', 'Enter'],
  pause: ['Escape', 'KeyP'],
  camera: ['KeyC'],
  reset: ['KeyR'],
  mute: ['KeyM'],
  missions: ['KeyN', 'Tab'],
  cycleTime: ['KeyT'],
};

export class InputManager {
  constructor() {
    /** @type {Set<string>} */
    this._held = new Set();
    /** @type {Set<string>} */
    this._justPressed = new Set();
    /** @type {Set<string>} */
    this._virtualHeld = new Set();
    /** @type {boolean} */
    this._drivingActive = false;

    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onBlur = this._handleClear.bind(this);
    this._onVisibility = () => {
      if (document.hidden) this._handleClear();
    };

    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  _isEditableTarget(target) {
    if (!target || !(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  setDrivingActive(active) {
    this._drivingActive = Boolean(active);
  }

  _handleKeyDown(e) {
    if (this._isEditableTarget(e.target)) return;

    if (this._drivingActive && (PREVENT_DEFAULT_CODES.has(e.code) || e.code === 'Tab')) {
      e.preventDefault();
    }

    if (!this._held.has(e.code)) {
      this._justPressed.add(e.code);
    }
    this._held.add(e.code);
  }

  _handleKeyUp(e) {
    this._held.delete(e.code);
  }

  _handleClear() {
    this._held.clear();
    this._justPressed.clear();
    this._virtualHeld.clear();
  }

  /**
   * Set or release a virtual (touch) driving control.
   * @param {'left'|'right'|'throttle'|'brake'|'handbrake'|'nitro'} control
   * @param {boolean} pressed
   */
  setVirtualControl(control, pressed) {
    if (!control) return;
    if (pressed) {
      this._virtualHeld.add(control);
    } else {
      this._virtualHeld.delete(control);
    }
  }

  /** Release all active virtual (touch) controls. */
  clearVirtualControls() {
    this._virtualHeld.clear();
  }

  /**
   * @param {string} code - KeyboardEvent.code (e.g. 'KeyW', 'Space')
   */
  isDown(code) {
    return this._held.has(code);
  }

  /**
   * True only during the frame in which the key transitioned from up to down.
   * @param {string} code
   */
  wasJustPressed(code) {
    return this._justPressed.has(code);
  }

  /**
   * Check and consume a high-level action ('interact' | 'pause' | 'camera' | 'reset' | 'mute' | 'missions').
   * @param {string} action
   */
  consumeAction(action) {
    const codes = ACTION_BINDINGS[action];
    if (!codes) return false;
    for (let i = 0; i < codes.length; i++) {
      if (this._justPressed.has(codes[i])) {
        this._justPressed.delete(codes[i]);
        return true;
      }
    }
    return false;
  }

  /** 0..1 forward throttle */
  get throttle() {
    return this._held.has('KeyW') || this._held.has('ArrowUp') || this._virtualHeld.has('throttle')
      ? 1
      : 0;
  }

  /** 0..1 brake / reverse */
  get brake() {
    return this._held.has('KeyS') || this._held.has('ArrowDown') || this._virtualHeld.has('brake')
      ? 1
      : 0;
  }

  /**
   * Steering value in [-1, 1].
   * +1 = left (increases heading CCW in Three.js), -1 = right.
   */
  get steer() {
    const left =
      this._held.has('KeyA') || this._held.has('ArrowLeft') || this._virtualHeld.has('left')
        ? 1
        : 0;
    const right =
      this._held.has('KeyD') || this._held.has('ArrowRight') || this._virtualHeld.has('right')
        ? 1
        : 0;
    return left - right;
  }

  /** Handbrake / drift trigger */
  get handbrake() {
    return this._held.has('Space') || this._virtualHeld.has('handbrake');
  }

  /** Nitro boost trigger */
  get nitro() {
    return (
      this._held.has('ShiftLeft') || this._held.has('ShiftRight') || this._virtualHeld.has('nitro')
    );
  }

  /** Must be called once at the end of every update frame. */
  endFrame() {
    this._justPressed.clear();
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this._handleClear();
  }
}
