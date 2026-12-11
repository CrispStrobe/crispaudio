import {expect, it} from 'vitest';
import {fromAaf, toAaf, type AafEdit} from '../../../src/lib/interchange/aaf';

const edit: AafEdit = {
  name: 'Dialog', clock: {frame: 107892, num: 30000, den: 1001, drop: true, sub: null},
  sources: [{name: 'A', url: 'file:///A.wav', rate: 44100, channels: 2, frames: 44100, reel: 'R',
    clock: {frame: 90000, num: 25, den: 1, drop: false, sub: [1,1764]}}],
  tracks: [{name: 'Studio', rate: 44100, length: 7200*44100+20, clips: [
    {source: 0, name: 'First', offset: 1, start: 7200*44100+1, length: 10},
    {source: 0, name: 'Last', offset: 44099, start: 7200*44100+12, length: 1},
  ]}],
};

it('maps a two-hour lead, a one-sample gap and a file starting one sample into a frame', () => {
  const cuts = fromAaf(edit, 'Review');
  expect(cuts.media[0].sourceStart).toBeCloseTo(3600 + 1/44100, 10);
  expect(cuts.tracks[0].clips[1].sourceOffset).toBe(44099/44100);
  expect(cuts.warnings).toEqual(['Review']);
  const back = toAaf(cuts);
  expect(back.clock).toEqual(edit.clock);
  expect(back.tracks).toEqual(edit.tracks);
  const [n,d] = back.sources[0].clock!.sub!;
  expect(n/d).toBe(1/1764);
  expect(fromAaf(back, 'Review')).toEqual(cuts);
});

it('omits muted lanes and pictures but keeps a longer record tail and original links', () => {
  const cuts = fromAaf(edit, '');
  cuts.tracks.unshift({...cuts.tracks[0], enabled:false}, {...cuts.tracks[0], kind:'Video'});
  cuts.duration = 7202;
  const back = toAaf(cuts);
  expect(back.sources).toHaveLength(1);
  expect(back.tracks).toEqual([{...edit.tracks[0], length: 7202*44100}]);
  cuts.tracks.pop();
  expect(() => toAaf(cuts)).toThrow('otio.aafLinks');
});

it('refuses to snap fractional trims, mixed-rate lanes or invalid sequence clocks', () => {
  const cuts = fromAaf(edit, '');
  expect(() => toAaf({...cuts, globalStart: 0.001})).toThrow('otio.aafClock');
  expect(() => toAaf({...cuts, frameRate: 25})).toThrow('otio.aafClock');
  const item = cuts.tracks[0].clips[1];
  item.sourceOffset = 0.5/44100;
  expect(() => toAaf(cuts)).toThrow('otio.aafGrid');
  item.sourceOffset = 0;
  cuts.media.push({...cuts.media[0], key: 'B', sampleRate: 48000, sourceStart: 0});
  item.mediaKey = 'B';
  expect(() => toAaf(cuts)).toThrow('otio.aafGrid');
  cuts.media[1].url = 'file://server/share.wav';
  expect(() => toAaf(cuts)).toThrow('otio.aafLinks');
});

it('reopens a native trim one sample after a 29.97 DF frame off the 44.1 kHz grid', () => {
  const clock = {...edit.clock!, sub: [100, 147147] as [number, number]};
  const cuts = fromAaf({...edit, sources: [{...edit.sources[0], clock}]}, '');
  const start = cuts.media[0].sourceStart!;
  expect(start).toBeCloseTo(107892 * 1001 / 30000 + 1 / 44100, 10);
  expect(Math.abs(start * 44100 - Math.round(start * 44100))).toBeGreaterThan(0.2);
  expect(toAaf(cuts).sources[0].clock).toEqual(clock);
  // Halfway between valid phases must not round into the nearest one.
  cuts.media[0].sourceStart = start + 1 / (200 * 44100);
  expect(() => toAaf(cuts)).toThrow('otio.aafGrid');
});

it('retains the half-sample phase of odd 24 fps frames at 44.1 kHz', () => {
  const clock = {frame: 1, num: 24, den: 1, drop: false, sub: [2, 3675] as [number, number]};
  const cuts = fromAaf({...edit, sources: [{...edit.sources[0], clock}]}, '');
  expect(cuts.media[0].sourceStart).toBeCloseTo(1/24 + 1/44100, 12);
  expect(toAaf(cuts).sources[0].clock).toEqual(clock);
});
