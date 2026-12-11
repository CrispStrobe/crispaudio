import {expect, it, vi} from 'vitest';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';

const rate = '<rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate>';
const ntsc = '<rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate>';
const doc = (content: string, version = '5') => `<xmeml version="${version}">${content}</xmeml>`;
const sequence = (media: string, extra = '', name = 'Rushes') =>
  `<sequence><name>${name}</name>${rate}${extra}<media>${media}</media></sequence>`;
const audio = (clip: string) => `<audio><track>${clip}</track></audio>`;
const file = '<file id="f"><name>F</name><pathurl>file:///A%20B.wav</pathurl><duration>300</duration></file>';
const item = (extra = '', id = 'c', ref = file) =>
  `<clipitem id="${id}"><name>Cut</name><start>50</start><end>100</end><in>10</in><out>60</out>${ref}${extra}</clipitem>`;
const read = (text: string) => openXmeml(text).read(0);
const readItems = (clips: string) => read(doc(sequence(audio(clips))));
const link = (name: string) => `<link><linkclipref>${name}</linkclipref></link>`;
const channel = (i: number) => `<sourcetrack><mediatype>audio</mediatype><trackindex>${i}</trackindex></sourcetrack>`;

it('selects independent sequences through project bins and resolves forward file and clip definitions', () => {
  const ref = '<file id="f"/>';
  const first = sequence(audio(item('', 'a', ref)), '', 'One');
  const second = sequence(audio('<clipitem id="a"/>'), '', 'Two');
  const unsupported = sequence(audio('<transitionitem/>'), '', 'Dissolve');
  const xml = doc(`<project><children>${unsupported}<bin><children>${first}${second}</children></bin>
    <clip><name>master</name><sequence/>${file}</clip></children></project>`, '4');
  const project = openXmeml('\uFEFF<?xml version="1.0"?>\n<!DOCTYPE xmeml>\n<!-- <bin/> -->' + xml);
  expect(project.names).toEqual(['Dissolve', 'One', 'Two']);
  expect(() => project.read(0)).toThrow(/Dissolve.*transitions/);
  for (const i of [1, 2, 1]) {
    const cut = project.read(i);
    expect(cut.name).toBe(project.names[i]);
    expect(cut.media).toMatchObject([{name: 'F', url: 'file:///A%20B.wav'}]);
    expect(cut.tracks[0].clips).toMatchObject([{name: 'Cut', startTime: 2, duration: 2, sourceOffset: .4}]);
  }
  expect(() => project.read(-1)).toThrow();
  expect(() => project.read(3)).toThrow();
});

it('preserves linked J/L cuts, layer order, gap lengths, sequence markers and a separate source origin', () => {
  const camera = `<file id="f"><name>A &amp; B</name><pathurl>file:///A.mov</pathurl>${rate}
    <duration>225</duration><timecode><string>02:00:00:00</string><reel><name>R42</name></reel></timecode>
    <media><video><samplecharacteristics><width>3840</width><height>2160</height></samplecharacteristics></video>
    <audio><channelcount>1</channelcount><samplecharacteristics><samplerate>48000</samplerate></samplecharacteristics></audio></media></file>`;
  const back = item(link('a'), 'v', camera);
  const front = item('', 'f', '<file id="f"/>').replace('Cut', 'Overlay');
  const mic = item('', 'a', '<file id="f"/>').replace('>50<', '>45<').replace('>10<', '>5<');
  const video = `<video><track>${back}</track><track><enabled>FALSE</enabled>${front}</track></video>`;
  const data = read(doc(sequence(video + audio(mic), `<duration>125</duration><timecode><frame>90000</frame></timecode>
    <marker><name><![CDATA[Ü <&>]]></name><in>25</in><out>-1</out></marker>
    <marker><name>Range</name><in>26</in><out>100</out></marker>`)));
  expect(data.duration).toBe(5);
  expect(data.globalStart).toBe(3600);
  expect(data.tracks.map(t => [t.name, t.enabled])).toEqual([['V1', true], ['V2', false], ['A1', true]]);
  expect(data.media).toMatchObject([
    {kind:'Video', name:'A & B', sourceStart:7200, reel:'R42', width:3840, height:2160},
    {kind:'Audio', channels:1, sourceStart:7200, sampleRate:48000, sourceRate:25, duration:9},
  ]);
  const [v, f, a] = data.tracks.map(t => t.clips[0]);
  expect(v.linkGroup).toBeTruthy();
  expect(a).toMatchObject({startTime:1.8, duration:2.2, sourceOffset:.2, linkGroup:v.linkGroup});
  expect(v).toMatchObject({sourceOffset:.4, startTime:2});
  expect(f.linkGroup).toBeUndefined();
  expect(f.mediaKey).toBe(v.mediaKey);
  expect(data.markers).toEqual([{name:'Ü <&>', start:1, duration:0}, {name:'Range', start:1.04, duration:2.96}]);
});

