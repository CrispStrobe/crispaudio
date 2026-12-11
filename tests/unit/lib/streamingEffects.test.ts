import {expect, it} from 'vitest';
import {buildBitCrushCurve} from '../../../src/audio/effects/BitCrush';
import {fillImpulseChannel} from '../../../src/audio/effects/Reverb';
import {EQ_TYPES, eqResponse} from '../../../src/lib/equalizer';
import {prepareEffects} from '../../../src/lib/streamingEffects';
import type {EffectConfig, EffectType} from '../../../src/types/audio';

const fx = (type: EffectType, params: EffectConfig['params'] = {}, automation?: EffectConfig['automation']): EffectConfig =>
  ({type, params, automation, enabled: true});
const rate = 48000;
const impulse = (length: number) => {const data = new Float32Array(length); data[0] = 1; return data;};
const steps = [{time: 0, value: 0, curve: 'step' as const}, {time: .01, value: 1}, {time: .081, value: .2}];

it('preserves all twelve inserts and their absolute lanes through irregular blocks and a second pass', () => {
  const chain = [
    ...EQ_TYPES.map(type => fx(type, {gain: 3, freq: 700})),
    fx('delay', {}, {time: [{time: .1, value: .01}, {time: .2, value: .02}],
      mix: steps, feedback: [{time: 1, value: .4}]}),
    fx('compressor'), fx('reverb', {size: .03}, {mix: steps}), fx('distortion', {}, {mix: steps}),
    fx('bitcrush', {bits: 12}, {mix: steps}), fx('chorus', {}, {rate: steps, depth: steps, mix: steps}),
    fx('ringmod', {}, {freq: [{time: 0, value: 500}, {time: .2, value: 150}], mix: steps}),
  ];
  const plan = prepareEffects(chain, rate, false);
  expect(plan.count).toBe(12);
  expect(plan.stateBytes).toBeLessThan(4 * 1024 ** 2);
  const render = (ends: number[]) => {
    const rack = plan.create();
    const l = Float32Array.from({length: 34000}, (_, i) => .2 * Math.sin(i * .12));
    const r = l.map((_, i) => .1 * Math.cos(i * .05));
    let start = 0;
    for (const end of ends) {
      rack.process(l, r, start, end, start + 29);
      start = end;
    }
    expect(l.some(v => Math.abs(v) > 1e-3)).toBe(true);
    expect(l.every(Number.isFinite) && r.every(Number.isFinite)).toBe(true);
    return [l, r];
  };
  const one = render([34000]), split = render([1, 31, 128, 129, 4100, 9111, 32768, 34000]);
  expect(split[0].every((x, i) => x === one[0][i])).toBe(true);
  expect(split[1].every((x, i) => x === one[1][i])).toBe(true);
});

it.each(EQ_TYPES)('matches the %s rack response with independent channel state', type => {
  const effect = fx(type, {freq: 1200, gain: 6, q: 2});
  const input = impulse(12000), other = new Float32Array(input.length);
  prepareEffects([effect], rate, false).create().process(input, other, 0, input.length, 0);
  expect(other.every(x => x === 0)).toBe(true);
  const frequencies = [50, 1200, 8000];
  eqResponse([effect], frequencies, rate).forEach((expected, n) => {
    let re = 0, im = 0;
    input.forEach((v, i) => {
      const angle = 2 * Math.PI * frequencies[n] * i / rate;
      re += v * Math.cos(angle);
      im += v * Math.sin(angle);
    });
    expect(Math.hypot(re, im)).toBeCloseTo(10 ** (expected / 20), 6);
  });
});

