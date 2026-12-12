import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import type {CodecJob} from '../../../src/lib/codecProtocol';
import {reviewOtioz} from '../../../src/lib/interchange/otioz';
import {readOtiozZip} from '../../../src/lib/interchange/otiozZip';
import {processingReview} from '../../../src/lib/interchange/processingReview';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {readOtioz} from '../../../src/lib/interchange/readOtioz';
import {reviewSelectiveOtioz} from '../../../src/lib/interchange/selectiveOtioz';
import {assembleCutImport} from '../../../src/lib/interchange/stageMedia';
import {pcmPeaks} from '../../../src/lib/pcmPeaks';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {streamingMixPlan, type StreamingRequest} from '../../../src/lib/streamingMixdown';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import type {AudioSegment, AudioSource, EffectConfig, TimelineProject, TimelineTrack} from '../../../src/types/audio';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

// Keep the worker transport out of the test. Exercise both the first WAV
// block and every following packed planar block (including buffer reuse).
vi.mock('../../../src/lib/codecClient', () => ({
  async runCodec(job: CodecJob) {
    const {encodeAudioBufferToWav, writeFloatPcm} = await import('../../../src/audio/utils/audioBufferUtils');
    if (job.type === 'wav') {
      const channels = job.channelData.map(data => new Float32Array(data));
      const buffer = {length: channels[0].length, sampleRate: job.sampleRate, numberOfChannels: channels.length,
        getChannelData: (c: number) => channels[c]} as AudioBuffer;
      return {type: 'encoded', bytes: encodeAudioBufferToWav(buffer, 32, true)};
    }
    if (job.type !== 'float-block') throw Error('Unexpected codec job');
    const planes = new Float32Array(job.pcm).slice(), n = planes.length / job.channels;
    const channels = job.channels === 1 ? [planes] : [planes.subarray(0, n), planes.subarray(n)];
    writeFloatPcm(new DataView(job.pcm), 0, channels, n);
    return {type: 'encoded', bytes: job.pcm};
  },
}));

