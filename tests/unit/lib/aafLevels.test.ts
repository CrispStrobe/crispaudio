import {expect, it} from 'vitest';
import {aafWarnings, fromAaf, toAaf, type AafEdit} from '../../../src/lib/interchange/aaf';
import {gainAt} from '../../../src/lib/mixAutomation';

function fixture(rate = 48000): AafEdit {
  return {
    name: 'Programme', clock: {num: 25, den: 1, frame: 90000, sub: null, drop: false},
    sources: [{name: 'Mic', url: 'file:///Mic.wav', rate, channels: 2, frames: rate, reel: '', clock: null}],
    tracks: [{name: 'Mix', rate, length: rate * 7200, volume: .8, gainPoints: [
      {sample: 3, value: .25}, {sample: rate + 3, value: 2}, {sample: rate * 7200, value: .5},
    ], clips: [
      {name: 'First', source: 0, start: 13, offset: 7, length: rate - 10, gain: .7, fadeIn: 1, fadeOut: 97},
      {name: 'Last', source: 0, start: rate * 7200 - 10, offset: 0, length: 10, gain: 0, fadeIn: 5, fadeOut: 5},
    ]}],
  };
}

it.each([44100, 48000, 96000])('keeps sample clocks, mute, fader and linear controls at %i Hz', rate => {
  const edit = fixture(rate);
  const cuts = fromAaf(edit, 'Check');
  expect(cuts.tracks[0].clips[0].audio).toEqual({gain: .7, fadeInDuration: 1 / rate,
    fadeOutDuration: 97 / rate, fadeInCurve: 'linear', fadeOutCurve: 'linear'});
  expect(cuts.tracks[0].mix?.automation[2]).toEqual({time: 7200, value: .5});
  expect(toAaf(cuts)).toEqual(edit);
  expect(aafWarnings(cuts, 'en').join()).not.toContain('omits');
  expect(aafWarnings(cuts, 'de', 'dry').join()).toContain('hörbar');
  const dry = toAaf(cuts, 'dry');
  expect(dry.tracks[0]).not.toHaveProperty('gainPoints');
  expect(dry.tracks[0]).not.toHaveProperty('volume');
  expect(dry.tracks[0].clips[1]).toEqual({name: 'Last', source: 0, start: rate * 7200 - 10, offset: 0, length: 10});
  expect(toAaf(cuts)).toEqual(edit);
});

it('expands a step to an exact sample boundary and handles adjacent changes without duplicate knots', () => {
  const cuts = fromAaf(fixture(), '');
  const original = cuts.tracks[0].mix!.automation = [
    {time: 0, value: .75, curve: 'step'}, {time: 7/48000, value: 0, curve: 'step'},
    {time: 8/48000, value: .25}, {time: 10/48000, value: 1},
  ];
  const edit = toAaf(cuts);
  expect(edit.tracks[0].gainPoints?.map(p => p.sample)).toEqual([0, 6, 7, 8, 10]);
  expect(aafWarnings(cuts, 'en').join()).toContain('one-sample');
  const lane = fromAaf(edit, '').tracks[0].mix!.automation;
  for (let n = 0; n <= 12; n++) expect(gainAt(lane, n/48000)).toBeCloseTo(gainAt(original, n/48000), 10);
  expect(toAaf(fromAaf(edit, ''))).toEqual(edit);
});

it('keeps automation over trailing filler without moving or extending the edit', () => {
  const cuts = fromAaf(fixture(), '');
  const lane = cuts.tracks[0];
  lane.clips.pop();
  cuts.duration = 7201;
  expect(toAaf(cuts).tracks[0].length).toEqual(7201 * 48000);
  cuts.duration = 7200 - 1/48000;
  expect(() => toAaf(cuts)).toThrow('otio.aafLevelGrid');
  expect(toAaf(cuts, 'dry').tracks[0].length).toEqual(7200 * 48000 - 1);
});

