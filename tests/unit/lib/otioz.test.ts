import {expect, it, vi} from 'vitest';
import {recallFixture} from '../../fixtures/sourcePluginRecall';
import {reviewOtioz} from '../../../src/lib/interchange/otioz';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import type {TimelineProject} from '../../../src/types/audio';

// Use the actual float encoder and ZIP writer, replacing only worker transport.
vi.mock('../../../src/lib/codecClient', () => ({
  async runCodec(job: {mode: string; channelData: ArrayBuffer[]; sampleRate: number}) {
    expect(job.mode).toBe('ieee-float');
    const {encodeAudioBufferToWav} = await import('../../../src/audio/utils/audioBufferUtils');
    const channels = job.channelData.map(c => new Float32Array(c));
    const buffer = {length: channels[0].length, sampleRate: job.sampleRate,
      numberOfChannels: channels.length, getChannelData: (c: number) => channels[c]} as AudioBuffer;
    return {type: 'encoded', bytes: encodeAudioBufferToWav(buffer, 32, true)};
  },
}));

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function unpack(blob: Blob) {
  const raw = await blob.arrayBuffer();
  const view = new DataView(raw);
  const files = new Map<string, Uint8Array>();
  let pos = 0;
  while (view.getUint32(pos, true) === 0x04034b50) {
    const length = view.getUint32(pos + 18, true);
    const name = decode(new Uint8Array(raw, pos + 30, view.getUint16(pos + 26, true)));
    pos += 30 + name.length;
    files.set(name, new Uint8Array(raw.slice(pos, pos + length)));
    pos += length;
  }
  return files;
}

function fixture(channels = 2) {
  const {state, source, clip, original} = recallFixture(48000, channels);
  const project: TimelineProject = {...state.project, name: 'Hörspiel', sampleRate: 44100,
    markers: [{id: 'm', name: 'Cue', time: 1}], tracks: [{...state.project.tracks[0],
      muted: true, segments: [clip], automation: [{time: 0, value: .75}]}]};
  return {project, sources: state.sources, source, clip, original};
}

it.each(['Clip.1', 'Clip.2'] as const)('packages referenced full buffers once and reopens %s', async schema => {
  const {project, sources, source, clip} = fixture();
  const alias = {...source, id: 'alias', filePath: undefined};
  sources.set(alias.id, alias);
  project.tracks[0].segments.push({...clip, id: 'other', sourceId: alias.id, startTime: 3,
    sourceClock: {sourceId: alias.id, sourceStart: 20.5 / 48000, reel: 'B'}});
  const plan = reviewOtioz(project, sources, schema, 'en');
  expect(plan).toMatchObject({tracks: 1, clips: 2, markers: 1});
  expect(plan.files).toEqual([{name: 'media/0001.wav', source: 'Edited', seconds: .1, size: 56 + 4800 * 8}]);
  const blob = await plan.build(new AbortController().signal);
  expect(blob.size).toBe(plan.size);
  const files = await unpack(blob);
  expect([...files.keys()]).toEqual(['version.txt', 'content.otio', 'media/0001.wav']);
  expect(decode(files.get('version.txt')!)).toBe('1.0.0');
  const wav = new DataView(files.get('media/0001.wav')!.buffer);
  expect(wav.getUint16(20, true)).toBe(3);
  expect(wav.getUint32(24, true)).toBe(48000);
  expect(wav.getUint32(44, true)).toBe(4800);
  expect(wav.getFloat32(56, true)).toBe(3);
  expect(wav.getFloat32(wav.byteLength - 4, true)).toBe(-3);
  const text = decode(files.get('content.otio')!);
  expect(text).toContain(schema);
  expect(text).not.toMatch(/fixture|Original|asset-|file:|missing media/);
  const edit = readOtio(text);
  expect(edit.name).toBe('Hörspiel');
  expect(edit.media.map(m => m.url)).toEqual(['media/0001.wav', 'media/0001.wav']);
  expect(edit.media[1].reel).toBe('B');
  expect(edit.tracks[0]).toMatchObject({enabled: false, mix: {automation: [{time: 0, value: .75}]}});
  expect(edit.tracks[0].clips[0]).toMatchObject({name: 'Clip', sourceOffset: .025, duration: .05,
    audio: {gain: .7, fadeInDuration: .01}});
  expect(source.filePath).toBe('/fixture/edited.wav');
});

it('ships the rendered mono derivative with no speed effect or original and strips paths from labels and warnings', async () => {
  const {project, sources, source, clip, original} = fixture(1);
  project.name = '/private/edit';
  project.markers![0].name = 'file:///private/script';
  project.tracks[0].name = 'C:\\private\\dialogue';
  project.tracks[0].pan = .1;
  clip.name = 'private/voice.wav';
  clip.fadeInDuration = 1;
  clip.linkGroup = '/private/group';
  clip.sourceClock = {sourceId: source.id, reel: '%2Fprivate%2Freel'};
  clip.retime = {rate: 2, preservePitch: false, semitones: 0, reverse: false,
    original: {sourceId: original.id, offset: 0, duration: .2}};
  source.name = 'file:///private/edited.wav';
  const plan = reviewOtioz(project, sources, 'Clip.2', 'de');
  expect(plan.files).toEqual([{name: 'media/0001.wav', source: 'Audio 1', seconds: .1, size: 56 + 4800 * 4}]);
  expect(plan.name).toBe('OTIO');
  expect(plan.warnings.join(' ')).toContain('normalem Tempo');
  const files = await unpack(await plan.build(new AbortController().signal));
  const text = decode(files.get('content.otio')!);
  expect(text).not.toMatch(/private|fixture|Original|LinearTimeWarp|Unverknüpfte WAV|file:/i);
  expect(readOtio(text).tracks[0].clips[0].speed).toBeUndefined();
  expect(clip.retime.rate).toBe(2);
});

