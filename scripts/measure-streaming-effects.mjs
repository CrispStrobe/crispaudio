// node scripts/measure-streaming-effects.mjs [--four-hours]
// Generated CPU and DSP-state measurement only. No device, scheduler, file
// reads, WAV encoding or wall-clock playback. Run from the repository root.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {createServer} from 'vite';

const {values} = parseArgs({options: {'four-hours': {type: 'boolean'}}});
const rate = 48000, block = 32768;
const duration = values['four-hours'] ? 14400 : 60;
const frames = duration * rate;
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});

try {
  const {prepareEffects} = await server.ssrLoadModule('/src/lib/streamingEffects.ts');
  // Four distinct periodic mono inputs. Repeating one exact block permits a
  // steady-state check for dropped samples, resets and long-term drift.
  const input = Array.from({length: 4}, (_, ch) => Float32Array.from({length: block}, (_, i) =>
    .16 * Math.sin(2 * Math.PI * (270 + ch * 109) * i / block) +
    .012 * Math.sin(2 * Math.PI * (3207 + ch * 159) * i / block)));
  const fx = (type, params = {}) => ({type, params, enabled: true});
  const strips = input.map((_, ch) => prepareEffects([
    fx('highpass', {freq: 70 + ch * 20}), fx('peaking', {freq: 1300 + ch * 100, gain: 2, q: 1.25}),
  ], rate, true));
  const final = prepareEffects([fx('compressor'), fx('delay', {feedback: .4, time: .3, mix: .25})], rate, false);
  const stateBytes = [...strips, final].reduce((sum, plan) => sum + plan.stateBytes, 0);
  assert.ok(stateBytes < 256 * 1024);
  function createRender() {
    const tracks = strips.map(plan => plan.create()), master = final.create();
    const mono = new Float32Array(block), left = new Float32Array(block), right = new Float32Array(block);
    const pair = [left, right];
    return (first, count, offset = 0) => {
      left.fill(0);
      right.fill(0);
      for (let ch = 0; ch < tracks.length; ch++) {
        mono.set(input[ch].subarray(offset, offset + count));
        tracks[ch].process(mono, mono, 0, count, first);
        for (let i = 0; i < count; i++) {
          left[i] += mono[i] * (4 - ch) / 4;
          right[i] += mono[i] * (1 + ch) / 4;
        }
      }
      master.process(left, right, 0, count, first);
      return pair;
    };
  }
  // A separate instance with different pull boundaries must reproduce the
  // attack and feedback transients before the input conditions settle.
  const reference = createRender(), replay = createRender();
  for (let i = 0; i < block * 8; i += block) {
    const pair = reference(i, block);
    for (let j = 0; j < block; j += 8191) {
      const count = Math.min(block - j, 8191);
      const actual = replay(i + j, count, j);
      for (let c = 0; c < 2; c++) assert.deepEqual(actual[c].subarray(0, count), pair[c].subarray(j, j + count));
    }
  }

  const render = createRender();
  const digest = createHash('sha256');
  const start = performance.now();
  let peak = 0, energy = 0, steady, checkedBlocks = 0, peakArrayBuffers = 0;
  for (let frame = 0; frame < frames; frame += block) {
    const count = Math.min(block, frames - frame);
    const pair = render(frame, count);
    if (frame >= 30 * rate) {
      if (!steady) steady = pair.map(plane => plane.slice());
      for (let c = 0; c < 2; c++) assert.deepEqual(pair[c].subarray(0, count), steady[c].subarray(0, count));
      checkedBlocks++;
    }
    for (const channel of pair) {
      digest.update(channel.subarray(0, count));
      for (let i = 0; i < count; i++) {
        peak = Math.max(peak, Math.abs(channel[i]));
        energy += channel[i] * channel[i];
      }
    }
    if (frame % (64 * block) === 0) peakArrayBuffers = Math.max(peakArrayBuffers, process.memoryUsage().arrayBuffers);
  }
  const elapsedSeconds = (performance.now() - start) / 1000;
  const rms = Math.sqrt(energy / (2 * frames));
  assert.ok(checkedBlocks > 0 && rms > .09 && rms < .10 && peak > .3 && peak < .4);
  console.log(JSON.stringify({
    generated: true, sampleRate: rate, duration, frames, monoInputs: input.length, block,
    inputFrames: frames * input.length, splitReplayFrames: 8 * block, steadyBlocksChecked: checkedBlocks,
    peak, rms, sha256PlanarBlocks: digest.digest('hex'), stateBytes, sampledProcessArrayBufferPeak: peakArrayBuffers,
    processPeakRSSBytes: process.resourceUsage().maxRSS * 1024, elapsedSeconds, speed: duration / elapsedSeconds,
  }, null, 2));
} finally {
  await server.close();
}