it('converts independent mixed frame rates, verifies alternate timecodes and accepts matching repeated rates', () => {
  const origin = '<timecode><displayformat>DF</displayformat><frame>1800</frame><string>00:01:00;02</string></timecode>';
  const data = doc(sequence(audio(item(ntsc + ntsc)), origin).replace(rate, ntsc));
  const cuts = read(data);
  expect(cuts.dropFrame).toBe(true);
  expect(cuts.globalStart).toBeCloseTo(60.06, 10);
  expect(cuts.tracks[0].clips[0].sourceOffset).toBeCloseTo(10 * 1001 / 30000, 12);
  for (const bad of [data.replace(';02', ';01'), data.replace('1800', '1801'), data.replace(ntsc + ntsc, rate + ntsc)]) {
    expect(() => read(bad)).toThrow();
  }
  const mixed = readItems(item('<rate><timebase>50</timebase></rate>').replace('>60<', '>110<'));
  expect(mixed.media[0].sourceRate).toBe(50);
  expect(mixed.tracks[0].clips[0]).toMatchObject({startTime:2, sourceOffset:.2, duration:2});
});

it('coalesces only matching reciprocal stereo pairs and keeps their edit group linked to picture', () => {
  const ref = '<file id="f"/>';
  const left = item(channel(1) + link('right'), 'left', file.replace('</file>', '<media><audio><channelcount>2</channelcount></audio></media></file>'));
  const right = item(channel(2) + link('left') + link('v'), 'right', ref);
  const video = `<video><track>${item('', 'v', ref)}</track></video>`;
  const stereo = doc(sequence(video + `<audio><track>${left}</track><track>${right}</track></audio>`));
  const parsed = read(stereo);
  expect(parsed.tracks).toHaveLength(2);
  expect(parsed.tracks[1].clips).toHaveLength(1);
  expect(parsed.tracks[0].clips[0].linkGroup).toBeTruthy();
  expect(parsed.tracks[1].clips[0].linkGroup).toBe(parsed.tracks[0].clips[0].linkGroup);
  expect(parsed.warnings.join()).toMatch(/stereo/);
  for (const bad of [
    stereo.replace(link('left'), ''), stereo.replace(right, right.replace('>10<', '>11<').replace('>60<', '>61<')),
    stereo.replace(right, '<enabled>FALSE</enabled>' + right), stereo.replace(channel(2), channel(3)),
    doc(sequence(audio(item()).replace('<track>', '<track totalExplodedTrackCount="2" currentExplodedTrackIndex="0">'))),
  ]) expect(() => read(bad)).toThrow(/stereo/);
});

it('rejects invalid or unrepresentable timing and inconsistent references before publishing an edit', () => {
  const c = item();
  for (const bad of [
    item('<enabled>FALSE</enabled>'), item('<sequence/>'), item('<stillframe>TRUE</stillframe>'),
    item('<subframeoffset>0.4</subframeoffset>'), item('<mixedratesoffset>1</mixedratesoffset>'),
    item('<filter><effect><effectid>timeremap</effectid></effect></filter>'), item('<mediadelay>2</mediadelay>'),
    item('<start>25</start>'), c.replace('>50<', '>-1<'), c.replace('>50<', '>50.5<'),
    c.replace('>60<', '>61<'), c.replace('>300<', '>59<'), c.replace(file, '<file id="unknown"/>'),
    c + item('', 'other', '<file id="f"/>'), c + item('', 'other'), c + '<clipitem id="c"/>',
    c + '<generatoritem/>', c + '<transitionitem/>', item(link('missing')),
  ]) expect(() => readItems(bad)).toThrow();
  expect(() => read(doc(sequence(audio(c), '<duration>25</duration>')))).toThrow();
  expect(() => read(doc(sequence(audio(c)).replace('>25<', '>0<')))).toThrow();
  expect(() => read(doc(sequence(audio(c)).replace('FALSE', 'TRUE')))).toThrow();
});

