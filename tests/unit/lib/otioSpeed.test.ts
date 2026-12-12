import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {assembleCutImport, assembleTimedCutImport, chooseCutMedia, type CutReview} from '../../../src/lib/interchange/stageMedia';
import {verifySpeedExport, speedReport, speedWav} from '../../../src/lib/interchange/otioSpeed';
import {cutInterchange} from '../../../src/lib/cutInterchange';
import {applyRetime, planRetime} from '../../../src/lib/clipRetime';
import {serializeProject, deserializeProject} from '../../../src/lib/projectFile';
import type {AudioSource} from '../../../src/types/audio';

beforeEach(() => {vi.stubGlobal('AudioBuffer', RecallBuffer);});
afterEach(() => {vi.unstubAllGlobals();});

const hz = 48000;
const rt = (value: number, rate = hz) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
const range = (start: number, length: number) =>
  ({OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start), duration: rt(length)});
const origin = hz * 3600 + .5;
const frames = 4096;
const speedEffect = (time_scalar: number) =>
  ({OTIO_SCHEMA: 'LinearTimeWarp.1', name: '', effect_name: 'LinearTimeWarp', enabled: true, time_scalar, metadata: {}});
const ref = {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///mic.wav',
  available_range: range(origin, 4 * frames + 17)};
function clip(rate = 2) {
  return {OTIO_SCHEMA: 'Clip.1', name: 'Mic', source_range: range(origin + 17, frames),
    effects: [speedEffect(rate)], media_reference: ref};
}
function read(children: unknown[], kind = 'Audio') {
  return readOtio(JSON.stringify({OTIO_SCHEMA: 'Timeline.1', tracks: {OTIO_SCHEMA: 'Stack.1', children: [
    {OTIO_SCHEMA: 'Track.1', name: 'Room', kind, children},
  ]}}));
}
function review(rate = 2): CutReview {
  const cuts = read([{OTIO_SCHEMA: 'Gap.1', source_range: range(0, 1)}, clip(rate)]);
  const buffer = new AudioBuffer({length: frames * 4 + 17, sampleRate: hz, numberOfChannels: 2});
  const source: AudioSource = {id: 's', filePath: '/mic.wav', name: 'mic', channels: 2, buffer,
    sampleRate: hz, duration: buffer.duration, peaks: {min: new Float32Array(), max: new Float32Array()}};
  return {cuts, project: {id: 'p', name: 'Review', duration: 0, sampleRate: hz, frameRate: 25,
    masterEffects: [], tracks: []}, sources: new Map([['s', source]]), bindings: new Map([['media-0', 's']]), staged: new Map()};
}
const apply = (item: CutReview, signal = new AbortController().signal) => assembleTimedCutImport(item, false, true, signal);

it('keeps the OTIO timeline clock, checks consumed source duration and reports both clocks', () => {
  const slow = {...clip(.25), media_reference: {...ref, available_range: range(origin, 17 + frames / 4)}};
  const cuts = read([slow, clip(4)]);
  expect(cuts.duration).toBe(2 * frames / hz);
  expect(speedReport(cuts)).toMatchObject([
    {input: 1024, output: frames, speed: .25, offset: 17, startTime: 0, sampleRate: hz},
    {input: 4 * frames, output: frames, speed: 4, offset: 17, startTime: frames / hz},
  ]);
  expect(() => read([{...slow, effects: [speedEffect(.5)]}])).toThrow(/outside/);
  expect(() => assembleCutImport(review(), false)).toThrow('otio.speedMedia');
});

it('rejects ambiguous effects, video, links and fractional sample boundaries before any binding', () => {
  for (const rate of [-1, 0, .249, 4.001, 1.00001]) expect(() => read([clip(rate)])).toThrow(/Track 1, item 1/);
  for (const overrides of [
    {effects: [{...speedEffect(2), enabled: false}]},
    {effects: [{...speedEffect(2), keyframes: [1, 2]}]},
    {effects: [{...speedEffect(2), metadata: {speed_map: [1, 2]}}]},
    {effects: [{...speedEffect(2), effect_name: 'FreezeFrame'}]},
    {effects: [speedEffect(2), speedEffect(.5)]},
    {effects: [{OTIO_SCHEMA: 'Effect.1', name: 'Reverse'}]},
    {effects: [{OTIO_SCHEMA: 'TimeEffect.1'}]},
    {effects: [{OTIO_SCHEMA: 'FreezeFrame.1'}]},
    {effects: [{...speedEffect(0), OTIO_SCHEMA: 'FreezeFrame.1', effect_name: 'FreezeFrame'}]},
    {metadata: {crispaudio: {link_group: 'video'}}},
    {source_range: null},
    {source_range: range(origin + .125, frames)},
    {source_range: range(origin + 17, frames - .001)},
  ]) expect(() => read([{...clip(), ...overrides}])).toThrow(/Track 1, item 1/);
  expect(() => read([clip()], 'Video')).toThrow(/audio speed/);
  expect(() => read([{OTIO_SCHEMA: 'Gap.1', source_range: range(0, .5)}, clip()])).toThrow(/whole sample/);
  expect(() => read(Array.from({length: 65}, () => clip()))).toThrow(/limits/);
});

