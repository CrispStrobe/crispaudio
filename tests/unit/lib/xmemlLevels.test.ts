import {expect, it} from 'vitest';
import {envelopeValue} from '../../../src/lib/audioEnvelope';
import {applyCuts, matchCutMedia} from '../../../src/lib/interchange/applyCuts';
import type {CutAudio, CutTimeline} from '../../../src/lib/interchange/model';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {writeXmeml} from '../../../src/lib/interchange/writeXmeml';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';

function level(gain: number): CutAudio {
  return {gain, fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
}
function edit(gain: number, channels = 1): CutTimeline {
  return {
    name: 'Interview', globalStart: 3600, duration: 2, frameRate: 25, sampleRate: 48000, warnings: [], markers: [],
    media: [{key: 'f', kind: 'Audio', name: 'Mic', url: 'file:///mic.wav', duration: 4, sampleRate: 48000, channels}],
    tracks: [{kind: 'Audio', enabled: true, name: 'Voice', clips: [
      {name: 'A', mediaKey: 'f', startTime: 0, duration: 2, sourceOffset: 1 + 1/48000, audio: level(gain)},
    ]}],
  };
}
const read = (xml: string, lang: 'de' | 'en' = 'en') => openXmeml(xml, lang).read(0);
const clip = (cuts: CutTimeline) => cuts.tracks[0].clips[0];

// Independently authored Premiere-style v4, with localized display names.
const fx = `<filter><enabled>TRUE</enabled><effect><name>Audiopegel</name>
  <effectid>audiolevels</effectid><effecttype>audiolevels</effecttype>
  <mediatype>audio</mediatype><pproBypass>false</pproBypass>
  <parameter authoringApp="PremierePro"><name>Pegel</name><parameterid>level</parameterid>
  <valuemin>0</valuemin><valuemax>3.98109</valuemax><value>6.25e-1</value></parameter>
</effect></filter>`;
const sample = (filter: string) => `<xmeml version="4"><sequence><rate><timebase>25</timebase></rate>
  <media><audio><track><clipitem><start>0</start><end>50</end><in>20</in><out>70</out>
  <file><duration>100</duration><pathurl>file:///mic.wav</pathurl></file>${filter}
  </clipitem></track></audio></media></sequence></xmeml>`;

it('uses language-independent effect and parameter IDs only on audio clips', () => {
  const fixture = sample(fx);
  const parsed = read(fixture);
  expect(clip(parsed).audio).toEqual(level(.625));
  expect(parsed.warnings).toEqual([]);
  const other = '<filter><effect><name>EQ</name></effect></filter>';
  const mixed = read(sample(fx + other));
  expect(clip(mixed).audio?.gain).toBe(.625);
  expect(mixed.warnings.join()).toMatch(/filters/);
  for (const alternate of [sample('').replace('<track>', '<track>' + fx),
    sample('').replace('</audio>', fx + '</audio>'), fixture.replace(/(<\/?)(audio)>/g, '$1video>')]) {
    const ignored = read(alternate);
    expect(clip(ignored).audio).toBeUndefined();
    expect(ignored.warnings.join()).toMatch(/outside an audio clip/);
  }
  expect(() => read(sample(fx + other.replace('EQ', 'Time Remap')))).toThrow(/Speed/);
});

it('omits bypassed, ranged, ambiguous and animated filters with an explicit review message', () => {
  for (const [filter, reason] of [
    [fx.replace('TRUE', 'FALSE'), /Bypassed/], [fx.replace('false', 'true'), /Bypassed/],
    [fx.replace('<filter>', '<filter enabled="0">'), /Unsupported/],
    [fx.replace('<value>', '<value unit="dB">'), /Unsupported/],
    [fx.replace('</parameter>', '<keyframe><value>.75</value></keyframe></parameter>'), /Keyframed/],
    [fx.replace('</effect>', '<keyframe/></effect>'), /Keyframed/],
    [fx.replace('<effect>', '<start>1</start><effect>'), /Unsupported/],
    [fx + fx, /Multiple/], [fx.replace('>level<', '>pan<'), /Unsupported/],
    [fx.replace('>audio<', '>video<'), /Unsupported/],
    [fx.replace('</parameter>', '<value>.5</value></parameter>'), /Unsupported/],
    [fx.replace('</effect>', '<parameter/></effect>'), /Unsupported/],
  ] as const) {
    const result = read(sample(filter));
    expect(clip(result).audio).toBeUndefined();
    expect(result.warnings.join()).toMatch(reason);
    expect(read(sample(filter), 'de').warnings.join()).toMatch(/Element 1.*Clip-Pegel/);
  }
});

it('never coerces invalid gains or parameter ranges to silence or a larger signal', () => {
  for (const bad of ['', '0x1', 'Infinity', 'NaN', '1e-700', '-0.5', '2 dB', '4', '<x/>']) {
    const result = read(sample(fx.replace('6.25e-1', bad)));
    expect(clip(result).audio).toBeUndefined();
    expect(result.warnings.join()).toMatch(/Clip gain is omitted/);
  }
  expect(clip(read(sample(fx.replace('3.98109', '0.5')))).audio).toBeUndefined();
  for (const bad of [Infinity, NaN, -.2, 5]) expect(() => writeXmeml(edit(bad))).toThrow(/Invalid audio/);
});

it.each([0, .125, 1, 1.5, 10 ** .6, 3.98109])('round-trips gain %f on both stereo channels with a one-sample trim', gain => {
  const xml = writeXmeml(edit(gain, 2)).text;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const params = [...doc.querySelectorAll('clipitem > filter > effect > parameter')];
  expect(params).toHaveLength(gain === 1 ? 0 : 2);
  for (const p of params) {
    expect(p.querySelector('parameterid')?.textContent).toBe('level');
    expect(Number(p.querySelector('value')?.textContent)).toBe(gain);
  }
  const cuts = read(xml);
  expect(cuts.tracks).toHaveLength(1);
  expect(clip(cuts).audio?.gain ?? 1).toBe(gain);
  expect(clip(cuts).sourceOffset).toBeCloseTo(1 + 1/48000, 12);
});

it('never copies one stereo channel gain to both channels', () => {
  const xml = writeXmeml(edit(.5, 2)).text;
  for (const altered of [xml.replace('>0.5<', '>0<'), xml.replace(/<filter>.*?<\/filter>/, ''),
    xml.replace('</parameter>', '<keyframe/></parameter>')]) {
    const result = read(altered);
    expect(result.tracks).toHaveLength(1);
    expect(clip(result).audio).toBeUndefined();
    expect(result.warnings.join()).toMatch(/Stereo channel gains differ/);
    expect(read(altered, 'de').warnings.join()).toMatch(/beiden Kanälen/);
  }
});

it('reports independent fades, fader, automation and out-of-profile gain before capped notices', () => {
  const cuts = edit(4, 2);
  cuts.warnings = Array.from({length: 64}, (_, i) => String(i));
  cuts.tracks[0].mix = {volume: .3, automation: [{time: .5, value: .4}]};
  Object.assign(clip(cuts).audio!, {fadeInDuration: .25, fadeOutDuration: .25});
  const {text, warnings} = writeXmeml(cuts);
  expect(text).not.toContain('<filter>');
  expect(warnings).toHaveLength(64);
  expect(warnings.join()).toMatch(/fades × 2.*faders × 1.*points × 1.*3.98109/);
  expect(writeXmeml(cuts, 'de').warnings.join()).toMatch(/Blenden.*Spurpegel.*3,98109/);
});

it('applies each gain once across all 19,200 stereo dissolve sample frames and retains it on re-export', () => {
  const cuts = edit(.25, 2);
  clip(cuts).duration = 1.2;
  cuts.tracks[0].clips.push({name: 'B', mediaKey: 'f', sourceOffset: .2, startTime: .8, duration: 1.2,
    audio: level(1.5), dissolve: {duration: .4, alignment: 'center'}});
  const imported = read(writeXmeml(cuts).text);
  const project: TimelineProject = {id: 'p', name: 'Edit', sampleRate: 48000, duration: 0, tracks: [], masterEffects: []};
  const sources = new Map([['s', {id: 's', name: 'Mic', filePath: '/mic.wav', channels: 2,
    sampleRate: 48000, duration: 4} as AudioSource]]);
  const applied = applyCuts(imported, project, sources, matchCutMedia(imported, project, sources));
  const segments = applied.tracks[0].segments;
  let error = 0;
  for (let i = 0; i < 19200; i++) {
    const [a, b] = segments.map(s => s.gain * envelopeValue(.8 + i/48000 - s.startTime,
      s.duration, s.fadeInDuration, s.fadeOutDuration, s.fadeInCurve, s.fadeOutCurve));
    const t = i/19200;
    // Independent stereo inputs on each side of the edit.
    for (const hz of [440, 659]) {
      const x = Math.sin(2 * Math.PI * hz * i / 48000), y = Math.cos(2 * Math.PI * hz * i / 48000);
      error = Math.max(error, Math.abs(a * x + b * y - (.25 * (1-t) * x + 1.5 * t * y)));
    }
  }
  expect(error).toBeLessThan(1e-12);
  const exported = writeXmeml(projectCuts(applied, sources, 'en', 'xmeml'));
  expect(exported.warnings.join()).not.toMatch(/fades ×/);
  const [a, b] = read(exported.text).tracks[0].clips;
  expect([a.audio?.gain, b.audio?.gain, b.dissolve?.duration]).toEqual([.25, 1.5, .4]);
});
