import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {fromAaf} from '../../../src/lib/interchange/aaf';
import {applyCuts} from '../../../src/lib/interchange/applyCuts';
import {processingReview} from '../../../src/lib/interchange/processingReview';
import {reviewSelectiveAaf, saveSelectiveAaf, type SelectiveAaf} from '../../../src/lib/interchange/selectiveAaf';
import {pcmPeaks} from '../../../src/lib/pcmPeaks';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {streamingMixPlan, type StreamingRequest} from '../../../src/lib/streamingMixdown';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import type {AudioSegment, AudioSource, EffectConfig, TimelineTrack} from '../../../src/types/audio';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));
const rate = 48000, signal = new AbortController().signal;
const echo: EffectConfig = {type: 'delay', enabled: true, params: {time: .125, mix: .5, feedback: 0}};
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('indexedDB', undefined);
  invoke.mockReset().mockResolvedValue('stage');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(hz = rate, channels = 1) {
  const {state, source, clip, make} = recallFixture(hz, channels);
  const buffer = make(hz * 2);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    data.set(Float32Array.from({length: data.length}, (_, i) => .2 * Math.cos(i * (.12 + c * .03))));
    data[0] = c ? -1 : 1;
  }
  const src = {...source, buffer, name: '/secret/input.wav', duration: buffer.duration};
  const first: AudioSegment = {...clip, name: 'A', sourceOffset: .1, startTime: .02, duration: 1,
    effects: [echo], fadeOutDuration: 0, sourceClock: {sourceId: source.id, sourceStart: 3600 + 1 / hz}};
  const second: AudioSegment = {...clip, id: 'second', name: 'B', startTime: 1.04, sourceOffset: 1, duration: .05, gain: .625};
  const track: TimelineTrack = {...state.project.tracks[0], segments: [first, second], volume: .75,
    automation: [{time: 0, value: .6}, {time: 1.02, value: 1}]};
  const project = {...state.project, sampleRate: rate, duration: 1.09, tracks: [track]};
  const sources = new Map<string, AudioSource>([[src.id, src]]);
  const review = () => reviewSelectiveAaf(project, sources, 'separate', 'en', signal);
  return {project, sources, src, track, first, second, review};
}

async function stream(plan: SelectiveAaf) {
  const data = plan.files.map(f => new Uint8Array(f.size));
  let file = 0, position = 0;
  await plan.stream(signal, async (id, offset, bytes) => {
    if (id !== file) {
      if (file) expect(position).toBe(data[file - 1].length);
      expect(id).toBe(++file);
      position = 0;
    }
    expect(offset).toBe(position);
    expect(bytes.byteLength).toBeLessThanOrEqual(32768 * 8 + 44);
    data[id - 1].set(new Uint8Array(bytes), offset);
    position += bytes.byteLength;
  });
  expect(file).toBe(plan.files.length);
  expect(position).toBe(data.at(-1)!.length);
  expect(plan.size).toBe(data.reduce((sum, wav) => sum + wav.length, 0));
  return data;
}

async function mix(req: StreamingRequest) {
  const {pcm} = streamingMixPlan(req, true);
  const planes = [new Float32Array(pcm.length), new Float32Array(pcm.length)];
  await pcm.fill(0, planes, signal);
  return planes;
}

async function compare(req: StreamingRequest, plan: SelectiveAaf) {
  const data = await stream(plan);
  const sources = new Map<string, AudioSource>();
  for (const [i, bytes] of data.entries()) {
    const wav = await inspectPcmWav(new Blob([bytes]), signal);
    expect(wav).toMatchObject({codec: 1, bits: 32, dataOffset: 44});
    const buffer = await wav.decode(signal);
    const id = plan.files[i].name;
    sources.set(id, {buffer, id, sampleRate: wav.sampleRate, channels: wav.channels, name: id,
      duration: buffer.duration, peaks: new Float32Array()});
  }
  const cuts = fromAaf(plan.edit, '');
  const project = applyCuts(cuts, {...req.project, duration: 0, tracks: []}, sources,
    new Map(cuts.media.map(m => [m.key, m.url!])));
  const a = await mix(req), b = await mix({project, sources});
  let peak = 0;
  for (const channel of [0, 1]) {
    expect(b[channel]).toHaveLength(a[channel].length);
    for (let i = 0; i < b[channel].length; i++) peak = Math.max(peak, Math.abs(a[channel][i] - b[channel][i]));
  }
  expect(peak).toBeLessThan(2e-7);
  return data;
}

