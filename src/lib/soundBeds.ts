// Procedural sound beds for video: deterministic DSP + music-theory presets.
// No samples, no model weights, no third-party assets. The shared preset catalog
// is also embedded by the native Rust CLI renderer.
import presetData from './soundBedsPresets.json';

export type PadWave = 'soft' | 'warm' | 'glass';
export type KeyWave = 'bell' | 'pluck' | 'mallet' | 'soft';
export type SoundBedRhythm = 'none' | 'pulse' | 'ticks' | 'heartbeat' | 'lift';

export interface SoundBedLayers {
  pad: number;
  keys: number;
  pulse: number;
  bass: number;
  shimmer: number;
}
export interface SoundBedPreset {
  id: string;
  name: string;
  category: string;
  description: string;
  tempo: number;
  meter: number;
  key: string;
  mode: 'major' | 'minor' | 'dorian' | 'lydian' | 'mixolydian';
  progression: number[];
  barsPerChord: number;
  energy: number;
  brightness: number;
  motion: number;
  width: number;
  swing: number;
  layers: SoundBedLayers;
  padWave: PadWave;
  keyWave: KeyWave;
  rhythm: SoundBedRhythm;
  reverb: number;
  delay: number;
  defaultDuration: number;
}
export interface SoundBedOptions {
  presetId: string;
  duration: number;
  seed?: number;
  key?: string;
  tempo?: number;
}
export interface SoundBedAudio {
  preset: SoundBedPreset;
  duration: number;
  sampleRate: number;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
}

export const SOUND_BED_SAMPLE_RATE = 48000;
export const SOUND_BED_PRESETS = presetData as SoundBedPreset[];

export function soundBedPreset(id: string): SoundBedPreset | undefined {
  return SOUND_BED_PRESETS.find((preset) => preset.id === id);
}

const SCALES: Record<SoundBedPreset['mode'], number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};
const KEY_SEMITONES: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

