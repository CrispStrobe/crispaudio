import {expect, it} from 'vitest';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';

const xml = (story: string, media = '') => `<fcpxml version="1.10"><resources>
  <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
  <format id="other" frameDuration="1/24s"/>
  <asset id="c" name="Camera" format="f" hasVideo="1" hasAudio="1" audioChannels="2"
         start="7200s" duration="50s" audioRate="48000"><media-rep src="file:///Studio.mov"/></asset>
  <asset id="a" name="Mic" hasAudio="1" audioRate="48000" audioChannels="1"
         start="2s" duration="30s"><media-rep src="file:///Room.wav"/></asset>
  ${media}</resources><project name="Edit"><sequence format="f" tcStart="3600s">
  <spine>${story}</spine></sequence></project></fcpxml>`;
const read = (story: string, media = '') => openFcpxml(xml(story, media)).read(0);
const definition = (id: string, story: string) => `<media id="${id}"><sequence format="f" tcStart="100s" duration="12s">
  <spine>${story}</spine></sequence></media>`;
const nested = definition('r', `<asset-clip ref="c" offset="100s" start="7202s" duration="6s">
    <audio ref="a" lane="-1" offset="7204s" start="3s" duration="6s" role="room"/>
    <marker start="7203s" value="Before"/><marker start="7206s" value="Cut"/>
  </asset-clip>
  <gap offset="106s" duration="2s"/>
  <asset-clip ref="c" offset="108s" start="7210s" duration="4s" srcEnable="video"/>`);
const ref = '<ref-clip ref="r" offset="3601s" start="103s" duration="6s"/>';

it('trims a primary wrapper, preserving independent anchors and enforcing only containing trims', () => {
  const cuts = read(`<clip name="Shot" offset="3601s" start="3s" duration="4s" enabled="0">
    <video ref="c" offset="1s" start="7202s" duration="12s">
      <audio ref="a" lane="-1" offset="7203s" start="3s" duration="8s" role="Inside"/>
      <marker start="7206s" duration="4s" value="Range"/>
    </video>
    <audio ref="a" lane="-1" offset="2s" start="4s" duration="6s" role="Outside"/>
  </clip>`);
  expect(cuts.duration).toBe(6);
  expect(cuts.tracks).toMatchObject([
    {kind:'Video', enabled:false, clips:[{name:'Shot', startTime:1, sourceOffset:4, duration:4}]},
    {name:'Inside', enabled:false, clips:[{startTime:1, sourceOffset:2, duration:4}]},
    {name:'Outside', enabled:true, clips:[{startTime:0, sourceOffset:2, duration:6}]},
  ]);
  expect(cuts.markers).toEqual([{name:'Range', start:3, duration:2}]);
  expect(cuts.warnings.join()).toMatch(/flattened/);
});

it('slices repeated compounds through independent clocks, filtering components and reusing media', () => {
  const cuts = read(ref + '<ref-clip ref="r" offset="3608s" start="100s" duration="2s" srcEnable="audio"/>', nested);
  expect(cuts.duration).toBe(10);
  expect(cuts.media).toHaveLength(3);
  expect(cuts.tracks).toMatchObject([
    {kind:'Video', clips:[{startTime:1, sourceOffset:5, duration:3}, {startTime:6, sourceOffset:10, duration:1}]},
    {kind:'Audio', clips:[{startTime:1, sourceOffset:5, duration:3}, {startTime:8, sourceOffset:2, duration:2}]},
    {name:'room', clips:[{startTime:1, sourceOffset:2, duration:5}]},
  ]);
  const [video, sound] = cuts.tracks;
  expect(sound.clips[0].linkGroup).toBeTruthy();
  expect(video.clips[0].linkGroup).toBe(sound.clips[0].linkGroup);
  expect(sound.clips[1].linkGroup).toBeUndefined();
  expect(cuts.markers).toEqual([{name:'Cut', start:2, duration:0}, {name:'Before', start:9, duration:0}]);
  const flat = writeFcpxml(cuts).text;
  expect(flat).not.toContain('<ref-clip');
  const reopened = openFcpxml(flat).read(0);
  const timing = (list: typeof cuts.tracks) => list.flatMap(t => t.clips.map(c => [t.kind, c.startTime, c.sourceOffset, c.duration]));
  expect(timing(reopened.tracks)).toEqual(timing(cuts.tracks));
});