const rate = 48000, signal = new AbortController().signal;
const delay: EffectConfig = {type: 'delay', enabled: true, params: {time: .125, mix: .5, feedback: 0}};
const voice: EffectConfig = {type: 'ringmod', enabled: true, params: {freq: 315, mix: .3},
  automation: {mix: [{time: 0, value: .2}, {time: 1, value: .8}]}};
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('indexedDB', undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(channels = 1) {
  const {state, source, clip, make} = recallFixture(rate, channels);
  const buffer = make(rate * 3);
  for (let c = 0; c < channels; c++) buffer.getChannelData(c).set(
    Float32Array.from({length: buffer.length}, (_, i) => .2 * Math.cos(i * (.12 + c * .03))));
  const input = {...source, buffer, duration: buffer.duration};
  const first = {...clip, name: 'A', startTime: 7 / rate, duration: 2.125, effects: [voice, delay],
    fadeOutDuration: 0, sourceClock: {sourceId: source.id, sourceStart: 3600 + 1 / rate}};
  const second = {...clip, id: 'second', name: 'B', startTime: 2.15, sourceOffset: 1, duration: .05, gain: .625};
  const track: TimelineTrack = {...state.project.tracks[0], segments: [first, second], volume: .75,
    automation: [{time: 0, value: .6}, {time: 2.15, value: 1}]};
  const project: TimelineProject = {...state.project, duration: 2.2, tracks: [track]};
  return {project, sources: new Map<string, AudioSource>([[input.id, input]]), input, track, first, second};
}

async function render(req: StreamingRequest) {
  const {pcm} = streamingMixPlan(req, true);
  const data = [new Float32Array(pcm.length), new Float32Array(pcm.length)];
  await pcm.fill(0, data, signal);
  return data;
}
async function roundTrip(original: StreamingRequest, bytes: Blob) {
  const review = await readOtioz(bytes, 'en', signal);
  const project = {...original.project, tracks: [], duration: 0};
  const restored = assembleCutImport({...review, project, sources: new Map(), bindings: new Map()}, false);
  const reference = await render(original), actual = await render(restored);
  let peak = 0;
  for (let c = 0; c < 2; c++) {
    expect(actual[c]).toHaveLength(reference[c].length);
    for (let i = 0; i < actual[c].length; i++) peak = Math.max(peak, Math.abs(actual[c][i] - reference[c][i]));
  }
  expect(peak).toBeLessThan(2e-7);
  return restored;
}

it.each(['Clip.1', 'Clip.2'] as const)('bakes one mono voice, retaining the tail across an editable sibling in %s', async schema => {
  const req = fixture();
  const original = structuredClone(req.project);
  const plan = reviewSelectiveOtioz(req.project, req.sources, schema, 'en', signal);
  expect(plan.files).toHaveLength(2);
  expect(plan.warnings.join(' ')).toContain('Check their mute switches');
  expect(plan.warnings.join(' ')).not.toContain('Effects, pan, track fades');
  expect(plan.files[1]).toMatchObject({rendered: true, seconds: 2.25, size: 56 + 4 * rate * 2.25});
  expect(plan.renders).toMatchObject({version: 1, sampleRate: rate, items: [
    {mode: 'clip', start: 7, length: 108000, tailFrames: 6000, file: 'media/0002.wav',
      inputs: [{track: 1, clips: [{file: 'media/0001.wav', effects: [
        {type: voice.type, params: voice.params, automation: voice.automation}, {type: delay.type, params: delay.params},
      ]}]}]},
  ]});
  const blob = await plan.build(signal);
  const {text} = await readOtiozZip(blob, signal);
  expect(JSON.parse(text).metadata.crispaudio.renders).toEqual(JSON.parse(JSON.stringify(plan.renders)));
  expect(text).not.toMatch(/fixture|plugin|saved-base|vst3|file:|asset-|render-0/);
  const restored = await roundTrip(req, blob);
  const [wet, sibling, dry] = restored.project.tracks;
  expect(wet).toMatchObject({volume: .75, automation: req.track.automation, segments: [
    {gain: 1, effects: [], fadeInDuration: 0, sourceOffset: 0, duration: 2.25},
  ]});
  expect(sibling.segments[0]).toMatchObject({name: 'B', sourceOffset: 1, gain: .625});
  expect(dry).toMatchObject({muted: true, segments: [{name: 'A', sourceOffset: .025, duration: 2.125,
    sourceClock: {sourceStart: 3600 + 1 / rate}}]});
  expect(restored.sources.get(dry.segments[0].sourceId)?.duration).toBe(3);
  expect(dry.segments[0].sourceId).toBe(sibling.segments[0].sourceId);
  expect(!!processingReview(restored.project, 'otioz1', 'en').canRender).toBe(false);
  expect(reviewOtioz(restored.project, restored.sources, schema, 'en').files).toHaveLength(2);
  expect(req.project).toEqual(original);
});

it('renders a routed component once and leaves an independent lane editable', async () => {
  const req = fixture(2);
  const {project, track, sources} = req;
  track.output = 'bus';
  track.sends = [{id: 'send', target: 'master', gain: .4, preFader: true}];
  track.pan = -.2;
  function separate(id: string, clip: AudioSegment): TimelineTrack {
    return {id, name: id, muted: false, solo: false, volume: .6, pan: 0,
      segments: [{...clip, trackId: id, id, effects: []}]};
  }
  const ducked = separate('ducked', req.first);
  ducked.ducking = {source: track.id, threshold: -32, ratio: 4, attack: .01, release: .25, maximum: 18};
  const independent = separate('other', req.second);
  const pan = separate('pan', req.second);
  pan.panAutomation = [{time: 0, value: .4}, {time: 2.2, value: -.75}];
  const bus = {...separate('bus', req.first), segments: [], kind: 'bus' as const, effects: [delay]};
  project.tracks.push(independent, bus, ducked, pan);
  const plan = reviewSelectiveOtioz(project, sources, 'Clip.1', 'de', signal);
  expect(plan.renders?.items).toMatchObject([
    {mode: 'group', inputs: [{track: 1, output: 3}, {track: 3, bus: true}, {track: 4, ducking: {source: 1}}]},
    {mode: 'track', inputs: [{track: 5}]},
  ]);
  const restored = await roundTrip(req, await plan.build(signal));
  expect(restored.project.tracks.filter(t => !t.muted).map(t => t.volume)).toEqual([1, .6, 1]);
  expect(restored.project.tracks.filter(t => t.muted)).toHaveLength(3);
});

it('rejects changes between source and derivative, bypasses stale pages and retries with fresh state', async () => {
  const req = fixture();
  const bytes = encodeAudioBufferToWav(req.input.buffer, 32, true);
  const wav = await inspectPcmWav({size: bytes.byteLength, slice: (a, b) => new Blob([bytes.slice(a, b)])}, signal);
  const peaks = await pcmPeaks(wav, signal, undefined, true);
  const linked = {...fileAudioSource('Linked', pcmRegions(wav), peaks), id: req.input.id};
  req.sources.set(linked.id, linked);
  await linked.regions.buffer(0, 100, signal);
  const page = vi.spyOn(linked.regions, 'buffer');
  const whole = vi.spyOn(wav, 'decode');
  const plan = reviewSelectiveOtioz(req.project, req.sources, 'Clip.2', 'en', signal, 'desktop');
  let headers = 0;
  const changed = new Uint8Array(bytes);
  await expect(plan.stream(signal, async kind => {
    if (kind === 'header' && ++headers === 4) changed[12000] ^= 1;
    expect(kind).not.toBe('index');
  })).rejects.toThrow('otio.otiozChanged');
  changed[12000] ^= 1;
  const controller = new AbortController();
  let progress = 0;
  await expect(plan.stream(controller.signal, async kind => {
    if (kind === 'header') progress++;
    if (progress === 4 && kind === 'data') controller.abort();
  })).rejects.toMatchObject({name: 'AbortError'});
  const result = new Uint8Array(plan.size);
  await plan.stream(signal, async (_, offset, block) => {result.set(block, offset);});
  expect(page).not.toHaveBeenCalled();
  expect(whole).not.toHaveBeenCalled();
  await roundTrip(req, new Blob([result]));
});

it('refuses unsupported shared processing and solo rather than exporting a partial replacement', () => {
  const req = fixture();
  const plan = () => reviewSelectiveOtioz(req.project, req.sources, 'Clip.1', 'en', signal);
  req.project.masterVolume = .5;
  expect(plan).toThrow('otio.selectiveMaster');
  req.project.masterVolume = 1;
  req.project.masterEffects = [delay];
  expect(plan).toThrow('otio.selectiveMaster');
  req.project.masterEffects = [];
  req.track.solo = true;
  expect(plan).toThrow('otio.selectiveSolo');
  req.track.solo = false;
  req.first.nativeEffects = [{enabled: true} as never];
  expect(plan).toThrow('otio.selectiveNative');
  req.first.nativeEffects = [];
  req.track.output = 'bus';
  req.project.tracks.push({...req.track, id: 'bus', kind: 'bus', segments: [], muted: true, output: 'master'});
  expect(plan).toThrow('otio.selectiveMuted');
});

it('reports format-specific processing losses and distinguishes matched xmeml transitions', () => {
  const {project, track, first, second, sources} = fixture();
  first.effects = [{...delay, enabled: false}];
  first.gain = 4;
  first.startTime = 0;
  first.fadeOutDuration = .01;
  second.startTime = first.duration - .01;
  track.pan = .1;
  const xml = projectCuts(project, sources, 'en', 'xmeml');
  expect(xml.tracks[0].clips[1].dissolve).toBeDefined();
  const result = processingReview(project, 'xmeml', 'en', 'separate', false, xml);
  expect(result.findings.filter(f => f.detail.includes('Independent fade'))).toHaveLength(2);
  expect(result.findings).toContainEqual({track: 1, clip: 1, status: 'omitted', detail: 'Clip gain'});
  expect(result.findings.some(f => f.detail.includes('Effects'))).toBe(false);
  second.fadeInCurve = 'scurve';
  expect(processingReview(project, 'fcpxml', 'en').findings).toContainEqual(
    {track: 1, clip: 2, status: 'omitted', detail: 'Clip fades'});
  expect(processingReview(project, 'aaf', 'en').findings).toContainEqual(
    {track: 1, clip: 2, status: 'blocked', detail: 'Clip fades'});
  expect(processingReview(project, 'aaf', 'en', 'dry').findings.every(f => f.status === 'omitted')).toBe(true);
  expect(processingReview(project, 'otioz2', 'en').findings).toContainEqual(
    {track: 1, clip: 2, status: 'metadata', detail: 'Clip fades'});
  expect(processingReview(project, 'edl', 'de').findings).toHaveLength(1);
});
