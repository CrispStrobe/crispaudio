import { expect, it } from 'vitest';
import type { CutItem, CutTimeline } from '../../../src/lib/interchange/model';
import { openXmeml } from '../../../src/lib/interchange/readXmeml';
import { writeXmeml } from '../../../src/lib/interchange/writeXmeml';

function mic(startTime = 3, duration = 1, sourceOffset = 2): CutItem {
  return {name: 'Mic <A> & B', mediaKey: 'sound', startTime, sourceOffset, duration};
}
function edit(clips = [mic()]): CutTimeline {
  return {
    name: 'Test & Ä', globalStart: 3600, duration: 8, frameRate: 25, sampleRate: 48000, warnings: ['mix omitted'],
    markers: [{name: 'Q&A', start: 1, duration: 0}, {name: 'Part', start: 3, duration: 1}],
    media: [{key: 'sound', name: 'Boom', kind: 'Audio', url: 'file:///a%20b.wav',
      sampleRate: 44100, duration: 12, channels: 1}],
    tracks: [{name: 'Recorder', kind: 'Audio', enabled: true, clips}],
  };
}
function xml(cuts: CutTimeline) {
  const {text} = writeXmeml(cuts);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return doc;
}
function values(parent: ParentNode, selector: string) {
  return [...parent.querySelectorAll(selector)].map(node => node.textContent);
}

it('emits v5 with independent source and sequence clocks, offline gaps, markers and file ID reuse', () => {
  const cuts = edit([mic(3), mic(5, 0.4, 1)]);
  Object.assign(cuts.media[0], {sourceStart: 7200, reel: 'R & 2'});
  const doc = xml(cuts);
  expect(doc.documentElement.getAttribute('version')).toBe('5');
  expect(values(doc, 'sequence > name')).toEqual(['Test & Ä']);
  expect(values(doc, 'sequence > duration')).toEqual(['200']);
  expect(values(doc, 'timecode > string')).toEqual(['01:00:00:00', '02:00:00:00']);
  expect(values(doc, 'reel > name')).toEqual(['R & 2']);
  expect(values(doc, 'samplerate')).toEqual(['48000', '44100']);
  expect(values(doc, 'clipitem > name')).toEqual(['Mic <A> & B', 'Mic <A> & B']);
  expect(values(doc, 'clipitem > start, clipitem > end')).toEqual(['75', '100', '125', '135']);
  expect(values(doc, 'clipitem > in, clipitem > out')).toEqual(['50', '75', '25', '35']);
  expect(values(doc, 'marker > in, marker > out')).toEqual(['25', '-1', '75', '100']);
  expect(values(doc, 'file > duration')).toEqual(['300']);
  expect(values(doc, 'pathurl')).toEqual(['file:///a%20b.wav']);
  expect([...doc.querySelectorAll('file')].map(f => f.id)).toEqual(['file-1', 'file-1']);
  expect(doc.querySelectorAll('link')).toHaveLength(0);
  expect(writeXmeml(cuts).warnings.join(' ')).toMatch(/final gap/);
});

it('round-trips track labels as escaped Premiere attributes and warns about track switches', () => {
  const cuts = edit();
  const name = 'A "B" <C> & D\nMix\t xmlns="name"';
  Object.assign(cuts.tracks[0], {name, enabled: false});
  const {text, warnings} = writeXmeml(cuts);
  expect(warnings.join(' ')).toMatch(/muted and hidden tracks/);
  const track = xml(cuts).querySelector('track')!;
  expect(track.getAttribute('MZ.TrackName')).toBe(name);
  expect(track.hasAttribute('xmlns')).toBe(false);
  expect(openXmeml(text).read(0).tracks[0]).toMatchObject({name, enabled: false});
});

