import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {processingReview} from '../../../src/lib/interchange/processingReview';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {reviewSelectivePortable, saveSelectivePortable} from '../../../src/lib/interchange/selectivePortable';
import {pcmPeaks} from '../../../src/lib/pcmPeaks';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import type {AudioSegment, AudioSource, TimelineProject, TimelineTrack} from '../../../src/types/audio';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));

const rate = 48000, signal = new AbortController().signal;
const formats = ['fcpxml', 'xmeml', 'Clip.1', 'Clip.2'] as const;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('indexedDB', undefined);
  invoke.mockReset().mockResolvedValue('reservation');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const {state, source, clip, make} = recallFixture(rate, 1);
  const buffer = make(rate * 2);
  buffer.getChannelData(0).fill(.125);
  const src = {...source, name: '/private/take.wav', buffer, duration: buffer.duration};
  const first: AudioSegment = {...clip, name: 'Echo & room', startTime: .04, duration: .56, sourceOffset: .08,
    fadeInDuration: 0, fadeOutDuration: 0, gain: .5,
    effects: [{type: 'delay', params: {time: .125, feedback: 0, mix: .5}, enabled: true}]};
  const next: AudioSegment = {...first, id: 'next', name: 'Dry', sourceOffset: .84, duration: .2, startTime: .6,
    effects: [], gain: 1, sourceClock: {sourceId: src.id, sourceStart: 3600, sourceRate: 25, reel: 'A'}};
  const track: TimelineTrack = {...state.project.tracks[0], segments: [first, next]};
  const project: TimelineProject = {...state.project, name: 'Studio', tracks: [track], duration: .8,
    sequenceStartSeconds: 3600, frameRate: 25, markers: [{id: 'm', time: .12, name: 'Cue', color: '#123'}]};
  const sources = new Map<string, AudioSource>([[src.id, src]]);
  const review = (fmt: typeof formats[number]) => reviewSelectivePortable(project, sources, fmt, 'en', signal);
  return {project, sources, src, first, next, track, review};
}

it.each(formats)('shares a WAV across clock aliases and edits, retaining full handles for %s', format => {
  const {project, track, review} = fixture();
  project.tracks.push({...track, id: 'hidden', muted: true, segments: [
    {...track.segments[0], sourceId: 'absent', name: 'Private muted clip'}]});
  const before = structuredClone(project);
  const plan = review(format);
  expect(plan.files.map(f => f.name)).toEqual(['media/0001.wav', 'media/0002.wav']);
  expect(plan.waves[0]).toEqual({rate, channels: 1, frames: 96000});
  expect(plan.handles.map(h => [h.file, h.head, h.duration, h.tail])).toEqual([
    ['media/0001.wav', 3840, 26880, 65280], ['media/0001.wav', 40320, 9600, 46080],
  ]);
  expect(plan.renders.items).toMatchObject([{mode: 'clip', start: 1920, length: 32880, tailFrames: 6000}]);
  expect(plan.tracks).toBe(2);
  expect(plan.originalTracks).toBe(1);
  expect(plan.markers).toBe(1);
  expect(plan.originals).not.toContain('0002.wav');
  expect(plan.timeline).toContain('0002.wav');
  expect(plan.timeline).toContain('0001.wav');
  expect(JSON.stringify(plan)).not.toMatch(/private|fixture|saved-base|plugin|vst3|asset-\d+|render-\d+/i);
  expect(project).toEqual(before);
});

it('zero-pads a printed xmeml tail across a reused block without changing the original trim', async () => {
  const plan = fixture().review('xmeml');
  expect(plan.renders.items[0].paddingFrames).toBe(1680);
  const pcm = new Uint8Array(plan.files[1].size);
  await plan.stream(signal, async (id, offset, data) => {
    if (id === 2) pcm.set(new Uint8Array(data), offset);
  });
  const view = new DataView(pcm.buffer);
  expect(view.getUint32(40, true)).toBe(34560 * 4);
  expect(view.getInt32(44 + (32880 - 1) * 4, true)).not.toBe(0);
  expect(pcm.slice(44 + 32880 * 4).every(b => b === 0)).toBe(true);
  expect(openXmeml(plan.originals).read(0).tracks[0].clips[0].duration).toBe(.56);
  expect(openXmeml(plan.timeline).read(0).tracks[0].clips[0].duration).toBe(.72);
});

it.each(['startTime', 'duration', 'sourceOffset'] as const)('never slips a dry %s by one sample for xmeml', key => {
  const {first, review} = fixture();
  first[key] += 1 / rate;
  expect(() => review('xmeml')).toThrow('otio.portableGrid');
  expect(review('fcpxml').renders.items[0].paddingFrames).toBeUndefined();
  expect(readOtio(review('Clip.2').originals).tracks[0].clips[0][key]).toBeCloseTo(first[key], 11);
});

it.each(['fcpxml', 'xmeml'] as const)('folds a fader once on a print and its untouched neighbour for %s', fmt => {
  const {track, next, review} = fixture();
  track.volume = .75;
  next.gain = .5;
  const plan = review(fmt);
  const read = fmt === 'xmeml' ? openXmeml : openFcpxml;
  const wet = read(plan.timeline).read(0), dry = read(plan.originals).read(0);
  expect(plan.renders.items).toHaveLength(1);
  expect(JSON.parse(plan.history).foldedFaders).toEqual([{lane: 1, volume: .75}, {lane: 2, volume: .75}]);
  expect(wet.tracks[0].clips[0].audio?.gain).toBeCloseTo(.75, 12);
  expect(wet.tracks[1].clips[0].audio?.gain).toBeCloseTo(.375, 12);
  expect(dry.tracks[0].clips[1].audio?.gain).toBeCloseTo(.5, 12);
  track.volume = 3;
  next.gain = 2;
  expect(review(fmt).renders.items.map(r => r.mode)).toEqual(['track']);
});

