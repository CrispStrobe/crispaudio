import {expect, it, vi} from 'vitest';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';

const original = '<media-rep src="file:///Camera%201.mov"/>';
const camera = `<asset id="cam" name="Camera" format="film" start="7200s" duration="12s"
  hasAudio="1" audioChannels="2" audioRate="48000" hasVideo="1">
  <media-rep kind="proxy-media" src="file:///Proxy.mov"/>${original}
  <metadata><md key="com.apple.proapps.studio.reel" value="Reel 2"/></metadata>
</asset>`;
const sound = `<asset id="mic" hasAudio="1" audioChannels="1" audioRate="44100" start="32s" duration="60s">
    <media-rep kind="original-media" src="file:///Mic.wav"/></asset>`;
const doc = (content: string, version = '1.10') => `<fcpxml version="${version}"><resources>
  <format id="format" frameDuration="1/25s" width="1920" height="1080"/>
  <format id="film" frameDuration="1001/30000s" width="3840" height="2160"/>
  ${camera}${sound}</resources>${content}</fcpxml>`;
const project = (content: string, attrs = '', name = 'P') => `<project name="${name}">
  <sequence format="format" audioRate="48k" ${attrs}><spine>${content}</spine></sequence></project>`;
const item = '<asset-clip ref="cam" start="7201s" duration="3s"/>';
const read = (xml: string) => openFcpxml(xml).read(0);
const spine = (content: string) => read(doc(project(content)));

it('offers only timeline projects, then resolves the selected edit independently across FCPXML 1.9–1.11', () => {
  for (const version of ['1.9', '1.10', '1.11']) {
    const xml = doc(`<library><event>${project('<ref-clip ref="nested"/>', '', 'Compound')}</event>
      <event>${project(item, '', 'A &amp; B')}</event></library>`, version)
      .replace('</resources>', '<media id="nested"><sequence format="format"><spine/></sequence></media></resources>');
    const document = openFcpxml('\uFEFF<?xml version="1.0"?>\n<!DOCTYPE fcpxml>\n' + xml);
    expect(document.names).toEqual(['Compound', 'A & B']);
    expect(() => document.read(0)).toThrow(/Compound.*ref-clip/);
    const cuts = document.read(1);
    expect(cuts.name).toBe('A & B');
    expect(cuts.tracks).toHaveLength(2);
    cuts.tracks.pop();
    expect(document.read(1).tracks).toHaveLength(2);
    expect(() => document.read(2)).toThrow();
  }
});

it('converts connected offsets through the immediate parent clock, preserving gaps, roles, links and stereo', () => {
  const cuts = read(doc(project(`
    <gap offset="3600s" duration="2s" start="3600s">
      <audio lane="-2" ref="mic" offset="3601s" start="33s" duration="2s" role="Room" srcCh="1"/>
    </gap>
    <asset-clip name="Frame" ref="cam" offset="3602s" duration="3s" start="7203s"
                audioRole="Production" videoRole="Picture" tcFormat="DF">
      <asset-clip lane="-1" ref="mic" audioRole="Interview" offset="345768001/48000s"
                  duration="4s" start="1536001/48000s" enabled="0"/>
      <video lane="2" name="Title" role="High" offset="7203s" ref="cam" duration="1s" start="7200s"/>
      <asset-clip lane="1" name="Overlay" videoRole="Low" offset="7203s" ref="cam"
                  duration="2s" start="7201s" srcEnable="video"/>
      <marker start="7204s" value="Word"/>
      <marker start="7205s" duration="1/25s" value="Frame"/>
    </asset-clip>
    <gap offset="3605s" duration="4s"/>`, 'tcStart="3600s" duration="10s"')));
  expect(cuts).toMatchObject({duration:10, globalStart:3600, sampleRate:48000, frameRate:25, width:1920, height:1080});
  expect(cuts.media).toMatchObject([
    {kind:'Audio', channels:1, sourceStart:32, sampleRate:44100},
    {kind:'Video', url:'file:///Camera%201.mov', sourceStart:7200, sourceDropFrame:true,
      sourceRate:30000/1001, width:3840, height:2160, reel:'Reel 2'},
    {kind:'Audio', channels:2, sourceStart:7200, sampleRate:48000, sourceDropFrame:true},
  ]);
  expect(cuts.tracks.map(t => t.name)).toEqual(['Picture','Low','High','Production','Interview','Room']);
  const [camera, overlay, title, stereo, mic, room] = cuts.tracks.map(t => t.clips[0]);
  expect(camera).toMatchObject({name:'Frame', startTime:2, sourceOffset:3, duration:3});
  expect(overlay).toMatchObject({name:'Overlay', startTime:2, sourceOffset:1, mediaKey:camera.mediaKey});
  expect(title).toMatchObject({name:'Title', startTime:2, sourceOffset:0});
  expect(stereo.linkGroup).toBeTruthy();
  expect(stereo.linkGroup).toBe(camera.linkGroup);
  expect(overlay.linkGroup).toBeUndefined();
  expect(room).toMatchObject({startTime:1, sourceOffset:1, duration:2});
  expect(cuts.tracks[4].enabled).toBe(false);
  expect(mic.startTime).toBeCloseTo(2.5 + 1/48000, 10);
  expect(mic.sourceOffset).toBeCloseTo(1/48000, 10);
  expect(mic.duration).toBe(4);
  expect(mic.mediaKey).toBe(room.mediaKey);
  expect(cuts.markers).toEqual([{name:'Word', start:3, duration:0}, {name:'Frame', start:4, duration:.04}]);
  expect(cuts.warnings).toEqual([]);
});

