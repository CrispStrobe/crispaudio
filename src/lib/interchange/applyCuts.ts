import type { AudioSource, TimelineProject, TimelineTrack, VideoClip, VideoTrack } from '../../types/audio';
import { LEGACY_PICTURE_TRACK, pictureTracks, validPictureTracks } from '../pictureComposition';
import { timelineDuration } from '../timelineView';
import { validateVideoClips, videoClips, videoSources } from '../videoEditing';
import type { CutItem, CutKind, CutTimeline } from './model';
import {validCutAudio, validCutMix} from './audioLevels';
import type {PreparedSpeed} from './otioSpeed';
import { fitsDissolve } from './dissolves';
import {TITLE_PRESETS} from '../graphics';
import {validCaptions} from './fcpxmlCaptions';

interface Choice {
  id: string;
  name: string;
  path?: string;
  duration: number;
}

/** Only sources the user has already loaded can be bound to an imported edit. */
export function mediaChoices(project: TimelineProject, sources: Map<string, AudioSource>, kind: CutKind): Choice[] {
  if (kind === 'Video') return videoSources(project.video);
  return Array.from(sources.values(), ({id, name, filePath, duration}) => ({id, name, path: filePath, duration}));
}

function absolutePath(path: string): string | undefined {
  if (/^[a-z]:[\\/]/i.test(path)) return path[0].toUpperCase() + path.slice(1).replaceAll('\\', '/');
  if (path.startsWith('/') && !path.startsWith('//')) return path;
}

