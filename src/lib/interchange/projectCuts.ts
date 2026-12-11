import type {AudioSegment, AudioSource, TimelineProject, VideoClip} from '../../types/audio';
import {videoClips, videoSources} from '../videoEditing';
import {pictureTrackId, pictureTracks} from '../pictureComposition';
import type {CutItem, CutKind, CutMedia, CutTimeline, CutTrack} from './model';
import {fitsDissolve, nativeDissolve} from './dissolves';

// Escape each native path component exactly once, including literal % sequences.
// A drive's colon and a UNC server identify the file system, not the file name.
export function mediaUrl(path?: string): string | undefined {
  if (!path?.trim() || path.includes('\0')) return;
  const encode = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  const normalized = path.startsWith('/') ? path : path.replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${normalized.slice(0, 2)}${encode(normalized.slice(2))}`;
  }
  if (normalized.startsWith('//')) {
    const unc = /^\/\/([\w.-]+)(\/.+)/.exec(normalized);
    return unc ? `file://${unc[1]}${encode(unc[2])}` : undefined;
  }
  if (normalized.startsWith('/')) return 'file://' + encode(normalized);
  if (/^[a-z][a-z\d+.-]*:/i.test(normalized)) return;
  return encode(normalized);
}

const maxSeconds = 7 * 24 * 3600;

