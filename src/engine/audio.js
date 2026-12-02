/**
 * 100% Procedural Web Audio API Synthesizer for NEON DRIFT: NIGHT RUN.
 * Zero external audio files. Safely unlocks on the first user gesture.
 */
export class AudioManager {
  constructor(initialMuted = false, masterVolume = 0.7) {
    this._ctx = null;
    this._masterGain = null;
    this._muted = Boolean(initialMuted);
    this._masterVolume = Math.max(0, Math.min(1, masterVolume));
    this._initialized = false;
    this._noiseBuffer = null;

    // Continuous loop nodes
    this._engine = null;
    this._drift = null;
    this._nitro = null;
    this._siren = null;

    // Auto-unlock on first user gesture
    this._onFirstGesture = () => {
      this.unlock();
    };
    window.addEventListener('pointerdown', this._onFirstGesture, { once: true, passive: true });
    window.addEventListener('keydown', this._onFirstGesture, { once: true, passive: true });
  }

  unlock() {
    if (this._initialized) {
      if (this._ctx && this._ctx.state === 'suspended') {
        this._ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this._ctx = new AudioCtx();
      this._masterGain = this._ctx.createGain();
      this._masterGain.gain.value = this._muted ? 0 : this._masterVolume;
      this._masterGain.connect(this._ctx.destination);

      this._noiseBuffer = this._createNoiseBuffer(2.0);
      this._initEngineNodes();
      this._initDriftNodes();
      this._initNitroNodes();
      this._initSirenNodes();

      this._initialized = true;
      if (this._ctx.state === 'suspended') {
        this._ctx.resume().catch(() => {});
      }
    } catch (err) {
      console.warn('[AudioManager] Web Audio init failed:', err);
      if (this._ctx) {
        try {
          this._ctx.close();
        } catch (_) {
          // ignore close errors on partially initialized context
        }
      }
      this._ctx = null;
      this._masterGain = null;
      this._initialized = false;
    }
  }

  _createNoiseBuffer(seconds) {
    const sampleRate = this._ctx.sampleRate;
    const length = Math.floor(sampleRate * seconds);
    const buffer = this._ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  _initEngineNodes() {
    const ctx = this._ctx;
    const oscMain = ctx.createOscillator();
    oscMain.type = 'sawtooth';
    oscMain.frequency.value = 55;

    const oscSub = ctx.createOscillator();
    oscSub.type = 'triangle';
    oscSub.frequency.value = 27.5;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 240;
    filter.Q.value = 2.5;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    oscMain.connect(filter);
    oscSub.connect(filter);
    filter.connect(gain);
    gain.connect(this._masterGain);

    oscMain.start();
    oscSub.start();

    this._engine = { oscMain, oscSub, filter, gain };
  }

  _initDriftNodes() {
    const ctx = this._ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1150;
    filter.Q.value = 6.0;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this._masterGain);
    src.start();

    this._drift = { src, filter, gain };
  }

  _initNitroNodes() {
    const ctx = this._ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 520;
    filter.Q.value = 1.4;

    const hum = ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 140;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    src.connect(filter);
    filter.connect(gain);
    hum.connect(gain);
    gain.connect(this._masterGain);

    src.start();
    hum.start();

    this._nitro = { src, filter, hum, gain };
  }

  _initSirenNodes() {
    const ctx = this._ctx;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 720;

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 2.2;

    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 170;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    osc.connect(gain);
    gain.connect(this._masterGain);

    osc.start();
    lfo.start();

    this._siren = { osc, lfo, gain };
  }

  /**
   * Smoothly updates continuous vehicle/world synth loops.
   * @param {number} dt
   * @param {{
   *   active?: boolean,
   *   speedRatio?: number,
   *   rpm?: number,
   *   isDrifting?: boolean,
   *   driftIntensity?: number,
   *   isNitro?: boolean,
   *   policeIntensity?: number
   * }} telemetry
   */
  update(dt, telemetry = {}) {
    if (!this._initialized || !this._ctx || this._ctx.state !== 'running') return;

    const now = this._ctx.currentTime;
    const tau = 0.06;
    const active = telemetry.active !== false;

    if (!active) {
      this._engine.gain.gain.setTargetAtTime(0, now, tau);
      this._drift.gain.gain.setTargetAtTime(0, now, tau);
      this._nitro.gain.gain.setTargetAtTime(0, now, tau);
      this._siren.gain.gain.setTargetAtTime(0, now, tau);
      return;
    }

    const speedRatio = Math.max(0, Math.min(1.5, telemetry.speedRatio ?? 0));
    const rpm = Math.max(0, Math.min(1.3, telemetry.rpm ?? speedRatio));
    const isNitro = Boolean(telemetry.isNitro);
    const driftInt = telemetry.isDrifting
      ? Math.max(0, Math.min(1, telemetry.driftIntensity ?? 0.6))
      : 0;
    const policeInt = Math.max(0, Math.min(1, telemetry.policeIntensity ?? 0));

    // Engine synth
    const baseFreq = 48 + rpm * 135 + (isNitro ? 28 : 0);
    this._engine.oscMain.frequency.setTargetAtTime(baseFreq, now, tau);
    this._engine.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, tau);
    this._engine.filter.frequency.setTargetAtTime(220 + rpm * 1100 + (isNitro ? 500 : 0), now, tau);
    this._engine.gain.gain.setTargetAtTime(0.065 + rpm * 0.065, now, tau);

    // Drift tire screech
    this._drift.filter.frequency.setTargetAtTime(950 + speedRatio * 420, now, tau);
    this._drift.gain.gain.setTargetAtTime(driftInt * 0.14, now, tau);

    // Nitro boost roar
    this._nitro.filter.frequency.setTargetAtTime(isNitro ? 780 + speedRatio * 450 : 350, now, tau);
    this._nitro.hum.frequency.setTargetAtTime(isNitro ? 160 + speedRatio * 110 : 120, now, tau);
    this._nitro.gain.gain.setTargetAtTime(isNitro ? 0.16 : 0, now, 0.05);

    // Police siren
    this._siren.gain.gain.setTargetAtTime(policeInt * 0.11, now, 0.1);
  }