/** Convert a local file URL exactly once. Keep relative and network URLs for manual relinking. */
function referencePath(url?: string): string | undefined {
  if (!url) return;
  if (!/^file:\//i.test(url)) return absolutePath(url);
  try {
    const file = new URL(url);
    if (file.host || file.search || file.hash || /%2f|%5c/i.test(file.pathname)) return;
    const path = decodeURIComponent(file.pathname);
    return absolutePath(/^\/[a-z]:\//i.test(path) ? path.slice(1) : path);
  } catch {
    return;
  }
}

export function matchCutMedia(cuts: CutTimeline, project: TimelineProject, sources: Map<string, AudioSource>) {
  const bindings = new Map<string, string>();
  for (const kind of ['Audio', 'Video'] as const) {
    // An aligned derivative and its original can have different source clocks.
    // Never infer a match from provenance metadata, clip labels or basenames.
    const unique = new Map<string, string | undefined>();
    for (const choice of mediaChoices(project, sources, kind)) {
      const path = choice.path && absolutePath(choice.path);
      if (path) unique.set(path, unique.has(path) ? undefined : choice.id);
    }
    for (const media of cuts.media) {
      if (media.kind !== kind) continue;
      const path = referencePath(media.url);
      const id = path && unique.get(path);
      if (id) bindings.set(media.key, id);
    }
  }
  return bindings;
}

/** Keep a graph only when it describes the complete destination edit. */
export function canRetainFcpxHierarchy(cuts: CutTimeline, project: TimelineProject) {
  return !!cuts.fcpxmlHierarchy && !cuts.captionTracks && !cuts.captions?.length && !project.tracks.some(t => t.segments.length) &&
    !videoClips(project.video).length && !project.video?.tracks?.length &&
    !project.markers?.length && !project.sections?.length &&
    (project.minimumDuration ?? 0) <= cuts.duration &&
    (project.frameRate === undefined || project.frameRate === cuts.frameRate) &&
    (project.sequenceStartSeconds === undefined || project.sequenceStartSeconds === cuts.globalStart) &&
    ((project.sequenceStartSeconds === undefined && project.sequenceDropFrame === undefined) ||
      !!project.sequenceDropFrame === !!cuts.dropFrame);
}

/** Build an additive edit without touching the project, opening files or changing source ownership. */
export function applyCuts(
  cuts: CutTimeline, project: TimelineProject, sources: Map<string, AudioSource>, bindings: Map<string, string>,
  speeds?: ReadonlyMap<CutItem, PreparedSpeed>,
): TimelineProject {
  const videoTracks = cuts.tracks.filter(t => t.kind === 'Video');
  if (videoTracks.length && project.video?.locked) throw new Error('otio.locked');
  if (videoTracks.length && !project.video) throw new Error('otio.unresolved');
  // A newly staged source has no original clip or explicit layers. Reuse its
  // implicit lane for the imported bottom track instead of adding a blank row.
  const existingLayers = !project.video?.tracks && project.video?.clips?.length === 0
    ? [] : pictureTracks(project.video);
  if (videoTracks.length + existingLayers.length > 32) throw new Error('otio.limit');

  const videoById = new Map(videoSources(project.video).map(v => [v.id, v]));
  const media = new Map(cuts.media.map(m => [m.key, m]));
  const groups = new Map<string, string>();
  const resolve = (item: CutItem, kind: CutKind) => {
    const {mediaKey, startTime, sourceOffset, duration, linkGroup} = item;
    const id = bindings.get(mediaKey);
    const reference = media.get(mediaKey);
    if (!id || reference?.kind !== kind) throw new Error('otio.unresolved');
    const source = kind === 'Video' ? videoById.get(id) : sources.get(id);
    if (!source) throw new Error('otio.unresolved');
    if (kind === 'Audio' && reference.channels !== undefined && sources.get(id)?.channels !== reference.channels) {
      throw new Error('otio.channels');
    }
    const prepared = speeds?.get(item);
    if (item.speed !== undefined) {
      if (kind === 'Video') {
        if (!prepared || (prepared.retime.original.sourceId ?? 'legacy-video') !== id ||
          prepared.retime.rate !== Math.abs(item.speed) || prepared.retime.reverse !== (item.speed === -1) ||
          prepared.retime.renderDuration !== duration ||
          prepared.retime.original.offset !== sourceOffset || !videoById.has(prepared.sourceId))
          throw new Error('otio.pictureSpeedMedia');
      } else if (!prepared || prepared.retime.original.sourceId !== id ||
        !sources.has(prepared.sourceId)) throw new Error('otio.speedMedia');
    }
    if (![startTime, sourceOffset, duration, source.duration, startTime + duration].every(Number.isFinite)
        || startTime < 0 || sourceOffset < 0 || duration <= 0
        || sourceOffset + (prepared?.retime.original.duration ?? duration) > source.duration + 1e-6) throw new Error('otio.bounds');
    if (linkGroup && !groups.has(linkGroup)) groups.set(linkGroup, crypto.randomUUID());
    const {sourceRate, sourceStart, sourceDropFrame, reel, sampleRate, width, height} = reference;
    const clock = [sourceRate, sourceStart, sourceDropFrame, reel, sampleRate, width, height].some(v => v != null)
      ? {sourceId: id, sourceRate, sourceStart, sourceDropFrame, reel, sampleRate, width, height} : undefined;
    return {
      ...(clock && {sourceClock: clock}),
      id: crypto.randomUUID(), startTime, sourceOffset: prepared ? 0 : sourceOffset, duration,
      sourceId: prepared?.sourceId ?? id, ...(prepared && {retime: prepared.retime}),
      ...(linkGroup && {linkGroup: groups.get(linkGroup)}),
    };
  };

  const tracks = [...project.tracks];
  for (const track of cuts.tracks) {
    if (track.clips.some((clip, i) => clip.dissolve && !fitsDissolve(track.clips[i - 1], clip))) {
      throw new Error('otio.bounds');
    }
    if ((track.mix !== undefined && (track.kind !== 'Audio' || !validCutMix(track.mix))) ||
        track.clips.some((c, i) => c.audio !== undefined && (track.kind !== 'Audio' ||
          !validCutAudio(c.audio, c.duration) || (c.dissolve && c.audio.fadeInDuration) ||
          (track.clips[i + 1]?.dissolve && c.audio.fadeOutDuration)))) throw new Error('otio.invalidLevels');
    if (track.kind !== 'Audio') continue;
    const id = crypto.randomUUID();
    const audio: TimelineTrack = {
      id, name: track.name, volume: track.mix?.volume ?? 1,
      ...(track.mix?.automation.length && {automation: structuredClone(track.mix.automation)}),
      pan: 0, solo: false, muted: !track.enabled,
      segments: track.clips.map((item, i) => ({
        ...resolve(item, 'Audio'), trackId: id, name: item.name, color: '#818cf8', effects: [], gain: item.audio?.gain ?? 1,
        ...(item.dissolve && {dissolveAlignment: item.dissolve.alignment}),
        fadeInDuration: item.dissolve?.duration ?? Math.min(item.duration, item.audio?.fadeInDuration ?? 0),
        fadeOutDuration: track.clips[i + 1]?.dissolve?.duration ?? Math.min(item.duration, item.audio?.fadeOutDuration ?? 0),
        fadeInCurve: item.dissolve ? 'linear' : item.audio?.fadeInCurve ?? 'linear',
        fadeOutCurve: track.clips[i + 1]?.dissolve ? 'linear' : item.audio?.fadeOutCurve ?? 'linear',
      })),
    };
    tracks.push(audio);
  }

  let video = project.video;
  if (video && videoTracks.length) {
    const clips = [...videoClips(video)];
    const layers: VideoTrack[] = [];
    // Exchange stacks are bottom first. CrispAudio displays the topmost layer first.
    for (const track of videoTracks.reverse()) {
      const id = !existingLayers.length && layers.length === videoTracks.length - 1
        ? LEGACY_PICTURE_TRACK : crypto.randomUUID();
      layers.push({id, name: track.name, visible: track.enabled, locked: false, rippleEnabled: true});
      for (const item of track.clips) {
        const {sourceId, ...cut} = resolve(item, 'Video');
        const clip: VideoClip = {
          ...cut, name: item.name, videoTrackId: id, ...(sourceId !== 'legacy-video' && {sourceId}),
          ...(item.dissolve && {dissolveAlignment: item.dissolve.alignment}),
          fadeIn: 0, fadeOut: 0, transition: item.dissolve ? 'fade' : 'cut', transitionDuration: item.dissolve?.duration ?? 0,
        };
        clips.push(clip);
      }
    }
    video = {...video, clips, tracks: [...layers, ...existingLayers]};
    if (!existingLayers.length && cuts.width && cuts.height) {
      video = {...video, width: cuts.width, height: cuts.height};
    }
    if (!validPictureTracks(video) || validateVideoClips(clips, video.duration, video.sources)) {
      throw new Error('otio.invalidVideo');
    }
  }

  if (cuts.captionTracks) throw new Error('otio.chooseCaptionRole');
  if (cuts.captions?.length) {
    if (!video || video.captions || video.locked) throw new Error('otio.captionUnavailable');
    if (!validCaptions(cuts)) throw new Error('otio.bounds');
    video = {...video, captions: {
      id: crypto.randomUUID(), name: cuts.name || 'FCPXML', visible: true, locked: false, rippleEnabled: true,
      style: {...TITLE_PRESETS.caption}, burnIn: false,
      ...(cuts.captionRole && {fcpxRole: cuts.captionRole}),
      cues: cuts.captions.map(({start, end, text}) => ({id: crypto.randomUUID(), start, end, text})),
    }};
  }

  const next: TimelineProject = {
    ...project, tracks, video, sequenceStartSeconds: project.sequenceStartSeconds ?? cuts.globalStart,
    frameRate: project.frameRate ?? cuts.frameRate,
    ...(project.sequenceDropFrame === undefined && project.sequenceStartSeconds === undefined &&
      (project.frameRate === undefined || project.frameRate === cuts.frameRate) &&
      cuts.dropFrame !== undefined && {sequenceDropFrame: cuts.dropFrame}),
  };
  // A hierarchy describes the whole source project. Never attach one
  // to an additive edit or carry the preceding graph into a second import.
  delete next.fcpxmlHierarchy;
  if (cuts.fcpxmlHierarchy && canRetainFcpxHierarchy(cuts, project)) {
    const sourceIds = cuts.media.map(m => bindings.get(m.key)!);
    if (sourceIds.every(id => id && id.length <= 512)) {
      next.fcpxmlHierarchy = {version: 1, template: cuts.fcpxmlHierarchy.template, sourceIds};
    }
  }
  let extent = cuts.duration;
  if (!Number.isFinite(extent) || extent < 0) throw new Error('otio.bounds');
  if (cuts.markers.length) {
    const markers = [...(project.markers ?? [])], sections = [...(project.sections ?? [])];
    for (const {start, name, duration} of cuts.markers) {
      const end = start + duration;
      if (![start, duration, end].every(Number.isFinite) || start < 0 || duration < 0
          || (duration > 0 && end <= start)) throw new Error('otio.bounds');
      const id = crypto.randomUUID();
      if (duration === 0) markers.push({id, name, time: start});
      else sections.push({id, name, start, end});
      extent = Math.max(extent, end);
    }
    next.markers = markers;
    next.sections = sections;
  }
  // Only pin the timeline length if the edit has a trailing gap or a marker beyond its clips.
  const contentEnd = timelineDuration(next);
  if (extent > contentEnd + 1e-9) next.minimumDuration = extent;
  next.duration = Math.max(project.duration, contentEnd, next.minimumDuration ?? 0);
  return next;
}
