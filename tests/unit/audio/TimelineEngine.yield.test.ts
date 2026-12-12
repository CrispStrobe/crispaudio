import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TimelineEngine } from '../../../src/audio/engine/TimelineEngine';
import type { TimelineProject, AudioSource } from '../../../src/types/audio';

let clock: number;
let cost: number;
let nodes: { buffer: AudioBuffer | null; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[];
const rendered = {} as AudioBuffer;
const startRendering = vi.fn(async () => rendered);
function gain() {
  return { connect: vi.fn(), gain: { value: 1, setValueAtTime: vi.fn() } };
}
const context = { createGain: gain, destination: {} } as unknown as AudioContext;
const buffer = {} as AudioBuffer;
const source = { id: 'source', buffer } as AudioSource;
const project: TimelineProject = {
  id: 'p', name: 'p', sampleRate: 48000, duration: 6, masterEffects: [],
  tracks: [{ id: 't', name: 't', muted: false, solo: false, volume: 1, pan: 0,
    segments: [0, 2, 4].map(startTime => ({ id: String(startTime), trackId: 't', sourceId: 'source',
      startTime, duration: 2, sourceOffset: 0, gain: 1, effects: [], color: '', name: '',
      fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear' })) }],
};
beforeEach(() => {
  clock = 0; cost = 12; nodes = [];
  startRendering.mockClear();
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('OfflineAudioContext', class {
    destination = {};
    sampleRate = 48000;
    createGain = gain;
    createStereoPanner = () => ({connect:vi.fn(),pan:{setValueAtTime:vi.fn(),linearRampToValueAtTime:vi.fn()}});
    startRendering = startRendering;
    createBufferSource() {
      clock += cost;
      const node = { buffer: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn() };
      nodes.push(node);
      return node;
    }
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('caps a rounded-up source duration on the context clock without moving fractional or mixed-rate trims', async () => {
  cost = 0;
  const engine = new TimelineEngine(context);
  const track = project.tracks[0];
  const clip = {...track.segments[0], startTime: .6, sourceOffset: 1.12, duration: .28};
  expect(clip.duration * 48000).toBeGreaterThan(13440);
  for (const [rate, offset] of [[48000, 1.12], [48000, 1.12 + .5 / 48000], [44100, 1.12]]) {
    const audio = {...source, buffer: {sampleRate: rate} as AudioBuffer};
    engine.setSources(new Map([['source', audio]]));
    await engine.renderToBuffer({...project, tracks: [{...track, segments: [{...clip, sourceOffset: offset}]}]});
  }
  expect(nodes[0].start).toHaveBeenCalledWith(.6, 1.12, .28);
  expect(nodes[0].stop).toHaveBeenCalledWith(.88);
  expect(nodes[1].stop).not.toHaveBeenCalled();
  expect(nodes[2].stop).not.toHaveBeenCalled();
});

it('retains the aligned stop after splitting or seeking late in the project', async () => {
  cost = 0;
  const engine = new TimelineEngine(context);
  engine.setSources(new Map([['source', {...source, buffer: {sampleRate: 48000} as AudioBuffer}]]));
  const track = project.tracks[0];
  const startTime = 14400, duration = 14400.28 - startTime;
  expect(duration * 48000).toBeGreaterThan(13440);
  const clip = {...track.segments[0], startTime, duration};
  for (const shift of [0, .5 / 48000]) {
    const late = {...project, duration: startTime + 1, tracks: [{...track, segments: [{...clip, duration: duration + shift}]}]};
    await engine.renderToBuffer(late);
    await engine.renderToBuffer(late, startTime + .12);
  }
  expect(nodes[0].stop).toHaveBeenCalledWith(14400.28);
  expect(nodes[1].stop).toHaveBeenCalledWith(.16);
  expect(nodes[2].stop).not.toHaveBeenCalled();
  expect(nodes[3].stop).not.toHaveBeenCalled();
});

it('yields between expensive segments, preserving schedule and source snapshot', async () => {
  const engine = new TimelineEngine(context);
  const registry = new Map([['source', source]]);
  engine.setSources(registry);
  const result = engine.renderToBuffer(project);
  expect(nodes).toHaveLength(1);
  expect(startRendering).not.toHaveBeenCalled();
  // Source edits during the yield must not change an in-progress export.
  registry.clear();
  engine.setSources(new Map());
  await vi.runAllTimersAsync();
  expect(await result).toBe(rendered);
  expect(nodes).toHaveLength(3);
  expect(nodes.map(node => node.buffer)).toEqual([buffer, buffer, buffer]);
  expect(nodes.map(node => node.start.mock.calls[0])).toEqual([[0, 0, 2], [2, 0, 2], [4, 0, 2]]);
  expect(startRendering).toHaveBeenCalledTimes(1);
});

it('does not delay cheap graphs', async () => {
  cost = 0;
  const engine = new TimelineEngine(context);
  engine.setSources(new Map([['source', source]]));
  const result = engine.renderToBuffer(project);
  expect(startRendering).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toBe(rendered);
});
