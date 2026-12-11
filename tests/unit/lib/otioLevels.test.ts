import {expect, it} from 'vitest';
import type {AudioSegment, AudioSource, FadeCurve, GainPoint, TimelineProject} from '../../../src/types/audio';
import {cutInterchange, writeOtio} from '../../../src/lib/cutInterchange';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {applyCuts, matchCutMedia} from '../../../src/lib/interchange/applyCuts';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {envelopeValue} from '../../../src/lib/audioEnvelope';
import {gainAt} from '../../../src/lib/mixAutomation';
import {shapeEnvelopeSegment} from '../../../src/lib/shapeEnvelope';
import {reviewedShapeSegment} from '../../../src/lib/automationShapeMetadata';

const rate = 48000;
const sources = new Map([['s', {
  id: 's', name: 'Mono', filePath: '/dir/Take.wav', sampleRate: 44100, duration: 30, channels: 1,
} as AudioSource]]);

function project(curve: FadeCurve = 'linear'): TimelineProject {
  const clip: AudioSegment = {
    id: 'a', name: 'Speech', trackId: 't', sourceId: 's', startTime: 2, duration: 1, sourceOffset: 1/44100,
    sourceClock: {sourceId: 's', sourceStart: 3600 + 1/88200}, linkGroup: 'pair',
    gain: .75, fadeInCurve: curve, fadeOutCurve: 'exponential', fadeInDuration: .7, fadeOutDuration: .6,
    effects: [], color: '#000',
  };
  return {
    id: 'p', name: 'Studio', duration: 4, sampleRate: rate, frameRate: 25, masterEffects: [],
    tracks: [{id: 't', name: 'Mic', muted: false, solo: false, pan: 0, volume: .8,
      automation: [{time: 2, value: 1, curve: 'linear'}, {time: 2.25, value: .25, curve: 'step'},
        {time: 2.75, value: .9}],
      segments: [clip, {...clip, id: 'b', startTime: 3, gain: 0, fadeInDuration: 1/44100, fadeOutDuration: 0}],
    }],
  };
}

it.each(['Clip.1', 'Clip.2'] as const)('keeps editable controls in versioned %s metadata without adding effects', schema => {
  for (const curve of ['linear', 'exponential', 'scurve'] as const) {
    const p = project(curve), original = p.tracks[0];
    const {document, warnings} = cutInterchange(p, sources, schema);
    const track = document.tracks.children[0];
    expect(document.metadata.crispaudio).toMatchObject({cut_only: false, warnings});
    expect(warnings.join(' ')).toMatch(/metadata.+ignore or remove/);
    expect(track).toMatchObject({effects: [], metadata: {crispaudio: {mix: {
      version: 1, volume: .8, automation: original.automation, placements: [[2, 1/44100, 1], [3, 1/44100, 1]],
    }}}});
    expect(track.children[1]).toMatchObject({effects: [], metadata: {crispaudio: {link_group: 'pair',
      audio: {version: 1, gain: .75, fadeInCurve: curve, sourceOffset: 1/44100, duration: 1}}}});
    const cuts = readOtio(JSON.stringify(document), 'de');
    expect(cuts.warnings.join(' ')).toMatch(/Metadaten.+ignorieren/);
    const next = applyCuts(cuts, {...p, tracks: []}, sources, matchCutMedia(cuts, p, sources)).tracks[0];
    expect(next.automation).toEqual(original.automation);
    expect(next.segments[1]).toMatchObject({gain: 0, fadeInDuration: 1/44100});
    expect(next.segments[1].linkGroup).toBe(next.segments[0].linkGroup);
    const level = (t: typeof next, i: number) => {
      const s = t.segments[0];
      return s.gain * t.volume * gainAt(t.automation, s.startTime + i / rate) *
        envelopeValue(i / rate, s.duration, s.fadeInDuration, s.fadeOutDuration, s.fadeInCurve, s.fadeOutCurve);
    };
    for (const i of [0, 1, 12000, 19201, 24000, 33599, 35999, 36000, 36001, 47999]) {
      expect(level(next, i)).toBe(level(original, i));
    }
  }
});

it.each(['ease-in', 'ease-out', 's-curve', 'custom'] as const)('preserves baked %s points and editable handles', shape => {
  const p = project(), t = p.tracks[0];
  const points = shapeEnvelopeSegment(t.automation!, 2, shape,
    {rate, minimum: 0, maximum: 4, endTime: 4}, {x1: .15, y1: .8, x2: .5, y2: .9});
  t.automation = structuredClone(points);
  const {document} = cutInterchange(p, sources, 'Clip.2');
  t.automation[0].value = 0;
  const returned = readOtio(JSON.stringify(document)).tracks[0].mix!.automation;
  expect(returned).toEqual(points);
  expect(reviewedShapeSegment(returned, 0)?.review).toEqual(points[0].shapeReview);
});

it('keeps the static fader without a placement table and duplicates the fader on separate overlap lanes', () => {
  const p = project();
  p.tracks[0].segments[1].startTime = 2.75;
  p.tracks[0].volume = 0;
  p.tracks[0].automation = [];
  const {document} = cutInterchange(p, sources, 'Clip.2', 'de');
  for (const t of document.tracks.children) {
    expect(t.metadata.crispaudio!.mix).toEqual({version: 1, volume: 0, automation: []});
  }
  const restored = readOtio(JSON.stringify(document));
  expect(restored.tracks.map(t => t.mix?.volume)).toEqual([0, 0]);
});

