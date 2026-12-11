import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {fileAudioSource, readTimelineFrames} from '../../../src/lib/timelineSource';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';

beforeEach(() => { vi.stubGlobal('AudioBuffer', RecallBuffer); });
afterEach(() => { vi.unstubAllGlobals(); });
const signal = new AbortController().signal;
const peaks = {min: new Float32Array(1), max: new Float32Array(1)};

// Synthesize only the source pages requested by the real file-backed reader.
// No filter coefficients, phase tables or other converter internals in the oracle.
function recording(sampleRate: number, frames: number, ...samples: ((frame: number) => number)[]) {
  const unused = async (): Promise<never> => { throw Error('Expected paged PCM'); };
  const regions = pcmRegions({
    sampleRate, channels: samples.length, frames, rf64: false, codec: 3, bits: 32, dataOffset: 44,
    decode: unused, readBlock: unused,
    async readFrames(first, count) {
      return samples.map(sample => Float32Array.from({length: count}, (_, i) => sample(first + i)));
    },
  });
  return fileAudioSource('probe.wav', regions, peaks);
}

// Residual energy relative to a unit sine (power 1/2). This penalizes phase
// and gain errors as well as imaging. A rejected tone must leave silence.
function checkResidual(label: string, data: Float32Array, ideal: (frame: number) => number) {
  let energy = 0;
  for (let i = 0; i < data.length; i++) energy += (data[i] - ideal(i)) ** 2;
  const db = 10 * Math.log10(2 * energy / data.length);
  if (process.env.CRISPAUDIO_SRC_REPORT) console.info(label, db.toFixed(2), 'dB');
  expect.soft(db, label).toBeLessThan(-90);
}

it.each([
  // The pass tones reach 90% of the lower Nyquist. For downsampling the
  // second channel contains a tone above the new Nyquist but below the old.
  [44100, 48000, 18337, 0],
  [44100, 48000, 20000, 0],
  [48000, 48000, 19753, 0],
  [8000, 192000, 3323, 0],
  [48000, 44100, 18337, 23717],
  [48000, 44100, 20000, 22073],
  [96000, 48000, 19753, 26401],
  [96000, 48000, 21600, 24017],
  [96000, 44100, 18337, 39037],
  [192000, 8000, 3323, 4503],
  [48000, 8000, 3323, 23717],
])('preserves %i → %i Hz phase and suppresses aliases (tones %i, %i Hz)', async (input, output, pass, stop) => {
  const tone = (hz: number, seconds: number) => Math.sin(2 * Math.PI * hz * seconds);
  const source = recording(input, input, i => tone(pass, i / input), i => tone(stop, i / input));
  const start = .125 + .387 / input, first = 281;
  const result = await readTimelineFrames(source, start, first, 4096, output, signal);
  const label = `${input} → ${output} Hz`;
  checkResidual(`${label} pass ${pass} Hz`, result.getChannelData(0), i => tone(pass, start + (first + i) / output));
  checkResidual(`${label} ${stop ? 'reject ' + stop + ' Hz' : 'silent channel'}`, result.getChannelData(1), () => 0);
});

it('seeks a chirp beyond signed 32-bit input frames without phase resets at page or mix boundaries', async () => {
  const input = 192000, output = 44100, epoch = 4 * 3600 - 1;
  // Keep oscillator arguments small at hour four. Sweep from 183 to 18,000 Hz in one second.
  const chirp = (t: number) => Math.sin(Math.PI * t * (366 + 17817 * t));
  const source = recording(input, (epoch + 1) * input, i => chirp((i - epoch * input) / input));
  const start = .4137 / input, first = 357;
  const read = async (at: number, count: number) => (await readTimelineFrames(
    source, start, epoch * output + first + at, count, output, signal,
  )).getChannelData(0);
  const all = await read(0, 43001);
  checkResidual('192000 → 44100 Hz sweep', all, i => chirp(start + (first + i) / output));
  const edges = [0, 1, 459, 7119, 32768, 32769, all.length];
  for (const part of [4, 0, 5, 1, 3, 2]) {
    const at = edges[part], block = await read(at, edges[part + 1] - at);
    expect(block.every((value, i) => value === all[at + i])).toBe(true);
  }
});

it.each([[44100, 48000], [48000, 44100], [96000, 48000], [192000, 8000]])(
  'preserves impulse area and timing after a fractional trim at %i → %i Hz', async (input, output) => {
    const source = recording(input, 4096, i => i === 2048 ? 1 : 0);
    const start = .375 / input, center = (2048 / input - start) * output;
    const block = await readTimelineFrames(source, start, 0, Math.floor(4096 * output / input), output, signal);
    const data = block.getChannelData(0);
    const area = data.reduce((sum, x) => sum + x, 0);
    const centroid = data.reduce((sum, x, i) => sum + x * i, 0) / area;
    expect(Math.abs(area * input / output - 1)).toBeLessThan(.0001);
    expect(Math.abs(centroid - center)).toBeLessThan(.001);
    expect(data.indexOf(Math.max(...data))).toBe(Math.round(center));
  },
);

it.each([[1, 8000, 192000], [53, 192000, 8000], [37, 44100, 48000]])(
  'holds stereo DC through both edges of a %i-frame float source at %i → %i Hz', async (frames, input, output) => {
    const source = recording(input, frames, () => 1.25, () => -.625);
    const block = await readTimelineFrames(source, 0, 0, Math.round(frames * output / input), output, signal);
    for (const [ch, level] of [1.25, -.625].entries()) {
      expect(block.getChannelData(ch).every(v => Math.abs(v - level) < 1e-6)).toBe(true);
    }
  },
);

it('keeps the aligned PCM path bit-exact when timeline rounding needs one extra frame', async () => {
  const rate = 48000;
  const pcm = [0, .25, -1, 1, -1, 1, -.25, .75];
  const source = recording(rate, pcm.length, i => pcm[i]);
  const read = async (first: number, count: number) =>
    (await readTimelineFrames(source, 0, first, count, rate, signal)).getChannelData(0);
  const all = await read(0, pcm.length + 1);
  expect([...all]).toEqual([...pcm, .75]);
  expect([...await read(0, pcm.length), ...await read(pcm.length, 1)]).toEqual([...all]);
  await expect(read(0, pcm.length + 2)).rejects.toThrow(RangeError);
});
