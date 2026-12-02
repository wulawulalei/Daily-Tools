/**
 * 声音全部本地合成：尤克里里扫弦用 Karplus-Strong，钟琴/贝斯是加法合成，脚步、快门、啵、叮都是噪声+包络。
 * 没有任何音频素材，也没有版权问题；BGM 的拍点和画面上到站、弹照片的时刻对齐。
 */
import type { SoundCue } from './engine';

const SR = 44100;
const TAU = Math.PI * 2;

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function noiseBuffer(n: number, seed: number): Float32Array {
  const rnd = mulberry32(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = rnd() * 2 - 1;
  return out;
}

function lowpass(input: Float32Array, k: number): Float32Array {
  const out = new Float32Array(input.length);
  let y = 0;
  for (let i = 0; i < input.length; i += 1) {
    y += k * (input[i] - y);
    out[i] = y;
  }
  return out;
}

function highpass(input: Float32Array, k: number): Float32Array {
  const low = lowpass(input, k);
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 1) out[i] = input[i] - low[i];
  return out;
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

function pluck(freq: number, seconds: number, seed: number, bright = 0.55): Float32Array {
  const n = Math.floor(seconds * SR);
  const period = Math.max(2, Math.floor(SR / freq));
  const rnd = mulberry32(seed);
  const ring = new Float32Array(period);
  for (let i = 0; i < period; i += 1) ring[i] = rnd() * 2 - 1;
  const out = new Float32Array(n);
  const damp = 0.5 + 0.49 * bright;
  for (let i = 0; i < n; i += 1) {
    const j = i % period;
    const v = ring[j];
    out[i] = v;
    ring[j] = 0.996 * (damp * v + (1 - damp) * ring[(j + 1) % period]);
  }
  const attack = Math.floor(0.003 * SR);
  for (let i = 0; i < Math.min(attack, n); i += 1) out[i] *= i / attack;
  return out;
}

function bell(freq: number, seconds: number): Float32Array {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const body = Math.sin(TAU * freq * t);
    const sparkle = 0.24 * Math.sin(TAU * freq * 3.01 * t) * Math.exp(-t / 0.05);
    out[i] = (body + sparkle) * Math.exp(-t / 0.35) * Math.min(1, i / 40);
  }
  return out;
}

function bass(freq: number, seconds: number): Float32Array {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    out[i] =
      (Math.sin(TAU * freq * t) + 0.3 * Math.sin(TAU * 2 * freq * t)) *
      Math.exp(-t / 0.4) *
      Math.min(1, i / 100) *
      Math.min(1, (n - i) / 300);
  }
  return out;
}

function clapBuffer(seed: number): Float32Array {
  const n = Math.floor(0.2 * SR);
  const src = highpass(noiseBuffer(n, seed), 0.2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    let env = 0.5 * Math.exp(-t * 18);
    for (const offset of [0, 0.011, 0.022]) {
      if (t >= offset) env += Math.exp(-(t - offset) * 90) / 3;
    }
    out[i] = src[i] * env;
  }
  return out;
}

function shakerBuffer(seed: number): Float32Array {
  const n = Math.floor(0.06 * SR);
  const src = highpass(noiseBuffer(n, seed), 0.6);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = src[i] * Math.exp(-i / (0.012 * SR)) * Math.min(1, i / 200);
  }
  return out;
}

function shutterBuffer(): Float32Array {
  const n = Math.floor(0.28 * SR);
  const src = noiseBuffer(n, 9);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    let v = 0;
    if (t < 0.03) v += src[i] * Math.exp(-t * 260);
    if (t >= 0.07 && t < 0.12) v += src[i] * 0.8 * Math.exp(-(t - 0.07) * 180);
    if (t < 0.07) v += 0.3 * Math.sin(TAU * 150 * t) * Math.exp(-t * 70);
    out[i] = v;
  }
  return highpass(out, 0.02);
}

function stepBuffer(seed: number): Float32Array {
  const n = Math.floor(0.09 * SR);
  const src = lowpass(noiseBuffer(n, 20 + (seed % 5)), 0.09);
  const freq = 92 + 13 * (seed % 3);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] =
      0.55 * src[i] * Math.exp(-i / (0.018 * SR)) +
      0.4 * Math.sin((TAU * freq * i) / SR) * Math.exp(-i / (0.025 * SR));
  }
  return out;
}

function popBuffer(): Float32Array {
  const n = Math.floor(0.16 * SR);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    phase += (TAU * (300 + 900 * (1 - Math.exp(-t * 40)))) / SR;
    out[i] = 0.8 * Math.sin(phase) * Math.exp(-t * 26) * Math.min(1, t * 800);
  }
  return out;
}

function dingBuffer(high = false): Float32Array {
  const n = Math.floor(0.9 * SR);
  const freq = high ? 1568 : 1319;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const partial = Math.sin(TAU * freq * t) + 0.3 * Math.sin(TAU * freq * 2.76 * t) * Math.exp(-t / 0.08);
    out[i] = 0.5 * partial * Math.exp(-t / 0.32) * Math.min(1, i / 60);
  }
  return out;
}

