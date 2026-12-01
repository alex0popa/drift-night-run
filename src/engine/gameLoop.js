/**
 * Fixed-clamp requestAnimationFrame loop with smoothed FPS tracking and clean pause handling.
 */
export class GameLoop {
  /**
   * @param {(dt: number, elapsed: number) => void} onUpdate
   * @param {(dt: number) => void} onRender
   */
  constructor(onUpdate, onRender) {
    this._onUpdate = onUpdate;
    this._onRender = onRender;

    this._running = false;
    this._paused = false;
    this._rafId = null;
    this._lastTime = 0;
    this._elapsed = 0;
    this._fps = 60;
    this._maxDt = 0.05;

    this._tick = this._tick.bind(this);
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._lastTime = performance.now();
    this._rafId = requestAnimationFrame(this._tick);
  }

  stop() {
    this._running = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  pause() {
    this._paused = true;
  }

  resume() {
    if (!this._paused) return;
    this._paused = false;
    this._lastTime = performance.now();
  }

  isPaused() {
    return this._paused;
  }

  isRunning() {
    return this._running;
  }

  getFPS() {
    return Math.round(this._fps);
  }

  _tick(now) {
    if (!this._running) return;
    this._rafId = requestAnimationFrame(this._tick);

    const rawDt = (now - this._lastTime) / 1000;
    this._lastTime = now;

    if (rawDt > 0.0001) {
      const instantFps = Math.min(240, 1 / rawDt);
      this._fps = this._fps * 0.9 + instantFps * 0.1;
    }

    const dt = Math.min(Math.max(rawDt, 0), this._maxDt);

    if (!this._paused) {
      this._elapsed += dt;
      if (this._onUpdate) {
        this._onUpdate(dt, this._elapsed);
      }
      if (this._onRender) {
        this._onRender(dt);
      }
    } else if (this._onRender) {
      // Keep rendering static/menu frame cleanly without advancing simulation
      this._onRender(0);
    }
  }
}
