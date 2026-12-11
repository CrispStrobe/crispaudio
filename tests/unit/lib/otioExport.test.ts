import { expect, it } from 'vitest';
import { cutInterchange } from '../../../src/lib/cutInterchange';
import { readOtio } from '../../../src/lib/interchange/readOtio';
import type { AudioSegment, AudioSource, TimelineProject, VideoClip } from '../../../src/types/audio';

function audio(startTime = 0, duration = 1, sourceOffset = 0): AudioSegment {
  return {
    name: 'Mic', id: 'mic', trackId: 'dialogue', sourceId: 's', startTime, duration, sourceOffset,
    fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear',
    effects: [], gain: 1, color: '#fff',
  };
}

function project(segments = [audio()]): TimelineProject {
  return {
    id: 'test', name: 'Reel', duration: 10, sampleRate: 48000, frameRate: 25, masterEffects: [],
    tracks: [{id: 'dialogue', name: 'Dialogue', segments, volume: 1, pan: 0, muted: false, solo: false}],
  };
}

function sources(filePath = '/test/reel.wav', sampleRate = 48000) {
  return new Map([['s', {id: 's', name: 'Recorder', filePath, sampleRate} as AudioSource]]);
}

function picture(): NonNullable<TimelineProject['video']> {
  const clip: VideoClip = {
    id: 'shot', startTime: 0, duration: 1, sourceOffset: 0, fadeIn: 0, fadeOut: 0,
    transition: 'cut', transitionDuration: 0,
  };
  return {
    path: '/test/background.mov', duration: 5,
    session: {format: 'test', version: 1, tracks: [], video: {
      path: '/test/background.mov', duration: 5, channels: 0, sample_rate: 0, has_video: true,
    }},
    sources: [{id: 'b', name: 'Close-up', path: '/test/front.mov', frameRate: 50, duration: 5}],
    tracks: [
      {id: 'overlay', name: 'Front', visible: true, locked: false, rippleEnabled: true},
      {id: 'picture', name: 'Back', visible: false, locked: false, rippleEnabled: true},
    ],
    clips: [clip, {...clip, id: 'front', videoTrackId: 'overlay', sourceId: 'b', linkGroup: 'pair'}],
  };
}

it.each(['Clip.1', 'Clip.2'] as const)('preserves 10 ms edits, markers and regions with %s', schema => {
  const p = project([audio(3.010, 1 / 48000, 2.010)]);
  p.sequenceStartSeconds = 3600;
  p.minimumDuration = 5;
  p.markers = [{name: 'Cut', id: 'm', time: 3.010}];
  p.sections = [{name: 'Test', id: 'r', start: 0.25, end: 0.75}];
  const {document} = cutInterchange(p, sources(), schema);
  const [gap, clip, tail] = document.tracks.children[0].children;
  expect(document.global_start_time).toMatchObject({rate: 25, value: 90000});
  expect(gap.source_range.duration).toMatchObject({rate: 48000, value: 144480});
  expect(clip).toMatchObject({
    OTIO_SCHEMA: schema,
    source_range: {start_time: {rate: 48000, value: 96480}, duration: {rate: 48000, value: 1}},
  });
  expect(tail.source_range.duration).toMatchObject({rate: 48000, value: 95519});
  expect(document.tracks.markers).toMatchObject([
    {OTIO_SCHEMA: 'Marker.2', name: 'Cut', marked_range: {start_time: {value: 144480}, duration: {value: 0}}},
    {OTIO_SCHEMA: 'Marker.2', name: 'Test', marked_range: {start_time: {value: 12000}, duration: {value: 24000}}},
  ]);
  if (schema === 'Clip.2') {
    expect(clip).toMatchObject({
      active_media_reference_key: 'DEFAULT_MEDIA',
      media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///test/reel.wav' } },
    });
    expect(clip).not.toHaveProperty('media_reference');
  } else {
    expect(clip).toHaveProperty('media_reference');
    expect(clip).not.toHaveProperty('media_references');
  }
  const cuts = readOtio(JSON.stringify(document));
  expect(cuts.duration).toBeCloseTo(5, 10);
  expect(cuts.tracks[0].clips[0]).toMatchObject({startTime: 3.010, sourceOffset: 2.010, duration: 1 / 48000});
  expect(cuts.markers).toEqual([
    {name: 'Cut', start: 3.010, duration: 0}, {name: 'Test', start: 0.25, duration: 0.5},
  ]);
});

it('paints the background first and resolves implicit clips by layer ID, preserving A/V links', () => {
  const p = project([{...audio(), linkGroup: 'pair'}]);
  p.tracks[0].muted = true;
  p.video = picture();
  const {document} = cutInterchange(p, sources());
  const tracks = document.tracks.children;
  expect(tracks.map(t => [t.name, t.enabled])).toEqual([['Dialogue', false], ['Back', false], ['Front', true]]);
  expect(p.video.tracks?.map(t => t.name)).toEqual(['Front', 'Back']);
  expect(tracks[1].children[0]).toMatchObject({ media_reference: {target_url: 'file:///test/background.mov'} });
  expect(tracks[2].children[0]).toMatchObject({
    media_reference: {target_url: 'file:///test/front.mov'},
    source_range: {duration: {value: 50, rate: 50}},
  });
  const cuts = readOtio(JSON.stringify(document));
  expect(cuts.tracks.map(t => t.clips[0].linkGroup)).toEqual(['pair', undefined, 'pair']);
});