it('keeps the complete dry edit, reel aliases and handles separate from a print crossing an editable sibling', async () => {
  const req = fixture(rate, 2), before = structuredClone(req.project);
  const plan = req.review();
  const {edit, originals, history, files} = plan;
  expect(files).toHaveLength(2);
  expect(JSON.stringify({files, edit, originals, history})).not.toMatch(/secret|fixture|file:|plugin|vst3|saved-base/);
  expect(plan.handles.map(h => [h.head, h.duration, h.tail])).toEqual([
    [4800, 48000, 43200], [48000, 2400, 45600],
  ]);
  expect(originals.sources.map(s => s.url)).toEqual(['media/0001.wav', 'media/0001.wav']);
  expect(originals.sources[0]).toMatchObject({clock: {frame: 90000, sub: [25, 48000]}, frames: 96000});
  expect(originals.tracks).toMatchObject([{volume: .75, length: 52320, clips: [
    {offset: 4800, start: 960, length: 48000, gain: .7, fadeIn: 480}, {offset: 48000, gain: .625}]}]);
  expect(edit.tracks[0].clips[0]).toEqual({name: 'A', source: 0, start: 960, offset: 0, length: 54000});
  expect(edit.tracks[1]).toMatchObject({volume: .75, clips: [{name: 'B', source: 1, gain: .625}]});
  expect(JSON.parse(history)).toMatchObject({items: [
    {file: 'media/0002.wav', mode: 'clip', start: 960, length: 54000, tailFrames: 6000,
      inputs: [{track: 1, clips: [{file: 'media/0001.wav', effects: [{type: echo.type, params: echo.params}]}]}]},
  ]});
  const [dry] = await compare(req, plan);
  const pcm = new DataView(dry.buffer);
  expect(pcm.getInt32(44, true)).toBe(2147483647);
  expect(pcm.getInt32(48, true)).toBe(-2147483648);
  expect(req.project).toEqual(before);
});

it('separates a 48 kHz render and a non-overlapping 44.1 kHz neighbour without shifting the automation', async () => {
  const req = fixture(44100);
  req.first.fadeOutDuration = .01;
  const plan = reviewSelectiveAaf(req.project, req.sources, 'combined', 'de', signal);
  expect(plan.edit.tracks.map(t => t.rate)).toEqual([48000, 44100]);
  expect(plan.edit.tracks.map(t => t.gainPoints?.[1])).toEqual([
    {sample: 48960, value: .75}, {sample: 44982, value: .75},
  ]);
  expect(plan.originals.tracks).toHaveLength(1);
  await compare(req, plan);
});

it('prints unsupported edges even with no inserts and keeps the original shape in the history', async () => {
  const req = fixture();
  req.first.effects = [];
  req.first.fadeInCurve = 'scurve';
  req.first.fadeOutDuration = .02;
  req.second.fadeOutDuration = .045;
  expect(processingReview(req.project, 'aaf', 'en').canRender).toBe(true);
  expect(processingReview(req.project, 'aaf', 'en', 'dry').canRender).toBe(false);
  const plan = req.review();
  expect(plan.renders.items.map(i => i.inputs[0].clips[0].fadeInCurve)).toEqual(['scurve', 'linear']);
  for (const c of plan.originals.tracks[0].clips) {
    expect(c.gain).toBeDefined();
    expect(c.fadeIn).toBeUndefined();
    expect(c.fadeOut).toBe(c.name === 'A' ? 960 : undefined);
  }
  await compare(req, plan);
});