/** 双音上行：主站的重音，比单声 ding 更"值得停" */
function chimeBuffer(): Float32Array {
  const n = Math.floor(1.5 * SR);
  const out = new Float32Array(n);
  // 根音 + 五度，第二个音延后 0.16s 进来，听感是"往上抬"
  const notes: [number, number, number][] = [
    [1319, 0, 0.42],
    [1976, 0.16, 0.3],
  ];
  for (const [freq, delay, gain] of notes) {
    const start = Math.floor(delay * SR);
    for (let i = start; i < n; i += 1) {
      const t = (i - start) / SR;
      const partial = Math.sin(TAU * freq * t) + 0.26 * Math.sin(TAU * freq * 2.01 * t) * Math.exp(-t / 0.06);
      out[i] += gain * partial * Math.exp(-t / 0.34) * Math.min(1, t * 900);
    }
  }
  return out;
}

function whooshBuffer(): Float32Array {
  const n = Math.floor(0.5 * SR);
  const src = noiseBuffer(n, 31);
  const out = new Float32Array(n);
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const k = 0.02 + 0.25 * Math.sin((Math.PI * t) / 0.5) ** 2;
    y1 += k * (src[i] - y1);
    y2 += k * (y1 - y2);
    out[i] = (y1 - y2) * 3.0 * Math.sin((Math.PI * t) / 0.5);
  }
  return out;
}

function mixInto(target: Float32Array, source: Float32Array, startSample: number, gain: number): void {
  const start = Math.max(0, Math.floor(startSample));
  const end = Math.min(target.length, start + source.length);
  for (let i = start; i < end; i += 1) target[i] += source[i - start] * gain;
}

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as const;

export function synthBgm(duration: number, bpm: number, seed: number): Float32Array {
  const rnd = mulberry32(seed * 977 + 5);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const total = Math.floor((duration + 1.2) * SR);
  const mix = new Float32Array(total);
  const root = 60 + NOTE.C;
  const progressions = [
    [
      [0, 4, 7],
      [7, 11, 14],
      [9, 12, 16],
      [5, 9, 12],
    ],
    [
      [0, 4, 7],
      [9, 12, 16],
      [5, 9, 12],
      [7, 11, 14],
    ],
  ];
  const prog = progressions[seed % 2];
  const bars = Math.max(2, Math.ceil(duration / bar));
  const scale = [0, 2, 4, 7, 9, 12, 14, 16];
  const strumPattern = [
    [0, 1, 1],
    [1, 1, 0.75],
    [1.5, -1, 0.6],
    [2.5, -1, 0.6],
    [3, 1, 0.8],
    [3.5, -1, 0.55],
  ];
  const cache = new Map<string, Float32Array>();

  const cached = (key: string, build: () => Float32Array): Float32Array => {
    const hit = cache.get(key);
    if (hit) return hit;
    const made = build();
    cache.set(key, made);
    return made;
  };

  let motif = Array.from({ length: 8 }, () =>
    [null, 0, 2, 4, 4, 5, 7][Math.floor(rnd() * 7)],
  );

  for (let b = 0; b < bars; b += 1) {
    const t0 = b * bar;
    const chord = prog[b % 4];
    const last = b === bars - 1;
    const voicing = [root + chord[0] - 12 + 7, root + chord[0], root + chord[1], root + chord[2]];

    const strokes = last ? ([[0, 1, 1]] as number[][]) : strumPattern;
    for (const [beatPos, dir, vel] of strokes) {
      const order = dir > 0 ? voicing : [...voicing].reverse();
      order.forEach((midi, k) => {
        const sig = cached(`u${midi}`, () => pluck(hz(midi), last ? 1.6 : 0.75, midi));
        mixInto(mix, sig, (t0 + beatPos * beat + k * 0.012 + rnd() * 0.004) * SR, 0.15 * vel);
      });
    }

    if (b === 0 && bars > 3) continue;

    if (!last) {
      for (const beatPos of [0, 2]) {
        const sig = cached(`b${chord[0]}`, () => bass(hz(root + chord[0] - 24), beat * 1.8));
        mixInto(mix, sig, (t0 + beatPos * beat) * SR, 0.3);
        mixInto(mix, cached('k', () => lowpass(noiseBuffer(Math.floor(0.22 * SR), 3), 0.14).map((v, i) => v * Math.exp(-i / (0.05 * SR)))), (t0 + beatPos * beat) * SR, 0.4);
      }
      for (const beatPos of [1, 3]) {
        mixInto(mix, cached('c', () => clapBuffer(11)), (t0 + beatPos * beat) * SR, 0.24);
      }
      for (let e = 0; e < 8; e += 1) {
        mixInto(
          mix,
          cached(`s${e % 2}`, () => shakerBuffer(e)),
          (t0 + (e * beat) / 2 + 0.01) * SR,
          e % 2 ? 0.07 : 0.045,
        );
      }
      if (b % 2 === 0 && b > 0) {
        motif = motif.map((m) => (rnd() < 0.7 ? m : [null, 0, 2, 4, 5, 7][Math.floor(rnd() * 6)]));
      }
      if (b >= 2) {
        motif.forEach((degree, e) => {
          if (degree === null) return;
          const idx = Math.min(scale.length - 1, degree);
          const midi = root + 12 + scale[idx];
          mixInto(
            mix,
            cached(`m${midi}`, () => bell(hz(midi), 0.6)),
            (t0 + (e * beat) / 2) * SR,
            0.12,
          );
        });
      }
    } else {
      mixInto(mix, cached('mEnd', () => bell(hz(root + 24), 1.6)), t0 * SR, 0.16);
    }
  }

  const end = Math.floor(duration * SR);
  const fade = Math.floor(1.2 * SR);
  for (let i = Math.max(0, end - fade); i < Math.min(total, end); i += 1) {
    mix[i] *= (end - i) / fade;
  }

  let peak = 0;
  for (let i = 0; i < end; i += 1) peak = Math.max(peak, Math.abs(mix[i]));
  const gain = peak > 0 ? Math.min(1, 0.82 / peak) : 1;
  const out = new Float32Array(end);
  for (let i = 0; i < end; i += 1) out[i] = mix[i] * gain;
  return out;
}

