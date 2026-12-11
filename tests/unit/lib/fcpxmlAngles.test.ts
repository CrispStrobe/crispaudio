import {expect, it} from 'vitest';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';

const camera = `<asset-clip name="Take" ref="cam" offset="100s" start="7203s" duration="8s"
    videoRole="Wide" audioRole="Guide"><marker start="7206s" value="Source"/></asset-clip>`;
const definition = `<media id="angles"><multicam format="f" tcStart="100s" duration="8s">
  <mc-angle angleID="cam 1" name="A">${camera}</mc-angle>
  <mc-angle angleID="room">
    <gap offset="100s" duration="1s"/>
    <audio offset="101s" ref="mic" start="5760001/48000s" duration="7s" role="Boom">
      <adjust-volume amount="-3dB"/>
    </audio>
  </mc-angle>
  <mc-angle angleID="unused"><asset-clip ref="extra" offset="100s" duration="8s"/></mc-angle>
</multicam></media>`;
const all = '<mc-source angleID="cam 1"/>';
const separate = '<mc-source angleID="cam 1" srcEnable="video"/><mc-source angleID="room" srcEnable="audio"/>';
const mc = (selection = all, attrs = '') => `<mc-clip name="Switch" ref="angles" offset="3601s" start="102s"
  duration="4s" ${attrs}>${selection}</mc-clip>`;
const sync = `<sync-clip name="Take" format="f" offset="3601s" start="5s" duration="4s" enabled="0">
  <adjust-volume amount="-3dB"/>
  <spine offset="3s">
    <video offset="0s" start="7202s" ref="cam" duration="4s" role="Wide">
      <audio lane="-1" ref="mic" offset="7203s" start="120s" duration="7s" role="Boom"/>
    </video>
    <video offset="4s" start="7210s" ref="cam" duration="4s" role="Wide"/>
  </spine>
  <audio lane="-2" ref="mic" offset="4s" start="120s" duration="6s" role="Outside"/>
  <marker start="7s" value="Clap"/>
  <sync-source sourceID="connected"/>
</sync-clip>`;

function xml(story: string, media = definition, version = '1.10') {
  return `<fcpxml version="${version}"><resources>
    <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
    <format id="other" frameDuration="1/24s"/>
    <asset id="cam" format="f" start="7200s" duration="30s" hasVideo="1" hasAudio="1"
      audioChannels="2" audioRate="48000"><media-rep src="file:///Camera.mov"/></asset>
    <asset id="mic" start="120s" duration="30s" hasAudio="1" audioChannels="1"
      audioRate="48000"><media-rep src="file:///Boom.wav"/></asset>
    <asset id="extra" duration="8s" hasVideo="1"><media-rep src="file:///Hidden.mov"/></asset>
    ${media}</resources><project name="Interview">
    <sequence format="f" audioRate="48k" tcStart="3600s"><spine>${story}</spine></sequence>
  </project></fcpxml>`;
}
const read = (story: string, media = definition) => openFcpxml(xml(story, media)).read(0);

it('trims synchronized spine media and internal sound together but leaves outside anchors independent', () => {
  const cuts = read(sync);
  const [parent] = cuts.containers!;
  expect(parent).toMatchObject({kind:'sync-clip', name:'Take', startTime:1, sourceStart:5, duration:4});
  expect(cuts.tracks.map(t => [t.name, t.enabled])).toEqual([['Wide',false], ['Boom',false], ['Outside',true]]);
  expect(cuts.tracks[0].clips).toMatchObject([
    {startTime:1, sourceOffset:4, duration:2, containerId:parent.id},
    {startTime:3, sourceOffset:10, duration:2, containerId:parent.id},
  ]);
  expect(cuts.tracks[1].clips[0]).toMatchObject({startTime:1, sourceOffset:1, duration:4,
    containerId:parent.id, audio:{gain:10**(-3/20)}});
  expect(cuts.tracks[2].clips[0]).toMatchObject({startTime:0, sourceOffset:0, duration:6});
  expect(cuts.tracks[2].clips[0].audio).toBeUndefined();
  expect(cuts.tracks[2].clips[0].containerId).toBeUndefined();
  expect(cuts.markers).toEqual([{name:'Clap', start:3, duration:0}]);
  expect(cuts.warnings.join()).toMatch(/Synchronized/);
});

