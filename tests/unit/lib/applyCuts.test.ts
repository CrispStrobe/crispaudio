import { describe, expect, it } from 'vitest';
import { applyCuts, matchCutMedia, mediaChoices } from '../../../src/lib/interchange/applyCuts';
import { cutInterchange } from '../../../src/lib/cutInterchange';
import { readOtio } from '../../../src/lib/interchange/readOtio';
import type { CutTimeline } from '../../../src/lib/interchange/model';
import { deserializeProject, serializeProject } from '../../../src/lib/projectFile';
import { clipSource } from '../../../src/lib/videoEditing';
import type { AudioSource, TimelineProject } from '../../../src/types/audio';

function example() {
  const path = '/Media/Bühne #1.mov';
  const project: TimelineProject = {
    id: 'existing', name: 'Talk', sampleRate: 48000, duration: 2, masterEffects: [],
    tracks: [{id: 'bus', name: 'Bus', kind: 'bus', locked: true, segments: [], volume: 1, pan: 0, solo: false, muted: false}],
    markers: [{id: 'keep', name: 'Existing', time: 1}],
    video: {
      path, duration: 2, sources: [{id: 'wide', name: 'Wide', path: '/Media/Wide.mov', duration: 4}],
      session: {format: 'sync', version: 1, tracks: [], video: {path, duration: 2, has_video: true, channels: 2, sample_rate: 48000}},
    },
  };
  const buffer = {
    length: 4800, duration: 0.1, sampleRate: 48000, numberOfChannels: 1, getChannelData: () => new Float32Array(4800),
  } as unknown as AudioBuffer;
  const mic: AudioSource = {
    id: 'mic', name: 'Mic', filePath: 'D:\\Media\\Mic %20.wav', duration: buffer.duration, buffer,
    sampleRate: 48000, channels: 1, peaks: {min: new Float32Array(0), max: new Float32Array(0)},
    provenance: {path: '/Media/original.wav', offset: 1, rate: 1},
  };
  const sources = new Map([[mic.id, mic]]);
  const cuts: CutTimeline = {
    name: 'Assembly', duration: 5, globalStart: 3600, frameRate: 30000 / 1001, warnings: [],
    media: [
      {kind: 'Audio', name: 'Mic', key: 'a', url: 'file:///d:/Media/Mic%20%2520.wav'},
      {kind: 'Video', name: 'Close', key: 'v', url: 'file:///Media/B%C3%BChne%20%231.mov'},
      {kind: 'Video', name: 'Wide', key: 'w', url: '/Media/Wide.mov'},
    ],
    tracks: [
      {name: 'Dialogue', kind: 'Audio', enabled: false, clips: [
        {name: 'Phrase', mediaKey: 'a', startTime: 2.01, sourceOffset: 1/48000, duration: 0.05, linkGroup: 'original'},
      ]},
      {name: 'Lower', kind: 'Video', enabled: true, clips: [
        {name: 'Wide', mediaKey: 'w', startTime: 2, sourceOffset: 3, duration: 1},
      ]},
      {name: 'Upper', kind: 'Video', enabled: false, clips: [
        {name: 'Close', mediaKey: 'v', startTime: 2, sourceOffset: 1, duration: 1, linkGroup: 'original'},
      ]},
    ],
    markers: [{name: 'Cut', start: 2, duration: 0}, {name: 'Quote', start: 2.01, duration: 0.5}],
  };
  const bindings = matchCutMedia(cuts, project, sources);
  return {project, cuts, mic, sources, bindings};
}