it('keeps independent buffers with identical names and file paths separate', () => {
  const {project, sources, clip, source, original} = fixture();
  original.filePath = source.filePath;
  original.name = source.name;
  project.tracks[0].segments.push({...clip, startTime: 3, id: 'second', sourceId: original.id});
  expect(reviewOtioz(project, sources, 'Clip.1', 'en').files.map(f => f.name))
    .toEqual(['media/0001.wav', 'media/0002.wav']);
});

it('rejects implicit or explicit picture cuts, graphics and edits without audio', () => {
  const {project, sources} = fixture();
  const review = () => reviewOtioz(project, sources, 'Clip.1', 'en');
  for (const video of [{duration: 1}, {clips: [{}]}, {clips: [], graphics: [{clips: [{}]}]}]) {
    project.video = video as TimelineProject['video'];
    expect(review).toThrow('otio.otiozAudio');
  }
  project.video = undefined;
  project.tracks = [];
  expect(review).toThrow('otio.otiozAudio');
});

it('refuses missing, truncated, mismatched and unsupported sources before encoding', () => {
  const {project, sources, source, clip} = fixture();
  const review = () => reviewOtioz(project, sources, 'Clip.1', 'en');
  sources.delete(clip.sourceId);
  expect(review).toThrow('otio.otiozSource');
  for (const change of [{id: 'other'}, {duration: .09}, {channels: 1}, {sampleRate: 44100}]) {
    sources.set(source.id, {...source, ...change});
    expect(review).toThrow('otio.otiozSource');
  }
  const hz = 384000;
  sources.set(source.id, {...source, sampleRate: hz, duration: .1,
    buffer: {sampleRate: hz, length: hz / 10, duration: .1, numberOfChannels: 2} as AudioBuffer});
  expect(review).toThrow('otio.otiozSource');
  sources.set(source.id, source);
  clip.sourceClock = {sourceId: source.id, sampleRate: 96000};
  expect(review).toThrow('otio.otiozSource');
  clip.sourceClock = undefined;
  clip.duration = source.duration - clip.sourceOffset + 1 / 48000;
  expect(review).toThrow('otio.otiozSource');
  const multi = fixture(3);
  expect(() => reviewOtioz(multi.project, multi.sources, 'Clip.2', 'de')).toThrow('otio.otiozSource');
});

it('counts the edit and ZIP overhead against 64 MiB before any PCM allocation', () => {
  const {project, sources, source} = fixture();
  const length = 8388600;
  const duration = length / source.sampleRate;
  source.duration = duration;
  source.buffer = {length, duration, numberOfChannels: 2, sampleRate: source.sampleRate} as AudioBuffer;
  expect(() => reviewOtioz(project, sources, 'Clip.2', 'en')).toThrow('otio.otiozLimit');
});

it('propagates cancellation and fails closed on non-finite PCM', async () => {
  const {project, sources, source} = fixture();
  const plan = reviewOtioz(project, sources, 'Clip.2', 'en');
  const token = new AbortController();
  const pending = plan.build(token.signal);
  token.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  source.buffer.getChannelData(1)[0] = NaN;
  await expect(plan.build(new AbortController().signal)).rejects.toThrow('otio.otiozSource');
});

it('rechecks editable speed after review and never silently falls back to a different file', async () => {
  const {project, sources, source, clip, original} = fixture(1);
  const {verifySpeedExport} = await import('../../../src/lib/interchange/otioSpeed');
  const signal = new AbortController().signal;
  original.buffer.getChannelData(0).fill(.125);
  source.buffer.getChannelData(0).fill(.125);
  clip.sourceEdit = undefined;
  clip.sourceOffset = 0;
  clip.duration = source.duration;
  clip.retime = {rate: 2, preservePitch: false, semitones: 0, reverse: false, renderDuration: source.duration,
    original: {sourceId: original.id, offset: 0, duration: original.duration}};
  const editable = () => reviewOtioz(project, sources, 'Clip.2', 'en', true);
  expect(editable).toThrow('otio.speedChanged');
  await verifySpeedExport(project, sources, signal);
  const plan = editable();
  expect(plan.files.map(f => f.source)).toEqual(['Original']);
  expect(reviewOtioz(project, sources, 'Clip.2', 'en').files.map(f => f.source)).toEqual(['Edited']);
  const members = await unpack(await plan.build(signal));
  const text = decode(members.get('content.otio')!);
  expect(text).not.toContain('/fixture/');
  expect(readOtio(text).tracks[0].clips[0].speed).toBe(2);
  source.buffer.getChannelData(0)[100] = 0;
  await expect(plan.build(signal)).rejects.toThrow('otio.speedChanged');
});
