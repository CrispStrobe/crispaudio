import {stereoCompressor} from '../audio/dsp/streamingCompressor';
import {oversampledDistortion} from '../audio/dsp/streamingDistortion';
import {stereoReverb} from '../audio/dsp/streamingReverb';
import {createDistortionCurve} from '../audio/effects/Distortion';
import type {EffectConfig} from '../types/audio';
import {effectParameterDefault, validEffectAutomation, type DelayParameter} from './effectAutomation';
import {eqCoefficients, eqParameters, isEQ, type EQType} from './equalizer';
import {normalizeGainPoints} from './mixAutomation';

type Process = (left: Float32Array, right: Float32Array, start: number, end: number, first: number) => void;
type Insert = {mono: boolean; stateBytes: number; tailFrames: number; create: () => Process};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const f32 = Math.fround;
const QUANTUM = 128;
const FLOOR = 1e-6; // -120 dB decay for recursive filters and echo feedback.

function parameter(fx: EffectConfig, key: DelayParameter, min = 0, max = 1) {
  const points = normalizeGainPoints(fx.automation?.[key]);
  const fixed = clamp(fx.params[key] ?? effectParameterDefault(fx.type, key), min, max);
  const peak = points.length ? points.reduce((v, p) => Math.max(p.value, v), 0) : fixed;
  return {points, fixed, peak};
}

// Advance once per automation point. Oscillators need the sum of the rates
// at all preceding project samples, even for clips starting hours into the
// edit. Each step/linear span is an arithmetic series. No silent PCM scan,
// accumulated phase drift or phase reset at a render-block boundary.
function lane({points, fixed}: ReturnType<typeof parameter>, rate: number, scale = 1) {
  let next = 0, origin = 0, cycles = 0, slope = 0;
  let value = (points[0]?.value ?? fixed) * scale;
  function sum(n: number) {
    return n * (value + .5 * (n - 1) * slope);
  }
  function advance(frame: number) {
    while (next < points.length && points[next].time <= frame / rate) {
      const a = points[next++], b = points[next];
      const floor = Math.floor(a.time * rate);
      const start = floor / rate < a.time ? floor + 1 : floor;
      cycles = (cycles + sum(start - origin) / rate) % 1;
      origin = start;
      slope = !b || start / rate >= b.time || a.curve === 'step' ? 0 : (b.value - a.value) * scale / ((b.time - a.time) * rate);
      value = a.value * scale + (start - a.time * rate) * slope;
    }
  }
  return {
    at(frame: number) {
      advance(frame);
      return value + (frame - origin) * slope;
    },
    sine(frame: number) {
      advance(frame);
      // Keep the integrated rate in double precision in both cases. Rounding a
      // static frequency increment to Float32 can lose cycles over hours.
      const phase = cycles + sum(frame - origin) / rate;
      return Math.sin(2 * Math.PI * (phase % 1));
    },
  };
}

function biquad(type: EQType, p: EffectConfig['params'], rate: number, mono: boolean): Insert {
  const {freq, gain} = eqParameters(type, p, rate);
  const {a, b} = eqCoefficients(type, p, rate);
  if (freq === rate / 2) {
    // Avoid realizing a pole/zero cancellation at z = -1 as an unstable IIR.
    b[0] = type === 'highpass' ? 0 : type === 'lowshelf' ? 10 ** (gain / 20) : 1;
    b[1] = b[2] = a[1] = a[2] = 0;
  }
  const discriminant = a[1] ** 2 - 4 * a[2];
  const radius = discriminant < 0 ? Math.sqrt(a[2]) : (Math.abs(a[1]) + Math.sqrt(discriminant)) / 2;
  if (!(radius < 1)) throw new Error('streamingMix.tailLimit');
  const tailFrames = !radius || b.every((x, i) => x === a[i]) ? 0 : 2 + Math.ceil(Math.log(FLOOR) / Math.log(radius));
  function channel() {
    let z1 = 0, z2 = 0;
    return (data: Float32Array, start: number, end: number) => {
      for (let i = start; i < end; i++) {
        const x = data[i], y = x * b[0] + z1;
        z1 = x * b[1] - y * a[1] + z2;
        z2 = x * b[2] - y * a[2];
        data[i] = y;
      }
    };
  }
  return {mono, stateBytes: 32, tailFrames, create() {
    const left = channel(), right = channel();
    return (l, r, start, end) => {
      left(l, start, end);
      if (!mono) right(r, start, end);
    };
  }};
}