/** Resolve media and split overlaps exactly once for all editable exchange formats. */
export function projectCuts(
  project: TimelineProject, sources: Map<string, AudioSource>, language: 'en' | 'de' = 'en',
  profile: 'flat' | 'xmeml' | 'edl' = 'flat',
): CutTimeline {
  const message = (en: string, de: string) => language === 'de' ? de : en;
  const fps = project.frameRate ?? 25;
  const hz = project.sampleRate;
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new Error(message('Invalid interchange frame rate', 'Ungültige Bildrate für den Austausch'));
  }
  if (!Number.isSafeInteger(hz) || hz <= 0) {
    throw new Error(message('Invalid interchange sample rate', 'Ungültige Abtastrate für den Austausch'));
  }
  const warnings = new Set([profile === 'edl' ? message(
    'Only cuts and supported picture dissolves on the selected lane transfer. Audio, other lanes, markers, titles, effects, compositing and retiming are omitted.',
    'Nur Schnitte und unterstützte Bildüberblendungen der gewählten Spur werden übertragen. Ton, andere Spuren, Marker, Titel, Effekte, Bildkomposition und Tempoänderungen entfallen.',
  ) : profile === 'xmeml' ? message(
    'Only picture dissolves and matching linear audio crossfades transfer. Other fades, transitions, FX, gain/pan, automation, routing, picture composition, titles, captions, take comps and transcripts are omitted. Retiming is lost.',
    'Nur Bildüberblendungen und passende lineare Audioüberblendungen werden übertragen. Andere Blenden, Übergänge, Effekte, Pegel, Panorama, Automation, Signalwege, Bildkomposition, Titel, Untertitel, Take-Auswahl, Transkripte und Tempoänderungen entfallen.',
  ) : message(
    'FX, gain/pan, automation, routing, fades, transitions, picture composition, titles, captions, take comps and transcripts are omitted. Retimed media is referenced as an ordinary clip.',
    'Effekte, Pegel, Panorama, Automation, Signalwege, Blenden, Übergänge, Bildkomposition, Titel, Untertitel, Take-Auswahl und Transkripte entfallen. Dateien mit geändertem Tempo werden als normale Clips verknüpft.',
  )]);
  const warn = (text: string) => {
    if (warnings.size < 63) warnings.add(text);
    else warnings.add(message('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
  };
  const media = new Map<string, CutMedia>();
  const cameras = new Map(videoSources(project.video).map(v => [v.id, v]));
  function item(cut: AudioSegment | VideoClip, kind: CutKind): CutItem {
    const sourceId = cut.sourceId ?? 'legacy-video';
    // Two clips may describe the same recording with different reel timecodes.
    // Do not mutate shared sources when importing, nor retarget clocks on replacement.
    const clock = cut.sourceClock?.sourceId === sourceId ? cut.sourceClock : undefined;
    const identity = JSON.stringify([kind, sourceId, clock]);
    let ref = media.get(identity);
    if (!ref) {
      const audio = kind === 'Audio' ? sources.get(sourceId) : undefined;
      const video = kind === 'Video' ? cameras.get(sourceId) : undefined;
      ref = {
        kind, key: 'source-' + media.size, name: audio?.name || video?.name || cut.name || cut.id,
        url: mediaUrl(audio?.filePath ?? video?.path), duration: audio?.duration ?? video?.duration,
        sampleRate: clock?.sampleRate ?? audio?.sampleRate, channels: audio?.channels,
        width: clock?.width, height: clock?.height,
        sourceRate: clock?.sourceRate ?? video?.frameRate, sourceStart: clock?.sourceStart,
        sourceDropFrame: clock?.sourceDropFrame, reel: clock?.reel,
      };
      media.set(identity, ref);
    }
    const name = cut.name || ref.name;
    if (!ref.url && profile !== 'edl') warn(message(
      `${name}: no linked file. Exported as a missing media reference.`,
      `${name}: Keine verknüpfte Datei. Die Quelle wird als fehlend gekennzeichnet.`,
    ));
    return {
      name, mediaKey: ref.key, startTime: cut.startTime, sourceOffset: cut.sourceOffset,
      duration: cut.duration, linkGroup: cut.linkGroup,
    };
  }
  const tracks: CutTrack[] = [];
  let longest = 0;
  const append = (name: string, kind: CutKind, clips: (AudioSegment | VideoClip)[], enabled: boolean) => {
    const lanes: CutItem[][] = [];
    const ordered = [...clips].sort((a, b) => a.startTime - b.startTime);
    let previousLane: CutItem[] | undefined, earlierEnd = 0;
    for (const [i, clip] of ordered.entries()) {
      const cut = item(clip, kind);
      if (![cut.startTime, cut.duration, cut.sourceOffset].every(Number.isFinite) ||
          cut.startTime < 0 || cut.duration < 1e-9 || cut.sourceOffset < 0 ||
          cut.startTime + cut.duration > maxSeconds || cut.sourceOffset + cut.duration > maxSeconds) {
        throw new Error(message('Invalid interchange cut', 'Ungültige Schnittzeiten für den Austausch'));
      }
      // Neither end of a two-clip transition may be covered by a third clip.
      // Keep other overlaps on their own lanes, as for the flat formats.
      const previous = ordered[i - 1];
      if (profile !== 'flat' && previousLane && previous) {
        const end = previous.startTime + previous.duration;
        if (earlierEnd <= cut.startTime + 1e-9 && (ordered[i + 1]?.startTime ?? Infinity) >= end - 1e-9) {
          const dissolve = nativeDissolve(previous, clip);
          if (dissolve && fitsDissolve(previousLane.at(-1), {...cut, dissolve})) cut.dissolve = dissolve;
        }
        earlierEnd = Math.max(earlierEnd, end);
      }
      const lane: CutItem[] | undefined = cut.dissolve ? previousLane : lanes.find(items => {
        const prev = items.at(-1)!;
        return prev.startTime + prev.duration <= cut.startTime + 1e-9;
      });
      previousLane = lane ?? [];
      if (!lane) lanes.push(previousLane);
      previousLane.push(cut);
    }
    if (lanes.length > 1 && (profile !== 'edl' || kind === 'Video')) warn(message(
      `${name}: overlapping clips are placed on separate tracks without compositing or crossfades.`,
      `${name}: Überlappende Clips werden ohne Bildkomposition oder Überblendungen auf getrennte Spuren verteilt.`,
    ));
    for (const [index, lane] of lanes.entries()) {
      const last = lane.at(-1)!;
      longest = Math.max(longest, last.startTime + last.duration);
      tracks.push({kind, enabled, name: lanes.length > 1 ? `${name} ${index + 1}` : name, clips: lane});
    }
  };

  for (const track of project.tracks) {
    if (track.kind === 'bus') continue;
    append(track.name, 'Audio', track.segments, !track.muted);
  }
  if (profile !== 'edl' && project.tracks.some(t => t.solo)) warn(message(
    'Solo audition is omitted. Stored mute and visibility are retained.',
    'Solo-Abhören entfällt. Stummschaltung und Sichtbarkeit bleiben erhalten.',
  ));
  const video = project.video;
  if (video) {
    const clips = videoClips(video);
    const layers = pictureTracks(video);
    const layerIds = new Set(layers.map(t => t.id));
    if (layerIds.size !== layers.length || clips.some(c => !layerIds.has(pictureTrackId(c)))) {
      throw new Error(message('Invalid picture track assignment', 'Ungültige Zuordnung der Bildspuren'));
    }
    // The implicit picture lane stays with its ID even after track reordering.
    for (const track of layers.reverse()) {
      append(track.name, 'Video', clips.filter(c => pictureTrackId(c) === track.id), track.visible);
    }
  }

  const floor = project.minimumDuration ?? 0;
  if (!Number.isFinite(floor) || floor < 0 || floor > maxSeconds) {
    throw new Error(message('Invalid timeline duration', 'Ungültige Dauer der Zeitleiste'));
  }
  const globalStart = project.sequenceStartSeconds ?? 0;
  if (!Number.isFinite(globalStart) || globalStart < 0 || globalStart > maxSeconds) {
    throw new Error(message('Invalid interchange time', 'Ungültige Zeitangabe für den Austausch'));
  }
  return {
    name: project.name, globalStart, frameRate: fps, sampleRate: hz, dropFrame: project.sequenceDropFrame,
    width: video?.width, height: video?.height, tracks, media: [...media.values()], warnings: [...warnings],
    duration: Math.max(floor, longest),
    markers: [
      ...(project.markers ?? []).map(m => ({name: m.name, start: m.time, duration: 0})),
      ...(project.sections ?? []).map(s => ({name: s.name, start: s.start, duration: s.end - s.start})),
    ],
  };
}
