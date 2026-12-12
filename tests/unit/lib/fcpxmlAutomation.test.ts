import {expect, it} from 'vitest';
import type {CutTimeline} from '../../../src/lib/interchange/model';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';

function edit(): CutTimeline {
  return {
    name: 'Volume', width: 1920, height: 1080, frameRate: 25, sampleRate: 48000,
    globalStart: 3600, duration: 4, markers: [], warnings: [],
    media: [{kind: 'Audio', key: 'a', name: 'Room', sourceStart: 7200, duration: 8,
      sampleRate: 44100, channels: 2, url: 'file:///take.wav'}],
    tracks: [{kind: 'Audio', name: 'Mic', enabled: true, clips: [{
      name: 'Take', mediaKey: 'a', startTime: 1, sourceOffset: 2, duration: 2,
      audio: {gain: 1, fadeInDuration: .5, fadeOutDuration: .25, fadeInCurve: 'linear', fadeOutCurve: 'linear'},
      xmlGain: [{time: 1, value: 1}, {time: 1.25 - 1/48000, value: 1}, {time: 1.25, value: .5}, {time: 3, value: 2}],
    }]}],
  };
}

const read = (xml: string) => openFcpxml(xml).read(0);

it('puts dB keys on the trimmed source clock after both fades, including a one-project-sample guard', () => {
  const {text} = writeFcpxml(edit());
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  const param = xml.querySelector('asset-clip > adjust-volume > param[name="amount"]')!;
  expect([...param.children].map(x => x.tagName)).toEqual(['fadeIn', 'fadeOut', 'keyframeAnimation']);
  const keys = [...param.querySelectorAll('keyframe')];
  expect(keys.map(k => k.getAttribute('time'))).toEqual(['7202s', '345707999/48000s', '28809/4s', '7204s']);
  expect(keys.map(k => k.getAttribute('value'))).toEqual(['0dB', '0dB', '-6.02059991327962dB', '6.02059991327962dB']);
  expect(keys.every(k => k.getAttribute('curve') === 'linear' && k.getAttribute('interp') === 'linear')).toBe(true);
  const {tracks, warnings} = read(text);
  expect(warnings.join()).toContain('linear amplitude');
  expect(tracks[0].clips[0].audio).toMatchObject({gain: 1, fadeInDuration: .5, fadeOutDuration: .25});
  expect(tracks[0].clips[0].xmlGain).toBeUndefined();
  const expected = edit().tracks[0].clips[0].xmlGain!;
  const points = tracks[0].mix!.automation;
  expect(points.map(p => p.time)).toEqual(expected.map(p => p.time));
  points.forEach((p, i) => expect(p.value).toBeCloseTo(expected[i].value, 13));
});

it('interpolates from outside both trims and ignores a fallback amount under an active animation', () => {
  const {text} = writeFcpxml(edit());
  const xml = text.replace('<adjust-volume>', '<adjust-volume amount="-15dB">')
    .replace(/<keyframeAnimation>.*?<\/keyframeAnimation>/, `<keyframeAnimation>
      <keyframe time="7201s" curve="linear" value="0dB"/>
      <keyframe time="7205s" curve="linear" value="-6.02059991327962dB"/>
    </keyframeAnimation>`);
  const track = read(xml).tracks[0];
  expect(track.clips[0].audio?.gain).toBe(1);
  const [first, last] = track.mix!.automation;
  expect(first.value).toBeCloseTo(.875, 13);
  expect(last.value).toBeCloseTo(.625, 13);
  expect([first.time, last.time]).toEqual([1, 3]);
});

