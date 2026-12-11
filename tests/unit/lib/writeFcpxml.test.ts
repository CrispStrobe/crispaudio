import {expect, it} from 'vitest';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';
import {parseFcpxTime} from '../../../src/lib/interchange/fcpxmlTime';
import type {CutTimeline} from '../../../src/lib/interchange/model';

function edit(): CutTimeline {
  return {
    name:'A & B "Rückkehr"', sampleRate:48000, frameRate:25, duration:10, globalStart:3600,
    width:1280, height:720, warnings:[],
    media:[
      {kind:'Video', key:'v', name:'A <B>', url:'file:///Interview.mov', duration:20, reel:'A&1', sourceStart:7200},
      {kind:'Audio', key:'a', name:'Mic', url:'file:///Mic.wav', duration:20, sourceStart:120, channels:2, sampleRate:48000},
    ],
    tracks:[
      {kind:'Audio', name:'dialogue.studio', enabled:true, clips:[
        {name:'Before', mediaKey:'a', sourceOffset:0, startTime:0.5, duration:1},
        {name:'Over cut', mediaKey:'a', sourceOffset:1/48000, startTime:2 + 1/48000, duration:5},
      ]},
      {kind:'Video', name:'Wide', enabled:true, clips:[
        {name:'First', mediaKey:'v', sourceOffset:3, startTime:1, duration:3},
        {name:'Second', mediaKey:'v', sourceOffset:6, startTime:4, duration:4},
      ]},
      {kind:'Video', name:'Layer', enabled:false, clips:[
        {name:'Detail', mediaKey:'v', sourceOffset:0, startTime:4, duration:1},
      ]},
    ],
    markers:[{name:'One', start:1.5, duration:0}, {name:'Region', start:8, duration:1}],
  };
}
const parse = (text: string) => new DOMParser().parseFromString(text, 'application/xml');

it('uses the parent source clock for both connected lanes and markers, including at a cut', () => {
  const cuts = edit();
  const {text, warnings} = writeFcpxml(cuts);
  expect(warnings).toEqual([]);
  const doc = parse(text);
  expect(doc.querySelectorAll('resources > asset')).toHaveLength(2);
  const spine = doc.querySelector('spine')!;
  expect(Array.from(spine.children, el => el.tagName)).toEqual(['gap','asset-clip','asset-clip','gap']);
  expect(spine.firstElementChild?.getAttribute('offset')).toBe('3600s');
  const first = spine.children[1], second = spine.children[2];
  expect(first.getAttribute('start')).toBe('7203s');
  expect(first.querySelector('marker')?.getAttribute('start')).toBe('14407/2s');
  expect(first.querySelector('asset-clip')?.getAttribute('offset')).toBe('345792001/48000s');
  expect(second.querySelector('asset-clip')?.getAttribute('offset')).toBe('7206s');
  expect(second.querySelector('asset-clip')?.getAttribute('enabled')).toBe('0');
  const returned = openFcpxml(text).read(0);
  expect(returned).toMatchObject({name:cuts.name, globalStart:3600, duration:10, markers:cuts.markers});
  expect(returned.tracks.map(t => t.name)).toEqual(['Wide','Layer','dialogue.studio']);
  expect(returned.tracks[1].enabled).toBe(false);
  expect(returned.media.find(m => m.kind === 'Video')).toMatchObject({reel:'A&1', sourceStart:7200, width:1280});
  const over = returned.tracks[2].clips[1];
  expect(over.startTime).toBeCloseTo(2 + 1/48000, 10);
  expect(over.sourceOffset).toBeCloseTo(1/48000, 10);
  expect(over.duration).toBe(5);
});

it('keeps hidden primary picture from suppressing connected audio and uses offline placeholders for browser files', () => {
  const cuts = edit();
  cuts.tracks[1].enabled = false;
  cuts.media[1].url = 'https://example.invalid/Mic.wav';
  const {text, warnings} = writeFcpxml(cuts, 'de');
  expect(text).not.toContain('example.invalid');
  expect(warnings.join()).toContain('Platzhalter');
  expect(parse(text).querySelector('spine > gap > asset-clip[lane="-1"]')).toBeTruthy();
  const result = openFcpxml(text).read(0);
  expect(result.media.find(m => m.kind === 'Audio')?.url).toBeUndefined();
  expect(result.tracks.map(t => t.enabled)).toEqual([false, false, true]);
});