it('expands a combined angle once per placement with fresh link and container IDs', () => {
  for (const version of ['1.9', '1.10', '1.11']) {
    const second = mc().replace('3601s', '3605s');
    const cuts = openFcpxml(xml(mc() + second, definition.replace(' duration="8s"', ''), version)).read(0);
    const [first, next] = cuts.containers!;
    expect(first).toMatchObject({kind:'mc-clip', ref:'angles', videoAngle:'cam 1', audioAngle:'cam 1',
      sourceStart:102, startTime:1, duration:4});
    expect(next.id).not.toBe(first.id);
    expect(cuts.media.map(m => m.url)).toEqual(['file:///Camera.mov', 'file:///Camera.mov']);
    expect(cuts.markers.map(m => m.start)).toEqual([2, 6]);
    const [picture, sound] = cuts.tracks;
    expect(picture.clips.map(c => c.containerId)).toEqual([first.id, next.id]);
    expect(picture.clips.map(c => c.linkGroup)).toEqual(sound.clips.map(c => c.linkGroup));
    expect(picture.clips[0].linkGroup).toBeTruthy();
    expect(picture.clips[0].linkGroup).not.toBe(picture.clips[1].linkGroup);
    expect(picture.clips[1]).toMatchObject({sourceOffset:5, startTime:5, duration:4});
  }
});

it('selects sound independently, combines gain and flattens only chosen media on export', () => {
  const edit = mc('<adjust-volume amount="-3dB"/>' + separate +
    '<mc-source angleID="unused" srcEnable="none"/><marker start="104s" value="Panel"/>', 'enabled="0"');
  const cuts = openFcpxml(xml(edit), 'de').read(0);
  expect(cuts.warnings.join()).toMatch(/Multicam-Winkel/);
  expect(cuts.tracks.map(t => [t.name, t.enabled])).toEqual([['Wide',false], ['Boom',false]]);
  const boom = cuts.tracks[1].clips[0];
  expect(boom.sourceOffset).toBeCloseTo(1 + 1/48000, 10);
  expect(boom.audio?.gain).toBeCloseTo(10**(-6/20), 12);
  expect(boom.linkGroup).toBeUndefined();
  expect(cuts.containers![0]).toMatchObject({videoAngle:'cam 1', audioAngle:'room'});
  expect(cuts.markers.map(m => m.name)).toEqual(['Source', 'Panel']);
  const flat = writeFcpxml(cuts).text;
  expect(flat).not.toMatch(/Hidden|mc-source|mc-clip|<multicam/);
  const reopened = openFcpxml(flat).read(0);
  expect(reopened.tracks[1].clips[0].sourceOffset).toBeCloseTo(boom.sourceOffset, 10);
  expect(reopened.containers).toBeUndefined();
});

it('applies outer component masks and avoids resolving inactive assets', () => {
  const broken = definition.replace('ref="extra"', 'ref="missing"').replace('ref="mic"', 'ref="other"');
  const cuts = read(mc(separate, 'srcEnable="video"'), broken);
  expect(cuts.tracks.map(t => t.name)).toEqual(['Wide']);
  expect(cuts.containers![0].audioAngle).toBeUndefined();
  const sound = read(mc(separate, 'srcEnable="audio"'));
  expect(sound.tracks.map(t => t.name)).toEqual(['Boom']);
  expect(sound.markers).toEqual([]);
  expect(sound.containers![0].videoAngle).toBeUndefined();
});

it('reports only visible hierarchy with adjusted source clocks through repeated nested trims', () => {
  const nest = `<media id="group"><sequence format="f" tcStart="60s" duration="9s"><spine>
    ${mc().replace('3601s', '60s')}
    ${mc(separate).replace('3601s', '65s')}
  </spine></sequence></media>`;
  const ref = '<ref-clip ref="group" offset="3601s" start="66s" duration="2s"/>';
  const cuts = read(ref + ref.replace('3601s', '3604s'), definition + nest);
  const [parent, child, next, repeated] = cuts.containers!;
  expect(cuts.containers).toHaveLength(4);
  expect(child).toMatchObject({parent:parent.id, kind:'mc-clip', sourceStart:103, startTime:1, duration:2});
  expect(repeated).toMatchObject({parent:next.id, sourceStart:103, startTime:4, duration:2});
  expect(cuts.tracks[0].clips.map(c => c.containerId)).toEqual([child.id, repeated.id]);
  expect(cuts.tracks[1].clips[0].sourceOffset).toBeCloseTo(2 + 1/48000, 10);
});