it('retains an independent linear fade in FCPXML, prints it for xmeml and renders non-linear edges', () => {
  const {first, next, project, review} = fixture();
  first.effects = [];
  next.fadeInDuration = .04;
  expect(processingReview(project, 'fcpxml', 'en').canRender).toBe(false);
  expect(processingReview(project, 'xmeml', 'en').canRender).toBe(true);
  first.fadeInDuration = .01;
  first.fadeInCurve = 'scurve';
  const plan = review('fcpxml');
  expect(plan.renders.items).toHaveLength(1);
  expect(openFcpxml(plan.timeline).read(0).tracks[0].clips[1].audio?.fadeInDuration).toBe(.04);
  expect(review('xmeml').renders.items).toHaveLength(2);
});

it.each(['Clip.1', 'Clip.2'] as const)('keeps %s playback independent of private gain metadata', fmt => {
  const {first, project, track, review} = fixture();
  first.effects = [];
  expect(processingReview(project, fmt, 'en').canRender).toBe(true);
  expect(processingReview(project, 'otioz2', 'en').canRender).toBe(false);
  const printed = review(fmt);
  expect(printed.renders.items.map(r => r.mode)).toEqual(['clip']);
  expect(printed.timeline).not.toMatch(/file:|audio_settings/);
  expect(readOtio(printed.originals).tracks[0].clips[0].audio?.gain).toBe(.5);
  track.automation = [{time: 0, value: .7, curve: 'step'}, {time: .44, value: .1}];
  const stem = review(fmt);
  expect(stem.renders.items.map(r => r.mode)).toEqual(['track']);
  expect(stem.timeline).not.toContain('audio_settings');
  expect(readOtio(stem.originals).tracks[0].mix?.automation).toEqual(track.automation);
});

it('rejects an active master, solo, unsupported pictures and an empty render', () => {
  const {first, project, track, review} = fixture();
  project.masterVolume = .8;
  expect(() => review('fcpxml')).toThrow('otio.selectiveMaster');
  project.masterVolume = 1;
  track.solo = true;
  expect(() => review('Clip.1')).toThrow('otio.selectiveSolo');
  track.solo = false;
  project.video = {graphics: [{clips: [{}]}]} as TimelineProject['video'];
  expect(() => review('xmeml')).toThrow('otio.portableAudio');
  delete project.video;
  first.effects = [];
  expect(() => review('fcpxml')).toThrow('otio.selectiveEmpty');
});

it('rechecks the linked recording before rendering and permits a clean retry', async () => {
  const {src, sources, review} = fixture();
  const bytes = encodeAudioBufferToWav(src.buffer, 32, true);
  const wav = await inspectPcmWav({size: bytes.byteLength, slice: (a, b) => new Blob([bytes.slice(a, b)])}, signal);
  const peaks = await pcmPeaks(wav, signal, undefined, true);
  const linked = {...fileAudioSource('Linked', pcmRegions(wav), peaks), id: src.id};
  sources.set(linked.id, linked);
  const plan = review('Clip.2');
  const raw = new Uint8Array(bytes);
  await expect(plan.stream(signal, async (file, offset, data) => {
    if (file === 1 && offset + data.byteLength === plan.files[0].size) raw[24000] ^= 1;
  })).rejects.toThrow('otio.otiozChanged');
  raw[24000] ^= 1;
  await expect(plan.stream(signal, async () => {})).resolves.toBeUndefined();
});

it.each(['begin_selective_portable', 'write_selective_aaf', 'finish_selective_aaf'])(
  'cancels once during %s and never reports publication', async phase => {
    const controller = new AbortController();
    invoke.mockImplementation(async cmd => {
      if (cmd === phase) {
        controller.abort();
        if (phase === 'finish_selective_aaf') throw 'otio.aafCancelled';
      }
      return 'reservation';
    });
    await expect(saveSelectivePortable('/out', fixture().review('fcpxml'), controller.signal, vi.fn(), vi.fn()))
      .rejects.toMatchObject({name: 'AbortError'});
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'cancel_selective_aaf')).toEqual([
      ['cancel_selective_aaf', {token: 'reservation'}],
    ]);
    if (phase !== 'finish_selective_aaf') expect(invoke).not.toHaveBeenCalledWith('finish_selective_aaf', expect.anything());
  });

it('preserves an editable matched xmeml crossfade in Originals and renders each edge once in Timeline', () => {
  const {first, next, review} = fixture();
  first.effects = [];
  first.fadeOutDuration = next.fadeInDuration = .08;
  next.startTime = .52;
  const plan = review('xmeml');
  expect(plan.renders.items.map(item => item.mode)).toEqual(['clip', 'clip']);
  expect(plan.timeline).not.toContain('<transitionitem>');
  expect(plan.originals).toContain('<transitionitem>');
  expect(openXmeml(plan.originals).read(0).tracks[0].clips[1].dissolve?.duration).toBe(.08);
});

it('reports an unsupported XML clock via the translated grid message', () => {
  const {project, review} = fixture();
  project.frameRate = 25.25;
  expect(() => review('xmeml')).toThrow('otio.portableGrid');
});
