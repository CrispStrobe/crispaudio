import {expect, it, vi} from 'vitest';
import {clipWaveformState} from '../../../src/lib/clipWaveform';
import {waveformRequest} from '../../../src/lib/clipWaveformScheduler';
import {suggestMicSections} from '../../../src/lib/mixAutomation';
import {pcmDetail} from '../../../src/lib/pcmDetail';
import type {PcmRegions} from '../../../src/lib/pcmRegions';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import {waveformBounds} from '../../../src/lib/waveformView';
import type {AudioSource, AudioSegment, TimelineTrack} from '../../../src/types/audio';

const rate = 48000, duration = 14400;
const signal = new AbortController().signal;

function fixture() {
  const readFrames = vi.fn(async (first: number, count: number) => {
    const samples = new Float32Array(count);
    if (first + count === rate * duration) samples[count - 1] = .75;
    return [samples, samples];
  });
  const regions = {wav: {readFrames, channels: 2, sampleRate: rate, frames: rate * duration},
    buffer: vi.fn()} as unknown as PcmRegions;
  const source = fileAudioSource('Long.wav', regions, {min: new Float32Array(1), max: Float32Array.of(.75)});
  const clip = {id: 'c', sourceId: source.id, sourceOffset: 600, startTime: 30,
    duration: duration - 600, gain: 1, effects: []} as AudioSegment;
  return {source, regions, readFrames, clip, request: waveformRequest(source, clip)};
}

it('resolves a transient at the end of a trimmed four-hour clip with bounded display-only reads', async () => {
  const {source, regions, readFrames, request, clip} = fixture();
  const stop = clip.startTime + clip.duration;
  const details = await pcmDetail([request], stop - 6, stop, 100, signal);
  const detail = details.get(request.geometry)!;
  expect(detail.end).toBe(rate * duration);
  expect(detail.first).toBeGreaterThan((duration - 7) * rate);
  expect(detail.max.length).toBeLessThan(2500);
  expect(waveformBounds(source, duration - .02, duration - .01)).toEqual([0, .75]);
  expect(waveformBounds(source, duration - .02, duration - .01, false, detail)).toEqual([0, 0]);
  expect(waveformBounds(source, duration - .01, duration, false, detail)).toEqual([0, .75]);
  expect(regions.buffer).not.toHaveBeenCalled();
  expect(readFrames).toHaveBeenCalledTimes(3);
  expect(readFrames.mock.calls.every(([, count]) => count <= 131072)).toBe(true);
  expect(waveformRequest(fixture().source, clip).geometry).not.toBe(request.geometry);
  expect(clipWaveformState(source, {...clip, duration: 1,
    effects: [{type: 'lowpass', params: {freq: 400}, enabled: true}]})).toBe('source');
});

it('discards obsolete reads and keeps the overview on unavailable or over-budget views', async () => {
  const {request, readFrames} = fixture();
  expect((await pcmDetail([request], 0, duration, 2, signal)).size).toBe(0);
  expect(readFrames).not.toHaveBeenCalled();
  readFrames.mockRejectedValueOnce(new Error('Drive unavailable'));
  expect((await pcmDetail([request], 30, 40, 100, signal)).size).toBe(0);
  const controller = new AbortController();
  readFrames.mockImplementationOnce(async () => {
    controller.abort();
    return [new Float32Array(1)];
  });
  await expect(pcmDetail([request], 30, 40, 100, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
});

it('compares microphone levels over the same trimmed samples with resident and linked media', async () => {
  const {source, regions} = fixture();
  const samples = Float32Array.from({length: 5 * rate}, (_, i) => i < 2 * rate ? .25 : 1);
  const reference = Float32Array.from(samples, value => 1.25 - value);
  const makeBuffer = (data: Float32Array) => ({getChannelData: () => data}) as unknown as AudioBuffer;
  const resident = {id: 'ref', sampleRate: rate, buffer: makeBuffer(reference)} as AudioSource;
  const comparison = {id: source.id, sampleRate: rate, buffer: makeBuffer(samples)} as AudioSource;
  vi.mocked(regions.buffer).mockImplementation(async (first, count) => makeBuffer(samples.subarray(first, first + count)));
  const tracks = [resident, source].map(s => ({id: s.id, segments: [
    {sourceId: s.id, sourceOffset: .5, startTime: .25, duration: 4.5},
  ]} as TimelineTrack));
  const compare = (s: AudioSource) => suggestMicSections(tracks, new Map([[s.id, s], [resident.id, resident]]), signal);
  const expected = await compare(comparison);
  expect(await compare(source)).toEqual(expected);
  expect(regions.buffer).toHaveBeenCalledTimes(5);
  expect(vi.mocked(regions.buffer).mock.calls.every(([, count]) => count <= rate)).toBe(true);
});
