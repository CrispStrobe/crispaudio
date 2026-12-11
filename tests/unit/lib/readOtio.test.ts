import {expect, it} from 'vitest';
import {OTIO_MAX_BYTES, readOtio} from '../../../src/lib/interchange/readOtio';

const time = (value: number, rate = 25) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
const range = (start: number, duration: number, rate = 25) => ({
  OTIO_SCHEMA: 'TimeRange.1', start_time: time(start, rate), duration: time(duration, rate),
});
const ref = (url: string) => ({OTIO_SCHEMA: 'ExternalReference.1', target_url: url});
const clip = {
  OTIO_SCHEMA: 'Clip.1', name: 'First', media_reference: ref('file:///audio.wav'),
  source_range: range(96480, 48000, 48000),
};
const gap = {OTIO_SCHEMA: 'Gap.1', source_range: range(0, 25)};
const track = (children: unknown[], kind = 'Audio') => ({OTIO_SCHEMA: 'Track.1', kind, children});
const timeline = (children: unknown[]) => ({
  OTIO_SCHEMA: 'Timeline.1', name: 'Interview', tracks: {OTIO_SCHEMA: 'Stack.1', children},
});
const parseItems = (...items: unknown[]) => readOtio(JSON.stringify(timeline([track(items)])));

it('keeps sample offsets, inactive track state, links and trailing gaps independent of sequence timecode', () => {
  const source = {...clip, metadata: {crispaudio: {link_group: 'camera'}}};
  const doc = timeline([
    {...track([{...gap, source_range: range(0, 144480, 48000)}, source, gap]), enabled: false},
    track([{...source, source_range: range(0, 25)}], 'Video'),
  ]);
  const data = readOtio('\uFEFF' + JSON.stringify({...doc, global_start_time: time(25 * 3600)}));
  expect(data.globalStart).toBe(3600);
  expect(data.frameRate).toBe(25);
  expect(data.tracks[0].enabled).toBe(false);
  expect(data.tracks[0].clips[0]).toMatchObject({startTime: 3.01, sourceOffset: 2.01, duration: 1, linkGroup: 'camera'});
  expect(data.duration).toBeCloseTo(5.01, 12);
  expect(data.media.map(m => m.kind)).toEqual(['Audio', 'Video']);
  expect(data.tracks[0].clips[0].mediaKey).not.toBe(data.tracks[1].clips[0].mediaKey);
});

it('keeps disabled gaps and the length of empty picture tracks in sound-only projects', () => {
  const data = readOtio(JSON.stringify(timeline([
    track([{...gap, enabled: false}, clip]),
    track([{...gap, source_range: range(0, 125)}], 'Video'),
  ])));
  expect(data.tracks.map(t => t.kind)).toEqual(['Audio']);
  expect(data.tracks[0].clips[0].startTime).toBe(1);
  expect(data.duration).toBe(5);
  expect(data.warnings[0]).toMatch(/Empty picture/);
});

it('selects the Clip.2 active media and subtracts its camera origin once', () => {
  const target = 'file:///a%20b.mov';
  const c = {
    OTIO_SCHEMA: 'Clip.2', active_media_reference_key: 'original',
    media_references: {
      DEFAULT_MEDIA: ref('file:///proxy.mov'),
      original: {...ref(target), available_range: range(90000, 125)},
    },
  };
  const result = readOtio(JSON.stringify(timeline([track([
    {...c, source_range: range(3600 * 48000 + 480, 48000, 48000)},
    {...c, source_range: null},
  ], 'Video')])));
  expect(result.media).toHaveLength(1);
  expect(result.media[0].url).toBe(target);
  expect(result.warnings[0]).toMatch(/active media/);
  expect(result.tracks[0].clips[0].sourceOffset).toBeCloseTo(.01, 10);
  expect(result.tracks[0].clips[1]).toMatchObject({sourceOffset: 0, startTime: 1, duration: 5});
  expect(result.frameRate).toBe(25);
  expect(() => parseItems({...c, active_media_reference_key: 'not-here'})).toThrow(/active media/);
  expect(() => parseItems({...c, source_range: range(89999, 25)})).toThrow(/outside/);
  expect(() => parseItems({...c, source_range: range(90001, 125)})).toThrow(/outside/);
});