it('keeps a missing camera offline and reports missing audio and solo audition in German', () => {
  const p = project();
  p.video = picture();
  p.video.sources = [];
  p.tracks[0].solo = true;
  const {document, warnings} = cutInterchange(p, new Map(), 'Clip.2', 'de');
  for (const i of [0, 2]) {
    expect(document.tracks.children[i].children[0]).toMatchObject({
      media_references: {DEFAULT_MEDIA: {OTIO_SCHEMA: 'MissingReference.1'}},
    });
  }
  expect(warnings.filter(w => w.includes('fehlend'))).toHaveLength(2);
  expect(warnings.some(w => w.includes('Solo-Abhören'))).toBe(true);
  expect(document.metadata.crispaudio.warnings).toEqual(warnings);
});

it.each([
  ['/dir/Über 10% #1?.wav', 'file:///dir/%C3%9Cber%2010%25%20%231%3F.wav'],
  [String.raw`C:\A B\%20.wav`, 'file:///C:/A%20B/%2520.wav'],
  [String.raw`\\server\share\a b.wav`, 'file://server/share/a%20b.wav'],
  ['media/%2f.wav', 'media/%252f.wav'],
])('escapes the native path %s exactly once', (path, url) => {
  const {document} = cutInterchange(project(), sources(path));
  expect(document.tracks.children[0].children[0]).toMatchObject({media_reference: {target_url: url}});
});

it.each([44100, 48000, 96000])('keeps %i Hz trims independent of mixed-rate timeline positions', rate => {
  const p = project([audio(3 / 48000, 1 / rate, 7 / rate), audio(7200 + 1 / 48000, 1, 0.5 / rate)]);
  const {document} = cutInterchange(p, sources('/test/mic.wav', rate));
  const [gap, first, , last] = document.tracks.children[0].children;
  expect(gap.source_range.duration).toMatchObject({rate: 48000, value: 3});
  expect(first.source_range.start_time).toMatchObject({rate, value: 7});
  expect(first.source_range.duration).toMatchObject({rate, value: 1});
  expect(last.source_range.start_time.value).toBeCloseTo(0.5, 12);
  const cuts = readOtio(JSON.stringify(document));
  expect(cuts.tracks[0].clips[1].startTime).toBeCloseTo(7200 + 1 / 48000, 10);
});

it.each([24, 25, 30, 50, 60, 24000 / 1001, 30000 / 1001, 60000 / 1001])(
  'preserves a two-hour sequence of edits at %f fps without accumulated drift', fps => {
    const p = project([]);
    p.frameRate = fps;
    p.video = picture();
    const shot = p.video.clips![0];
    const count = 1800;
    const frame = (n: number) => Math.round(n * fps * 4);
    p.video.clips = Array.from({length: count}, (_, i) => ({
      ...shot, id: String(i), startTime: frame(i) / fps, duration: (frame(i + 1) - frame(i)) / fps,
    }));
    const {document} = cutInterchange(p, new Map());
    expect(document.tracks.children).toHaveLength(1);
    const items = document.tracks.children[0].children;
    expect(items).toHaveLength(count);
    expect(items.reduce((total, c) => total + c.source_range.duration.value, 0)).toBe(frame(count));
    const cuts = readOtio(JSON.stringify(document));
    expect(cuts.frameRate).toBe(fps);
    expect(cuts.duration).toBeCloseTo(frame(count) / fps, 9);
  },
);

it.each([-1, NaN, Infinity, 604801])('rejects invalid origins and tails of %s seconds', value => {
  const p = project();
  expect(() => cutInterchange({...p, sequenceStartSeconds: value}, sources())).toThrow(/time/);
  expect(() => cutInterchange({...p, minimumDuration: value}, sources())).toThrow(/duration/);
});

it('counts gaps, including the canvas tail, and treats each missing reference separately', () => {
  const full = project(Array.from({length: 5000}, (_, i) => audio(i + .5, .5)));
  expect(cutInterchange(full, sources()).document.tracks.children[0].children).toHaveLength(10000);
  expect(() => cutInterchange({...full, minimumDuration: 5001}, sources())).toThrow(/gaps/);
  full.tracks[0].segments.push(audio(5000));
  expect(() => cutInterchange(full, sources(), 'Clip.2')).toThrow(/OTIO import limits/);
  const offline = project(Array.from({length: 513}, (_, i) => audio(i)));
  expect(() => cutInterchange(offline, new Map())).toThrow(/offline/);
});

it('reports only the overlong fade after a split without resetting other controls', () => {
  const shortened = {...audio(0,.5), gain:.25, fadeInDuration:1, fadeOutDuration:.1};
  const {document, warnings} = cutInterchange(project([shortened]), sources());
  expect(warnings.join(' ')).toMatch(/Fade-in exceeds/);
  expect(readOtio(JSON.stringify(document)).tracks[0].clips[0].audio).toMatchObject({
    gain:.25, fadeInDuration:0, fadeOutDuration:.1,
  });
  expect(shortened.fadeInDuration).toBe(1);
});