it('refuses nonlinear, overlapping and fractional fades and levels rounding to silence', () => {
  const cuts = fromAaf(fixture(), '');
  const audio = cuts.tracks[0].clips[0].audio!;
  audio.fadeInCurve = 'scurve';
  expect(() => toAaf(cuts)).toThrow('otio.aafFadeShape');
  expect(toAaf(cuts, 'dry').tracks[0].clips[0]).not.toHaveProperty('gain');
  audio.fadeInCurve = 'linear';
  audio.fadeInDuration = cuts.tracks[0].clips[0].duration;
  expect(() => toAaf(cuts)).toThrow('otio.aafFadeShape');
  audio.fadeInDuration = .5 / 48000;
  expect(() => toAaf(cuts)).toThrow('otio.aafLevelGrid');
  audio.fadeInDuration = 0;
  audio.gain = 1e-10;
  expect(() => toAaf(cuts)).toThrow('otio.aafLevelRange');
  audio.gain = Math.SQRT1_2;
  expect(toAaf(cuts).tracks[0].clips[0].gain).toBe(.70710678);
});

it('checks the reduced AAF time denominator against the final, padded length', () => {
  const cuts = fromAaf(fixture(96000), '');
  cuts.duration = 86400;
  expect(() => toAaf(cuts)).toThrow('otio.aafLevelGrid');
  cuts.tracks[0].mix!.automation = [{time: 43200, value: 0}];
  expect(toAaf(cuts).tracks[0].gainPoints).toEqual([{sample: 4147200000, value: 0}]);
});

it('allows independent clip levels across layouts but never assigns one track operation to both', () => {
  const cuts = fromAaf(fixture(), '');
  cuts.media.push({...cuts.media[0], key: 'mono', channels: 1, url: 'file:///mono.wav'});
  cuts.tracks[0].clips[1].mediaKey = 'mono';
  expect(() => toAaf(cuts)).toThrow('otio.aafLevelChannels');
  delete cuts.tracks[0].mix;
  expect(toAaf(cuts).tracks[0].clips[1].gain).toBe(0);
});

it('counts added steps toward per-track and overall limits and refuses invalid incoming samples', () => {
  const edit = fixture();
  const cuts = fromAaf(edit, '');
  const mix = cuts.tracks[0].mix!;
  mix.automation = Array.from({length: 5001}, (_, i) => ({time: i/1000, value: i%2, curve: 'step'}));
  expect(() => toAaf(cuts)).toThrow('otio.aafPoints');
  mix.automation.pop();
  cuts.tracks = Array(6).fill(cuts.tracks[0]);
  expect(() => toAaf(cuts)).toThrow('otio.aafPoints');
  edit.tracks[0].gainPoints![1].sample = 10.5;
  expect(() => fromAaf(edit, '')).toThrow('otio.invalidLevels');
  delete edit.tracks[0].gainPoints;
  edit.tracks[0].clips[0].fadeIn = 1.5;
  expect(() => fromAaf(edit, '')).toThrow('otio.invalidLevels');
});

it('combines linear track gains once without changing the project, clipping or rounding to silence', () => {
  const cuts = fromAaf(fixture(), '');
  const mix = cuts.tracks[0].mix!;
  const saved = structuredClone(mix);
  const edit = toAaf(cuts, 'combined');
  expect(edit.tracks[0].volume).toBeUndefined();
  expect(edit.tracks[0].gainPoints?.map(p => p.value)).toEqual([.2, 1.6, .4]);
  expect(aafWarnings(cuts, 'en', 'combined').join()).toContain('fader returns at unity');
  const restored = fromAaf(edit, '').tracks[0].mix!;
  for (const time of [0, 1/48000, .3, 7200]) {
    expect(gainAt(restored.automation, time)).toBeCloseTo(mix.volume * gainAt(mix.automation, time), 10);
  }
  expect(mix).toEqual(saved);
  mix.volume = 0;
  expect(toAaf(cuts, 'combined').tracks[0].gainPoints?.map(p => p.value)).toEqual([0, 0, 0]);
  mix.volume = 3;
  expect(() => toAaf(cuts, 'combined')).toThrow('otio.aafCombinedRange');
  expect(toAaf(cuts).tracks[0].volume).toBe(3);
  mix.volume = 1e-8;
  expect(() => toAaf(cuts, 'combined')).toThrow('otio.aafLevelRange');
  mix.automation = [];
  expect(toAaf(cuts, 'combined').tracks[0].volume).toBe(1e-8);
});
