import type {WaveformRequest} from './clipWaveformScheduler';
import {regionBytes} from './pcmRegions';

export interface PcmDetail {
  first: number;
  end: number;
  stride: number;
  min: Float32Array;
  max: Float32Array;
}

/** Refine linked waveforms when an overview peak covers more than one pixel.
 * Read outside the playback LRU and retain only reduced channel-zero extrema.
 * Geometry keys include the reader identity so a new link gets fresh peaks.
 */
export async function pcmDetail(
  requests: WaveformRequest[], start: number, end: number, zoom: number, signal: AbortSignal,
) {
  const result = new Map<string, PcmDetail>();
  // Across all visible clips allow 128 MiB of input work per settled viewport
  // and at most 4 MiB of retained peak pairs. Fall back to the full overview.
  let remaining = 4 * regionBytes, binsLeft = 524288;
  for (const {clip, source, geometry} of requests) {
    signal.throwIfAborted();
    if (!source.regions || source.duration * zoom <= source.peaks.max.length) continue;
    const {wav} = source.regions, rate = wav.sampleRate;
    const left = Math.max(0, start - clip.startTime - 2 / zoom);
    const right = Math.min(clip.duration, end - clip.startTime + 2 / zoom);
    if (left >= right) continue;
    const first = Math.max(0, Math.floor((clip.sourceOffset + left) * rate));
    const last = Math.min(wav.frames, Math.ceil((clip.sourceOffset + right) * rate));
    const bytes = (last - first) * wav.channels * 4;
    const stride = Math.max(1, Math.floor(rate / zoom / 4));
    const bins = Math.ceil((last - first) / stride);
    if (last <= first || bytes > regionBytes || bytes > remaining || bins > binsLeft) continue;
    remaining -= bytes;
    binsLeft -= bins;
    const min = new Float32Array(bins), max = new Float32Array(bins);
    try {
      for (let pos = first; pos < last;) {
        const count = Math.min(131072, last - pos);
        const [samples] = await wav.readFrames(pos, count, signal);
        signal.throwIfAborted();
        for (let i = 0; i < count;) {
          const bin = Math.floor((pos - first + i) / stride);
          const stop = Math.min(count, first + (bin + 1) * stride - pos);
          for (; i < stop; i++) {
            min[bin] = Math.min(min[bin], samples[i]);
            max[bin] = Math.max(max[bin], samples[i]);
          }
        }
        pos += count;
      }
      result.set(geometry, {first, end: last, stride, min, max});
    } catch {
      signal.throwIfAborted();
      // A failed or incomplete read must never replace the verified shape.
    }
  }
  return result;
}
