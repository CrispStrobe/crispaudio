import type {PcmWav} from './pcmWav';
import {parseTimelineTime} from './timelineTime';

const pageFrames = 131072;
const pageLimit = 8;
export const regionBytes = 32 * 1024 * 1024;

/** The endpoint is exclusive. Display enough decimals to round-trip a sample
 * even at 192 kHz, including the last frame of a multi-hour recording. */
export function frameTimeText(frame: number, rate: number) {
  const whole = Math.floor(frame / rate);
  const pad = (n: number) => String(n).padStart(2, '0');
  const fraction = ((frame % rate) / rate).toFixed(6).slice(1).replace(/0+$/, '').replace(/\.$/, '');
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map(pad).join(':') + fraction;
}

export function pcmSelection(wav: PcmWav, from: string, to: string) {
  const a = parseTimelineTime(from), b = parseTimelineTime(to);
  if (a === null || b === null) return null;
  const first = Math.round(a * wav.sampleRate), end = Math.round(b * wav.sampleRate);
  if (first >= end || end > wav.frames) return null;
  const count = end - first;
  return {first, end, count, bytes: count * wav.channels * 4};
}

/** A whole archive shares one page budget across all of its recordings. */
export function pcmPageCache() {
  return {next: 0, pages: new Map<string, Float32Array[]>()};
}

/** Private to a File snapshot. Preview and insertion share decoded pages,
 * but an inserted buffer never aliases the cache or retains the original. */
export function pcmRegions(wav: PcmWav, cache = pcmPageCache()) {
  const {pages} = cache;
  const owner = cache.next++;

  async function buffer(first: number, count: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const {sampleRate, channels, frames} = wav;
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 0 ||
        count <= 0 || first > frames - count || count * channels * 4 > regionBytes) {
      throw new RangeError('Invalid WAV region');
    }
    const result = new AudioBuffer({length: count, sampleRate, numberOfChannels: channels});
    const planes = Array.from({length: channels}, (_, ch) => result.getChannelData(ch));
    const end = first + count;
    for (let pos = first; pos < end;) {
      const start = Math.floor(pos / pageFrames) * pageFrames;
      const key = owner + '/' + start;
      let page = pages.get(key);
      if (!page) {
        page = await wav.readFrames(start, Math.min(pageFrames, frames - start), signal);
        signal.throwIfAborted();
      }
      pages.delete(key);
      pages.set(key, page);
      if (pages.size > pageLimit) pages.delete(pages.keys().next().value!);
      const stop = Math.min(start + pageFrames, end);
      for (let ch = 0; ch < channels; ch++) {
        planes[ch].set(page[ch].subarray(pos - start, stop - start), pos - first);
      }
      pos = stop;
    }
    return result;
  }
  return {wav, buffer};
}

export type PcmRegions = ReturnType<typeof pcmRegions> & {otiozMember?: string};
