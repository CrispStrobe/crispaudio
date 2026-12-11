import {expect, it} from 'vitest';
import {applyCuts, matchCutMedia} from '../../../src/lib/interchange/applyCuts';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {writeXmeml} from '../../../src/lib/interchange/writeXmeml';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';
import {envelopeValue} from '../../../src/lib/audioEnvelope';
import {activeVideoClips} from '../../../src/lib/videoEditing';
import {transitionStyle} from '../../../src/lib/videoPreview';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';

const rate = '<rate><timebase>25</timebase></rate>';
const videoFade = 'Cross Dissolve', audioFade = 'Cross Fade (0dB)';
const transition = (name: string, start: number, end: number, alignment: string) =>
  `<transitionitem><start>${start}</start><end>${end}</end><alignment>${alignment}</alignment>
    <effect><effectid>${name}</effectid><effecttype>transition</effecttype></effect></transitionitem>`;
const track = (video: boolean) => {
  // Independent sound edit 3 frames ahead of picture. The second clip has
  // two sentinel bounds and both handles already included in source in/out.
  const lead = video ? 0 : 3;
  const name = video ? videoFade : audioFade;
  const id = (v: boolean, index: number) => (v ? 'v' : 'a') + index;
  const clip = (i: number, start: number, end: number, from: number, to: number) =>
    `<clipitem id="${id(video, i)}"><start>${start}</start><end>${end}</end><in>${from}</in><out>${to}</out>
      ${video && i === 1 ? '<file id="f"><pathurl>file:///Cam.mov</pathurl><duration>125</duration><media><audio><channelcount>2</channelcount></audio></media></file>' : '<file id="f"/>'}
      <link><linkclipref>${id(!video, i)}</linkclipref></link></clipitem>`;
  return '<track>' + clip(1, 5 - lead, -1, 10, 55) +
    transition(name, 40 - lead, 50 - lead, 'start') + clip(2, -1, -1, 30, 80) +
    transition(name, 79 - lead, 90 - lead, 'end') + clip(3, -1, 125 - lead, 25, 71) + '</track>';
};
const doc = `<xmeml version="4"><sequence>${rate}<media><video>${track(true)}</video>
  <audio>${track(false)}</audio></media></sequence></xmeml>`;
const read = (xml = doc) => openXmeml(xml).read(0);
const buffer = {length:240000, numberOfChannels:2, sampleRate:48000, duration:5,
  getChannelData:() => new Float32Array(240000)} as unknown as AudioBuffer;
const sources = new Map([['s', {id:'s', filePath:'/Cam.mov', name:'Sound', duration:5, sampleRate:48000,
  channels:2, buffer} as AudioSource]]);
const empty: TimelineProject = {
  id:'p', name:'Test', sampleRate:48000, duration:0, tracks:[], masterEffects:[],
  video:{path:'/Cam.mov', duration:5, clips:[], session:{format:'test', version:1, tracks:[],
    video:{path:'/Cam.mov', duration:5, channels:2, sample_rate:48000, has_video:true}}},
};
const apply = () => {
  const cuts = read();
  return applyCuts(cuts, empty, sources, matchCutMedia(cuts, empty, sources));
};

it('retains adjacent transitions, linked J/L edits and stereo across Apply, save, reopen and XML v5', async () => {
  const applied = apply();
  const saved = serializeProject(applied, sources);
  const ctx = {decodeAudioData: async () => buffer} as unknown as BaseAudioContext;
  const restored = await deserializeProject(saved, ctx);
  const flat = projectCuts(restored.project, restored.sources);
  expect(flat.tracks).toHaveLength(4);
  expect(flat.tracks.flatMap(t => t.clips).some(c => c.dissolve)).toBe(false);
  const cuts = projectCuts(restored.project, restored.sources, 'en', 'xmeml');
  expect(cuts.tracks).toHaveLength(2);
  const {text} = writeXmeml(cuts);
  expect(text.match(/<transitionitem>/g)).toHaveLength(6);
  expect(text.match(/<start>-1<\/start><end>-1<\/end>/g)).toHaveLength(3);
  expect(text).toContain('<cutPointTicks>111767040000</cutPointTicks>');
  const repeated = read(text);
  expect(repeated.tracks).toHaveLength(2);
  const [video, audio] = repeated.tracks.map(t => t.clips);
  for (const [i, expected] of read().tracks.entries()) {
    const clips = repeated.tracks[i].clips;
    expect(clips.map(c => [c.startTime, c.duration, c.sourceOffset, c.dissolve]))
      .toEqual(expected.clips.map(c => [c.startTime, c.duration, c.sourceOffset, c.dissolve]));
  }
  expect(new Set(video.map(c => c.linkGroup)).size).toBe(3);
  expect(audio.map(c => c.linkGroup)).toEqual(video.map(c => c.linkGroup));
  await expect(deserializeProject(saved.replace('"dissolveAlignment":"start"', '"dissolveAlignment":"other"'), ctx))
    .rejects.toThrow('Invalid interchange clock');
});