function readDelay(history: Float32Array, cursor: number, frames: number) {
  const whole = Math.floor(frames);
  const near = (cursor + history.length - whole) % history.length;
  const far = near ? near - 1 : history.length - 1;
  return history[near] + (history[far] - history[near]) * (frames - whole);
}

function delay(fx: EffectConfig, rate: number, mono: boolean): Insert {
  const time = parameter(fx, 'time', 0, 2), feedback = parameter(fx, 'feedback', 0, .95);
  const mix = parameter(fx, 'mix');
  const frames = Math.ceil(f32(time.peak) * rate);
  const length = frames + 2;
  const repeats = feedback.peak ? Math.ceil(Math.log(FLOOR) / Math.log(f32(feedback.peak))) : 0;
  const tailFrames = mix.peak ? frames + repeats * (frames + QUANTUM) : 0;
  function channel() {
    const history = new Float32Array(length), loop = new Float32Array(QUANTUM);
    const wet = lane(mix, rate), fb = lane(feedback, rate), seconds = lane(time, rate);
    let cursor = 0, echo = 0;
    return (data: Float32Array, start: number, end: number, frame: number) => {
      for (let i = start; i < end; i++, frame++) {
        // Match the native/WebKit profile. Only the cyclic branch incurs an
        // extra render quantum. A zero-second direct delay remains immediate.
        history[cursor] = data[i] + loop[echo] * f32(fb.at(frame));
        loop[echo] = readDelay(history, cursor, f32(seconds.at(frame)) * rate);
        const amount = wet.at(frame);
        data[i] = data[i] * (1 - amount) + loop[echo] * amount;
        if (++echo === QUANTUM) echo = 0;
        if (++cursor === length) cursor = 0;
      }
    };
  }
  return {mono, stateBytes: (length + QUANTUM) * (mono ? 4 : 8), tailFrames, create() {
    const left = channel(), right = mono ? undefined : channel();
    return (l, r, start, end, first) => {
      left(l, start, end, first);
      right?.(r, start, end, first);
    };
  }};
}

function chorus(fx: EffectConfig, rate: number, mono: boolean): Insert {
  const depth = parameter(fx, 'depth'), mix = parameter(fx, 'mix');
  const speed = parameter(fx, 'rate', -rate / 2, rate / 2);
  const frames = Math.ceil((.03 + .01 * depth.peak) * rate);
  const length = frames + 2;
  return {mono, stateBytes: length * (mono ? 4 : 8), tailFrames: mix.peak ? frames : 0, create() {
    const left = new Float32Array(length), right = mono ? undefined : new Float32Array(length);
    const firstLfo = lane(speed, rate), secondLfo = lane(speed, rate, 1.2);
    const modulation = lane(depth, rate), wet = lane(mix, rate);
    let cursor = 0;
    function step(history: Float32Array, x: number, t1: number, t2: number, amount: number) {
      history[cursor] = x;
      const taps = readDelay(history, cursor, t1) + readDelay(history, cursor, t2);
      return x * (1 - amount) + taps * amount;
    }
    return (l, r, start, end, frame) => {
      for (let i = start; i < end; i++, frame++) {
        const amount = wet.at(frame), d = .01 * modulation.at(frame);
        const t1 = (.02 + d * firstLfo.sine(frame)) * rate;
        const t2 = (.03 + d * secondLfo.sine(frame)) * rate;
        l[i] = step(left, l[i], t1, t2, amount);
        if (right) r[i] = step(right, r[i], t1, t2, amount);
        if (++cursor === length) cursor = 0;
      }
    };
  }};
}