it('uses the sound clock on a split edit and never applies volume to its picture', () => {
  const cuts = edit();
  cuts.media.push({...cuts.media[0], key: 'v', kind: 'Video'});
  cuts.tracks[0].clips[0].linkGroup = 'group';
  cuts.tracks.unshift({kind: 'Video', name: 'Picture', enabled: true, clips: [{
    name: 'Take', mediaKey: 'v', startTime: 1.4, sourceOffset: 2.4, duration: 1.6, linkGroup: 'group',
  }]});
  const {text} = writeFcpxml(cuts);
  expect(text).toContain('audioStart="7202s"');
  expect(text).toContain('<keyframe time="7202s"');
  const [picture, audio] = read(text).tracks;
  expect(picture.mix).toBeUndefined();
  expect(audio.mix!.automation.map(p => p.time)).toEqual([1, 1.25 - 1/48000, 1.25, 3]);
});

it('flattens nested trims with inherited gain once and respects a full-range mute', () => {
  const xml = `<fcpxml version="1.10"><resources>
    <format id="f" frameDuration="1/25s"/>
    <asset id="a" start="7200s" duration="5s" audioChannels="1" hasAudio="1">
      <media-rep src="file:///take.wav"/>
    </asset>
    <media id="group"><sequence format="f" duration="4s"><spine>
      <asset-clip ref="a" start="7201s" duration="4s">
        <adjust-volume><param name="amount"><keyframeAnimation>
          <keyframe time="7201s" curve="linear" value="0dB"/>
          <keyframe time="7205s" curve="linear" value="-6.02059991327962dB"/>
        </keyframeAnimation></param></adjust-volume>
      </asset-clip>
    </spine></sequence></media></resources>
    <project name="Take"><sequence format="f" audioRate="48k"><spine>
      <ref-clip ref="group" start="1s" duration="2s"><adjust-volume amount="-6.02059991327962dB"/></ref-clip>
    </spine></sequence></project></fcpxml>`;
  const {tracks, fcpxmlHierarchy} = read(xml);
  expect(fcpxmlHierarchy).toBeUndefined();
  const [first, last] = tracks[0].mix!.automation;
  expect([first.time, last.time]).toEqual([0, 2]);
  expect(first.value).toBeCloseTo(.4375, 13);
  expect(last.value).toBeCloseTo(.3125, 13);
  expect(tracks[0].clips[0].audio).toBeUndefined();
  const mute = '<audio-channel-source srcCh="1"><mute start="7201s" duration="4s"/></audio-channel-source>';
  const [muted] = read(xml.replace('</asset-clip>', mute + '</asset-clip>')).tracks;
  expect(muted.mix).toBeUndefined();
  expect(muted.clips[0].audio?.gain).toBe(0);
});

it('warns and omits the full adjustment for unsupported interpolation or an ambiguous key', () => {
  const xml = writeFcpxml(edit()).text.replace('<adjust-volume>', '<adjust-volume amount="6dB">');
  for (const bad of ['', 'curve="smooth"', 'curve="linear" custom="1"', 'curve="linear" interp="ease"']) {
    const text = xml.replace('interp="linear" curve="linear"', bad);
    const {tracks, warnings} = read(text);
    expect(tracks[0].mix).toBeUndefined();
    expect(tracks[0].clips[0].audio).toBeUndefined();
    expect(warnings.join()).toMatch(/Keyframed/);
    expect(openFcpxml(text, 'de').read(0).warnings.join()).toMatch(/Animierter/);
  }
});

it('rejects malformed dB, non-monotone source keys and unsupported keyframe exports', () => {
  const {text} = writeFcpxml(edit());
  for (const bad of ['1/0s', '7202s', '7000s']) expect(() => read(text.replace('28809/4s', bad))).toThrow();
  for (const bad of ['NaNdB', '1.0', '-infdB', '40dB']) expect(() => read(text.replace('0dB', bad))).toThrow();
  for (const change of [{value: 0}, {value: 4}, {time: 1.1}, {curve: 'step'}]) {
    const cuts = edit();
    Object.assign(cuts.tracks[0].clips[0].xmlGain![0], change);
    expect(() => writeFcpxml(cuts)).toThrow();
  }
  const cuts = edit();
  cuts.tracks[0].clips[0].audio!.gain = .5;
  expect(() => writeFcpxml(cuts)).toThrow();
});