it.each([.25, .5, 1, 1.25, 2, 4])('renders %sx without drifting, crossing the trim or folding a high tone', async rate => {
  const item = review(rate);
  const original = item.sources.get('s')!;
  const signal = original.buffer.getChannelData(0), high = original.buffer.getChannelData(1);
  signal.fill(Number.NaN);
  high.fill(Number.NaN);
  for (let i = 0; i < frames * rate; i++) {
    signal[17 + i] = .2 * Math.sin(i * Math.PI / 32);
    high[17 + i] = rate > 1 ? Math.sin(i * Math.PI * .96) : -.4;
  }
  const {project, sources} = await apply(item);
  const segment = project.tracks[0].segments[0];
  expect(segment).toMatchObject({sourceOffset: 0, startTime: 1 / hz, duration: frames / hz, retime: {
    rate, reverse: false, preservePitch: false, semitones: 0, renderDuration: frames / hz,
    original: {sourceId: 's', offset: 17 / hz, duration: frames * rate / hz},
  }});
  const derivative = sources.get(segment.sourceId)!;
  expect(derivative.buffer.length).toBe(frames);
  expect(derivative.filePath).toBeUndefined();
  let error = 0, bleed = 0;
  for (let i = 120; i < frames - 120; i++) {
    const expected = .2 * Math.sin(i * rate * Math.PI / 32);
    error = Math.max(error, Math.abs(derivative.buffer.getChannelData(0)[i] - expected));
    bleed = Math.max(bleed, Math.abs(derivative.buffer.getChannelData(1)[i] - (rate > 1 ? 0 : -.4)));
  }
  expect(error).toBeLessThan(.00001);
  expect(bleed).toBeLessThan(.0001);
  expect(item.sources.size).toBe(1);
  expect(sources.get('s')).toBe(original);
  expect(signal[16]).toBeNaN();
  const plans = planRetime(project, [segment.id], {rate: 1, preservePitch: false, reverse: false, semitones: 0}, sources);
  const restored = applyRetime(project, plans, new Map(), true);
  expect(restored.tracks[0].segments[0]).toMatchObject({sourceId: 's', sourceOffset: 17/hz});
  expect(restored.tracks[0].segments[0].duration * hz).toBeCloseTo(frames * rate, 8);
});

