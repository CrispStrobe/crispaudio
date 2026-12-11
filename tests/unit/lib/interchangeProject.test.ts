import {expect, it} from 'vitest';
import {applyCuts, matchCutMedia} from '../../../src/lib/interchange/applyCuts';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {frameRateLabel, withFrameRate} from '../../../src/lib/interchange/projectClock';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {writeXmeml} from '../../../src/lib/interchange/writeXmeml';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {cutInterchange} from '../../../src/lib/cutInterchange';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';

const fps = 30000 / 1001;
const rate = '<rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate>';
const clock = '<timecode><displayformat>DF</displayformat><string>01:00:00;00</string></timecode>';
const xml = `<xmeml version="4"><sequence><name>Test</name>${rate}${clock}<duration>240</duration>
<media><video><format><samplecharacteristics><width>1920</width><height>1080</height></samplecharacteristics></format>
<track><clipitem id="v"><name>Shot B</name><start>60</start><end>90</end><in>6</in><out>36</out>
<file id="file"><pathurl>file:///Cam.mov</pathurl><duration>270</duration>${rate}
<timecode><string>02:00:00:00</string><displayformat>NDF</displayformat><reel><name>Roll 7</name></reel></timecode>
<media><video><samplecharacteristics><width>3840</width><height>2160</height></samplecharacteristics></video>
<audio><channelcount>1</channelcount><samplecharacteristics><samplerate>96000</samplerate></samplecharacteristics></audio></media></file>
<link><linkclipref>a</linkclipref></link></clipitem></track></video>
<audio><track><clipitem id="a"><name>Boom</name><start>57</start><end>90</end><in>3</in><out>36</out>
<file id="file"/></clipitem></track></audio></media></sequence></xmeml>`;
const input = () => openXmeml(xml).read(0);
const empty = (): TimelineProject => ({
  id:'p', name:'Studio', sampleRate:48000, duration:0, tracks:[], masterEffects:[],
  video:{path:'/Cam.mov', duration:10, clips:[], session:{format:'test', version:1, tracks:[],
    video:{path:'/Cam.mov', duration:10, channels:1, sample_rate:48000, has_video:true}}},
});
const buffer = {length:480000, numberOfChannels:1, sampleRate:48000, duration:10,
  getChannelData:() => new Float32Array(480000)} as unknown as AudioBuffer;
const makeSources = (channels = 1) => new Map([['s',
  {id:'s', name:'Mic', filePath:'/Cam.mov', duration:10, channels, sampleRate:48000, buffer} as AudioSource,
]]);

it('keeps independent camera and sequence origins through project reopen, XML, OTIO and a second import', async () => {
  const project = empty(), sources = makeSources(), cuts = input();
  const applied = applyCuts(cuts, project, sources, matchCutMedia(cuts, project, sources));
  const saved = serializeProject(applied, sources);
  const ctx = {decodeAudioData: async () => buffer} as unknown as BaseAudioContext;
  const restored = await deserializeProject(saved, ctx);
  expect(restored.project.sequenceStartSeconds).toBeCloseTo(107892 / fps, 9);
  expect(restored.project.sequenceDropFrame).toBe(true);
  expect(restored.project.video).toMatchObject({width:1920, height:1080});
  expect(restored.project.tracks[0].segments[0].linkGroup).toEqual(restored.project.video!.clips![0].linkGroup);
  const exported = projectCuts(restored.project, restored.sources);
  const output = writeXmeml(exported);
  const otio = cutInterchange(restored.project, restored.sources, 'Clip.2').document;
  for (const result of [openXmeml(output.text).read(0), readOtio(JSON.stringify(otio))]) {
    expect(result.globalStart).toBeCloseTo(107892 / fps, 9);
    expect(result.dropFrame).toBe(true);
    expect(result.duration).toBeCloseTo(240 / fps, 9);
    const audio = result.tracks.find(t => t.kind === 'Audio')!.clips[0];
    const video = result.tracks.find(t => t.kind === 'Video')!.clips[0];
    expect(video.name).toBe('Shot B');
    expect(audio.startTime).toBeCloseTo(57 / fps, 9);
    expect(video.startTime).toBeCloseTo(60 / fps, 9);
    expect(video.sourceOffset).toBeCloseTo(6 / fps, 9);
    expect(audio.sourceOffset).toBeCloseTo(3 / fps, 9);
    expect(audio.linkGroup).toBeTruthy();
    expect(video.linkGroup).toBe(audio.linkGroup);
    expect(result.media.find(m => m.kind === 'Audio')).toMatchObject({sampleRate:96000, channels:1});
    expect(result.media.find(m => m.kind === 'Video')).toMatchObject({width:3840, height:2160});
    for (const m of result.media) {
      expect(m.sourceStart).toBeCloseTo(216000 / fps, 9);
      expect(m).toMatchObject({sourceRate:fps, sourceDropFrame:false, reel:'Roll 7'});
    }
    const again = applyCuts(result, project, sources, new Map(result.media.map(m => [m.key, m.kind === 'Video' ? 'legacy-video' : 's'])));
    expect(again.tracks[0].segments[0].sourceOffset).toBeCloseTo(3 / fps, 9);
  }
  for (const invalid of [saved.replace('"sequenceDropFrame":true', '"sequenceDropFrame":1'),
    saved.replace('"reel":"Roll 7"', '"reel":{}'), saved.replace('"sourceRate":' + fps, '"sourceRate":0')]) {
    await expect(deserializeProject(invalid, ctx)).rejects.toThrow('Invalid interchange clock');
  }
});

it('rejects the wrong channel count and never carries an old source timecode onto a new file', () => {
  const project = empty(), cuts = input(), sources = makeSources();
  const bindings = matchCutMedia(cuts, project, sources);
  expect(() => applyCuts(cuts, project, makeSources(2), bindings)).toThrow('otio.channels');
  const next = applyCuts(cuts, project, sources, bindings);
  next.tracks[0].segments[0].sourceId = 'replacement';
  sources.set('replacement', {...sources.get('s')!, id:'replacement', filePath:'/replacement.wav'});
  const audio = projectCuts(next, sources).media.find(m => m.kind === 'Audio')!;
  expect(audio.url).toBe('file:///replacement.wav');
  expect(audio.sourceStart).toBeUndefined();
  expect(audio.reel).toBeUndefined();
});

it('shows short NTSC labels without losing exact frame steps and clears DF on a switch to PAL', () => {
  const p = {...empty(), sequenceDropFrame:true};
  for (const [label, exact] of [[23.976,24000/1001], [29.97,fps], [59.94,60000/1001]]) {
    expect(withFrameRate(p, label).frameRate).toBe(exact);
    expect(frameRateLabel(exact)).toBe(label);
  }
  expect(withFrameRate(p, 25).sequenceDropFrame).toBeUndefined();
  expect(withFrameRate(p, 29.97).sequenceDropFrame).toBe(true);
});
