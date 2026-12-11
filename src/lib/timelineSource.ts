import type {AudioSource, LinkedAudioSource, TimelineProject} from '../types/audio';
import {regionBytes, type PcmRegions} from './pcmRegions';

export function fileAudioSource(name: string, regions: PcmRegions, peaks: AudioSource['peaks']): LinkedAudioSource {
  const {frames, channels, sampleRate} = regions.wav;
  return {id: crypto.randomUUID(), name, regions, peaks, sampleRate, channels, duration: frames / sampleRate};
}

export function usesFileAudio(project: TimelineProject, sources: Map<string, AudioSource>) {
  return project.tracks.some(track => track.segments.some(clip => sources.get(clip.sourceId)?.regions));
}

export function requireResident(project: TimelineProject, sources: Map<string, AudioSource>) {
  if (usesFileAudio(project, sources)) throw new Error('pcmRegion.residentOnly');
}

function checkBlock(first: number, count: number, channels: number) {
  if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(count) || count <= 0 ||
      count * channels * 4 > regionBytes) throw new RangeError('Invalid audio block');
}

/** Frame-addressed reads always return independently owned PCM. Resident
 * playback can still schedule its existing AudioBuffer without a copy. */
export function timelineSource(source: AudioSource) {
  const {sampleRate, channels, regions, buffer} = source;
  const frames = regions ? regions.wav.frames : buffer.length;
  return {
    frames, sampleRate, channels,
    async read(first: number, count: number, signal: AbortSignal) {
      signal.throwIfAborted();
      checkBlock(first, count, channels);
      if (first > frames - count) throw new RangeError('Audio block outside source');
      if (regions) return regions.buffer(first, count, signal);
      const block = new AudioBuffer({length: count, sampleRate, numberOfChannels: channels});
      for (let ch = 0; ch < channels; ch++) {
        block.getChannelData(ch).set(buffer.getChannelData(ch).subarray(first, first + count));
      }
      return block;
    },
  };
}

/** Output frames are relative to the clip's original source offset in seconds.
 * Evaluate each position from the same origin, even after a seek. Independent
 * Web Audio resamplers on short buffers would reset phase at every boundary. */
export async function readTimelineFrames(
  source: AudioSource, start: number, first: number, count: number, rate: number, signal: AbortSignal,
): Promise<AudioBuffer> {
  signal.throwIfAborted();
  const input = timelineSource(source);
  const {channels, sampleRate, frames} = input;
  checkBlock(first, count, channels);
  if (!Number.isFinite(start) || start < 0 || !Number.isSafeInteger(rate) || rate <= 0 ||
      !Number.isSafeInteger(first + count)) throw new RangeError('Invalid audio clock');
  const raw = start * sampleRate, integer = Math.round(raw);
  const offset = Math.abs(raw - integer) <= 2 * Number.EPSILON * Math.max(raw, 1) ? integer : raw;
  if (sampleRate === rate && Number.isInteger(offset) && offset + first + count <= frames) {
    return input.read(offset + first, count, signal);
  }
  const position = (i: number) => offset + (first + i) * sampleRate / rate;
  // Rounding the two timeline endpoints can extend the last sample by
  // a fraction of a frame. Never turn a broken link into a sustained tone.
  if (position(count - 1) >= frames + 0.5 || offset >= frames) throw new RangeError('Audio block outside source');
  const begin = Math.min(frames - 1, Math.floor(position(0)));
  const end = Math.min(frames, Math.floor(position(count - 1)) + 2);
  const block = await input.read(begin, end - begin, signal);
  signal.throwIfAborted();
  const output = new AudioBuffer({numberOfChannels: channels, length: count, sampleRate: rate});
  for (let ch = 0; ch < channels; ch++) {
    const data = block.getChannelData(ch), result = output.getChannelData(ch);
    for (let i = 0; i < count; i++) {
      const x = Math.min(frames - 1, position(i)) - begin;
      const j = Math.floor(x), a = data[j], b = data[j + 1] ?? a;
      result[i] = a + (b - a) * (x - j);
    }
  }
  return output;
}