it('keeps A/V split timing, DF sequence timecode and per-component mute distinct', () => {
  const xml = doc(project(`<asset-clip ref="cam" start="7203s" offset="61s" duration="3s"
    audioStart="14405/2s" audioDuration="4s"><audio-channel-source srcCh="1,2"
    role="Boom" enabled="0"/></asset-clip>`, 'tcStart="60s" tcFormat="DF"'))
    .replace('frameDuration="1/25s"', 'frameDuration="1001/60000s"');
  const cuts = read(xml);
  expect(cuts.frameRate).toBe(60000/1001);
  expect(cuts.dropFrame).toBe(true);
  expect(cuts.duration).toBe(4.5);
  expect(cuts.tracks).toMatchObject([
    {kind:'Video', enabled:true, clips:[{startTime:1, sourceOffset:3, duration:3}]},
    {kind:'Audio', name:'Boom', enabled:false, clips:[{startTime:.5, sourceOffset:2.5, duration:4}]},
  ]);
});

it('keeps remote references inert, omits proxy paths, and limits diagnostics in German', () => {
  const spy = vi.spyOn(globalThis, 'fetch');
  try {
    const remote = item.replace('/>', ' srcEnable="audio"><filter-audio/></asset-clip>');
    const xml = doc(project(remote)).replace('file:///Camera%201.mov', 'https://example.invalid/camera');
    const result = openFcpxml(xml, 'de').read(0);
    expect(result.media).toHaveLength(1);
    expect(result.media[0]).toMatchObject({kind:'Audio', url:'https://example.invalid/camera'});
    expect(result.warnings.join()).toMatch(/Filter/);
    expect(spy).not.toHaveBeenCalled();
    for (const missing of ['', '<media-rep src="file:///__CrispAudio_Offline__/a.mov"/>']) {
      const offline = read(doc(project(remote)).replace(original, missing));
      expect(offline.media[0].url).toBeUndefined();
      expect(offline.warnings.join()).toMatch(/original/);
    }
  } finally { spy.mockRestore(); }
  const repeated = Array.from({length:72}, (_, i) => `<video ref="cam" name="${i}" start="7200s" offset="${i}s" duration="1s">
    <adjust-transform/></video>`).join('');
  const warnings = openFcpxml(doc(project(repeated)), 'de').read(0).warnings;
  expect(warnings).toHaveLength(64);
  expect(warnings.at(-1)).toMatch(/ausgeblendet/);
});

it('blocks unresolved resources, remapping, timing changes and unsupported structures before review', () => {
  const xml = doc(project(item));
  for (const invalid of [
    xml.replace('id="cam"', 'id="mic"'), xml.replace('ref="cam"', 'ref="missing"'),
    xml.replace('ref="cam"', 'ref="film"'), xml.replace('1/25s','0s'), xml.replace('1/25s','1/0s'),
    xml.replace('7201s','7199s'), xml.replace('7201s','7211s'), xml.replace('7201s','7200.5s'),
    xml.replace('duration="3s"','duration="-3s"'), xml.replace('audioChannels="2"','audioChannels="6"'),
    xml.replace('audioRate="48k"', 'audioRate="48k" tcFormat="DF"'),
    xml.replace('audioRate="48k"', 'audioRate="48k" duration="1s"'),
    xml.replace(item, item + item), xml.replace(original, original + original),
    xml.replace(item, '<audio ref="cam" start="7200s" srcCh="2" duration="1s"/>'),
  ]) expect(() => read(invalid)).toThrow();
  for (const bad of ['<timeMap/>', '<conform-rate/>', '<mc-clip/>', '<sync-clip/>', '<audition/>',
    '<transition/>', '<clip/>', '<spine/>', '<ref-clip/>', '<audio-channel-source srcCh="1"/>',
    '<audio-channel-source srcCh="1,2"><mute/></audio-channel-source>', item]) {
    expect(() => spine(item.replace('/>', '>' + bad + '</asset-clip>'))).toThrow();
  }
  expect(() => spine('<gap duration="2s"/>')).toThrow(/No audio/);
});

it('bounds XML, resources, lanes and markers before any media can be applied', () => {
  const valid = doc(project(item));
  const spy = vi.spyOn(DOMParser.prototype, 'parseFromString');
  try {
    for (const bad of [
      '<!DOCTYPE fcpxml SYSTEM "file:///A">' + valid, '<!DOCTYPE xmeml>' + valid,
      '<!DOCTYPE fcpxml [<!ENTITY x "abc">]>' + valid, '<?xml-stylesheet href="a"?>' + valid,
      '<x>'.repeat(65) + valid + '</x>'.repeat(65), 'ü'.repeat(4 * 1024 * 1024 + 1),
    ]) expect(() => read(bad)).toThrow();
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
  for (const bad of [
    doc(project(item), '1.8'), doc(project(item), '1.12'), doc(project(item).repeat(129)),
    valid.replace('</resources>', Array.from({length:4096}, (_, i) => `<format id="x${i}"/>`).join('') + '</resources>'),
    valid.replace(item, item.replace('/>', '>' + '<marker start="7201s" value="A"/>'.repeat(2001) + '</asset-clip>')),
    valid.replace(item, item.replace('/>', '>' + Array.from({length:32}, (_, i) =>
      `<video ref="cam" start="7200s" lane="${i + 1}" offset="7201s" duration="1s"/>`).join('') + '</asset-clip>')),
  ]) expect(() => read(bad)).toThrow();
});