it('bounds allocation, checks the entire relink and cancels without changing sources', async () => {
  const item = review();
  item.sources.get('s')!.sampleRate = 44100;
  await expect(apply(item)).rejects.toThrow('otio.speedMedia');
  item.sources.get('s')!.sampleRate = hz;
  item.cuts.tracks[0].clips[0].sourceOffset += frames * 3 / hz;
  await expect(apply(item)).rejects.toThrow('otio.speedMedia');
  const large = review(.25);
  large.cuts.tracks[0].clips[0].duration = 200;
  Object.assign(large.sources.get('s')!.buffer, {length: hz * 200});
  await expect(apply(large)).rejects.toThrow('otio.speedLimit');
  const controller = new AbortController();
  const pending = apply(review(), controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  expect(item.sources.size).toBe(1);
});

it.each(['Clip.1', 'Clip.2'] as const)('offers verified original or normal-speed rendered %s, never both', async schema => {
  const item = review(.5);
  item.sources.get('s')!.buffer.getChannelData(0).fill(.25);
  const {project, sources} = await apply(item);
  const segment = project.tracks[0].segments[0];
  segment.gain = .75;
  segment.fadeInDuration = 1/hz;
  const flat = cutInterchange(project, sources, schema);
  const flatItem = readOtio(JSON.stringify(flat.document));
  expect(flatItem.media[0].name).toBe(sources.get(segment.sourceId)!.name);
  expect(flatItem.media[0].url).toBeUndefined();
  expect(flatItem.tracks[0].clips[0].speed).toBeUndefined();
  const native = () => cutInterchange(project, sources, schema, 'en', true).document;
  const output = native();
  const reopened = readOtio(JSON.stringify(output));
  expect(reopened.tracks[0].clips[0]).toMatchObject({speed: .5, sourceOffset: 17/hz, duration: frames/hz,
    audio: {gain: .75, fadeInDuration: 1/hz}});
  expect(reopened.media[0].url).toBe('file:///mic.wav');
  expect(reopened.media[0].sourceStart).toBe(origin/hz);
  output.tracks.children[0].children[1].effects = [];
  expect(() => readOtio(JSON.stringify(output))).toThrow(/number of audio speed/);
  segment.sourceOffset = 1/hz;
  expect(native).toThrow('otio.speedChanged');
  segment.sourceOffset = 0;
  const derived = sources.get(segment.sourceId)!;
  derived.buffer.getChannelData(0)[16] = 0;
  await expect(verifySpeedExport(project, sources, new AbortController().signal)).rejects.toThrow('otio.speedChanged');
  expect(native).toThrow('otio.speedChanged');
});

it('rechecks stored 32-bit floating PCM after save and reopen', async () => {
  const item = review(1.5);
  item.sources.get('s')!.buffer.getChannelData(1).fill(.35);
  const {project, sources} = await apply(item);
  const ctx = {sampleRate: hz, async decodeAudioData(bytes: ArrayBuffer) {
    const pcm = new Float32Array(bytes, 56);
    const buffer = new AudioBuffer({length: pcm.length / 2, numberOfChannels: 2, sampleRate: hz});
    for (let i = 0; i < pcm.length; i++) buffer.getChannelData(i % 2)[i >> 1] = pcm[i];
    return buffer;
  }} as BaseAudioContext;
  const restored = await deserializeProject(serializeProject(project, sources), ctx);
  const native = () => cutInterchange(restored.project, restored.sources, 'Clip.2', 'en', true).document;
  expect(native).toThrow('otio.speedChanged');
  await verifySpeedExport(restored.project, restored.sources, new AbortController().signal);
  expect(readOtio(JSON.stringify(native())).tracks[0].clips[0].speed).toBe(1.5);
});

it('checks the WAV clock before decoding a newly located recording and the frame count after', async () => {
  const original = review().sources.get('s')!;
  const decode = vi.fn(async () => original.buffer);
  vi.stubGlobal('OfflineAudioContext', class {decodeAudioData = decode;});
  const wav = encodeAudioBufferToWav(original.buffer, 32, true);
  expect(speedWav(wav, hz)).toEqual({channels: 2, frames: original.buffer.length});
  expect(speedWav(encodeAudioBufferToWav(original.buffer, 24), hz)).toEqual(speedWav(wav, hz));
  expect(() => speedWav(wav.slice(0, -1), hz)).toThrow('otio.speedWav');
  const file = {name: 'Mic.wav', arrayBuffer: async () => wav} as File;
  const locate = (rate = hz) => chooseCutMedia('Audio', rate, new AbortController().signal, file, true);
  await expect(locate(44100)).rejects.toThrow('otio.speedWav');
  expect(decode).not.toHaveBeenCalled();
  await expect(locate()).resolves.toMatchObject({kind: 'Audio', source: {sampleRate: hz, channels: 2}});
  decode.mockResolvedValueOnce(new AudioBuffer({length: 128, sampleRate: hz, numberOfChannels: 2}));
  await expect(locate()).rejects.toThrow('otio.speedWav');
});

it('keeps tiny integral trims at an eight-hour, half-sample source origin', async () => {
  const start = 28800 * hz + .5;
  const media_reference = {...ref, available_range: range(start, frames * 4 + 17)};
  const input = (offset: number) => read([{...clip(), media_reference, source_range: range(start + offset, frames)}]);
  const item = review();
  item.cuts = input(9 + 2.4e-7);
  expect(() => input(9 + .001)).toThrow(/whole sample/);
  const {project, sources} = await apply(item);
  const doc = cutInterchange(project, sources, 'Clip.1', 'en', true).document;
  const actual = JSON.parse(JSON.stringify(doc)).tracks.children[0].children[0].source_range;
  expect(actual.start_time.value).toEqual(start + 9);
  expect(readOtio(JSON.stringify(doc)).tracks[0].clips[0].sourceOffset).toBe(9 / hz);
});

it('shares a recording between ordinary and retimed cuts regardless of order', () => {
  const plain = {...clip(), effects: []};
  for (const children of [[clip(), plain], [plain, clip()]]) {
    const cuts = read(children);
    expect(cuts.media).toHaveLength(1);
    expect(cuts.media[0].sampleRate).toBe(hz);
    expect(new Set(cuts.tracks[0].clips.map(c => c.mediaKey)).size).toBe(1);
  }
  const missing = {...ref, OTIO_SCHEMA: 'MissingReference.1', target_url: undefined};
  expect(read([plain, clip()].map(c => ({...c, media_reference: missing}))).media).toHaveLength(2);
});

it('does not reuse a verified render after replacing the original buffer on the same source', async () => {
  const {project, sources} = await apply(review());
  const source = sources.get('s')!;
  source.buffer = new AudioBuffer({length: source.buffer.length, numberOfChannels: 2, sampleRate: hz});
  expect(() => cutInterchange(project, sources, 'Clip.2', 'en', true)).toThrow('otio.speedChanged');
});

it.each([0, 1])('blocks a partial project when speed source %s fails to decode', async bad => {
  const {project, sources} = await apply(review());
  const json = serializeProject(project, sources);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    let index = 0;
    const ctx = {sampleRate: hz, async decodeAudioData() {
      if (index++ === bad) throw new Error('Corrupt WAV');
      return Array.from(sources.values())[index - 1].buffer;
    }} as BaseAudioContext;
    await expect(deserializeProject(json, ctx)).rejects.toThrow(/Missing retimed audio/);
  } finally {error.mockRestore();}
});