it('emits reciprocal links, stereo channel selection and J/L timing on mixed mono/stereo tracks', () => {
  const cuts = edit([{...mic(0), mediaKey: 'mono'}, {...mic(), linkGroup: 'pair'}]);
  cuts.media.push({...cuts.media[0], key: 'mono', name: 'Mono', url: 'file:///mono.wav'});
  cuts.media[0].channels = 2;
  cuts.media.push({kind: 'Video', key: 'cam', name: 'A', sourceRate: 50, url: 'file:///a.mov', duration: 10, width: 1920, height: 1080});
  cuts.tracks.push({enabled: false, name: 'V1', kind: 'Video', clips: [
    {...mic(3.4, 1.6, 4), name: 'Picture', mediaKey: 'cam', linkGroup: 'pair'},
  ]});
  const doc = xml(cuts);
  expect(values(doc, 'track > enabled')).toEqual(['FALSE', 'TRUE', 'TRUE', 'TRUE']);
  const pair = doc.querySelectorAll('track[totalExplodedTrackCount="2"]');
  expect([...pair].map(t => t.getAttribute('currentExplodedTrackIndex'))).toEqual(['0', '1']);
  expect(values(doc, 'clipitem > start')).toEqual(['85', '0', '75', '75']);
  expect(values(doc, 'sourcetrack > trackindex')).toEqual(['1', '1', '1', '2']);
  expect(values(doc, 'video clipitem > rate > timebase')).toEqual(['50']);
  expect(values(doc, 'video clipitem > in, video clipitem > out')).toEqual(['200', '280']);
  expect(values(doc, 'file width, file height')).toEqual(['1920', '1080']);
  expect(values(doc, 'file channelcount')).toEqual(['1', '2']);
  const [camera, mono, left, right] = [...doc.querySelectorAll('clipitem')];
  expect(mono.querySelector('link')).toBeNull();
  for (const c of [left, right, camera]) {
    expect(values(c, 'linkclipref').sort()).toEqual([left.id, right.id, camera.id].sort());
    expect(values(c, 'link > groupindex')).toEqual(['1', '1']);
    const references = [...c.querySelectorAll('link')];
    for (const link of references) {
      const kind = link.querySelector('mediatype')!.textContent;
      const track = doc.querySelectorAll(kind + ' > track')[Number(link.querySelector('trackindex')!.textContent) - 1];
      const target = track.querySelectorAll('clipitem')[Number(link.querySelector('clipindex')!.textContent) - 1];
      expect(target.id).toBe(link.querySelector('linkclipref')!.textContent);
    }
  }
  const {text, warnings} = writeXmeml(cuts);
  expect(warnings.join(' ')).toMatch(/Mono and stereo/);
  const read = openXmeml(text).read(0);
  expect(read.tracks.map(t => t.clips.length)).toEqual([1, 1, 1]);
  const [picture, sound, stereo] = read.tracks.map(t => t.clips[0]);
  expect(sound.linkGroup).toBeUndefined();
  expect(stereo.linkGroup).toBeTruthy();
  expect(picture.linkGroup).toEqual(stereo.linkGroup);
  expect(picture).toMatchObject({sourceOffset: 4, startTime: 3.4, duration: 1.6});
  expect(stereo).toMatchObject({sourceOffset: 2, startTime: 3, duration: 1});
  expect(read.media.map(m => m.channels)).toEqual([undefined, 1, 2]);
});

it('assigns distinct group indices to simultaneous stereo pairs with identical sources and trims', () => {
  const cuts = edit([{...mic(0), linkGroup: 'all'}]);
  cuts.media[0].channels = 2;
  cuts.tracks.push({...cuts.tracks[0], clips: [{...mic(0), name: 'Parallel', linkGroup: 'all'}]});
  const doc = xml(cuts);
  for (const clip of doc.querySelectorAll('clipitem')) {
    expect(values(clip, 'groupindex')).toEqual(['1', '1', '2', '2']);
  }
  const read = openXmeml(writeXmeml(cuts).text).read(0);
  expect(read.tracks.map(t => t.clips[0].name)).toEqual(['Mic <A> & B', 'Parallel']);
  expect(read.tracks[0].clips[0].linkGroup).toBeTruthy();
  expect(read.tracks[0].clips[0].linkGroup).toBe(read.tracks[1].clips[0].linkGroup);
});

it.each([24000 / 1001, 30000 / 1001, 60000 / 1001])('rounds absolute boundaries over two hours at %f fps', fps => {
  const cuts = edit(Array.from({length: 1800}, (_, i) => mic(i * 4, 4, 0)));
  cuts.duration = 7200;
  cuts.frameRate = fps;
  const {text, warnings} = writeXmeml(cuts);
  const starts = [...text.matchAll(/<start>(\d+)<\/start>/g)].map(m => Number(m[1]));
  const ends = [...text.matchAll(/<end>(\d+)<\/end>/g)].map(m => Number(m[1]));
  expect(ends).toHaveLength(1800);
  expect(starts.slice(1)).toEqual(ends.slice(0, -1));
  expect(ends.at(-1)).toBe(Math.round(fps * 7200));
  expect(warnings).toHaveLength(64);
});