  _playTone(freq, duration, type = 'sine', peakGain = 0.16, startDelay = 0, endFreq = null) {
    if (!this._initialized || !this._ctx || this._muted || this._ctx.state !== 'running') return;
    const ctx = this._ctx;
    const t0 = ctx.currentTime + startDelay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(this._masterGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  playCheckpoint() {
    this._playTone(587.33, 0.14, 'triangle', 0.16, 0);
    this._playTone(880.0, 0.22, 'sine', 0.18, 0.07);
  }

  playPickup() {
    this._playTone(659.25, 0.12, 'sine', 0.15, 0);
    this._playTone(987.77, 0.16, 'triangle', 0.16, 0.06);
    this._playTone(1318.5, 0.24, 'sine', 0.14, 0.12);
  }

  playCollision(intensity = 0.6) {
    if (!this._initialized || !this._ctx || this._muted || this._ctx.state !== 'running') return;
    const clamped = Math.max(0.15, Math.min(1, intensity));
    const ctx = this._ctx;
    const now = ctx.currentTime;

    // Low thud
    this._playTone(130, 0.22, 'sawtooth', 0.22 * clamped, 0, 38);

    // Metallic crunch noise burst
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 600 + clamped * 600;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.24 * clamped, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this._masterGain);
    src.start(now);
    src.stop(now + 0.2);
  }

  playMissionStart() {
    this._playTone(293.66, 0.16, 'sawtooth', 0.11, 0);
    this._playTone(440.0, 0.18, 'sawtooth', 0.12, 0.09);
    this._playTone(587.33, 0.28, 'triangle', 0.16, 0.18);
  }

  playMissionComplete() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      this._playTone(freq, 0.32, idx === 3 ? 'sine' : 'triangle', 0.16, idx * 0.09);
    });
  }

  playMissionFail() {
    this._playTone(392.0, 0.22, 'sawtooth', 0.13, 0, 261.63);
    this._playTone(261.63, 0.38, 'sawtooth', 0.14, 0.18, 130.81);
  }

  playUIClick() {
    this._playTone(760, 0.055, 'triangle', 0.09, 0, 520);
  }

  playUIHover() {
    this._playTone(1040, 0.03, 'sine', 0.04, 0);
  }

  playPurchase() {
    this._playTone(587.33, 0.12, 'triangle', 0.14, 0);
    this._playTone(880.0, 0.14, 'triangle', 0.15, 0.07);
    this._playTone(1174.66, 0.28, 'sine', 0.16, 0.14);
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    if (this._masterGain && this._ctx) {
      const target = this._muted ? 0 : this._masterVolume;
      this._masterGain.gain.setTargetAtTime(target, this._ctx.currentTime, 0.03);
    }
  }

  toggleMute() {
    this.setMuted(!this._muted);
    return this._muted;
  }

  isMuted() {
    return this._muted;
  }

  setMasterVolume(vol) {
    this._masterVolume = Math.max(0, Math.min(1, vol));
    if (this._masterGain && this._ctx && !this._muted) {
      this._masterGain.gain.setTargetAtTime(this._masterVolume, this._ctx.currentTime, 0.03);
    }
  }

  dispose() {
    window.removeEventListener('pointerdown', this._onFirstGesture);
    window.removeEventListener('keydown', this._onFirstGesture);
    if (this._ctx) {
      this._ctx.close().catch(() => {});
      this._ctx = null;
    }
    this._initialized = false;
  }
}
