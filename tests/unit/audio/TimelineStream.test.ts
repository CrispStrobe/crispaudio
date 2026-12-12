import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {TimelineEngine} from '../../../src/audio/engine/TimelineEngine';
import {fileAudioSource, readTimelineFrames, timelineSource} from '../../../src/lib/timelineSource';
import type {PcmRegions} from '../../../src/lib/pcmRegions';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';

class BufferStub {
  length: number;
  sampleRate: number;
  numberOfChannels: number;
  data: Float32Array[];
  constructor(opts: AudioBufferOptions) {
    this.length = opts.length;
    this.sampleRate = opts.sampleRate;
    this.numberOfChannels = opts.numberOfChannels ?? 1;
    this.data = Array.from({length: this.numberOfChannels}, () => new Float32Array(this.length));
  }
  getChannelData(ch: number) { return this.data[ch]; }
}

const rate = 48000, hours = 14400;
const peaks = {min: new Float32Array(1), max: new Float32Array(1)};
function recording(id = 'mic', sampleRate = rate, sample = (n: number) => n % 127) {
  const buffer = vi.fn(async (first: number, count: number, signal: AbortSignal) => {
    signal.throwIfAborted();
    const block = new AudioBuffer({length: count, numberOfChannels: 2, sampleRate});
    const samples = block.getChannelData(0);
    for (let i = 0; i < count; i++) samples[i] = sample(first + i);
    return block;
  });
  const wav = {sampleRate, frames: sampleRate * hours, channels: 2};
  const source = {...fileAudioSource(id, {wav, buffer} as unknown as PcmRegions, peaks), id};
  return {source, buffer};
}
function project(ids = ['mic']): TimelineProject {
  return {id: 'p', name: 'Session', sampleRate: rate, duration: hours, masterEffects: [],
    tracks: ids.map((sourceId, i) => ({
      id: 't' + i, name: sourceId, volume: 1, muted: false, solo: false, pan: 0,
      segments: [{name: sourceId, id: 'c' + i, trackId: 't' + i, sourceId, duration: hours,
        startTime: 0, sourceOffset: 0, effects: [], gain: .5, color: '#fff',
        fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'}],
    })),
  };
}

function harness(...sources: AudioSource[]) {
  const param = () => ({value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn()});
  const node = () => ({gain: param(), pan: param(), connect: vi.fn(), disconnect: vi.fn()});
  const voice = () => ({...node(), buffer: undefined as AudioBuffer | undefined,
    start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void)});
  const voices: ReturnType<typeof voice>[] = [];
  const ctx = {sampleRate: rate, currentTime: 0, destination: {}, createGain: node,
    createChannelSplitter: node, createAnalyser: node, createStereoPanner: node,
    createBuffer: () => new AudioBuffer({length: 1, sampleRate: rate}),
    createBufferSource: () => { const src = voice(); voices.push(src); return src; }};
  const engine = new TimelineEngine(ctx as unknown as AudioContext);
  engine.setSources(new Map(sources.map(s => [s.id, s])));
  return {engine, ctx, fault: vi.fn(), audio: () => voices.filter(v => v.buffer!.length > 1),
    wake: () => voices.find(v => v.buffer!.length === 1 && v.onended && !v.disconnect.mock.calls.length)!};
}

const signal = new AbortController().signal;
beforeEach(() => { vi.stubGlobal('AudioBuffer', BufferStub); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('common PCM reads', () => {
  it('owns resident slices and rejects invalid reads before allocating', async () => {
    const buffer = new AudioBuffer({length: 5, sampleRate: rate, numberOfChannels: 2});
    buffer.getChannelData(1).set([0, 1, 2, 3, 4]);
    const source = {id: 'x', name: 'x', peaks, buffer, sampleRate: rate, duration: 5 / rate, channels: 2};
    const reader = timelineSource(source);
    const copy = await reader.read(2, 3, signal);
    expect([...copy.getChannelData(1)]).toEqual([2, 3, 4]);
    copy.getChannelData(1)[0] = 0;
    expect(buffer.getChannelData(1)[2]).toBe(2);
    await expect(reader.read(1, 5, signal)).rejects.toThrow();
    await expect(reader.read(0, 1, AbortSignal.abort())).rejects.toMatchObject({name: 'AbortError'});
    const file = recording();
    await expect(timelineSource(file.source).read(0, rate * 100, signal)).rejects.toThrow();
    expect(file.buffer).not.toHaveBeenCalled();
  });

  it('keeps resampling phase across block boundaries and seeks near hour four', async () => {
    const last = hours * 44100 - 1;
    const wave = (n: number) => n > last - 200 ? -.25 : Math.cos(2 * Math.PI * (n % 127) / 127);
    const {source, buffer} = recording('mic', 44100, wave);
    const pos = (hours - 100) * rate + 19, start = .012345;
    const read = (at: number, count: number) => readTimelineFrames(source, start, pos + at, count, rate, signal);
    const all = await read(0, 4096), a = await read(0, 1301), b = await read(1301, 2795);
    expect([...a.getChannelData(0), ...b.getChannelData(0)]).toEqual([...all.getChannelData(0)]);
    const first = (start + pos / rate) * 44100;
    expect(all.getChannelData(0)[0]).toBeCloseTo(wave(first), 6);
    const tail = await readTimelineFrames(source, 0, hours * 96000 - 1, 1, 96000, signal);
    expect(tail.getChannelData(0)[0]).toBeCloseTo(wave(last), 6);
    const [at, size] = buffer.mock.calls.at(-1)!;
    expect(at + size).toBe(last + 1);
    await expect(readTimelineFrames(source, 0, hours * rate, 100, rate, signal)).rejects.toThrow();
  });
});

it('checks cancellation between bounded decimation reads and rejects invalid clocks before I/O', async () => {
  const {source, buffer} = recording('mic', 192000);
  const read = (rate: number, signal: AbortSignal) => readTimelineFrames(source, 0, 0, 32768, rate, signal);
  for (const rate of [0, -1, 1, Infinity, 44100.5]) await expect(read(rate, signal)).rejects.toThrow();
  expect(buffer).not.toHaveBeenCalled();
  const controller = new AbortController();
  const original = buffer.getMockImplementation()!;
  buffer.mockImplementation(async (...args) => {
    const chunk = await original(...args);
    if (buffer.mock.calls.length === 2) controller.abort();
    return chunk;
  });
  await expect(read(8000, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(buffer).toHaveBeenCalledTimes(2);
  expect(buffer.mock.calls.every(([, size]) => size <= 131072 + 4608)).toBe(true);
});

describe('rolling timeline graph', () => {
  it('signals a silent range end once and ignores old boundaries after seeks and stops', async () => {
    const {source} = recording();
    const {engine, wake, fault} = harness(source);
    const p = project();
    p.tracks[0].segments[0].duration = .25;
    const finished = vi.fn();
    await engine.playStreaming(p, 0, 2, fault, finished);
    const stale = wake().onended!;
    await engine.playStreaming(p, 1, 5, fault, finished);
    const origin = engine.playbackAnchor()!.frame;
    const boundary = wake();
    expect(boundary.start).toHaveBeenCalledWith((origin + 4 * rate) / rate);
    stale();
    expect(engine.playbackAnchor()?.frame).toBe(origin);
    expect(finished).not.toHaveBeenCalled();
    const current = boundary.onended!;
    current();
    current();
    expect(finished).toHaveBeenCalledOnce();
    expect(engine.playbackAnchor()).toBeUndefined();
    await engine.playStreaming(p, 1, 4, fault, finished);
    const stopped = wake().onended!;
    engine.stop();
    stopped();
    expect(finished).toHaveBeenCalledOnce();
    expect(fault).not.toHaveBeenCalled();
  });

  it('primes four independent four-hour sources and reuses the clip inputs across refills', async () => {
    const files = ['A', 'B', 'C', 'D'].map(id => recording(id));
    const p = project(files.map(f => f.source.id));
    p.tracks[0].muted = true;
    const {engine, ctx, audio, wake, fault} = harness(...files.map(f => f.source));
    await engine.playStreaming(p, 100, hours, fault);
    const anchor = engine.playbackAnchor()!;
    expect(audio()).toHaveLength(12);
    for (const {buffer} of files) expect(buffer.mock.calls.map(c => c[0])).toEqual([100,101,102].map(t => t * rate));
    expect(new Set(audio().map(node => node.connect.mock.calls[0][0])).size).toBe(4);
    engine.updateMix({...p, tracks: p.tracks.map((t, i) => ({...t, solo: i === 0, volume: .7}))});
    expect(audio()).toHaveLength(12);
    ctx.currentTime = anchor.frame / rate + 1.01;
    const done = audio().filter(node => node.start.mock.calls[0][0] === anchor.frame / rate);
    done.forEach(node => node.onended!());
    wake().onended!();
    await vi.waitFor(() => expect(audio()).toHaveLength(16));
    expect(new Set(audio().map(node => node.connect.mock.calls[0][0])).size).toBe(4);
    expect(audio().slice(-4).every(node => node.start.mock.calls[0][0] === (anchor.frame + 3 * rate) / rate)).toBe(true);
    expect(done.every(node => node.disconnect.mock.calls.length === 1)).toBe(true);
    engine.stop();
    expect(done.every(node => !node.stop.mock.calls.length)).toBe(true);
    expect(audio().every(node => node.disconnect.mock.calls.length === 1)).toBe(true);
    expect(fault).not.toHaveBeenCalled();
  });

  it('does not retain a delayed read across a seek or play a stale graph after stop', async () => {
    const {source, buffer} = recording();
    const {engine, audio, fault} = harness(source);
    const pending = Promise.withResolvers<AudioBuffer>();
    buffer.mockImplementationOnce(() => pending.promise);
    const old = engine.playStreaming(project(), 0, hours, fault);
    const tail = hours - 0.25;
    await engine.playStreaming(project(), tail, hours, fault);
    expect(buffer.mock.calls[0][2].aborted).toBe(true);
    expect(audio()).toHaveLength(1);
    expect(audio()[0].buffer!.length).toBe(rate / 4);
    expect(buffer.mock.calls[1][0]).toBe(tail * rate);
    pending.reject(new Error('ejected'));
    expect(await old).toBe(false);
    expect(engine.playbackAnchor()?.timeline).toBe(tail);
    const stopped = engine.playStreaming(project(), 5, hours, fault);
    engine.stop();
    expect(await stopped).toBe(false);
    expect(audio()).toHaveLength(1);
    expect(fault).not.toHaveBeenCalled();
  });

  it('skips long gaps, schedules exact cut boundaries and holds a common start with resident media', async () => {
    const {source, buffer} = recording();
    const resident = {id: 'bed', name: 'bed', peaks, sampleRate: rate, channels: 1, duration: 2,
      buffer: new AudioBuffer({sampleRate: rate, length: rate * 2})};
    const {engine, ctx, audio, wake, fault} = harness(source, resident);
    const p = project(['mic', 'bed']);
    Object.assign(p.tracks[0].segments[0], {startTime: 100.25, duration: .5, sourceOffset: 241});
    p.tracks[1].segments[0].duration = 2;
    await engine.playStreaming(p, 0, 100.375, fault);
    expect(buffer).not.toHaveBeenCalled();
    expect(audio()[0].buffer).toBe(resident.buffer);
    const origin = engine.playbackAnchor()!.frame / rate;
    expect(audio()[0].start).toHaveBeenCalledWith(origin, 0, 2);
    ctx.currentTime = wake().start.mock.calls[0][0] + .01;
    wake().onended!();
    await vi.waitFor(() => expect(audio()).toHaveLength(2));
    expect(audio()[1].start.mock.calls[0][0]).toBeCloseTo(origin + 100.25, 9);
    expect(buffer.mock.calls[0].slice(0, 2)).toEqual([241 * rate, rate / 8]);
    expect(wake()).toBeUndefined();
    engine.stop();
  });

  it.each(['late', 'removed', 'stalled'])('stops the entire graph on %s media', async reason => {
    const {source, buffer} = recording();
    const {engine, ctx, audio, wake, fault} = harness(source);
    await engine.playStreaming(project(), 0, hours, fault);
    if (reason === 'removed') buffer.mockRejectedValueOnce(new Error('ejected'));
    if (reason === 'stalled') buffer.mockImplementationOnce(() => new Promise(() => {}));
    ctx.currentTime = reason === 'late' ? 4 : 1.2;
    wake().onended!();
    if (reason === 'stalled') wake().onended!();
    await vi.waitFor(() => expect(fault).toHaveBeenCalledOnce());
    expect(engine.playbackAnchor()).toBeUndefined();
    expect(audio().every(node => node.stop.mock.calls.length === 1)).toBe(true);
    expect(audio()).toHaveLength(3);
  });

  it('rejects unsafe resident and native rendering before allocating an offline context', async () => {
    const {engine} = harness(recording().source);
    expect(() => engine.play(project(), 0)).toThrow('pcmRegion.residentOnly');
    await expect(engine.renderToBuffer(project())).rejects.toThrow('pcmRegion.residentOnly');
    await expect(engine.renderNativeToBuffer(project(), 0, hours, new Map())).rejects.toThrow('pcmRegion.residentOnly');
  });
});