function prepare(fx: EffectConfig, rate: number, mono: boolean): Insert {
  const p = fx.params;
  if (!p || !Object.values(p).every(Number.isFinite) || !validEffectAutomation(fx))
    throw new Error('streamingMix.unsupported');
  if (isEQ(fx.type)) return biquad(fx.type, p, rate, mono);
  if (fx.type === 'delay') return delay(fx, rate, mono);
  if (fx.type === 'chorus') return chorus(fx, rate, mono);
  if (fx.type === 'compressor') {
    const frames = Math.floor(.006 * rate);
    return {mono: false, stateBytes: 8 * frames, tailFrames: frames,
      create: () => stereoCompressor(p, rate, frames, mono)};
  }
  const mix = parameter(fx, 'mix');
  if (fx.type === 'reverb') {
    const length = Math.round((.1 + clamp(p.size ?? .5, 0, 1) * 4.9) * rate);
    // Include both FFT histories, kernels, temporary IR, scratch and overlap.
    return {mono: false, stateBytes: length * 96 + 1048576, tailFrames: mix.peak ? length - 1 : 0, create() {
      const [left, right] = stereoReverb(length, rate, Math.max(.01, p.decay ?? 1.5));
      const wet = lane(mix, rate);
      return (l, r, start, end, frame) => {
        for (let i = start; i < end; i++, frame++) {
          const amount = wet.at(frame), dry = 1 - .7 * amount;
          const x = l[i], y = mono ? x : r[i];
          l[i] = x * dry + left(x) * amount;
          r[i] = y * dry + right(y) * amount;
        }
      };
    }};
  }
  if (fx.type === 'ringmod') {
    const frequency = parameter(fx, 'freq', .1, rate / 2);
    return {mono, stateBytes: 0, tailFrames: 0, create() {
      const carrier = lane(frequency, rate), wet = lane(mix, rate);
      return (l, r, start, end, frame) => {
        for (let i = start; i < end; i++, frame++) {
          const gain = 1 + wet.at(frame) * (carrier.sine(frame) - 1);
          l[i] *= gain;
          if (!mono) r[i] *= gain;
        }
      };
    }};
  }
  if (fx.type !== 'bitcrush' && fx.type !== 'distortion') throw new Error('streamingMix.unsupported');
  const oversample = fx.type === 'distortion';
  return {mono, stateBytes: oversample ? 1024 + (mono ? 1 : 2) * 6 * 512 : 0,
    tailFrames: oversample && mix.peak ? 384 : 0, create() {
      const wet = lane(mix, rate);
      const levels = 2 ** (clamp(Math.round(p.bits ?? 8), 1, 16) - 1);
      // Interpolate the two entries of the GUI's 65536-point curve on
      // demand instead of storing an entire 256 KiB table per insert.
      const table = (i: number) => Math.round((i * 2 / 65535 - 1) * levels) / levels;
      function crush(x: number) {
        const index = f32(f32(clamp(x, -1, 1) + 1) * 32767.5), i = Math.floor(index);
        const a = table(i);
        return a + (table(Math.min(i + 1, 65535)) - a) * (index - i);
      }
      const curve = oversample ? createDistortionCurve('tanh', p.drive ?? .5) : undefined;
      const left = curve ? oversampledDistortion(curve) : crush;
      const right = curve && !mono ? oversampledDistortion(curve) : crush;
      return (l, r, start, end, frame) => {
        for (let i = start; i < end; i++, frame++) {
          const amount = wet.at(frame);
          l[i] = l[i] * (1 - amount) + left(l[i]) * amount;
          if (!mono) r[i] = r[i] * (1 - amount) + right(r[i]) * amount;
        }
      };
    }};
}

/** Preflight every active insert before allocating sample histories. A new
 * render owns fresh state. Calls within a render must be contiguous and pass
 * the absolute project frame corresponding to the first processed sample. */
export function prepareEffects(chain: EffectConfig[] | undefined, rate: number, mono: boolean) {
  const inserts: Insert[] = [];
  let stateBytes = 0, tailFrames = 0;
  for (const fx of chain ?? []) {
    if (!fx.enabled) continue;
    const insert = prepare(fx, rate, mono);
    mono = insert.mono;
    stateBytes += insert.stateBytes + 1024;
    tailFrames += insert.tailFrames;
    if (stateBytes > 64 * 1024 * 1024 || inserts.length >= 1024) throw new Error('streamingMix.memory');
    if (tailFrames > 60 * rate) throw new Error('streamingMix.tailLimit');
    inserts.push(insert);
  }
  return {mono, stateBytes, tailFrames, count: inserts.length, active: !!inserts.length, create() {
    const processors = inserts.map(insert => insert.create());
    let next: number | undefined;
    return {
      process(left: Float32Array, right: Float32Array, start: number, end: number, first: number) {
        if (start === end || !processors.length) return;
        if (next !== undefined && next !== first) throw new Error('streamingMix.invalid');
        for (const process of processors) process(left, right, start, end, first);
        next = first + (end - start);
      },
    };
  }};
}