const TABLE_SIZE = 2048;
const TABLE_MASK = TABLE_SIZE - 1;
type Partials = ReadonlyArray<readonly [number, number]>;
function makeTable(partials: Partials): Float32Array {
  const out = new Float32Array(TABLE_SIZE);
  let peak = 0;
  for (let i = 0; i < TABLE_SIZE; i++) {
    let v = 0;
    for (const [harmonic, amplitude] of partials) {
      v += Math.sin((2 * Math.PI * i / TABLE_SIZE) * harmonic) * amplitude;
    }
    out[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  if (peak > 0) for (let i = 0; i < TABLE_SIZE; i++) out[i] /= peak;
  return out;
}
const PAD_TABLES: Record<PadWave, Float32Array> = {
  soft: makeTable([[1, 1], [2, 0.28], [3, 0.09]]),
  warm: makeTable([[1, 1], [2, 0.42], [3, 0.17], [4, 0.07]]),
  glass: makeTable([[1, 1], [2.01, 0.30], [3.02, 0.13], [4.98, 0.05]]),
};
const KEY_TABLES: Record<KeyWave, Float32Array> = {
  bell: makeTable([[1, 1], [2.01, 0.24], [3.03, 0.09], [4.98, 0.035]]),
  pluck: makeTable([[1, 1], [2, 0.38], [3, 0.17], [4, 0.07]]),
  mallet: makeTable([[1, 1], [3, 0.22], [4.02, 0.08]]),
  soft: makeTable([[1, 1], [2, 0.18], [3, 0.05]]),
};

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}
function readTable(table: Float32Array, phase: number): number {
  // phase is in turns [0, 1)
  const x = (phase - Math.floor(phase)) * TABLE_SIZE;
  const i = Math.floor(x) & TABLE_MASK;
  const f = x - Math.floor(x);
  const a = table[i], b = table[(i + 1) & TABLE_MASK];
  return a + (b - a) * f;
}
function makeRng(seed: number): () => number {
  let s = (seed >>> 0) ^ 0x9e3779b9;
  return () => {
    s = Math.imul(s ^ (s >>> 16), 0x21f0aaad) >>> 0;
    s = Math.imul(s ^ (s >>> 15), 0x735a2d97) >>> 0;
    s ^= s >>> 15;
    return (s >>> 0) / 4294967296;
  };
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
function addPan(left: Float32Array, right: Float32Array, index: number, value: number, pan: number): void {
  const p = clamp(pan, -1, 1);
  const angle = (p + 1) * Math.PI * 0.25;
  left[index] += value * Math.cos(angle);
  right[index] += value * Math.sin(angle);
}
function smooth(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}
function scaleNote(scale: number[], degree: number): number {
  const octave = Math.floor(degree / 7);
  const index = ((degree % 7) + 7) % 7;
  return scale[index] + 12 * octave;
}

function applyDelay(
  inputL: Float32Array, inputR: Float32Array,
  sampleRate: number, delaySeconds: number, amount: number,
  outL: Float32Array, outR: Float32Array,
): void {
  if (amount <= 0) return;
  const wait = Math.max(1, Math.round(clamp(delaySeconds, 0.05, 2.0) * sampleRate));
  const bufL = new Float32Array(wait), bufR = new Float32Array(wait);
  const feedback = clamp(0.18 + amount * 0.22, 0, 0.55);
  let pos = 0;
  for (let i = 0; i < inputL.length; i++) {
    const dL = bufL[pos], dR = bufR[pos];
    bufL[pos] = inputL[i] + (dL * 0.72 + dR * 0.28) * feedback;
    bufR[pos] = inputR[i] + (dR * 0.72 + dL * 0.28) * feedback;
    outL[i] += dL * amount * 0.72;
    outR[i] += dR * amount * 0.72;
    pos = (pos + 1) % wait;
  }
}

function applyReverb(
  sendL: Float32Array, sendR: Float32Array,
  sampleRate: number, amount: number, decaySeconds: number,
  outL: Float32Array, outR: Float32Array,
): void {
  if (amount <= 0) return;
  const baseDelays = [1557, 1617, 1491, 1422];
  const scale = sampleRate / 48000;
  const rt60 = clamp(1.4 + decaySeconds * 2.4, 0.8, 5.0);
  const process = (input: Float32Array, output: Float32Array, offset: number) => {
    const delays = baseDelays.map((d) => Math.max(15, Math.round((d + offset) * scale)));
    const buffers = delays.map((d) => new Float32Array(d));
    const pos = new Int32Array(4);
    const damp = new Float32Array(4);
    const feedback = delays.map((d) => 10 ** (-3 * (d / sampleRate) / rt60));
    for (let i = 0; i < input.length; i++) {
      let wet = 0;
      const dry = input[i];
      for (let k = 0; k < 4; k++) {
        const buffer = buffers[k], p = pos[k];
        const delayed = buffer[p];
        damp[k] = delayed * 0.82 + damp[k] * 0.18;
        buffer[p] = dry + damp[k] * feedback[k];
        pos[k] = (p + 1) % buffer.length;
        wet += delayed;
      }
      output[i] += wet * 0.25 * amount;
    }
  };
  process(sendL, outL, 0);
  process(sendR, outR, 23);
}

interface ChordSlot {
  start: number;
  degree: number;
  tones: number[];
}

export function renderSoundBed(options: SoundBedOptions): SoundBedAudio {
  const preset = soundBedPreset(options.presetId);
  if (!preset) throw new Error(`Unknown sound bed preset: ${options.presetId}`);
  const duration = Number(options.duration);
  if (!Number.isFinite(duration) || duration < 2 || duration > 600) {
    throw new Error('Sound bed duration must be between 2 and 600 seconds');
  }
  const seed = Number.isFinite(options.seed) ? (Number(options.seed) >>> 0) : 0;
  const keyName = options.key ?? preset.key;
  const key = KEY_SEMITONES[keyName];
  if (key === undefined) throw new Error(`Unknown sound bed key: ${keyName}`);
  const tempo = options.tempo ?? preset.tempo;
  if (!Number.isFinite(tempo) || tempo < 40 || tempo > 220) {
    throw new Error('Sound bed tempo must be between 40 and 220 BPM');
  }
  const sampleRate = SOUND_BED_SAMPLE_RATE;
  const frames = Math.round(duration * sampleRate);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const reverbSendL = new Float32Array(frames);
  const reverbSendR = new Float32Array(frames);
  const delayInL = new Float32Array(frames);
  const delayInR = new Float32Array(frames);
  const rng = makeRng((seed ^ Math.imul(preset.tempo, 2654435761) ^ Math.imul(preset.progression.length, 40503)) >>> 0);
  const scale = SCALES[preset.mode] ?? SCALES.major;
  const beat = 60 / tempo;
  const chordBeats = Math.max(1, preset.meter) * Math.max(1, preset.barsPerChord);
  const chordSeconds = Math.max(0.4, chordBeats * beat);
  const rootMidi = 48 + key;
  const slots: ChordSlot[] = [];
  const slotCount = Math.max(1, Math.ceil(duration / chordSeconds));
  for (let slot = 0; slot < slotCount; slot++) {
    const start = slot * chordSeconds;
    if (start >= duration - 0.02) break;
    const degree = preset.progression[slot % preset.progression.length] ?? 0;
    const tones = [0, 2, 4, 6].map((offset) => rootMidi + scaleNote(scale, degree + offset));
    slots.push({ start, degree, tones });
  }

  // --- Pad ---
  if (preset.layers.pad > 0.001) {
    const table = PAD_TABLES[preset.padWave] ?? PAD_TABLES.soft;
    const attack = Math.min(0.9, chordSeconds * 0.28);
    const release = Math.min(1.25, chordSeconds * 0.36);
    const activeLength = chordSeconds + release;
    for (const slot of slots) {
      const startFrame = Math.round(slot.start * sampleRate);
      const endFrame = Math.min(frames, Math.round((slot.start + activeLength) * sampleRate));
      const length = endFrame - startFrame;
      if (length <= 0) continue;
      for (let j = 0; j < slot.tones.length; j++) {
        const freq = midiToHz(slot.tones[j]);
        const detune = (j - 1.5) * 0.0022 * (0.6 + preset.width);
        const pan = ((j - 1.5) / 1.5) * clamp(preset.width, 0, 1) * 0.55;
        const angle = (clamp(pan, -1, 1) + 1) * Math.PI * 0.25;
        const gl = Math.cos(angle), gr = Math.sin(angle);
        const amp = preset.layers.pad * 0.085;
        let phaseL = (j * 0.173 + slot.start * 0.071) % 1;
        let phaseR = (j * 0.291 + slot.start * 0.113 + 0.37) % 1;
        const incL = freq * (1 + detune) / sampleRate;
        const incR = freq * (1 - detune) / sampleRate;
        for (let i = 0; i < length; i++) {
          const t = i / sampleRate;
          const env = Math.min(1, t / attack) * Math.min(1, (activeLength - t) / release);
          if (env <= 0) continue;
          const vL = readTable(table, phaseL) * env * amp;
          const vR = readTable(table, phaseR) * env * amp;
          const idx = startFrame + i;
          left[idx] += vL * gl;
          right[idx] += vR * gr;
          const send = (vL + vR) * 0.5 * Math.min(1, preset.reverb * 1.5);
          reverbSendL[idx] += send;
          reverbSendR[idx] += send;
          phaseL += incL; if (phaseL >= 1) phaseL -= 1;
          phaseR += incR; if (phaseR >= 1) phaseR -= 1;
        }
      }
    }
  }

  // --- Bass ---
  if (preset.layers.bass > 0.001) {
    const table = PAD_TABLES.soft;
    for (const slot of slots) {
      const note = slot.tones[0] - 12;
      const freq = midiToHz(note);
      const startFrame = Math.round(slot.start * sampleRate);
      const active = Math.min(chordSeconds, duration - slot.start);
      const endFrame = Math.min(frames, startFrame + Math.round(active * sampleRate));
      const attack = Math.min(0.18, active * 0.15);
      let phase = 0;
      const inc = freq / sampleRate;
      for (let i = 0; startFrame + i < endFrame; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / attack) * Math.min(1, (active - t) / 0.25);
        if (env <= 0) continue;
        const v = readTable(table, phase) * env * preset.layers.bass * 0.12;
        left[startFrame + i] += v * 0.72;
        right[startFrame + i] += v * 0.72;
        phase += inc; if (phase >= 1) phase -= 1;
      }
    }
  }

  // --- Keys / arpeggio ---
  if (preset.layers.keys > 0.001) {
    const table = KEY_TABLES[preset.keyWave] ?? KEY_TABLES.soft;
    const decayRate = preset.keyWave === 'bell' ? 3.1 : preset.keyWave === 'pluck' ? 4.4 : preset.keyWave === 'mallet' ? 5.2 : 2.4;
    const steps = Math.max(4, Math.round(chordBeats * 2));
    const gate = clamp(0.20 + preset.motion * 0.60, 0.12, 0.88);
    for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
      const slot = slots[slotIndex];
      if (slot.start >= duration - 0.05) continue;
      const pool = [...slot.tones.map((n) => n + 12), slot.tones[0] + 24];
      for (let step = 0; step < steps; step++) {
        if (step > 0 && rng() > gate * preset.layers.keys) continue;
        const stepTime = step * beat * 0.5 + (step % 2 === 1 ? preset.swing * beat * 0.14 : 0);
        const when = slot.start + stepTime + (rng() - 0.5) * beat * 0.02;
        if (when >= duration - 0.03) continue;
        const contour = slotIndex * 3 + step;
        const note = pool[(step + contour) % pool.length] + (rng() < 0.12 ? 12 : 0);
        const velocity = 0.62 + rng() * 0.38;
        const pan = Math.sin((step + 1) * 1.7 + slotIndex * 0.8) * clamp(preset.width, 0, 1) * 0.65;
        const angle = (clamp(pan, -1, 1) + 1) * Math.PI * 0.25;
        const gl = Math.cos(angle), gr = Math.sin(angle);
        const startFrame = Math.round(when * sampleRate);
        const active = Math.min(2.2, duration - when);
        const endFrame = Math.min(frames, startFrame + Math.round(active * sampleRate));
        const freq = midiToHz(note);
        const inc = freq / sampleRate;
        const amp = preset.layers.keys * 0.13 * velocity * (0.75 + preset.brightness * 0.35);
        let phase = 0;
        for (let i = 0; startFrame + i < endFrame; i++) {
          const t = i / sampleRate;
          const env = (1 - Math.exp(-t * 180)) * Math.exp(-t * decayRate);
          if (env < 1e-4 && t > 0.05) break;
          const v = readTable(table, phase) * env * amp;
          const idx = startFrame + i;
          left[idx] += v * gl;
          right[idx] += v * gr;
          delayInL[idx] += v * gl;
          delayInR[idx] += v * gr;
          const send = v * Math.min(1, preset.reverb * 1.4);
          reverbSendL[idx] += send * gl;
          reverbSendR[idx] += send * gr;
          phase += inc; if (phase >= 1) phase -= 1;
        }
      }
    }
  }

  // --- Shimmer / chime accents ---
  if (preset.layers.shimmer > 0.001) {
    const table = PAD_TABLES.glass;
    for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
      const slot = slots[slotIndex];
      if (slotIndex % 2 !== 0 && slotIndex !== 0) continue;
      const pool = slot.tones.map((n) => n + 24);
      const note = pool[(slotIndex + seed) % pool.length];
      const when = slot.start + Math.min(0.35, chordSeconds * 0.12);
      if (when >= duration - 0.05) continue;
      const active = Math.min(3.2, duration - when);
      const startFrame = Math.round(when * sampleRate);
      const endFrame = Math.min(frames, startFrame + Math.round(active * sampleRate));
      const inc = midiToHz(note) / sampleRate;
      const pan = (slotIndex % 2 === 0 ? -1 : 1) * clamp(preset.width, 0, 1) * 0.45;
      const angle = (clamp(pan, -1, 1) + 1) * Math.PI * 0.25;
      const gl = Math.cos(angle), gr = Math.sin(angle);
      const amp = preset.layers.shimmer * 0.055;
      let phase = 0;
      for (let i = 0; startFrame + i < endFrame; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.06) * Math.exp(-t * 1.6);
        const v = readTable(table, phase) * env * amp;
        const idx = startFrame + i;
        left[idx] += v * gl;
        right[idx] += v * gr;
        reverbSendL[idx] += v * gl * 1.3;
        reverbSendR[idx] += v * gr * 1.3;
        phase += inc; if (phase >= 1) phase -= 1;
      }
    }
  }

  // --- Pulse / rhythm ---
  if (preset.rhythm !== 'none' && preset.layers.pulse > 0.001) {
    const pulseAmp = preset.layers.pulse;
    const beatCount = Math.max(1, Math.round(chordSeconds / beat));
    const addKick = (when: number, strength: number, low = false) => {
      if (when < 0 || when >= duration - 0.03) return;
      const startFrame = Math.round(when * sampleRate);
      const len = Math.min(frames - startFrame, Math.round(0.42 * sampleRate));
      const base = low ? 40 : 52;
      const sweep = low ? 42 : 58;
      let phase = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const f = base + sweep * Math.exp(-t * 32);
        phase += 2 * Math.PI * f / sampleRate;
        const env = Math.min(1, t / 0.004) * Math.exp(-t * (low ? 15 : 12));
        const v = Math.sin(phase) * env * strength * pulseAmp * 0.14;
        left[startFrame + i] += v * 0.76;
        right[startFrame + i] += v * 0.76;
      }
    };
    const addTick = (when: number, pan: number, strength = 1) => {
      if (when < 0 || when >= duration - 0.02) return;
      const startFrame = Math.round(when * sampleRate);
      const len = Math.min(frames - startFrame, Math.round(0.07 * sampleRate));
      let prev = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const n = rng() * 2 - 1;
        const hp = n - prev * 0.86;
        prev = n;
        const v = hp * Math.exp(-t * 75) * pulseAmp * 0.028 * strength;
        addPan(left, right, startFrame + i, v, pan);
      }
    };
    for (const slot of slots) {
      for (let b = 0; b < beatCount; b++) {
        const when = slot.start + b * beat;
        if (preset.rhythm === 'pulse') {
          if (b % 2 === 0) addKick(when, 1.0);
        } else if (preset.rhythm === 'heartbeat') {
          if (b % 2 === 0) { addKick(when, 0.85, true); addKick(when + 0.19 * beat, 0.55, true); }
        } else if (preset.rhythm === 'ticks') {
          if (b % 2 === 0) addKick(when, 0.55, true);
          addTick(when + beat * 0.25, -0.25 * preset.width, 0.7);
          addTick(when + beat * 0.75, 0.25 * preset.width, 0.8);
        } else if (preset.rhythm === 'lift') {
          if (b % 2 === 0) addKick(when, 0.95);
          if (b % 2 === 1) addTick(when + beat * 0.25, -0.2, 0.65);
          addTick(when + beat * 0.5, 0.2, 0.8);
        }
      }
    }
  }

  // --- Effects and master ---
  const delaySeconds = clamp((60 / tempo) * 0.75, 0.12, 1.4);
  applyDelay(delayInL, delayInR, sampleRate, delaySeconds, preset.delay, left, right);
  applyReverb(reverbSendL, reverbSendR, sampleRate, preset.reverb, 0.7 + preset.reverb, left, right);

  const fadeIn = Math.min(1.2, duration * 0.12);
  const fadeOut = Math.min(2.4, duration * 0.20);
  const targetPeak = 0.48 + preset.energy * 0.08;
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const env = smooth(t / fadeIn) * smooth((duration - t) / fadeOut);
    const l = left[i] * env, r = right[i] * env;
    left[i] = l; right[i] = r;
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
  }
  if (peak > 1e-8) {
    const gain = targetPeak / peak;
    for (let i = 0; i < frames; i++) {
      left[i] *= gain;
      right[i] *= gain;
    }
  }
  for (let i = 0; i < frames; i++) {
    if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) {
      throw new Error('Sound bed synthesis produced a non-finite sample');
    }
  }
  return { preset, duration: frames / sampleRate, sampleRate, left, right };
}