it('orders inner and outer connected spines with equal lane numbers and one-sample offsets', () => {
  const media = definition('r', `<video ref="c" offset="100s" start="7200s" duration="10s" role="Base">
    <spine lane="1" offset="7203s">
      <video ref="c" start="7210s" duration="2s" role="Inner"/>
      <gap offset="2s" duration="1s"/>
      <clip offset="3s" start="1s" duration="2s">
        <video ref="c" start="7220s" duration="8s" role="Inner"/>
      </clip>
    </spine>
    <audio ref="a" lane="-1" offset="345744001/48000s" start="96001/48000s" duration="3s"/>
  </video>`);
  const cuts = read(ref.replace('/>', `><spine lane="1" offset="104s">
    <video ref="c" offset="0s" start="7206s" duration="2s" role="Outer"/>
  </spine></ref-clip>`), media);
  expect(cuts.tracks.slice(0,3).map(t => t.name)).toEqual(['Base','Inner','Outer']);
  expect(cuts.tracks[1].clips).toMatchObject([{startTime:1, duration:2}, {startTime:4, duration:2, sourceOffset:21}]);
  expect(cuts.tracks[2].clips[0].startTime).toBe(2);
  const mic = cuts.tracks[3].clips[0];
  expect(mic.startTime).toBeCloseTo(1 + 1/48000, 10);
  expect(mic.sourceOffset).toBeCloseTo(1/48000, 10);
});

it('ignores unselected media but rejects ambiguous or retimed containers even on hidden edits', () => {
  const outside = definition('r', `<audio ref="a" offset="100s" start="2s" duration="2s"/>
    <video ref="c" offset="103s" start="7200s" duration="6s"/>`);
  expect(read(ref, outside).media.map(m => m.name)).toEqual(['Camera']);
  for (const bad of [
    nested.replace('12s','8s'), nested.replace('format="f"','format="other"'),
    nested.replace('duration="12s"',''), nested.replace('106s','105s'),
    nested.replace('ref="c"', 'ref="unknown"'), nested.replace('<gap', '<transition'),
    outside.replace('duration="2s"/>','duration="2s"><timeMap/></audio>'),
    '<media id="r"><multicam format="f"/></media>',
  ]) expect(() => read(ref, bad)).toThrow();
  for (const bad of [
    ref.replace('/>', ' audioStart="103s"/>'), ref.replace('/>', '><audio-role-source role="room"/></ref-clip>'),
    ref.replace('/>', ' enabled="0"><conform-rate/></ref-clip>'),
    ref.replace('/>', '><spine><gap duration="2s"/></spine></ref-clip>'),
    '<clip offset="3600s" duration="2s"><gap duration="1s"/><gap duration="1s"/></clip>',
  ]) expect(() => read(bad, nested)).toThrow();
});

it('blocks direct and indirect cycles, depth and expanded item counts independently of XML size', () => {
  const next = (id: string) => `<ref-clip ref="${id}" offset="100s" start="100s" duration="12s"/>`;
  expect(() => read(ref, definition('r', next('r')))).toThrow(/Cyclic/);
  const cycle = definition('r', next('b')) + definition('b', next('r'));
  expect(() => openFcpxml(xml(ref, cycle), 'de').read(0)).toThrow(/Zyklischer/);
  const chain = Array.from({length:18}, (_, i) => definition('r' + i, next('r' + (i + 1)))).join('');
  expect(() => read(ref.replace('"r"', '"r0"'), chain)).toThrow(/limits/);
  const many = Array.from({length:101}, (_, i) =>
    `<ref-clip ref="r" offset="${3600+i}s" start="100s" duration="1s"/>`).join('');
  const gaps = Array.from({length:100}, (_, i) =>
    `<gap offset="${10000+i}/100s" duration="1/100s"/>`).join('');
  expect(() => read(many, definition('r', gaps))).toThrow(/limits/);
});