export class VlogAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private active: AudioBufferSourceNode[] = [];
  private bgmData: Float32Array | null = null;
  private bgmBuffer: AudioBuffer | null = null;
  private bgmKey = '';
  private exportDest: MediaStreamAudioDestinationNode | null = null;
  private sfxCache = new Map<SoundCue['type'], AudioBuffer>();

  get context(): AudioContext | null {
    return this.ctx;
  }

  ensure(): AudioContext {
    if (this.ctx) return this.ctx;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);
    this.ctx = ctx;
    this.master = master;
    return ctx;
  }

  prepareBgm(duration: number, bpm: number, seed: number): void {
    const key = `${duration.toFixed(2)}|${bpm}|${seed}`;
    if (key === this.bgmKey && this.bgmData) return;
    this.bgmData = synthBgm(duration, bpm, seed);
    this.bgmBuffer = null;
    this.bgmKey = key;
  }

  private bufferFrom(data: Float32Array): AudioBuffer {
    const ctx = this.ensure();
    const buffer = ctx.createBuffer(1, data.length, SR);
    buffer.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    return buffer;
  }

  private sfxBuffer(type: SoundCue['type']): AudioBuffer {
    const hit = this.sfxCache.get(type);
    if (hit) return hit;
    const table: Record<SoundCue['type'], () => Float32Array> = {
      step: () => stepBuffer(2),
      shutter: shutterBuffer,
      pop: popBuffer,
      ding: () => dingBuffer(false),
      chime: chimeBuffer,
      whoosh: whooshBuffer,
    };
    const buffer = this.bufferFrom(table[type]());
    this.sfxCache.set(type, buffer);
    return buffer;
  }

  /** 从 from 秒开始播：BGM 用一条长 buffer 播偏移，音效按 cue 的时间点排程 */
  play(from: number, cues: SoundCue[], duration: number, bpm: number, seed: number): void {
    const ctx = this.ensure();
    if (ctx.state === 'suspended') void ctx.resume();
    this.stop();
    const master = this.master;
    if (!master) return;

    this.prepareBgm(duration, bpm, seed);
    if (this.bgmData) {
      if (!this.bgmBuffer) this.bgmBuffer = this.bufferFrom(this.bgmData);
      const source = ctx.createBufferSource();
      source.buffer = this.bgmBuffer;
      const gain = ctx.createGain();
      gain.gain.value = 0.5;
      source.connect(gain).connect(master);
      source.start(ctx.currentTime, Math.min(from, this.bgmData.length / SR - 0.05));
      this.bgmSource = source;
    }

    const start = ctx.currentTime + 0.03;
    for (const cue of cues) {
      if (cue.t < from - 0.05) continue;
      const source = ctx.createBufferSource();
      source.buffer = this.sfxBuffer(cue.type);
      const gain = ctx.createGain();
      gain.gain.value = cue.gain;
      source.connect(gain).connect(master);
      source.start(start + Math.max(0, cue.t - from));
      this.active.push(source);
    }
  }

  stop(): void {
    this.bgmSource?.stop();
    this.bgmSource = null;
    for (const source of this.active) {
      try {
        source.stop();
      } catch {
        // 已经自然结束
      }
    }
    this.active = [];
  }

  /** 导出时给 MediaRecorder 一路音轨 */
  openExportStream(): MediaStream | null {
    const ctx = this.ensure();
    if (!this.exportDest) {
      this.exportDest = ctx.createMediaStreamDestination();
      this.master?.connect(this.exportDest);
    }
    return this.exportDest.stream;
  }

  closeExportStream(): void {
    if (this.exportDest && this.master) {
      try {
        this.master.disconnect(this.exportDest);
      } catch {
        // 已经断开
      }
    }
    this.exportDest = null;
  }
}