it('writes independent source and sequence drop-frame flags, including the first skipped labels', () => {
  const fps = 30000 / 1001;
  const cuts = edit([mic(0, 30 / fps, 0)]);
  Object.assign(cuts, {frameRate: 29.97, globalStart: 1800 / fps, dropFrame: true});
  Object.assign(cuts.media[0], {sourceStart: 1800 / fps, sourceDropFrame: false});
  const doc = xml(cuts);
  expect(values(doc, 'timecode > frame')).toEqual(['1800', '1800']);
  expect(values(doc, 'timecode > string')).toEqual(['00:01:00;02', '00:01:00:00']);
  expect(values(doc, 'timecode > displayformat')).toEqual(['DF', 'NDF']);
  expect(values(doc, 'timecode ntsc')).toEqual(['TRUE', 'TRUE']);
});

it('reports exact audio drift, duration rounding and original omissions before delivery', () => {
  const cuts = edit([mic(3.010, 1.016, 2.010)]);
  cuts.media[0].sampleRate = 48000;
  const {warnings} = writeXmeml(cuts);
  expect(warnings).toContain('mix omitted');
  expect(warnings.filter(w => w.includes('-480 samples'))).toHaveLength(2);
  expect(warnings.some(w => w.includes('Duration rounded (24.000 ms · 1152 samples) · Out (14.000 ms · 672 samples)'))).toBe(true);
  const doc = xml(cuts);
  expect(values(doc, 'clipitem > start, clipitem > end')).toEqual(['75', '101']);
  expect(values(doc, 'clipitem > in, clipitem > out')).toEqual(['50', '76']);
  expect(writeXmeml(cuts, 'de').warnings.some(w => w.includes('gerundet'))).toBe(true);
});

it('keeps non-local references offline and reports inferred lengths without modifying the model', () => {
  const cuts = edit([mic(), mic(6, 1, 5)]);
  cuts.media[0].url = 'https://example.org/interview.mp3';
  delete cuts.media[0].duration;
  const snapshot = JSON.stringify(cuts);
  const {text, warnings} = writeXmeml(cuts);
  expect(text).not.toContain('example.org');
  expect(warnings.join(' ')).toMatch(/Relink/);
  expect(warnings.join(' ')).toMatch(/length unknown/);
  expect(values(xml(cuts), 'clipitem > duration, file > duration')).toEqual(['150', '150', '150']);
  expect(JSON.stringify(cuts)).toBe(snapshot);
});

it('refuses disappearing intervals, surplus source frames and unrepresentable timing', () => {
  expect(() => writeXmeml(edit([mic(0, 1 / 48000)]))).toThrow(/disappear/);
  expect(() => writeXmeml(edit([mic(0), mic(1.001)]))).toThrow(/gap/);
  expect(() => writeXmeml({...edit(), duration: 4.01})).toThrow(/trailing/);
  expect(() => writeXmeml({...edit(), markers: [{name: 'Short', start: 1, duration: 0.001}]})).toThrow(/range/);
  const short = edit([mic(3, 0.99, 2)]);
  short.media[0].duration = 2.99; // Original fits exactly. Nearest XML out would overrun by 10 ms.
  expect(() => writeXmeml(short)).toThrow(/source length/);
  const mixed = edit([mic(0, 0.04)]);
  mixed.media[0].sourceRate = 24;
  expect(() => writeXmeml(mixed)).toThrow(/both frame rates/);
  expect(() => writeXmeml({...edit(), frameRate: 24.5})).toThrow(/rate/);
  expect(() => writeXmeml({...edit(), dropFrame: true}, 'de')).toThrow(/darstellbar/);
});

it('rejects ambiguous media, invalid XML characters, bad ordering and unbounded links', () => {
  const multi = edit();
  multi.media[0].channels = 6;
  expect(() => writeXmeml(multi)).toThrow(/mono or stereo/);
  expect(() => writeXmeml({...edit(), name: 'A\x01B'})).toThrow(/character/);
  expect(() => writeXmeml({...edit(), media: []})).toThrow(/source/);
  expect(() => writeXmeml(edit([mic(1), mic(0)]))).toThrow(/Overlapping/);
  const linked = edit(Array.from({length: 65}, (_, i) => ({...mic(i * 0.08, 0.08), linkGroup: 'all'})));
  expect(() => writeXmeml(linked)).toThrow(/limits/);
  const expanded = edit(Array.from({length: 1500}, (_, i) => ({
    ...mic(i * 0.08, 0.08), linkGroup: String(Math.floor(i / 25)),
  })));
  expanded.duration = 120;
  // The edit fits the item limit, but full reciprocal link arrays exceed 200,000 XML elements.
  expect(() => writeXmeml(expanded)).toThrow(/limits/);
});