it('matches reference picture weights frame by frame and a constant-gain ramp at every 48 kHz sample', () => {
  const project = apply();
  const segments = project.tracks[0].segments;
  for (const [i, start, length] of [[1, 40, 10], [2, 79, 11]]) {
    for (let frame = 0; frame < length; frame++) {
      const time = (start + frame) / 25;
      const visible = activeVideoClips(project.video, time);
      expect(visible).toHaveLength(2);
      expect(visible[1].transition).toBe('fade');
      expect(transitionStyle(visible[1], time).incoming.opacity).toBeCloseTo(frame / length, 10);
    }
    const n = length * 1920;
    let maxError = 0;
    for (let sample = 0; sample < n; sample++) {
      const seconds = ((start - 3) * 1920 + sample) / 48000;
      const gain = (s: typeof segments[number]) => envelopeValue(seconds - s.startTime, s.duration,
        s.fadeInDuration, s.fadeOutDuration, s.fadeInCurve, s.fadeOutCurve);
      maxError = Math.max(maxError, Math.abs(gain(segments[i]) - sample / n),
        Math.abs(gain(segments[i - 1]) - (1 - sample / n)));
    }
    expect(maxError).toBeLessThan(1e-10);
  }
});

it('refuses insufficient handles, unpaired sentinels, black or customized fades and ambiguous neighbors', () => {
  const blend = transition(videoFade, 40, 50, 'start');
  for (const bad of [
    doc.replace('<duration>125', '<duration>79'), doc.replace('<in>30', '<in>-1'),
    doc.replace('<out>55', '<out>54'), doc.replace('<start>-1', '<start>40'),
    doc.replace('<end>-1', '<end>50'), doc.replace(blend, ''), doc.replace(blend, blend + blend),
    doc.replace('<track>', '<track>' + blend), doc.replace('</track>', blend + '</track>'),
    doc.replace('>start</alignment>', '>start-black</alignment>'),
    doc.replace(videoFade, 'Additive Dissolve'), doc.replace(audioFade, 'Cross Fade (+3dB)'),
    doc.replace('</effect>', '<reverse>TRUE</reverse></effect>'),
    doc.replace('</effect>', '<parameter/></effect>'),
    doc.replace('</effect>', '<endratio>0.5</endratio></effect>'),
    doc.replace('</alignment>', '</alignment><cutPointTicks>1</cutPointTicks>'),
    doc.replace('<transitionitem>', '<transitionitem><rate><timebase>30</timebase></rate>'),
    // Three-way overlap even though each source trim has the right duration.
    doc.replace('<start>79', '<start>49').replace('<out>71', '<out>101'),
  ]) expect(() => read(bad)).toThrow();
  const cuts = read();
  const bindings = matchCutMedia(cuts, empty, sources);
  const short = new Map([['s', {...sources.get('s')!, duration:3}]]);
  expect(() => applyCuts(cuts, empty, short, bindings)).toThrow('otio.bounds');
  const {text} = writeXmeml(cuts);
  const mismatch = text.replace(/(<audio>.*?)<alignment>start<\/alignment><cutPointTicks>0/s,
    '$1<alignment>center</alignment><cutPointTicks>50803200000');
  expect(() => read(mismatch)).toThrow(/stereo/);
});

it('does not invent a transition after a curve edit, on an off-grid cut or on an ordinary overlap', () => {
  const project = apply();
  project.tracks[0].segments[1].fadeInCurve = 'scurve';
  project.video!.clips![1].transition = 'wipeleft';
  const cuts = projectCuts(project, sources, 'en', 'xmeml');
  expect(cuts.tracks).toHaveLength(4);
  expect(cuts.tracks.flatMap(t => t.clips).filter(c => c.dissolve)).toHaveLength(2);
  expect(cuts.warnings.join()).toMatch(/separate tracks/);
  project.tracks[0].segments[2].fadeOutDuration = project.tracks[0].segments[2].duration;
  const doubleFade = projectCuts(project, sources, 'en', 'xmeml');
  expect(doubleFade.tracks.filter(t => t.kind === 'Audio').flatMap(t => t.clips).some(c => c.dissolve)).toBe(false);
  const bad = read();
  bad.tracks[0].clips[0].startTime += 0.001;
  bad.tracks[0].clips[0].duration -= 0.001;
  expect(() => writeXmeml(bad)).toThrow(/grid/);
  const invalid = read();
  invalid.tracks[0].clips[1].dissolve!.duration = 0.01;
  expect(() => writeXmeml(invalid)).toThrow(/handles/);
  const first = read();
  first.tracks[0].clips[0].dissolve = {duration:1, alignment:'start'};
  expect(() => writeXmeml(first)).toThrow(/handles/);
});