it('keeps timeline point and region markers and identifies omitted source markers and effects in German', () => {
  const point = {OTIO_SCHEMA: 'Marker.2', marked_range: range(12, 0), name: 'Start'};
  const section = {OTIO_SCHEMA: 'Marker.3', marked_range: range(500, 750, 1000), name: 'Abschnitt'};
  const doc = timeline([track([{...clip, effects: [{OTIO_SCHEMA: 'Effect.1'}], markers: [point]}])]);
  const data = readOtio(JSON.stringify({...doc, tracks: {...doc.tracks, markers: [point, section]}}), 'de');
  expect(data.markers).toEqual([
    {name: 'Start', start: .48, duration: 0}, {name: 'Abschnitt', start: .5, duration: .75},
  ]);
  expect(data.warnings.join(' ')).toMatch(/Spur 1.*Effekte.*Timeline-Marker/);
});

it('preserves unlinked references as separate media choices without trying to open a URL', () => {
  const offline = {...clip, media_reference: {OTIO_SCHEMA: 'MissingReference.1'}};
  const remote = {...clip, media_reference: ref('https://example.invalid/test.mov')};
  const result = parseItems(offline, offline, remote, remote);
  expect(result.media.map(m => m.url)).toEqual([undefined, undefined, remote.media_reference.target_url]);
  expect(result.tracks[0].clips.map(c => c.mediaKey)).toEqual([
    result.media[0].key, result.media[1].key, result.media[2].key, result.media[2].key,
  ]);
  expect(result.warnings).toHaveLength(2);
});

it('does not accumulate frame drift across two hours of mixed time bases', () => {
  const frameRate = 30000 / 1001;
  const segment = {...clip, source_range: range(24, 30, frameRate)};
  const data = parseItems(...Array(7200).fill(segment), clip);
  expect(data.tracks[0].clips[7200].startTime).toBeCloseTo(7200 * 1.001, 10);
  expect(data.duration).toBeCloseTo(7200 * 1.001 + 1, 10);
});

it('blocks misleading partial imports when edits change playback timing', () => {
  for (const item of [
    {OTIO_SCHEMA: 'Transition.1'}, {OTIO_SCHEMA: 'Stack.1'}, {OTIO_SCHEMA: 'Unknown.1'},
    {...clip, enabled: false}, {...clip, source_range: null},
    {...clip, effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: -2}]},
    {...clip, effects: [{OTIO_SCHEMA: 'FreezeFrame.1'}]},
    {...clip, media_reference: {OTIO_SCHEMA: 'GeneratorReference.1'}},
  ]) expect(() => parseItems(clip, item, clip)).toThrow(/Track 1, item 2/);
  const t = track([clip]);
  expect(() => readOtio(JSON.stringify(timeline([{...t, source_range: range(0, 2)}])))).toThrow(/Trimmed/);
  const doc = timeline([t]);
  expect(() => readOtio(JSON.stringify({...doc, tracks: {...doc.tracks, enabled: false}}))).toThrow(/Disabled/);
  expect(() => parseItems(gap)).toThrow(/No audio/);
});

it('rejects invalid clocks, malformed input and oversized or excessively nested documents', () => {
  for (const bad of [range(0, 0), range(-5, 10), range(0, -2), range(0, 12, 0), range(0, 12, 1e20)]) {
    expect(() => parseItems({...clip, source_range: bad})).toThrow();
  }
  for (const start of [time(-1), time(7 * 86400 + 1, 1), time(0, -25)]) {
    expect(() => readOtio(JSON.stringify({...timeline([track([clip])]), global_start_time: start}))).toThrow();
  }
  expect(() => readOtio('not JSON', 'de')).toThrow(/Ungültiges/);
  expect(() => readOtio('ü'.repeat(OTIO_MAX_BYTES / 2 + 1))).toThrow(/limits/);
  expect(() => readOtio('['.repeat(65) + ']'.repeat(65))).toThrow(/limits/);
  expect(() => readOtio(JSON.stringify(timeline(Array(129).fill(track([clip])))))).toThrow(/limits/);
  expect(() => parseItems(...Array(10001).fill(1))).toThrow(/limits/);
  expect(() => parseItems(...Array(513).fill({...clip, media_reference: {OTIO_SCHEMA: 'MissingReference.1'}}))).toThrow(/limits/);
  const unusualName = '"\\' + '{'.repeat(100);
  expect(parseItems({...clip, name: unusualName}).tracks[0].clips[0].name).toBe(unusualName);
});