describe('OTIO media binding and additive editing', () => {
  it('matches unique full paths by kind and decodes escaped paths exactly once', () => {
    const {project, cuts, mic, sources, bindings} = example();
    expect(Object.fromEntries(bindings)).toEqual({a: 'mic', v: 'legacy-video', w: 'wide'});
    sources.set('copy', {...mic, id: 'copy'});
    expect(matchCutMedia(cuts, project, sources).has('a')).toBe(false);
    expect(mediaChoices(project, sources, 'Audio').map(s => s.id)).toEqual(['mic', 'copy']);
    expect(mediaChoices(project, sources, 'Video').map(s => s.id)).toEqual(['legacy-video', 'wide']);
  });

  it('requires explicit choices for missing, foreign, relative and ambiguous references', () => {
    const {project, cuts, sources, mic} = example();
    for (const url of [undefined, 'Mic %20.wav', 'file:///Media/original.wav', 'file:///Media/Wide.mov',
      'file://share/Media/Wide.mov', 'file:///bad%zz', 'https://host/Media/Wide.mov']) {
      cuts.media[0].url = url;
      const bindings = matchCutMedia(cuts, project, sources);
      expect(bindings.has('a')).toBe(false);
      expect(() => applyCuts(cuts, project, sources, bindings)).toThrow('otio.unresolved');
    }
    sources.set('mic', {...mic, filePath: undefined});
    const bindings = matchCutMedia(cuts, project, sources);
    bindings.set('a', 'mic');
    expect(applyCuts(cuts, project, sources, bindings).tracks[1].segments[0].sourceId).toBe('mic');
  });

  it('adds audio and topmost layers, remaps links, and reopens with precise edits and markers', async () => {
    const {project, cuts, sources, bindings, mic} = example();
    const before = structuredClone({project, cuts});
    const next = applyCuts(cuts, project, sources, bindings);
    expect({project, cuts}).toEqual(before);
    expect(next.tracks[0]).toBe(project.tracks[0]);
    expect(next).toMatchObject({id: 'existing', duration: 5, minimumDuration: 5, frameRate: cuts.frameRate, sequenceStartSeconds: 3600});
    const added = next.tracks[1], segment = added.segments[0];
    expect(added.muted).toBe(true);
    expect(segment).toMatchObject({startTime: 2.01, sourceOffset: 1/48000, duration: 0.05, trackId: added.id});
    expect(next.video!.tracks!.map(t => t.name)).toEqual(['Upper', 'Lower', '']);
    expect(next.video!.tracks![0].visible).toBe(false);
    const [implicit, top, bottom] = next.video!.clips!;
    expect(implicit.id).toBe('source-video');
    expect(top.videoTrackId).toBe(next.video!.tracks![0].id);
    expect(clipSource(next.video, top)?.path).toBe(project.video!.path);
    expect(bottom.sourceId).toBe('wide');
    expect(segment.linkGroup).toBeTruthy();
    expect(top.linkGroup).toBe(segment.linkGroup);
    expect(top.linkGroup).not.toBe('original');
    const again = applyCuts(cuts, next, sources, bindings);
    expect(again.tracks[2].segments[0].linkGroup).not.toBe(segment.linkGroup);
    expect(next.markers).toMatchObject([project.markers![0], {name: 'Cut', time: 2}]);
    expect(next.sections).toMatchObject([{name: 'Quote', start: 2.01, end: 2.51}]);
    const ctx = {decodeAudioData: async () => mic.buffer} as unknown as BaseAudioContext;
    const restored = await deserializeProject(serializeProject(next, sources), ctx);
    expect(restored.project).toEqual(next);
    expect(restored.sources.get(segment.sourceId)?.duration).toBe(0.1);
  });

  it('preserves the destination clock, locked picture and existing canvas on an audio-only import', () => {
    const {project, cuts, sources, bindings} = example();
    project.frameRate = 25;
    project.sequenceStartSeconds = 0;
    project.minimumDuration = project.duration = 8;
    project.video!.locked = true;
    expect(() => applyCuts(cuts, project, sources, bindings)).toThrow('otio.locked');
    cuts.tracks = cuts.tracks.slice(0, 1);
    const result = applyCuts(cuts, project, sources, bindings);
    expect(result.video).toBe(project.video);
    expect(result).toMatchObject({duration: 8, minimumDuration: 8, frameRate: 25, sequenceStartSeconds: 0});
  });

  it.each(['Clip.1', 'Clip.2'] as const)('round trips %s on an empty picture canvas without adding phantom layers', schema => {
    const {project, cuts, sources, bindings} = example();
    project.video!.clips = [];
    const applied = applyCuts(cuts, project, sources, bindings);
    const noTail = applyCuts({...cuts, duration: 3.0000000000000004}, project, sources, bindings);
    expect(noTail.minimumDuration).toBeUndefined();
    expect(noTail.duration).toBe(3);
    expect(applied.video!.tracks!.map(t => t.name)).toEqual(['Upper', 'Lower']);
    expect(applied.video!.tracks![1].id).toBe('picture');
    expect(applied.video!.clips!).toHaveLength(2);
    const serialized = cutInterchange(applied, sources, schema);
    const parsed = readOtio(JSON.stringify(serialized.document));
    const imported = applyCuts(parsed, project, sources, matchCutMedia(parsed, project, sources));
    expect(imported.sequenceStartSeconds).toBeCloseTo(3600, 8);
    expect(imported.minimumDuration).toBeCloseTo(5, 8);
    expect(imported.video!.tracks!.map(t => t.name)).toEqual(['Upper', 'Lower']);
    const segment = imported.tracks[1].segments[0];
    expect(segment).toMatchObject({sourceId: 'mic', sourceOffset: 1/48000, startTime: 2.01});
    expect(imported.video!.clips![0].linkGroup).toBe(segment.linkGroup);
    expect(imported.sections![0].end).toBeCloseTo(2.51, 8);
  });

  it('refuses invalid source windows, stale bindings, same-layer overlap and too many layers atomically', () => {
    const {project, cuts, sources, bindings} = example();
    const before = structuredClone(project);
    const apply = () => applyCuts(cuts, project, sources, bindings);
    bindings.set('a', 'wide');
    expect(apply).toThrow('otio.unresolved');
    bindings.set('a', 'mic');
    cuts.tracks[0].clips[0].duration = 0.1;
    expect(apply).toThrow('otio.bounds');
    cuts.tracks[0].clips[0].duration = 0.05;
    cuts.tracks[2].clips.push({...cuts.tracks[2].clips[0]});
    expect(apply).toThrow('otio.invalidVideo');
    cuts.tracks = Array(32).fill(cuts.tracks[1]);
    expect(apply).toThrow('otio.limit');
    expect(project).toEqual(before);
  });
});
