import type {AudioSource, LinkedAudioSource, TimelineProject} from '../types/audio';
import {bandlimitedFrames} from './bandlimited';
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
  if (!Number.isFinite(start) || start < 0 || !Number.isSafeInteger(rate) || rate < 3000 || rate > 384000 ||
      !Number.isSafeInteger(sampleRate) || sampleRate < 3000 || sampleRate > 384000 ||
      !Number.isSafeInteger(first + count)) throw new RangeError('Invalid audio clock');
  const raw = start * sampleRate, integer = Math.round(raw);
  const offset = Math.abs(raw - integer) <= 2 * Number.EPSILON * Math.max(raw, 1) ? integer : raw;
  if (sampleRate === rate && Number.isInteger(offset)) {
    const begin = offset + first;
    if (begin + count <= frames) return input.read(begin, count, signal);
    // Independent timeline endpoint rounding may request exactly one
    // extra frame. Keep the in-bounds part bit-identical across splits.
    if (offset >= frames || begin + count !== frames + 1) throw new RangeError('Audio block outside source');
    if (count === 1) return input.read(frames - 1, 1, signal);
    const block = await input.read(begin, count - 1, signal);
    signal.throwIfAborted();
    const result = new AudioBuffer({length: count, sampleRate, numberOfChannels: channels});
    for (let ch = 0; ch < channels; ch++) {
      const data = result.getChannelData(ch);
      data.set(block.getChannelData(ch));
      data[count - 1] = data[count - 2];
    }
    return result;
  }
  return bandlimitedFrames(input, offset, first, count, rate, signal);
}
