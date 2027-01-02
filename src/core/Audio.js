/**
 * Small procedural audio engine. No external assets: everything is synthesized
 * so the prototype stays completely self-contained.
 */
export class AudioManager {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.engine = null;
    this.muted = false;
    this.ready = false;
  }

  init() {
    if (this.ctx) {
      this.unlock();
      return;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 18;
      comp.ratio.value = 5;
      comp.attack.value = 0.004;
      comp.release.value = 0.24;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);

      this.noiseBuffer = this._makeNoise(2.0);
      this._startWind();
      this._startEngine();
      this.ready = true;
    } catch (err) {
      console.warn("[IRON THUNDER] audio unavailable:", err);
      this.ctx = null;
      this.master = null;
      this.ready = false;
    }
  }

  unlock() {
    if (!this.ctx) {
      this.init();
      return;
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  _makeNoise(seconds) {
    const rate = this.ctx.sampleRate;
    const buffer = this.ctx.createBuffer(1, rate * seconds, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  _startWind() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 480;
    filter.Q.value = 0.3;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.028;
    src.connect(filter).connect(gain).connect(this.master);
    src.start();
    this.wind = { src, filter, gain };
  }

  _startEngine() {
    const group = this.ctx.createGain();
    group.gain.value = 0.0;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 900;
    filter.Q.value = 4;
    const osc1 = this.ctx.createOscillator();
    osc1.type = "sawtooth";
    osc1.frequency.value = 55;
    const osc2 = this.ctx.createOscillator();
    osc2.type = "square";
    osc2.frequency.value = 27;
    const gain1 = this.ctx.createGain(); gain1.gain.value = 0.45;
    const gain2 = this.ctx.createGain(); gain2.gain.value = 0.25;
    osc1.connect(gain1).connect(filter);
    osc2.connect(gain2).connect(filter);
    filter.connect(group).connect(this.master);
    osc1.start(); osc2.start();
    this.engine = { group, filter, osc1, osc2, type: "tank", target: 0.04 };
  }

  updateEngine(type, throttle, speedRatio, alive = true) {
    if (!this.engine || !this.ctx) return;
    const t = this.ctx.currentTime;
    const now = this.engine;
    if (now.type !== type) {
      now.type = type;
      now.filter.frequency.setTargetAtTime(type === "plane" ? 1600 : 800, t, 0.2);
    }
    if (!alive) {
      now.group.gain.setTargetAtTime(0.0, t, 0.15);
      return;
    }
    if (type === "plane") {
      const f = 72 + speedRatio * 155 + throttle * 32;
      now.osc1.frequency.setTargetAtTime(f, t, 0.08);
      now.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.08);
      now.group.gain.setTargetAtTime(0.035 + throttle * 0.045, t, 0.12);
      now.filter.frequency.setTargetAtTime(1100 + speedRatio * 1600, t, 0.15);
    } else {
      const f = 38 + speedRatio * 42 + throttle * 14;
      now.osc1.frequency.setTargetAtTime(f, t, 0.12);
      now.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.12);
      now.group.gain.setTargetAtTime(0.035 + Math.abs(throttle) * 0.055 + speedRatio * 0.02, t, 0.15);
      now.filter.frequency.setTargetAtTime(600 + Math.abs(throttle) * 750, t, 0.2);
    }
  }

  stopEngine() {
    if (!this.engine || !this.ctx) return;
    this.engine.group.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
  }

  _noiseBurst(duration, volume, filterFreq, filterType = "lowpass", attack = 0.005) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.7 + Math.random() * 0.5;
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterFreq;
    filter.Q.value = 1.1;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, volume), t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t);
    src.stop(t + duration + 0.05);
  }

  _tone(freq, endFreq, duration, volume, type = "sine", delay = 0) {
    if (!this.ready) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(12, endFreq), t + duration);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, volume), t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  shot(caliber = 85, volume = 1) {
    if (!this.ready) return;
    const v = volume * (caliber > 70 ? 0.85 : 0.24);
    this._noiseBurst(caliber > 70 ? 0.45 : 0.1, v, caliber > 70 ? 720 : 1800);
    this._tone(caliber > 70 ? 130 : 190, 34, caliber > 70 ? 0.42 : 0.09, v * 0.9, "sine");
    if (caliber > 70) {
      this._noiseBurst(1.1, v * 0.24, 280);
      this._tone(58, 28, 0.7, v * 0.38, "triangle");
    }
  }

  shellBoom(volume = 1) {
    if (!this.ready) return;
    this._noiseBurst(0.34, 0.36 * volume, 520);
    this._tone(105, 38, 0.32, 0.32 * volume, "sine");
  }

  collision(volume = 1) {
    if (!this.ready) return;
    this._noiseBurst(0.18, 0.18 * volume, 1100);
    this._tone(90, 42, 0.16, 0.2 * volume, "square");
  }

  explosion(volume = 1) {
    if (!this.ready) return;
    this._noiseBurst(1.3, 0.65 * volume, 340);
    this._noiseBurst(0.5, 0.42 * volume, 1000);
    this._tone(85, 22, 1.0, 0.5 * volume, "sine");
    this._tone(48, 18, 1.4, 0.32 * volume, "triangle");
  }

  /** Water impact: a broad hiss and low gulp, deliberately unlike an explosion. */
  splash(volume = 1) {
    if (!this.ready) return;
    this._noiseBurst(1.05, 0.5 * volume, 1900, "lowpass", 0.025);
    this._noiseBurst(0.7, 0.28 * volume, 520, "lowpass", 0.04);
    this._tone(160, 48, 0.6, 0.16 * volume, "sine");
  }

  hit(penetrated) {
    if (!this.ready) return;
    if (penetrated) {
      this._noiseBurst(0.22, 0.22, 600);
      this._tone(130, 55, 0.18, 0.2, "square");
    } else {
      this._tone(1500, 680, 0.22, 0.12, "triangle");
      this._noiseBurst(0.1, 0.14, 2600, "highpass");
    }
  }

  ricochet() {
    if (!this.ready) return;
    this._tone(2200, 420, 0.42, 0.13, "sawtooth");
    this._noiseBurst(0.2, 0.12, 3200, "highpass");
  }

  reload() {
    this._noiseBurst(0.06, 0.1, 2000, "bandpass");
    this._tone(620, 220, 0.06, 0.08, "square", 0.12);
  }

  warning() {
    this._tone(880, 860, 0.12, 0.06, "square");
    this._tone(660, 650, 0.12, 0.05, "square", 0.15);
  }

  /** Incoming-missile alarm; urgency 0..1 makes it louder and sharper. */
  missileWarning(urgency = 0.5) {
    if (!this.ready) return;
    const v = 0.1 + urgency * 0.12;
    this._tone(1320, 1320, 0.07, v, "square");
    this._tone(990, 990, 0.07, v * 0.85, "square", 0.11);
    if (urgency > 0.55) {
      this._tone(1320, 1320, 0.06, v * 0.9, "square", 0.22);
    }
  }

  ui() {
    if (!this.ready) return;
    this._tone(380, 500, 0.04, 0.05, "square");
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.55, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  dispose() {
    if (this.ctx) {
      try { this.ctx.close(); } catch {}
      this.ctx = null;
      this.ready = false;
      this.engine = null;
    }
  }
}
