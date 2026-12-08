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

/** all: music and effects. sfx: effects only. off: silent. */
export type SoundMode = 'all' | 'sfx' | 'off';

const readMode = (): SoundMode => {
  const v = localStorage.getItem(STORE_KEY);
  return v === 'off' ? 'off' : v === 'sfx' ? 'sfx' : 'all';
};

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

/** A slow four-bar loop. Each bar: bass note, chord tones for the pad and the keys, and notes the melody may land on. */
const BARS: { bass: number; chord: number[]; lead: number[] }[] = [
  { bass: 48, chord: [60, 64, 67, 71], lead: [76, 79, 83, 74] }, // Cmaj7
  { bass: 45, chord: [57, 60, 64, 67], lead: [72, 76, 79, 81] }, // Am7
  { bass: 41, chord: [57, 60, 64, 65], lead: [72, 77, 81, 76] }, // Fmaj7
  { bass: 43, chord: [59, 62, 64, 67], lead: [74, 79, 71, 76] }, // G6
];
const BEAT = 60 / 68;

class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private room: AudioBufferSourceNode | null = null;
  mode: SoundMode = readMode();
  enabled = this.mode !== 'off';
  private musicBus: GainNode | null = null;
  private musicTimer = 0;
  private nextBar = 0;
  private bar = 0;
  private seed = 20261208;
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
      this.startMusic();
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) void this.ctx?.suspend();
        else void this.ctx?.resume();
      });
    }
    if (this.ctx.state === 'suspended' && !document.hidden) void this.ctx.resume();
  }

  /** Steps through music and effects, effects only, silent. */
  cycle(): SoundMode {
    this.mode = this.mode === 'all' ? 'sfx' : this.mode === 'sfx' ? 'off' : 'all';
    this.enabled = this.mode !== 'off';
    localStorage.setItem(STORE_KEY, this.mode);
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.enabled ? 0.7 : 0, this.ctx.currentTime, 0.05);
    if (this.musicBus && this.ctx) this.musicBus.gain.setTargetAtTime(this.mode === 'all' ? 1 : 0, this.ctx.currentTime, 0.4);
    return this.mode;
  }

  /* ---------------------------------------------------------------- music */

  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  /**
   * Background music, written here instead of shipped as a file: soft keys over a
   * slow pad, picked afresh each bar so it never quite repeats.
   */
  private startMusic() {
    const { ctx, master } = this;
    if (!ctx || !master) return;
    const bus = ctx.createGain();
    bus.gain.value = this.mode === 'all' ? 1 : 0;
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = 2400;
    // one soft echo for a sense of room
    const echo = ctx.createDelay(1);
    echo.delayTime.value = BEAT * 0.75;
    const back = ctx.createGain();
    back.gain.value = 0.26;
    bus.connect(warm).connect(master);
    warm.connect(echo).connect(back).connect(warm);
    this.musicBus = bus;
    this.nextBar = ctx.currentTime + 0.6;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 250);
  }

  private scheduleMusic() {
    const { ctx } = this;
    if (!ctx || ctx.state !== 'running') return;
    // after a pause, pick up from now and do not replay the bars that were missed
    if (this.nextBar < ctx.currentTime - 0.1) this.nextBar = ctx.currentTime + 0.2;
    while (this.nextBar < ctx.currentTime + 0.8) {
      if (this.mode === 'all') this.playBar(BARS[this.bar % BARS.length]!, this.nextBar, this.bar);
      this.nextBar += BEAT * 4;
      this.bar++;
    }
  }

  private voice(freq: number, at: number, dur: number, gain: number, attack: number, type: OscillatorType = 'sine') {
    const { ctx, musicBus } = this;
    if (!ctx || !musicBus) return;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(musicBus);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  /** An electric-piano-like note: a sine with a quiet octave above that dies sooner. */
  private key(note: number, at: number, gain: number, dur = 1.9) {
    this.voice(midi(note), at, dur, gain, 0.012);
    this.voice(midi(note + 12), at, dur * 0.45, gain * 0.22, 0.008, 'triangle');
  }

  private playBar(b: { bass: number; chord: number[]; lead: number[] }, at: number, index: number) {
    const len = BEAT * 4;
    // pad: the chord swells in and out under everything
    for (const n of b.chord) this.voice(midi(n), at, len * 1.08, 0.017, len * 0.4, 'triangle');
    // bass on one, and a lighter push before three
    this.voice(midi(b.bass), at, BEAT * 2.4, 0.075, 0.03);
    this.voice(midi(b.bass), at + BEAT * 2.5, BEAT * 1.3, 0.04, 0.03);
    // keys: broken chord in eighths, with rests so it breathes
    for (let i = 0; i < 8; i++) {
      if (i > 0 && this.rnd() < 0.38) continue;
      const n = b.chord[(i * 2 + (index % 2)) % b.chord.length]!;
      const late = i % 2 ? BEAT * 0.06 : 0;
      this.key(n, at + i * BEAT * 0.5 + late + this.rnd() * 0.012, 0.03 + this.rnd() * 0.012);
    }
    // a few melody notes most bars, none on every fourth
    if (index % 4 !== 3) {
      let t = this.rnd() < 0.5 ? 0 : BEAT;
      while (t < len - BEAT * 0.5) {
        this.key(b.lead[Math.floor(this.rnd() * b.lead.length)]!, at + t, 0.034, 2.4);
        t += BEAT * (this.rnd() < 0.45 ? 1 : this.rnd() < 0.6 ? 1.5 : 2);
      }
    }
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
    window.clearInterval(this.musicTimer);
  }
}

export const sound = new Sound();
