import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {runCodec} from '../../../src/lib/codecClient';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import {openStreamingMixdown, streamingMixPlan, writeStreamingMix, type StreamingRequest} from '../../../src/lib/streamingMixdown';
import type {AudioSource, AudioSegment, TimelineTrack} from '../../../src/types/audio';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';

// Exercise the actual encoder in verify-streaming-mixdown.py. Here the fake
// worker supplies the expected byte counts so the sink can be stalled exactly.
vi.mock('../../../src/lib/codecClient', () => ({runCodec: vi.fn()}));
const rate = 48000;
const signal = new AbortController().signal;
beforeEach(() => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.mocked(runCodec).mockReset().mockImplementation(async job => {
    if (job.type === 'wav') return {type: 'encoded', bytes: new ArrayBuffer(job.channelData[0].byteLength * 2 + 56)};
    if (job.type === 'float-block') return {type: 'encoded', bytes: job.pcm};
    throw Error('Unexpected codec job');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function request(): Promise<StreamingRequest> {
  const buffer = new AudioBuffer({length: rate * 2, sampleRate: rate, numberOfChannels: 2});
  buffer.getChannelData(0).fill(2);
  buffer.getChannelData(1).fill(-1);
  const file = new File([encodeAudioBufferToWav(buffer, 32, true)], 'sound.wav');
  const wav = await inspectPcmWav(file, signal);
  const peaks = {min: new Float32Array(1), max: new Float32Array(1)};
  const src = {...fileAudioSource(file.name, pcmRegions(wav), peaks), id: 'file'};
  const mono = new AudioBuffer({length: rate, sampleRate: rate / 2, numberOfChannels: 1});
  mono.getChannelData(0).set(Float32Array.from({length: rate}, (_, i) => i / 65536));
  const resident: AudioSource = {id: 'mem', name: 'voice', buffer: mono, channels: 1, duration: 2, sampleRate: rate / 2, peaks};
  const clip: AudioSegment = {id: 'a', trackId: 'a', sourceId: 'file', sourceOffset: 0, startTime: 0, duration: 2,
    fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear',
    gain: 1, effects: [], name: 'clip', color: '#fff'};
  const track: TimelineTrack = {id: 'a', name: 'a', segments: [clip], volume: 1, pan: 0, solo: false, muted: false};
  const other = {...track, id: 'b', pan: -1, segments: [{...clip, id: 'b', trackId: 'b', sourceId: 'mem'}]};
  return {project: {id: 'p', name: 'test', sampleRate: rate, masterEffects: [], duration: 2,
    tracks: [track, other]}, sources: new Map<string, AudioSource>([['file', src], ['mem', resident]])};
}

async function pull(req: StreamingRequest, offset: number, count: number) {
  const planes = [new Float32Array(count).fill(99), new Float32Array(count).fill(88)];
  await streamingMixPlan(req).pcm.fill(offset, planes, signal);
  return planes;
}

it('mixes linked stereo and resampled resident mono with exact clip/track fades, step points and pan', async () => {
  const req = await request();
  const [a, b] = req.project.tracks;
  a.segments[0].gain = .25;
  a.segments[0].fadeInDuration = 1;
  a.fadeOutDuration = 2;
  a.volume = .75;
  a.automation = [{time: 0, value: .2, curve: 'step'}, {time: 1, value: 1}];
  a.panAutomation = [{time: 0, value: -1}, {time: 2, value: 1}];
  b.segments[0].sourceOffset = .25;
  b.segments[0].startTime = .5;
  b.segments[0].duration = 1.5;
  req.project.masterVolume = .5;
  const first = rate - 17000, end = rate + 17000;
  req.range = {start: first / rate, end: end / rate};
  const [left, right] = await pull(req, 0, end - first);
  const tail = await pull({...req, range: undefined}, first + 32768, end - first - 32768);
  expect(tail[0]).toEqual(left.slice(32768));
  expect(tail[1]).toEqual(right.slice(32768));
  for (const frame of [first, rate - 1, rate, rate + 1, first + 32767, first + 32768, end - 1]) {
    const time = frame / rate;
    const gain = .25 * Math.min(time, 1) * (1 - time / 2) * .75 * (time < 1 ? .2 : 1);
    const angle = Math.PI / 2 * (time < 1 ? time : time - 1);
    const voice = (frame - rate / 4) / 2 / 65536;
    const l = time < 1 ? 2 - Math.cos(angle) : 2 * Math.cos(angle);
    const r = time < 1 ? -Math.sin(angle) : 2 * Math.sin(angle) - 1;
    expect(left[frame - first]).toBeCloseTo(.5 * (voice + l * gain), 6);
    expect(right[frame - first]).toBeCloseTo(.5 * r * gain, 6);
  }
});

it('respects Solo overriding Mute, sums overlapping clips and clears stale output during silence', async () => {
  const req = await request();
  const [a] = req.project.tracks;
  a.muted = true;
  const read = vi.spyOn(req.sources.get('file')!.regions!, 'buffer');
  await pull(req, 0, 1);
  expect(read).not.toHaveBeenCalled();
  a.solo = true;
  a.segments[0].duration = .5;
  a.segments.push({...a.segments[0], id: 'other', gain: .5});
  expect(await pull(req, rate / 2 - 1, 2)).toEqual([Float32Array.of(3, 0), Float32Array.of(-1.5, 0)]);
});

it('refuses invalid ranges, missing media, changing channel layouts and unsupported processing before reading', async () => {
  const req = await request();
  const [a, b] = req.project.tracks;
  const read = vi.spyOn(req.sources.get('file')!.regions!, 'buffer');
  for (const range of [{start: -1, end: 2}, {start: 1, end: 3}, {start: 0, end: .1 / rate}])
    expect(() => streamingMixPlan({...req, range})).toThrow('streamingMix.invalid');
  expect(() => streamingMixPlan({...req, sources: new Map()})).toThrow('streamingMix.invalid');
  a.segments.push(b.segments[0]);
  expect(() => streamingMixPlan(req)).toThrow('streamingMix.channels');
  a.segments.pop();
  for (const patch of [{kind: 'bus'}, {ducking: {}}, {output: 'bus'}, {sends: [{}]}, {effects: [{enabled: true}]}]) {
    const project = {...req.project, tracks: [{...a, ...patch} as TimelineTrack]};
    expect(() => streamingMixPlan({...req, project})).toThrow('streamingMix.unsupported');
  }
  a.segments[0].effects = [{type: 'reverb', enabled: true, params: {mix: NaN}}];
  expect(() => streamingMixPlan(req)).toThrow('streamingMix.unsupported');
  expect(read).not.toHaveBeenCalled();
});

it('chooses RIFF up to the last legal stereo frame and RF64 at the next frame', async () => {
  const req = await request();
  for (const extra of [0, 1]) {
    const length = Math.floor((0xffffffff - 48) / 8) + extra;
    req.project.duration = length / rate;
    const plan = streamingMixPlan(req);
    expect(plan.rf64).toBe(!!extra);
    expect(plan.size).toBe(length * 8 + (extra ? 92 : 56));
  }
});

function sink() {
  return {write: vi.fn<(block: Uint8Array) => Promise<void>>(async () => {}), abort: vi.fn(async () => {}), close: vi.fn(async () => {})};
}

it('waits for every sink acknowledgment before the next read and commits exactly once', async () => {
  const req = await request();
  const plan = streamingMixPlan(req);
  const read = vi.spyOn(req.sources.get('file')!.regions!, 'buffer');
  const file = sink(), progress = vi.fn();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  file.write.mockImplementationOnce(() => gate);
  const saving = writeStreamingMix(plan, file, signal, progress);
  await vi.waitFor(() => expect(file.write).toHaveBeenCalledTimes(1));
  expect(read).toHaveBeenCalledTimes(1);
  expect(progress).not.toHaveBeenCalled();
  release();
  await saving;
  expect(read.mock.calls.map(([start, length]) => [start, length])).toEqual([[0, 32768], [32768, 32768], [65536, 30464]]);
  expect(file.write.mock.calls.map(([block]) => block.length)).toEqual([32768 * 8 + 56, 32768 * 8, 30464 * 8]);
  expect(progress).toHaveBeenLastCalledWith(1);
  expect(file.close).toHaveBeenCalledTimes(1);
  expect(file.abort).not.toHaveBeenCalled();
});

it.each(['cancel', 'read', 'write', 'close'])('aborts uncommitted writes on %s failure', async failure => {
  const req = await request();
  const file = sink(), controller = new AbortController();
  const read = vi.spyOn(req.sources.get('file')!.regions!, 'buffer');
  if (failure === 'read') read.mockImplementationOnce(async () => {throw Error('missing');});
  if (failure === 'write') file.write.mockRejectedValueOnce(Error('quota'));
  if (failure === 'cancel') file.write.mockImplementationOnce(async () => controller.abort());
  if (failure === 'close') file.close.mockRejectedValueOnce(Error('denied'));
  await expect(writeStreamingMix(streamingMixPlan(req), file, controller.signal, vi.fn())).rejects.toThrow();
  expect(file.abort).toHaveBeenCalledTimes(1);
  if (failure !== 'close') {
    expect(file.close).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it('intercepts export only when a referenced clip requires file-backed media', async () => {
  const {project, sources} = await request();
  expect(openStreamingMixdown(project, sources)).toBe(true);
  project.tracks.shift();
  expect(openStreamingMixdown(project, sources)).toBe(false);
});

const echo = {type: 'delay' as const, enabled: true, params: {time: .125, feedback: 0, mix: 1}};
const bus = (id: string): TimelineTrack => ({
  id, kind: 'bus', name: id, segments: [], muted: false, solo: false, volume: 1, pan: 0,
});

it('sums pre- and post-fader sends, follows a bus solo and keeps upstream processing audible', async () => {
  const req = await request(), [track] = req.project.tracks;
  const group = bus('group'), sub = bus('sub');
  group.solo = true;
  sub.output = group.id;
  track.output = sub.id;
  track.sends = [
    {target: group.id, gain: .5, preFader: true, id: 'pre'},
    {target: group.id, gain: 2, preFader: false, id: 'post'},
  ];
  track.volume = .25;
  track.pan = -1;
  track.automation = [{time: 0, value: .5}];
  sub.volume = 2;
  group.volume = .5;
  req.project.tracks.unshift(group, sub);
  // Pre is [.5,-.25]. Post is [.125,0] twice via the sub and twice via send.
  const [left, right] = await pull(req, 400, 1);
  expect(left[0]).toBeCloseTo(.5, 7);
  expect(right[0]).toBeCloseTo(-.125, 7);
  sub.muted = true;
  expect((await pull(req, 400, 1))[0][0]).toBeCloseTo(.375, 7);
  group.output = sub.id;
  expect(() => streamingMixPlan(req)).toThrow('streamingMix.unsupported');
});

it('adds only missing tail time along the clip, track, bus and master path and keeps ranges exact', async () => {
  const req = await request(), [track] = req.project.tracks;
  const group = bus('group');
  req.project.tracks = [group, track];
  track.output = group.id;
  track.segments[0].effects = [echo];
  track.effects = [echo];
  group.effects = [echo];
  req.project.masterEffects = [echo];
  req.project.duration = 2.25;
  const plain = streamingMixPlan(req), extended = streamingMixPlan(req, true);
  expect(plain.end).toBe(rate * 2.25);
  expect(plain.tailFrames).toBe(rate * .25);
  expect(extended.end).toBe(rate * 2.5);
  const pair = [new Float32Array(2), new Float32Array(2)];
  await extended.pcm.fill(extended.end - 2, pair, signal);
  expect(pair).toEqual([Float32Array.of(2, 2), Float32Array.of(-1, -1)]);
  expect(streamingMixPlan({...req, range: {start: 1, end: 1.125}}, true).end).toBe(rate * 1.125);
  track.segments[0].fadeOutDuration = .5;
  expect(streamingMixPlan(req, true).end).toBe(rate * 2.375);
});

it('crops stateful ranges and restarts a reused reader without losing detector, insert or limiter history', async () => {
  const req = await request(), [program, voice] = req.project.tracks;
  program.effects = [{...echo, params: {...echo.params, feedback: .5, mix: .5}}];
  voice.segments[0].effects = [{type: 'compressor', enabled: true, params: {}}];
  program.ducking = {source: voice.id, threshold: -30, ratio: 3, attack: .02, release: .15, maximum: 15};
  req.project.outputLimiter = {enabled: true, ceiling: -9, release: .3};
  const full = await pull(req, 0, 96000);
  const start = 32769, n = 34000;
  const plan = streamingMixPlan({...req, range: {start: start / rate, end: (start + n) / rate}});
  expect(plan.preroll).toBe(start);
  for (const ends of [[1, 1234, 32768, n], [n]]) {
    let offset = 0;
    for (const end of ends) {
      const pair = [new Float32Array(end - offset), new Float32Array(end - offset)];
      await plan.pcm.fill(offset, pair, signal);
      pair.forEach((side, ch) => {
        expect(side.every((v, i) => v === full[ch][start + offset + i])).toBe(true);
        expect(side.every(v => Math.abs(v) <= 10 ** (-9 / 20) + 1e-7)).toBe(true);
      });
      offset = end;
    }
  }
});

it('stops a cancelled pre-roll before writing a header and gives retries fresh DSP state', async () => {
  const req = await request();
  req.project.masterEffects = [echo];
  req.range = {start: 1.9, end: 2};
  const plan = streamingMixPlan(req);
  const controller = new AbortController(), output = sink();
  await expect(writeStreamingMix(plan, output, controller.signal, () => controller.abort()))
    .rejects.toMatchObject({name: 'AbortError'});
  expect(output.abort).toHaveBeenCalledOnce();
  expect(output.write).not.toHaveBeenCalled();
  await writeStreamingMix(plan, output, signal, vi.fn());
  expect(output.close).toHaveBeenCalledOnce();
  expect(output.write).toHaveBeenCalledOnce();
});

it('rejects project-wide resource overflow, native inserts and excessive feedback before reading', async () => {
  const req = await request();
  const read = vi.spyOn(req.sources.get('file')!.regions!, 'buffer');
  const project = req.project;
  project.nativeEffects = [{enabled: true}] as typeof project.nativeEffects;
  expect(() => streamingMixPlan(req)).toThrow('streamingMix.unsupported');
  delete project.nativeEffects;
  project.masterEffects = [{...echo, params: {time: 2, feedback: .95, mix: 1}}];
  expect(() => streamingMixPlan(req)).toThrow('streamingMix.tailLimit');
  project.masterEffects = [];
  project.tracks.push(...Array.from({length: 130}, (_, i) => bus('extra-' + i)));
  expect(() => streamingMixPlan(req)).toThrow('streamingMix.memory');
  expect(read).not.toHaveBeenCalled();
});

it('requests abort immediately during a stalled write without waiting for storage to return', async () => {
  const req = await request();
  const file = sink(), controller = new AbortController();
  let release!: () => void;
  file.write.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const task = writeStreamingMix(streamingMixPlan(req), file, controller.signal, vi.fn());
  await vi.waitFor(() => expect(file.write).toHaveBeenCalledOnce());
  controller.abort();
  expect(file.abort).toHaveBeenCalledOnce();
  release();
  await expect(task).rejects.toMatchObject({name: 'AbortError'});
  expect(file.abort).toHaveBeenCalledOnce();
  expect(file.close).not.toHaveBeenCalled();
});
