/**
 * Small synthesized sound kit: no audio files to download.
 * Every sound is built from noise and oscillators on demand.
 */
type SoundName =
  | 'tap'
  | 'pick'
  | 'puff'
  | 'sweep'
  | 'paper'
  | 'seat'
  | 'pin'
  | 'pen'
  | 'tint'
  | 'tick'
  | 'stamp'
  | 'good'
  | 'meh'
  | 'bad'
  | 'flip'
  | 'fanfare'
  | 'warn'
  | 'star'
  | 'sparkle';

const STORE_KEY = 'dayprint:sound';

class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private room: AudioBufferSourceNode | null = null;
  enabled = localStorage.getItem(STORE_KEY) !== 'off';
  private lastPlay = new Map<SoundName, number>();

  /** Must be called from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? 0.7 : 0;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.startRoom();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    localStorage.setItem(STORE_KEY, on ? 'on' : 'off');
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(on ? 0.7 : 0, this.ctx.currentTime, 0.05);
  }

  /** Very quiet room tone: filtered noise, like a reading room with the window open. */
  private startRoom() {
    const { ctx, master, noise } = this;
    if (!ctx || !master || !noise) return;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 420;
    const g = ctx.createGain();
    g.gain.value = 0.018;
    src.connect(f).connect(g).connect(master);
    src.start();
    this.room = src;
  }

  private burst(dur: number, type: BiquadFilterType, freq: number, q: number, gain: number, attack = 0.005, sweepTo?: number) {
    const { ctx, master, noise } = this;
    if (!ctx || !master || !noise) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, delay = 0, slideTo?: number) {
    const { ctx, master } = this;
    if (!ctx || !master) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  play(name: SoundName) {
    if (!this.enabled || !this.ctx) return;
    // rate-limit continuous sounds
    const now = performance.now();
    const gap = name === 'pen' || name === 'tint' || name === 'tick' || name === 'sweep' ? 70 : 25;
    if (now - (this.lastPlay.get(name) ?? 0) < gap) return;
    this.lastPlay.set(name, now);
    switch (name) {
      case 'tap':
        this.tone(1250, 0.05, 'triangle', 0.08);
        break;
      case 'pick':
        this.tone(660, 0.07, 'triangle', 0.09);
        this.burst(0.06, 'highpass', 3000, 0.7, 0.05);
        break;
      case 'puff':
        // rubber squeeze + rush of air
        this.tone(190, 0.09, 'sine', 0.12, 0, 120);
        this.burst(0.42, 'bandpass', 1800, 0.6, 0.32, 0.02, 600);
        break;
      case 'sweep':
        this.burst(0.18, 'highpass', 4200, 0.5, 0.12, 0.03);
        break;
      case 'paper':
        this.burst(0.22, 'bandpass', 2600, 1.2, 0.2, 0.01, 1200);
        this.burst(0.12, 'highpass', 5000, 0.6, 0.08, 0.005);
        break;
      case 'flip':
        this.burst(0.35, 'bandpass', 1500, 0.8, 0.22, 0.04, 3200);
        break;
      case 'seat':
        this.tone(140, 0.12, 'sine', 0.18, 0, 90);
        this.burst(0.08, 'lowpass', 900, 0.7, 0.18);
        break;
      case 'pin':
        this.tone(1650, 0.08, 'square', 0.04);
        this.tone(2200, 0.06, 'triangle', 0.05, 0.03);
        break;
      case 'pen':
        this.burst(0.09, 'bandpass', 5200, 2.5, 0.05, 0.01);
        break;
      case 'tint':
        this.burst(0.12, 'bandpass', 1300, 1.5, 0.045, 0.02);
        break;
      case 'tick':
        this.tone(2400, 0.02, 'square', 0.025);
        break;
      case 'stamp':
        this.tone(95, 0.22, 'sine', 0.35, 0, 55);
        this.burst(0.1, 'lowpass', 1400, 0.8, 0.3);
        break;
      case 'good':
        this.tone(784, 0.16, 'triangle', 0.12, 0.05);
        this.tone(1175, 0.28, 'triangle', 0.1, 0.16);
        break;
      case 'meh':
        this.tone(587, 0.2, 'triangle', 0.1, 0.05);
        break;
      case 'bad':
        this.tone(220, 0.25, 'sawtooth', 0.04, 0.05, 160);
        break;
      case 'warn':
        this.tone(440, 0.12, 'triangle', 0.08);
        this.tone(370, 0.16, 'triangle', 0.08, 0.1);
        break;
      case 'star':
        this.tone(1568, 0.22, 'triangle', 0.11);
        this.tone(2093, 0.3, 'sine', 0.07, 0.05);
        break;
      case 'sparkle':
        [1319, 1568, 2093, 2637].forEach((f, i) => this.tone(f, 0.18, 'sine', 0.06, i * 0.05));
        break;
      case 'fanfare':
        [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.35, 'triangle', 0.1, i * 0.11));
        break;
    }
  }

  /** Rising note for a combo: each step climbs the pentatonic scale. */
  chime(step: number) {
    if (!this.enabled || !this.ctx) return;
    const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
    const semi = scale[Math.min(scale.length - 1, Math.max(0, step))]!;
    const f = 660 * Math.pow(2, semi / 12);
    this.tone(f, 0.16, 'triangle', 0.1);
    this.tone(f * 2, 0.1, 'sine', 0.04, 0.02);
  }

  stopRoom() {
    this.room?.stop();
    this.room = null;
  }
}

export const sound = new Sound();
