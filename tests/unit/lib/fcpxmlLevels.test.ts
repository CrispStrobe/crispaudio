import {expect, it} from 'vitest';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';
import type {CutAudio, CutTimeline} from '../../../src/lib/interchange/model';

function file(story: string, media = '', version = '1.10') {
  return `<fcpxml version="${version}"><resources>
    <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
    <asset id="cam" format="f" name="Camera" start="7200s" duration="18s" hasAudio="1"
           hasVideo="1" audioChannels="2" audioRate="48000"><media-rep src="file:///av.mov"/></asset>
    ${media}</resources><project name="Mix"><sequence format="f" audioRate="48k">
    <spine>${story}</spine></sequence></project></fcpxml>`;
}
const mic = (content: string) =>
  `<audio ref="cam" start="7201s" duration="2s" role="Room" srcCh="1,2">${content}</audio>`;
const camera = (content: string) =>
  `<asset-clip ref="cam" start="7201s" duration="2s" name="Take">${content}</asset-clip>`;
const volume = (content: string) =>
  `<adjust-volume amount="-6dB"><param name="amount">${content}</param></adjust-volume>`;
const fades = '<fadeIn type="linear" duration="1/48000s"/><fadeOut type="linear" duration="17/48000s"/>';
const read = (text: string) => openFcpxml(text).read(0);
const sample: CutAudio = {gain: .5, fadeInCurve: 'linear', fadeInDuration: 1/48000,
  fadeOutCurve: 'linear', fadeOutDuration: 17/48000};

it('reads explicit linear fades on the sound component only, with independent source and picture clocks', () => {
  for (const version of ['1.9', '1.10', '1.11']) {
    const story = camera(volume(fades)).replace('duration="2s"', 'duration="2s" audioStart="14401/2s" audioDuration="3s" offset="1s"');
    const cuts = read(file(story, '', version));
    expect(cuts.warnings).toEqual([]);
    const [picture, track] = cuts.tracks;
    expect(picture.clips[0].audio).toBeUndefined();
    expect(track.clips[0]).toMatchObject({linkGroup:picture.clips[0].linkGroup, duration:3, startTime:.5,
      sourceOffset:.5, audio:{...sample, gain:10 ** (-6/20)}});
  }
});

it('reads full stereo component levels and explicit param values with independent track mute', () => {
  const parameter = '<adjust-volume><param name="amount" value="+3dB"/></adjust-volume>';
  const cuts = read(file(camera(`<audio-channel-source srcCh="1,2" enabled="0">${parameter}</audio-channel-source>`)));
  expect(cuts.tracks[1].enabled).toBe(false);
  expect(cuts.tracks[1].clips[0].audio?.gain).toBeCloseTo(10 ** (3/20), 12);
  expect(cuts.tracks[0].enabled).toBe(true);
  const ignored = parameter.replace('name="amount"', 'name="amount" enabled="0"');
  expect(read(file(mic(ignored))).tracks[0].clips[0].audio).toBeUndefined();
});

it('emits exact sub-frame fade durations and round-trips finite dB levels without confusing attenuation and mute', () => {
  for (const hz of [44100, 48000]) for (const channels of [1, 2]) {
    const cuts = read(file(mic('')));
    Object.assign(cuts.media[0], {sampleRate: hz, channels});
    for (const gain of [10 ** (-96/20), .001, .5, 1, 1.25, 2, 4]) {
      cuts.tracks[0].clips[0].audio = {...sample, gain, fadeInDuration: 1/hz, fadeOutDuration: 7/hz};
      const {text, warnings} = writeFcpxml(cuts);
      expect(text).toContain(`<param name="amount"><fadeIn type="linear" duration="1/${hz}s"/>`);
      expect(text).not.toContain('<mute');
      const audio = read(text).tracks[0].clips[0].audio!;
      expect(audio.gain).toBeCloseTo(gain, 13);
      expect(audio.fadeOutDuration).toBe(7/hz);
      if (gain === 4 || gain < .001) expect(warnings.join()).toContain('extreme');
    }
  }
});

it('makes a silent J-cut explicit after markers and keeps both picture and its connected sound enabled', () => {
  const cuts = read(file(camera('<audio lane="-1" ref="cam" offset="7201s" start="7207s" duration="1s"/>'
    + '<marker start="7201s" value="Slate"/>').replace('duration="2s"', 'duration="2s" audioStart="14401/2s" audioDuration="3s" offset="1s"')));
  const audio = cuts.tracks[1].clips[0];
  audio.audio = {...sample, gain:0};
  const {text, warnings} = writeFcpxml(cuts);
  expect(warnings.join()).toContain('channel mute');
  expect(text).toContain('<audio-channel-source srcCh="1,2"><mute start="14401/2s" duration="3s"/>');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const item = doc.querySelector('spine > asset-clip')!;
  expect(Array.from(item.children, child => child.tagName))
    .toEqual(['adjust-volume', 'asset-clip', 'marker', 'audio-channel-source']);
  const result = read(text);
  expect(result.tracks.map(t => t.enabled)).toEqual([true, true, true]);
  expect(result.tracks.map(t => t.clips[0].audio)).toEqual([undefined, audio.audio, undefined]);
  expect(() => read(text.replace('duration="3s"/>', 'duration="2s"/>'))).toThrow(/complete audio clip/);
});