it('keeps fractional echoes and feedback across writes, including dry automation spans', () => {
  const sampleRate = 8192;
  const delay = fx('delay', {time: 256.5 / sampleRate, feedback: .5}, {
    mix: [{time: 0, value: 0, curve: 'step'}, {time: 300 / sampleRate, value: 1}],
  });
  const plan = prepareEffects([delay], sampleRate, true);
  const data = impulse(plan.tailFrames + 1), rack = plan.create();
  rack.process(data, data, 0, 257, 0);
  rack.process(data, data, 257, data.length, 257);
  expect(data[0]).toBe(1);
  expect(data.slice(1, 640).every(x => x === 0)).toBe(true);
  // Two half-sample interpolations, one 128-frame feedback quantum.
  expect([...data.slice(640, 643)]).toEqual([.125, .25, .125]);
  expect(data.at(-1)).toBeLessThan(1e-6);
});

it('sums both chorus taps and keeps bitcrush table interpolation at a steep edge', () => {
  const l = impulse(2000), r = new Float32Array(l.length);
  prepareEffects([fx('chorus', {mix: 1, depth: 0})], rate, true).create().process(l, r, 0, l.length, 0);
  expect(l[960]).toBe(1);
  expect(l[1440]).toBe(1);
  expect(l.reduce((a, v) => a + Math.abs(v), 0)).toBe(2);
  const x = Float32Array.of(-1.1, -.125, 0, .125, 1.1), curve = buildBitCrushCurve(3);
  prepareEffects([fx('bitcrush', {bits: 3, mix: 1})], rate, true).create().process(x, r, 0, x.length, 0);
  expect([...x]).toEqual([-1, curve[28671] * .4375 + curve[28672] * .5625, 0,
    curve[36863] * .5625 + curve[36864] * .4375, 1]);
});

it('integrates ring carrier automation through a long silent prefix without sample-sized state', () => {
  const first = rate * 3600 * 4;
  const freq = [{time: 0, value: 100}, {time: 1, value: 500, curve: 'step' as const}, {time: 1.5, value: 250}];
  const plan = prepareEffects([fx('ringmod', {mix: 1}, {freq})], rate, true);
  const data = new Float32Array(100).fill(1);
  plan.create().process(data, data, 0, data.length, first);
  const ramp = 100 + 400 * (rate - 1) / (2 * rate);
  for (const i of [0, 1, 54, 99]) {
    expect(data[i]).toBeCloseTo(Math.sin(2 * Math.PI * (ramp + (first + i) * 250 / rate)), 6);
  }
});

// Reference samples from media/src/compressor.rs and distortion.rs at 48 kHz.
// Process the same two-level input through attack, sustain and release.
it.each(['compressor', 'distortion'] as const)('tracks the native %s and its delayed wet samples', type => {
  const input = Float32Array.from({length: rate}, (_, i) => i < 200 || i >= 44000 ? 0 : i < 24000 ? .75 : .015625);
  const r = input.map(x => -.25 * x);
  const plan = prepareEffects([fx(type, {mix: 1})], rate, false);
  plan.create().process(input, r, 0, input.length, 0);
  const expected = type === 'compressor'
    ? [[487, 0], [488, .440740764], [900, .437194407], [6000, .436631143], [24288, .009578822],
      [28500, .036900815], [32500, .046588629], [42000, .048617590], [44288, 0]]
    : [[487, .782419205], [488, .782419086], [24288, .037468746], [28500, .037467398], [44288, .000000029]];
  for (const [i, value] of expected) {
    expect(Math.abs(input[i] - value)).toBeLessThan(type === 'compressor' ? 2e-5 : 1e-7);
    if (type === 'compressor') expect(r[i]).toBe(-.25 * input[i]);
  }
});

it('retains the oversampling tail of a one-sample input, peaking 192 frames later', () => {
  const l = impulse(600), r = l.map(x => -x);
  const plan = prepareEffects([fx('distortion', {mix: 1})], rate, false);
  plan.create().process(l, r, 0, 600, 0);
  expect(l.indexOf(Math.max(...l))).toBe(192);
  expect(l.every((x, i) => Math.abs(x + r[i]) < 1e-7)).toBe(true);
  expect(l.slice(plan.tailFrames + 1).every(x => x === 0)).toBe(true);
});