function fixture() {
  const doc = JSON.parse(JSON.stringify(cutInterchange(project(), sources).document));
  const track = doc.tracks.children[0], [gap, first] = track.children;
  const read = (lang: 'en' | 'de' = 'en') => readOtio(JSON.stringify(doc), lang);
  return {doc, track, gap, first, audio: first.metadata.crispaudio.audio, mix: track.metadata.crispaudio.mix, read};
}

it('retains clip fades on a move and omits stale absolute automation after a one-sample shift', () => {
  const {gap, read} = fixture();
  gap.source_range.duration.value++;
  const {tracks: [track], warnings} = read('de');
  expect(track.clips[0].audio).toMatchObject({gain: .75, fadeInDuration: .7});
  expect(track.mix).toEqual({volume: .8, automation: []});
  expect(warnings.join(' ')).toContain('Spur 1 · Schnittzeiten geändert');
});

it.each(['duration', 'start_time'])('detects a one-sample edit to %s and reports stale fades and automation', field => {
  const {first, read} = fixture();
  first.source_range[field].value--;
  const {tracks: [track], warnings} = read();
  expect(track.mix).toEqual({volume: .8, automation: []});
  expect(track.clips[0].audio).toMatchObject({gain: .75, fadeInDuration: 0, fadeOutDuration: 0});
  expect(track.clips[1].audio?.fadeInDuration).toBe(1/44100);
  expect(warnings.join(' ')).toMatch(/Track 1, item 2.+stale fades.+stale gain automation/);
});

it('allows media relocation and a different timecode origin without changing relative placement', () => {
  const {first, read} = fixture();
  first.media_reference.target_url = 'file:///new%20folder/source.wav';
  first.media_reference.available_range.start_time.value += 44100;
  first.source_range.start_time.value += 44100;
  const {tracks: [track], warnings} = read();
  expect(track.mix?.automation).toHaveLength(3);
  expect(track.clips[0].audio?.fadeInDuration).toBe(.7);
  expect(warnings.join(' ')).not.toMatch(/stale/);
});

it('skips future metadata versions with a report and retains ordinary cuts and links', () => {
  const {audio, mix, read} = fixture();
  audio.version = 2;
  mix.version = 3;
  const {tracks: [track], warnings} = read();
  expect(track.mix).toBeUndefined();
  expect(track.clips[0].audio).toBeUndefined();
  expect(track.clips[0].linkGroup).toBe('pair');
  expect(warnings.filter(w => w.includes('metadata version'))).toHaveLength(2);
});

it('flags stripped metadata when the timeline still declares settings', () => {
  const {doc, track, first, read} = fixture();
  expect(doc.metadata.crispaudio.audio_settings).toEqual({version: 1, clips: 2, tracks: 1, points: 3});
  delete first.metadata.crispaudio.audio;
  delete track.metadata;
  const returned = read();
  expect(returned.warnings.join(' ')).toMatch(/metadata counts changed/);
  expect(returned.tracks[0].clips[1].audio?.gain).toBe(0);
  expect(returned.tracks[0].mix).toBeUndefined();
});

it('rejects malformed clip or track controls before Apply, including unexpected automation data', () => {
  for (const bad of [{gain: -1}, {gain: 4.01}, {gain: '0'}, {version: 0}, {sourceOffset: null}, {duration: 0},
    {fadeInCurve: 'cosine'}, {fadeOutCurve: null}, {fadeOutDuration: 1.1}, {fadeInDuration: -1}]) {
    const {audio, read} = fixture();
    Object.assign(audio, bad);
    expect(() => read()).toThrow(/Track 1, item 2/);
  }
  for (const bad of [{volume: 5}, {automation: 'no'}, {placements: [['2', 0, 1]]}, {placements: [[0, 0, -1]]},
    {placements: [[0, 0]]}, {placements: undefined}, {version: 1.5},
    ...[null, {time: 2.25, value: 0}, {time: -1, value: 1}, {time: 1, value: 4.1}, {time: 1, value: 1, extra: true},
      {time: 0, value: 1, curve: 'exp'}, {time: 1, value: 0, shapeReview: {intervals: 2, shape: 'custom',
        controls: {x1: .7, y1: 0, x2: .2, y2: .1}}}].map(point => ({automation: [point, {time: 2.25, value: 1}]}))]) {
    const {mix, read} = fixture();
    Object.assign(mix, bad);
    expect(() => read('de')).toThrow(/Spur 1 · Ungültig/);
  }
});

it('rejects audio metadata attached to video, gaps or the wrong hierarchy', () => {
  const {track, first, gap, read} = fixture();
  track.kind = 'Video';
  expect(() => read()).toThrow(/Track 1/);
  delete track.metadata;
  expect(() => read()).toThrow(/Track 1, item 2/);
  track.kind = 'Audio';
  gap.metadata = first.metadata;
  expect(() => read()).toThrow(/Track 1, item 1/);
  gap.metadata = {};
  first.metadata.crispaudio.mix = {};
  expect(() => read()).toThrow(/Track 1, item 2/);
});

it('bounds the total gain-point count independently of each lane and file size', () => {
  const points: GainPoint[] = Array.from({length: 10000}, (_, time) => ({time, value: 1}));
  const cuts = projectCuts(project(), sources);
  cuts.tracks[0].mix!.automation = points;
  cuts.tracks = Array(5).fill(cuts.tracks[0]);
  const {document} = writeOtio(cuts, 'Clip.2', 'en');
  expect(readOtio(JSON.stringify(document)).tracks).toHaveLength(5);
  cuts.tracks.push(cuts.tracks[0]);
  expect(() => writeOtio(cuts, 'Clip.2', 'en')).toThrow(/50,000/);
  document.tracks.children.push(document.tracks.children[0]);
  expect(() => readOtio(JSON.stringify(document))).toThrow(/limits/);
});