it('renders a bus once, prints a separate panned track and excludes unrelated muted audio', async () => {
  const req = fixture();
  req.track.output = 'bus';
  const pan = {...req.track, id: 'pan', pan: .3, output: 'master', segments: [{...req.second, id: 'other'}]};
  req.project.tracks.push({...pan, id: 'bus', segments: [], kind: 'bus', effects: [echo]}, pan,
    {...pan, id: 'hidden', muted: true, segments: [{...req.first, sourceId: 'unavailable'}]});
  const plan = req.review();
  expect(plan.renders.items.map(i => i.mode)).toEqual(['group', 'track']);
  expect(plan.originals.tracks).toHaveLength(2);
  expect(plan.edit.tracks.every(t => !t.gainPoints && !t.volume)).toBe(true);
  await compare(req, plan);
  req.project.tracks[1].muted = true;
  expect(req.review).toThrow('otio.selectiveMuted');
});

it('checks linked pages on the render pass, even with a populated playback cache, then retries cleanly', async () => {
  const req = fixture();
  const bytes = encodeAudioBufferToWav(req.src.buffer, 32, true);
  const wav = await inspectPcmWav({size: bytes.byteLength, slice: (a, b) => new Blob([bytes.slice(a, b)])}, signal);
  const peaks = await pcmPeaks(wav, signal, undefined, true);
  const linked = {...fileAudioSource('Mic', pcmRegions(wav), peaks), id: req.src.id};
  req.sources.set(linked.id, linked);
  await linked.regions.buffer(0, 100, signal);
  const whole = vi.spyOn(wav, 'decode');
  const plan = req.review();
  const raw = new Uint8Array(bytes);
  await expect(plan.stream(signal, async (id, offset, block) => {
    if (id === 1 && offset + block.byteLength === plan.files[0].size) raw[22000] ^= 1;
    expect(id).toBe(1);
  })).rejects.toThrow('otio.otiozChanged');
  raw[22000] ^= 1;
  await compare(req, plan);
  expect(whole).not.toHaveBeenCalled();
});

it.each([1.01, -1.01, NaN, Infinity])('aborts before publication on %s outside the used trim', async sample => {
  const req = fixture();
  req.src.buffer.getChannelData(0)[0] = sample;
  const publish = vi.fn();
  await expect(saveSelectiveAaf('/out', req.review(), signal, publish, vi.fn())).rejects.toThrow('otio.aafRenderPeak');
  expect(publish).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith('cancel_selective_aaf', {token: 'stage'});
});

it('rejects overload introduced by a render after the source file finished', async () => {
  const req = fixture();
  req.src.buffer.getChannelData(0).fill(.8);
  req.first.gain = 3;
  const seen = new Set();
  await expect(req.review().stream(signal, async id => {seen.add(id);})).rejects.toThrow('otio.aafRenderPeak');
  expect([...seen]).toEqual([1]);
});

it('refuses a non-RIFF source during review, before any PCM read', () => {
  const req = fixture();
  const length = 2 ** 30;
  const buffer = {length, duration: length / rate, sampleRate: rate, numberOfChannels: 1,
    getChannelData: vi.fn()} as unknown as AudioBuffer;
  req.sources.set(req.src.id, {...req.src, buffer, duration: buffer.duration});
  expect(req.review).toThrow('otio.aafRenderLimit');
  expect(buffer.getChannelData).not.toHaveBeenCalled();
});

it.each(['begin_selective_aaf', 'write_selective_aaf', 'finish_selective_aaf'])('revokes a pending %s once', async phase => {
  const controller = new AbortController();
  let entered = false;
  invoke.mockImplementation(async cmd => {
    if (cmd === phase) {
      entered = true;
      controller.abort();
      if (cmd === 'finish_selective_aaf') throw 'otio.aafCancelled';
    }
    return 'stage';
  });
  await expect(saveSelectiveAaf('/out', fixture().review(), controller.signal, vi.fn(), vi.fn()))
    .rejects.toMatchObject({name: 'AbortError'});
  expect(entered).toBe(true);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'cancel_selective_aaf')).toEqual([
    ['cancel_selective_aaf', {token: 'stage'}],
  ]);
  if (phase !== 'finish_selective_aaf') expect(invoke).not.toHaveBeenCalledWith('finish_selective_aaf', expect.anything());
});