it('never downgrades unknown zero-gain channel layouts to audible clips', () => {
  const cuts = read(file(mic('')));
  cuts.tracks[0].clips[0].audio = {...sample, gain:0};
  cuts.media[0].channels = 1;
  const {text} = writeFcpxml(cuts);
  expect(text).toContain('srcCh="1"><mute');
  expect(read(text).tracks[0].clips[0].audio?.gain).toBe(0);
  delete cuts.media[0].channels;
  expect(() => writeFcpxml(cuts)).toThrow(/mono or stereo/);
});

it('composes flattened gain once and drops sliced fade edges without restarting them', () => {
  const nested = `<media id="group"><sequence format="f" duration="2s"><spine>${mic(volume(
    '<fadeIn type="linear" duration="1s"/><fadeOut type="linear" duration="1/2s"/>'))}</spine></sequence></media>`;
  const cuts = read(file(`<ref-clip ref="group" start="1/2s" duration="3/2s">${volume(fades)}</ref-clip>
    <ref-clip ref="group" offset="2s" start="0s" duration="1s"/>`, nested));
  expect(cuts.tracks[0].clips).toHaveLength(2);
  const [first, next] = cuts.tracks[0].clips;
  expect(first.audio?.gain).toBeCloseTo(10 ** (-12/20), 12);
  expect(first.audio).toMatchObject({fadeInDuration:0, fadeOutDuration:.5});
  expect(next.audio).toMatchObject({fadeInDuration:1, fadeOutDuration:0});
  expect(next.audio?.gain).toBeCloseTo(10 ** (-6/20), 12);
  expect(cuts.warnings.join()).toMatch(/Container fades/);
  expect(cuts.warnings.join()).toMatch(/trim/);
});

it('isolates a wrapper fader from its independently connected clips', () => {
  const cuts = read(file(`<clip duration="2s"><adjust-volume amount="-3dB"/>${mic('')}
    <audio ref="cam" lane="-1" start="7204s" duration="1s"/></clip>`));
  expect(cuts.tracks[0].clips[0].audio?.gain).toBeCloseTo(10 ** (-3/20), 12);
  expect(cuts.tracks[1].clips[0].audio).toBeUndefined();
});

it('reports omitted keyframes and unsupported curves, including implicit ease curves, in both languages', () => {
  const xml = file(mic(volume('<keyframeAnimation><keyframe time="7201s" value="-6dB"/></keyframeAnimation>')));
  expect(read(xml).warnings.join()).toMatch(/Keyframed/);
  expect(openFcpxml(xml, 'de').read(0).warnings.join()).toMatch(/Animierter/);
  expect(read(xml).tracks[0].clips[0].audio).toBeUndefined();
  for (const type of ['', 'type="easeIn"', 'type="easeOut"', 'type="easeInOut"']) {
    const cuts = read(file(mic(volume(fades.replace('type="linear"', type)))));
    expect(cuts.warnings.join()).toMatch(/non-linear/);
    expect(cuts.tracks[0].clips[0].audio).toMatchObject({gain:10 ** (-6/20), fadeInDuration:0, fadeOutDuration:17/48000});
  }
});

it('keeps gain and reports overlapping fades, unsupported curves, track faders and automation on export', () => {
  const cuts = read(file(mic('')));
  const clip = cuts.tracks[0].clips[0];
  clip.audio = {...sample, fadeInDuration:1.5, fadeOutDuration:1};
  const overlap = writeFcpxml(cuts);
  expect(overlap.warnings.join()).toContain('Overlapping');
  expect(overlap.text).not.toContain('<fade');
  expect(read(overlap.text).tracks[0].clips[0].audio?.gain).toBeCloseTo(.5, 13);
  cuts.tracks[0].mix = {volume:.5, automation:[{time:1, value:.2}]};
  clip.audio = {...sample, fadeOutCurve:'scurve'};
  const result = writeFcpxml(cuts, 'de');
  expect(result.warnings.join()).toMatch(/Spurpegel.*Pegelautomation.*nichtlineare/);
  expect(result.text).toContain('<fadeIn');
  expect(result.text).not.toContain('<fadeOut');
});

it('refuses malformed, out-of-range and ambiguous adjustment data before Apply', () => {
  for (const bad of [
    ...['NaNdB', '-infdB', '2', '1e3dB', '13dB', '-99999dB'].map(value => `<adjust-volume amount="${value}"/>`),
    volume('<fadeIn duration="1/0s"/>'), volume('<fadeIn duration="-1s"/>'),
    volume('<fadeIn duration="3s"/>'), volume('<fadeIn type="madeUp" duration="1s"/>'),
    volume(fades + fades), volume(fades) + volume(fades),
    volume(fades).replace('name="amount"', 'name="amount" value="1dB"'),
    volume(fades) + `<audio-channel-source srcCh="1,2">${volume(fades)}</audio-channel-source>`,
    '<audio-channel-source srcCh="1"><mute start="7201s" duration="2s"/></audio-channel-source>',
    '<audio-channel-source srcCh="1,2"><mute start="7200s" duration="2s"/></audio-channel-source>',
    '<audio-channel-source srcCh="1,2"><mute start="7201s" duration="2s"><fadeOut duration="1s"/></mute></audio-channel-source>',
  ]) expect(() => read(file(camera(bad)))).toThrow();
  const edits: ((cuts: CutTimeline) => void)[] = [
    c => c.tracks[0].clips[0].audio = sample,
    ...[NaN, Infinity, -1, 4.01].map(gain => (c: CutTimeline) => c.tracks[1].clips[0].audio = {...sample, gain}),
    c => c.tracks[1].clips[0].audio = {...sample, fadeInDuration:3},
  ];
  for (const change of edits) {
    const cuts = read(file(camera('')));
    change(cuts);
    expect(() => writeFcpxml(cuts)).toThrow();
  }
});
