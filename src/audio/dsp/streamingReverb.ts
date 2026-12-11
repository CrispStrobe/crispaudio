import {fft} from '../utils/fft';
import {fillImpulseChannel} from '../effects/Reverb';

// As in media/src/reverb.rs, a direct head provides samples immediately.
// The section starting at IR offset B can wait B samples for an FFT. Double
// the block size up to 4096, then share one transform across all later taps.
const HEAD = 64;
const MAX_BLOCK = 4096;

function partition(impulse: Float32Array, block: number) {
  const n = block * 2;
  const count = Math.ceil(impulse.length / block);
  const spectrum = () => ({re: new Float32Array(n), im: new Float32Array(n)});
  const kernels = Array.from({length: count}, (_, i) => {
    const pair = spectrum();
    pair.re.set(impulse.subarray(i * block, (i + 1) * block));
    fft(pair.re, pair.im);
    return pair;
  });
  const history = Array.from({length: count}, spectrum);
  const work = spectrum();
  const pending = new Float32Array(n);
  let cursor = 0, offset = 0;

  return (sample: number) => {
    const output = pending[offset];
    const input = history[cursor];
    input.re[offset++] = sample;
    if (offset !== block) return output;

    offset = 0;
    input.re.fill(0, block);
    input.im.fill(0);
    fft(input.re, input.im);
    work.re.fill(0);
    work.im.fill(0);
    for (let j = 0; j < count; j++) {
      const x = history[(cursor + count - j) % count], k = kernels[j];
      for (let i = 0; i < n; i++) {
        work.re[i] += x.re[i] * k.re[i] - x.im[i] * k.im[i];
        work.im[i] += x.re[i] * k.im[i] + x.im[i] * k.re[i];
      }
    }
    // Inverse FFT by exchanging real and imaginary components.
    fft(work.im, work.re);
    for (let i = 0; i < block; i++) {
      pending[i] = pending[block + i] + work.re[i] / n;
      pending[block + i] = work.re[block + i] / n;
    }
    pending[n - 1] = 0; // Two B-sample inputs occupy only 2B-1 output samples.
    cursor = (cursor + 1) % count;
    return output;
  };
}

function convolver(impulse: Float32Array) {
  const head = impulse.slice(0, HEAD), history = new Float32Array(HEAD);
  const sections: ReturnType<typeof partition>[] = [];
  for (let block = HEAD; block < impulse.length; block *= 2) {
    const end = block === MAX_BLOCK ? impulse.length : block * 2;
    sections.push(partition(impulse.subarray(block, end), block));
    if (block === MAX_BLOCK) break;
  }
  let cursor = 0;
  return (sample: number) => {
    history[cursor] = sample;
    let wet = 0;
    for (let i = 0; i < HEAD; i++) wet += history[(cursor - i) & (HEAD - 1)] * head[i];
    cursor = (cursor + 1) & (HEAD - 1);
    for (const section of sections) wet += section(sample);
    return wet;
  };
}

export function stereoReverb(length: number, rate: number, decay: number) {
  const impulse = [new Float32Array(length), new Float32Array(length)];
  let power = 0;
  for (let channel = 0; channel < 2; channel++) {
    fillImpulseChannel(impulse[channel], channel, rate, decay);
    for (const x of impulse[channel]) power += x * x;
  }
  // WebKit normalizes both channels together with -58 dB calibration.
  const scale = 10 ** (-58 / 20) * (44100 / rate) / Math.max(.000125, Math.sqrt(power / (length * 2)));
  return impulse.map(channel => {
    for (let i = 0; i < channel.length; i++) channel[i] *= scale;
    return convolver(channel);
  });
}