it('refuses ambiguous selectors, missing media components, unsupported routing and broken clocks', () => {
  for (const bad of [
    '', all + all, all + '<mc-source angleID="room" srcEnable="audio"/>',
    '<mc-source angleID="bad"/>', '<mc-source angleID="room" srcEnable="none"/>',
    '<mc-source angleID="room" srcEnable="video"/>','<mc-source angleID="cam 1" srcEnable="both"/>',
    '<mc-source angleID="cam 1"><audio-role-source role="Guide"/></mc-source>',
    '<mc-source angleID="cam 1" duration="1s"/>', '<timeMap/>' + all,
  ]) expect(() => read(mc(bad))).toThrow();
  for (const bad of [
    definition.replace('angleID="room"', 'angleID="cam 1"'), definition.replace('format="f"', 'format="other"'),
    definition.replace('tcStart="100s"', 'tcStart="103s"'), definition.replace('duration="8s"', 'duration="5s"'),
    definition.replace(camera, camera.replace('duration="8s"', 'duration="5s"')),
    definition.replace(camera, '<transition duration="8s" offset="100s"/>'),
    definition.replace(camera, camera + camera),
  ]) expect(() => read(mc(), bad)).toThrow();
  for (const bad of [
    mc(all, 'audioStart="102s"'), mc(all, 'audioDuration="3s"'), mc(all, 'srcEnable="none"'),
    sync.replace('start="5s"', 'start="1s"'), sync.replace('start="5s"', 'start="10s"'),
    sync.replace('start="5s"', 'start="5s" audioStart="1s"'), sync.replace('connected', 'invalid'),
    sync.replace('sourceID="connected"/>', 'sourceID="connected"><audio-role-source role="Boom"/></sync-source>'),
    sync.replace('<spine offset="3s">', '<gap duration="1s"/><spine offset="3s">'),
  ]) expect(() => read(bad)).toThrow();
});

it('blocks recursive selections and bounded graph expansion, including inactive ranges', () => {
  const recursive = definition.replace(camera, mc().replace('3601s', '100s'));
  expect(() => read(mc(), recursive)).toThrow(/Cyclic/);
  const many = Array.from({length:101}, (_, i) => mc().replace('3601s', (3600 + 5*i) + 's')).join('');
  const children = '<asset-clip ref="cam" offset="100s" start="7200s" duration="4s"/>' +
    Array.from({length:100}, (_, i) => `<gap offset="${2600+i}/25s" duration="1/25s"/>`).join('');
  expect(() => read(many, definition.replace(camera, children))).toThrow(/limits/);
});

it('does not leak markers from a deselected component, but retains markers belonging to selected A/V assets', () => {
  const withMic = camera.replace('<marker', `<audio ref="mic" lane="-1" offset="7203s" start="120s" duration="8s">
    <marker start="123s" value="Mic"/></audio><marker`);
  const media = definition.replace(camera, withMic);
  expect(read(mc(all, 'srcEnable="video"'), media).markers.map(m => m.name)).toEqual(['Source']);
  expect(read(mc(all, 'srcEnable="audio"'), media).markers.map(m => m.name)).toEqual(['Mic', 'Source']);
});

it('omits fully masked switches without dropping independently anchored picture or its ancestry', () => {
  const selection = '<mc-source angleID="room" srcEnable="audio"/>' +
    '<video ref="cam" lane="1" offset="103s" start="7202s" duration="1s"/>' +
    '<marker start="103s" value="Audio switch"/>';
  const nest = `<media id="group"><sequence format="f" duration="4s"><spine>
    ${mc(selection).replace('3601s', '0s')}</spine></sequence></media>`;
  const cuts = read('<ref-clip ref="group" offset="3600s" duration="4s" srcEnable="video"/>', definition + nest);
  expect(cuts.markers).toEqual([]);
  expect(cuts.containers).toHaveLength(1);
  expect(cuts.tracks[0].clips[0]).toMatchObject({containerId:cuts.containers![0].id, startTime:1});
});

it('deduplicates the same compound marker reached by two angles without collapsing repeated placements or distinct nodes', () => {
  const marker = '<marker start="7206s" value="Source"/>';
  const nest = `<media id="take"><sequence format="f" tcStart="100s" duration="8s"><spine>
    ${camera.replace(marker, marker + marker)}</spine></sequence></media>`;
  const angle = '<ref-clip ref="take" offset="100s" start="100s" duration="8s"/>';
  const media = definition.replace(camera, angle).replace(/<mc-angle angleID="room">[\s\S]*?<\/mc-angle>/,
    `<mc-angle angleID="room">${angle}</mc-angle>`) + nest;
  const cuts = read(mc(separate) + mc(separate).replace('3601s', '3605s'), media);
  expect(cuts.markers.map(m => m.start)).toEqual([2, 2, 6, 6]);
});

it('treats synchronized and multicam windows as half-open for direct markers and region tails', () => {
  const markers = '<marker start="105s" value="Region" duration="2s"/><marker start="106s" value="End"/>';
  const cuts = read(mc(all + markers));
  expect(cuts.markers).toEqual([{name:'Source', start:2, duration:0}, {name:'Region', start:4, duration:1}]);
  expect(() => writeFcpxml(cuts)).not.toThrow();
  const bounded = read(sync.replace('start="7s" value="Clap"', 'start="9s" value="Clap"'));
  expect(bounded.markers).toEqual([]);
});