it('matches mono compressor warm-up to the same late clip preceded by explicit silence', () => {
  const first = 12347, length = 700;
  const plan = prepareEffects([fx('compressor', {release: 0})], 44100, true);
  const full = new Float32Array(first + length), late = impulse(length), right = new Float32Array(length);
  full[first] = 1;
  plan.create().process(full, new Float32Array(full.length), 0, full.length, 0);
  plan.create().process(late, right, 0, length, first);
  expect(plan.mono).toBe(false);
  expect(late.findIndex(x => x > 0)).toBe(264);
  expect(late).toEqual(full.slice(first));
  expect(right).toEqual(late);
});

it('matches independent sparse convolution across FFT partitions and stereo promotion', () => {
  const size = .05, decay = .6;
  const plan = prepareEffects([fx('reverb', {size, decay, mix: 1})], rate, true);
  const length = Math.round((.1 + size * 4.9) * rate);
  expect(plan.tailFrames).toBe(length - 1);
  expect(plan.mono).toBe(false);
  const ir = [new Float32Array(length), new Float32Array(length)];
  ir.forEach((channel, ch) => fillImpulseChannel(channel, ch, rate, decay));
  const power = ir.reduce((sum, channel) => channel.reduce((n, x) => n + x * x, sum), 0);
  const scale = 10 ** (-58 / 20) * 44100 / rate / Math.sqrt(power / (length * 2));
  const impulses = [[0, .5], [63, -.25], [4097, .125], [9300, -.5]];
  const input = new Float32Array(28000);
  for (const [i, x] of impulses) input[i] = x;
  const data = [input.slice(), new Float32Array(input.length)];
  plan.create().process(data[0], data[1], 0, input.length, 0);
  data.forEach((channel, ch) => {
    let error = 0;
    channel.forEach((x, i) => {
      let expected = .3 * input[i];
      for (const [at, value] of impulses) expected += value * scale * (ir[ch][i - at] ?? 0);
      error = Math.max(error, Math.abs(x - expected));
    });
    expect(error).toBeLessThan(1e-7);
  });
});

it('rejects unsupported, oversized and discontinuous processing before it can silently lose samples', () => {
  const bad = fx('unknown' as EffectType), delay = fx('delay', {feedback: .95, time: 2});
  expect(prepareEffects([{...bad, enabled: false}], rate, true).active).toBe(false);
  for (const effect of [bad, fx('delay', {mix: NaN}), fx('ringmod', {}, {time: steps})]) {
    expect(() => prepareEffects([effect], rate, false)).toThrow('streamingMix.unsupported');
  }
  expect(() => prepareEffects([delay], rate, false)).toThrow('streamingMix.tailLimit');
  expect(() => prepareEffects([fx('lowpass', {q: 1000})], rate, false)).toThrow('streamingMix.tailLimit');
  expect(() => prepareEffects([fx('reverb', {size: 1})], 192000, true)).toThrow('streamingMix.memory');
  const rack = prepareEffects([fx('compressor')], rate, true).create();
  rack.process(impulse(100), impulse(100), 0, 100, 0);
  expect(() => rack.process(impulse(30), impulse(30), 0, 30, 101)).toThrow('streamingMix.invalid');
});

it('keeps static and held carrier frequency in phase after four hours', () => {
  const first = 4 * 3600 * rate, frames = 513;
  function render(automation?: EffectConfig['automation']) {
    const l = new Float32Array(frames).fill(1);
    const rack = prepareEffects([fx('ringmod', {freq: 200, mix: 1}, automation)], rate, true).create();
    rack.process(l, l, 0, 127, first);
    rack.process(l, l, 127, frames, first + 127);
    return l;
  }
  const data = render();
  expect(data).toEqual(render({freq: [{time: 0, value: 200}]}));
  expect(data[0]).toBe(0);
  for (const i of [1, 60, 126, 127, 128, 240, 512]) {
    expect(data[i]).toBeCloseTo(Math.sin(2 * Math.PI * i * 200 / rate), 6);
  }
});
