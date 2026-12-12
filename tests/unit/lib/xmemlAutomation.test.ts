import {expect, it} from 'vitest';
import {gainAt} from '../../../src/lib/mixAutomation';
import type {CutTimeline} from '../../../src/lib/interchange/model';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {writeXmeml} from '../../../src/lib/interchange/writeXmeml';

function edit(channels = 1): CutTimeline {
  return {
    name: 'Cut', globalStart: 3600, duration: 3, frameRate: 25, sampleRate: 48000, warnings: [], markers: [],
    media: [{key: 'm', kind: 'Audio', name: 'Voice', url: 'file:///voice.wav', duration: 8,
      sampleRate: 48000, sourceRate: 30, sourceStart: 10, channels}],
    tracks: [{kind: 'Audio', enabled: true, name: 'Voice', clips: [
      {name: 'Trim', mediaKey: 'm', startTime: 1, duration: 2, sourceOffset: 4,
        xmlGain: [{time: 1, value: .25}, {time: 1.5, value: 0}, {time: 3, value: 3.98109}]},
    ]}],
  };
}
const read = (xml: string, language: 'en' | 'de' = 'en') => openXmeml(xml, language).read(0);

it('writes and restores matched stereo keys at source frames independent of reel, timeline and sequence rate', () => {
  const {text} = writeXmeml(edit(2));
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  const parameters = [...xml.querySelectorAll('clipitem > filter > effect > parameter')];
  expect(parameters).toHaveLength(2);
  for (const p of parameters) {
    expect(p.querySelector(':scope > value')).toBeNull();
    expect([...p.querySelectorAll('keyframe')].map(k => [
      Number(k.querySelector('when')?.textContent), Number(k.querySelector('value')?.textContent),
    ])).toEqual([[120, .25], [135, 0], [180, 3.98109]]);
  }
  const result = read(text);
  expect(result.tracks).toHaveLength(1);
  const {clips, mix} = result.tracks[0];
  expect(clips[0].audio?.gain ?? 1).toBe(1);
  expect(clips[0].xmlGain).toBeUndefined();
  expect(mix?.volume).toBe(1);
  expect(gainAt(mix?.automation, 1.25)).toBe(.125);
  expect(gainAt(mix?.automation, 1.5)).toBe(0);
  expect(gainAt(mix?.automation, 2.25)).toBeCloseTo(3.98109 / 2, 14);
});

it('keeps both sides of a step separate at an NTSC through edit, including zero gain', () => {
  const cuts = edit(2);
  const sec = (frames: number) => frames * 1001 / 30000;
  cuts.frameRate = cuts.media[0].sourceRate = 29.97;
  cuts.globalStart = cuts.media[0].sourceStart = 0;
  cuts.duration = sec(90);
  const base = cuts.tracks[0].clips[0];
  cuts.tracks[0].clips = [
    {...base, startTime: sec(30), duration: sec(25), sourceOffset: sec(75),
      xmlGain: [{time: sec(30), value: .5}, {time: sec(55), value: .5}]},
    {...base, startTime: sec(55), duration: sec(35), sourceOffset: sec(100),
      xmlGain: [{time: sec(55), value: 0}, {time: sec(90), value: 1}]},
  ];
  const {text} = writeXmeml(cuts);
  expect([...text.matchAll(/<when>(\d+)<\/when>/g)].map(m => Number(m[1])))
    .toEqual([75, 100, 100, 135, 75, 100, 100, 135]);
  const {tracks} = read(text);
  expect(tracks).toHaveLength(2);
  const [before, after] = tracks.toSorted((a, b) => a.clips[0].startTime - b.clips[0].startTime);
  expect(before.clips[0].sourceOffset).toBeCloseTo(sec(75), 14);
  expect(after.clips[0].sourceOffset).toBeCloseTo(sec(100), 14);
  expect(gainAt(before.mix?.automation, sec(55) - 1 / 48000)).toBe(.5);
  expect(gainAt(after.mix?.automation, sec(55))).toBe(0);
  expect(gainAt(after.mix?.automation, sec(55) + 1 / 48000)).toBeCloseTo(1 / 56056, 14);
});

it('never replaces an ambiguous, partial or malformed curve with its scalar fallback', () => {
  const {text} = writeXmeml(edit());
  for (const xml of [
    text.replace('</parameter>', '<value>.75</value></parameter>'),
    text.replace('<keyframe>', '<keyframe enabled="0">'),
    text.replace('</when>', '</when><when>120</when>'),
    text.replace('</keyframe>', '<interpolation><name>Hold</name></interpolation></keyframe>'),
    text.replace('</parameter>', '<interpolation><name>FCPCurve</name></interpolation></parameter>'),
    text.replace('</keyframe>', '<outbez/></keyframe>'),
    text.replace('>120</when>', '>119</when>'),
    text.replace('>180</when>', '>179</when>'),
    text.replace('>135</when>', '>120</when>'),
    text.replace('>135</when>', '>135.5</when>'),
    text.replace('>135</when>', '>181</when>'),
    text.replace('>0.25</value>', '>1e-500</value>'),
    text.replace('>0.25</value>', '>3.9811</value>'),
    text.replace('>0.25</value>', '>-1</value>'),
    text.replace('<clipitem id="clipitem-1">', '<clipitem id="clipitem-1"><pproTicksIn>0</pproTicksIn>'),
  ]) {
    const result = read(xml);
    expect(result.tracks[0].mix).toBeUndefined();
    expect(result.tracks[0].clips[0].audio).toBeUndefined();
    expect(result.warnings.join()).toMatch(/Keyframed clip gain is omitted/);
    expect(read(xml, 'de').warnings.join()).toMatch(/Clip-Pegel mit Keyframes/);
  }
});

it('drops mismatched stereo gain envelopes on both sides, including an interior-only edit', () => {
  const {text} = writeXmeml(edit(2));
  for (const xml of [text.replace('>135</when>', '>136</when>'),
    text.replace('>0</value>', '>0.125</value>'), text.replace(/<filter>.*?<\/filter>/, '')]) {
    const result = read(xml);
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].mix).toBeUndefined();
    expect(result.warnings.join()).toMatch(/Stereo channel gains differ/);
  }
});

it('refuses to round, overlap, approximate or truncate an explicit envelope', () => {
  const points = edit().tracks[0].clips[0].xmlGain!;
  const [start, middle, end] = points;
  for (const xmlGain of [[], [start], [middle, end], [start, middle], [start, middle, middle, end],
    [{...start, curve: 'step' as const}, end], [start, {...middle, time: 1.51}, end],
    [start, {...middle, value: NaN}, end], [start, {...end, value: 4}]]) {
    const cuts = edit();
    cuts.tracks[0].clips[0].xmlGain = xmlGain;
    expect(() => writeXmeml(cuts)).toThrow(/keyframes/);
  }
  for (const offset of ['sourceOffset', 'startTime', 'duration'] as const) {
    const cuts = edit();
    cuts.tracks[0].clips[0][offset] -= 1 / 48000;
    expect(() => writeXmeml(cuts)).toThrow(/keyframes/);
  }
});
