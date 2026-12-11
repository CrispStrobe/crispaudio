/** Symmetric windowed sinc. The cutoff and the width of the transition
 * band follow the lower Nyquist frequency, including for 24:1 decimation.
 * Keep the filter centred on the requested instant (no group delay).
 */
function kernel(scale: number) {
  const radius = Math.ceil(96 * scale);
  const taps = 2 * radius;
  // As the impulse spreads out, fewer phases per input frame suffice.
  // Phase 1 is stored explicitly for interpolation across the last interval.
  const phases = Math.ceil(512 / scale);
  const weights = new Float32Array((phases + 1) * taps);
  const cutoff = .95 / scale;
  for (let p = 0; p <= phases; p++) {
    const row = p * taps;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = k - radius + 1 - p / phases;
      const a = Math.PI * x / radius;
      // Four-term Nuttall window with continuous first derivative.
      const window = .355768 + .487396 * Math.cos(a) + .144232 * Math.cos(2 * a) + .012604 * Math.cos(3 * a);
      const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
      weights[row + k] = sinc * window;
      sum += weights[row + k];
    }
    // Unit gain on DC for every fractional delay.
    for (let k = 0; k < taps; k++) weights[row + k] /= sum;
  }
  return {radius, taps, phases, weights};
}

// Share only immutable coefficients. No source, position or filter history
// survives a read. Limit the number of uncommon rate pairs retained.
const cache = new Map<number, ReturnType<typeof kernel>>();
function coefficients(scale: number) {
  const table = cache.get(scale) ?? kernel(scale);
  cache.delete(scale);
  cache.set(scale, table);
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  return table;
}

function filter(data: Float32Array, start: number, table: ReturnType<typeof kernel>, phase: number) {
  const {weights, taps} = table;
  const index = Math.floor(phase);
  const row = index * taps, fraction = phase - index;
  let a = 0, b = 0;
  // Only extend at the physical ends of the recording. A seek, trim or
  // block boundary inside the recording always has the same neighbours.
  if (start < 0 || start + taps > data.length) {
    for (let k = 0; k < taps; k++) {
      const x = data[Math.max(0, Math.min(data.length - 1, start + k))];
      a += x * weights[row + k];
      b += x * weights[row + taps + k];
    }
  } else if (!fraction) {
    for (let k = 0; k < taps; k++) a += data[start + k] * weights[row + k];
    return a;
  } else {
    for (let k = 0; k < taps; k++) {
      const x = data[start + k];
      a += x * weights[row + k];
      b += x * weights[row + taps + k];
    }
  }
  return a + (b - a) * fraction;
}

type Input = {
  channels: number;
  frames: number;
  sampleRate: number;
  read(first: number, count: number, signal: AbortSignal): Promise<AudioBuffer>;
};

export async function bandlimitedFrames(input: Input, offset: number, first: number, count: number,
  rate: number, signal: AbortSignal) {
  const {channels, frames, sampleRate} = input;
  const position = (i: number) => offset + (first + i) * sampleRate / rate;
  // Rounding the two timeline endpoints can extend the last sample by
  // a fraction of a frame. Never turn a broken link into a sustained tone.
  if (position(count - 1) >= frames + .5 || offset >= frames) throw new RangeError('Audio block outside source');
  const scale = Math.max(1, sampleRate / rate);
  const table = coefficients(scale);
  const {radius, phases} = table;
  const output = new AudioBuffer({numberOfChannels: channels, length: count, sampleRate: rate});
  // Bound the source read even for a maximum-size output at a much lower
  // clock. Fetch both halves of the filter before processing each slice.
  const step = Math.floor(131072 / scale);
  for (let from = 0; from < count; from += step) {
    const to = Math.min(count, from + step);
    const begin = Math.max(0, Math.floor(position(from)) - radius + 1);
    const end = Math.min(frames, Math.floor(position(to - 1)) + radius + 1);
    const block = await input.read(begin, end - begin, signal);
    signal.throwIfAborted();
    for (let ch = 0; ch < channels; ch++) {
      const data = block.getChannelData(ch), result = output.getChannelData(ch);
      for (let i = from; i < to; i++) {
        const x = position(i), base = Math.floor(x);
        result[i] = filter(data, base - begin - radius + 1, table, (x - base) * phases);
      }
    }
  }
  return output;
}