it('keeps remote URLs inert and warns in German for filters, offline files and frame-only precision', () => {
  const spy = vi.spyOn(globalThis, 'fetch');
  try {
    const clip = item('<pproTicksIn>10</pproTicksIn><filter><effect><name>Blur</name></effect></filter>', 'a',
      '<file><pathurl>https://example.invalid/media.wav</pathurl></file>');
    const data = openXmeml(doc(sequence(`<audio><track>${clip}</track><track>${item('', 'b', '<file/>')}</track></audio>`)), 'de').read(0);
    expect(data.media.map(m => m.url)).toEqual(['https://example.invalid/media.wav', undefined]);
    expect(data.warnings.join()).toMatch(/A1.*Element.*Filter.*lokale Datei.*Tick/);
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it('bounds XML before parsing and rejects foreign dialects and active declarations', () => {
  const valid = doc(sequence(audio(item())));
  const spy = vi.spyOn(DOMParser.prototype, 'parseFromString');
  try {
    for (const bad of [
      '<!DOCTYPE xmeml SYSTEM "file:///media/source">' + valid,
      '<!DOCTYPE xmeml [<!ENTITY note "other">]>' + valid,
      '<?xml-stylesheet href="https://example.invalid"?>' + valid,
      '<node>'.repeat(65) + valid + '</node>'.repeat(65),
      '<x/>'.repeat(200001), 'ü'.repeat(4 * 1024 * 1024 + 1),
    ]) expect(() => read(bad)).toThrow();
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
  for (const bad of [
    '<fcpxml version="1.10"/>', valid.replace('version="5"', 'version="3"'), valid.replace('</audio>', ''),
    doc('<sequence/>'.repeat(129)), doc(sequence(`<audio>${'<track/>'.repeat(129)}</audio>`)),
    doc(sequence(audio(item()), '<marker/>'.repeat(2001))),
  ]) expect(() => read(bad)).toThrow();
});

it('resolves index-based A/V links and allows a mono item in the primary lane of a split track', () => {
  const target = '<link><mediatype>audio</mediatype><trackindex>1</trackindex><clipindex>1</clipindex></link>';
  const video = `<video><track>${item(target, 'video', '<file id="f"/>')}</track></video>`;
  const mono = item(channel(1), 'mic', file.replace('</file>', '<media><audio><channelcount>1</channelcount></audio></media></file>'));
  const sound = audio(mono)
    .replace('<track>', '<track MZ.TrackName="Mics &amp; xmlns=fx" totalExplodedTrackCount="2" currentExplodedTrackIndex="0">')
    .replace('<in>10</in>', '<in>10.0</in>');
  const data = read(doc(sequence(video + sound)));
  expect(data.tracks[1].name).toBe('Mics & xmlns=fx');
  expect(data.tracks[0].clips[0].linkGroup).toBeTruthy();
  expect(data.tracks[1].clips[0].linkGroup).toBe(data.tracks[0].clips[0].linkGroup);
  expect(data.media[1].channels).toBe(1);
  expect(() => read(doc(sequence(video + sound.replace('Index="0"', 'Index="1"'))))).toThrow(/stereo/);
  expect(() => read(doc(sequence(video.replace('<clipindex>1', '<clipindex>2') + sound)))).toThrow(/link/);
});

it('sorts by absolute record frames, caps diagnostics and bounds per-source choices', () => {
  const lane = (n: number, unique: boolean) => Array.from({length:n}, (_, i) => {
    const ref = unique ? '<file/>' : i === 0 ? file : '<file id="f"/>';
    return item('<marker/>', String(i), ref)
      .replace('<start>50<', '<start>' + i * 50 + '<').replace('<end>100<', '<end>' + (i + 1) * 50 + '<');
  }).reverse().join('');
  const result = readItems(lane(80, false));
  expect(result.tracks[0].clips[0].startTime).toBe(0);
  expect(result.duration).toBe(160);
  expect(result.warnings).toHaveLength(64);
  expect(result.warnings.at(-1)).toMatch(/omitted/);
  expect(() => readItems(lane(513, true))).toThrow(/limits/);
});