it('preserves one-sample audio on a gap spine and reports padding to a complete video frame', () => {
  const cuts = edit();
  cuts.tracks.length = 1;
  cuts.markers = [];
  cuts.tracks[0].clips = [{name:'click', mediaKey:'a', sourceOffset:0, startTime:0, duration:1/48000}];
  cuts.duration = 1/48000;
  const {text, warnings} = writeFcpxml(cuts);
  expect(warnings.join()).toContain('next frame');
  const result = openFcpxml(text).read(0);
  expect(result.duration).toBe(1/25);
  expect(result.tracks[0].clips[0].duration).toBe(1/48000);
});

it('recombines only a matching linked A/V pair and keeps separate J-cut boundaries', () => {
  const cuts = edit();
  cuts.tracks.length = 2;
  cuts.tracks[1].clips.length = 1;
  const camera = cuts.tracks[1].clips[0];
  camera.linkGroup = 'one';
  cuts.tracks[0].clips = [{...camera, mediaKey:'a'}];
  cuts.media[1] = {...cuts.media[0], key:'a', kind:'Audio', sampleRate:48000, channels:2};
  const {text} = writeFcpxml(cuts);
  expect(parse(text).querySelectorAll('asset-clip')).toHaveLength(1);
  const result = openFcpxml(text).read(0);
  expect(result.tracks).toHaveLength(2);
  expect(result.tracks[0].clips[0].linkGroup).toBeTruthy();
  expect(result.tracks[1].clips[0].linkGroup).toBe(result.tracks[0].clips[0].linkGroup);
  const mic = cuts.tracks[0].clips[0];
  mic.startTime = 0.75;
  mic.sourceOffset = 2.75;
  mic.duration = 3.5;
  const linked = writeFcpxml(cuts);
  expect(linked.text).toContain('audioStart="28811/4s" audioDuration="7/2s"');
  const pair = openFcpxml(linked.text).read(0).tracks;
  expect(pair[1].clips[0]).toMatchObject({linkGroup:pair[0].clips[0].linkGroup, sourceOffset:2.75,
    startTime:0.75, duration:3.5});
  mic.sourceOffset = 3;
  const split = writeFcpxml(cuts);
  expect(split.warnings.join()).toContain('link groups');
  expect(openFcpxml(split.text).read(0).tracks[1].clips[0].startTime).toBe(0.75);
});

it('writes NTSC as rational seconds with a separate drop-frame flag', () => {
  const cuts = edit();
  const frame = 1001/30000;
  cuts.frameRate = 29.97;
  cuts.globalStart = 107892 * frame;
  cuts.duration = 300 * frame;
  cuts.dropFrame = true;
  cuts.tracks = [cuts.tracks[1]];
  cuts.tracks[0].clips = [{name:'Frame', mediaKey:'v', sourceOffset:frame, startTime:frame, duration:5*frame}];
  const {text} = writeFcpxml(cuts);
  expect(text).toContain('frameDuration="1001/30000s"');
  const out = parse(text).querySelector('asset-clip')!;
  expect(parseFcpxTime(out.getAttribute('offset')!)).toBeCloseTo(107893 * frame, 10);
  const result = openFcpxml(text).read(0);
  expect(result.dropFrame).toBe(true);
  expect(result.tracks[0].clips[0].sourceOffset).toBeCloseTo(frame, 10);
});

it('rejects invalid labels, off-grid picture, overlaps, source overruns and unrepresentable markers', () => {
  const changes: ((cuts: CutTimeline) => void)[] = [
    c => c.name = 'bad\0name', c => c.tracks[1].clips[0].startTime = 1.001,
    c => c.tracks[0].clips[1].startTime = 1, c => c.media[1].duration = 4,
    c => c.markers[0].start = 10, c => c.dropFrame = true, c => c.media[1].channels = 6,
    c => c.media[0].key = 'a', c => c.media[1].sampleRate = NaN,
  ];
  for (const change of changes) {
    const cuts = edit();
    change(cuts);
    expect(() => writeFcpxml(cuts)).toThrow();
  }
});
