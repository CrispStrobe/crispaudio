import type { AudioSource, TimelineProject } from '../types/audio';
import { clipSource, videoClips } from './videoEditing';
import { pictureTrackId, pictureTracks } from './pictureComposition';

type Cut = {
  id: string;
  name?: string;
  startTime: number;
  duration: number;
  sourceOffset: number;
  linkGroup?: string;
  source?: { path?: string; name?: string; rate?: number };
};

// Escape each native path component exactly once, including literal % sequences.
// A drive's colon and a UNC server identify the file system, not the file name.
function mediaUrl(path?: string): string | undefined {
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

const common = () => ({ metadata: {}, effects: [], markers: [], enabled: true });
const maxSeconds = 7 * 24 * 3600;

/** Keep Clip.1 for older consumers. Clip.2 selects one entry from a media map. */
export function cutInterchange(
  project: TimelineProject,
  sources: Map<string, AudioSource>,
  schema: 'Clip.1' | 'Clip.2' = 'Clip.1',
  language: 'en' | 'de' = 'en',
) {
  const message = (en: string, de: string) => language === 'de' ? de : en;
  const fps = project.frameRate ?? 25;
  const hz = project.sampleRate;
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new Error(message('Invalid interchange frame rate', 'Ungültige Bildrate für den Austausch'));
  }
  if (!Number.isSafeInteger(hz) || hz <= 0) {
    throw new Error(message('Invalid interchange sample rate', 'Ungültige Abtastrate für den Austausch'));
  }
  const warnings = new Set([message(
    'FX, gain/pan, automation, routing, fades, transitions, picture composition, titles, captions, take comps and transcripts are omitted. Retimed media is referenced as an ordinary clip.',
    'Effekte, Pegel, Panorama, Automation, Signalwege, Blenden, Übergänge, Bildkomposition, Titel, Untertitel, Take-Auswahl und Transkripte entfallen. Dateien mit geändertem Tempo werden als normale Clips verknüpft.',
  )]);
  // RationalTime.value can be fractional. Preserve off-grid trims and remove
  // arithmetic noise only when the position is already on a frame or sample.
  const time = (seconds: number, rate: number) => {
    const units = seconds * rate;
    if (!Number.isFinite(rate) || rate < 1 || rate > 1e9 || !Number.isFinite(units) || units < 0 || seconds > maxSeconds) {
      throw new Error(message('Invalid interchange time', 'Ungültige Zeitangabe für den Austausch'));
    }
    const nearest = Math.round(units);
    const value = nearest && Math.abs(units - nearest) <= Math.max(1e-7, units * Number.EPSILON * 4) ? nearest : units;
    return { OTIO_SCHEMA: 'RationalTime.1', rate, value };
  };
  const range = (start: number, duration: number, rate: number) => ({
    OTIO_SCHEMA: 'TimeRange.1', start_time: time(start, rate), duration: time(duration, rate),
  });
  const gap = (duration: number, rate: number) => ({
    ...common(), OTIO_SCHEMA: 'Gap.1', name: 'Gap', source_range: range(0, duration, rate),
  });
  const marker = (name: string, start: number, duration: number) => ({
    OTIO_SCHEMA: 'Marker.2', name, color: duration ? 'BLUE' : 'GREEN',
    metadata: {}, marked_range: range(start, duration, hz),
  });
  const markers = [
    ...(project.markers ?? []).map(m => marker(m.name, m.time, 0)),
    ...(project.sections ?? []).map(s => marker(s.name, s.start, s.end - s.start)),
  ];

  const clipItem = (cut: Cut, rate: number) => {
    const target = mediaUrl(cut.source?.path);
    const name = cut.name || cut.source?.name || cut.id;
    if (!target) warnings.add(message(
      `${name}: no linked file. Exported as a missing media reference.`,
      `${name}: Keine verknüpfte Datei. Die Quelle wird als fehlend gekennzeichnet.`,
    ));
    const reference = {
      metadata: {}, name: cut.source?.name ?? '', available_range: null,
      ...(target ? { OTIO_SCHEMA: 'ExternalReference.1', target_url: target } : { OTIO_SCHEMA: 'MissingReference.1' }),
    };
    return {
      ...common(), OTIO_SCHEMA: schema, name,
      metadata: cut.linkGroup ? { crispaudio: { link_group: cut.linkGroup } } : {},
      source_range: range(cut.sourceOffset, cut.duration, cut.source?.rate ?? rate),
      ...(schema === 'Clip.2'
        ? { active_media_reference_key: 'DEFAULT_MEDIA', media_references: { DEFAULT_MEDIA: reference } }
        : { media_reference: reference }),
    };
  };
  type Item = ReturnType<typeof gap> | ReturnType<typeof clipItem>;
  const tracks: { kind: 'Audio' | 'Video'; name: string; enabled: boolean; children: Item[]; OTIO_SCHEMA: string; source_range: null }[] = [];
  let longest = 0;
  let lastTrack = 0;
  const append = (name: string, kind: 'Audio' | 'Video', cuts: Cut[], enabled: boolean) => {
    const rate = kind === 'Audio' ? hz : fps;
    const lanes: Cut[][] = [];
    for (const cut of cuts.sort((a, b) => a.startTime - b.startTime)) {
      if (![cut.startTime, cut.duration, cut.sourceOffset].every(Number.isFinite) ||
          cut.startTime < 0 || cut.duration < 1e-9 || cut.sourceOffset < 0 ||
          cut.startTime + cut.duration > maxSeconds || cut.sourceOffset + cut.duration > maxSeconds) {
        throw new Error(message('Invalid interchange cut', 'Ungültige Schnittzeiten für den Austausch'));
      }
      const lane = lanes.find(items => {
        const prev = items.at(-1)!;
        return prev.startTime + prev.duration <= cut.startTime + 1e-9;
      });
      if (lane) lane.push(cut);
      else lanes.push([cut]);
    }
    if (lanes.length > 1) warnings.add(message(
      `${name}: overlapping clips are placed on separate tracks without compositing or crossfades.`,
      `${name}: Überlappende Clips werden ohne Bildkomposition oder Überblendungen auf getrennte Spuren verteilt.`,
    ));
    for (const [index, lane] of lanes.entries()) {
      let cursor = 0;
      const children: Item[] = [];
      for (const cut of lane) {
        if (cut.startTime > cursor + 1e-9) children.push(gap(cut.startTime - cursor, rate));
        children.push(clipItem(cut, rate));
        cursor = cut.startTime + cut.duration;
      }
      if (cursor > longest) {
        longest = cursor;
        lastTrack = tracks.length;
      }
      tracks.push({
        ...common(), enabled, OTIO_SCHEMA: 'Track.1', kind,
        name: lanes.length > 1 ? `${name} ${index + 1}` : name, source_range: null, children,
      });
    }
  };

  for (const track of project.tracks) {
    if (track.kind === 'bus') continue;
    append(track.name, 'Audio', track.segments.map(cut => {
      const source = sources.get(cut.sourceId);
      return { ...cut, source: { name: source?.name, path: source?.filePath, rate: source?.sampleRate } };
    }), !track.muted);
  }
  if (project.tracks.some(t => t.solo)) warnings.add(message(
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
    // CrispAudio lists the foreground first. OTIO paints the background first.
    // The implicit picture lane stays with its ID even after track reordering.
    for (const track of layers.reverse()) {
      append(track.name, 'Video', clips.filter(c => pictureTrackId(c) === track.id).map(cut => {
        const source = clipSource(video, cut);
        return { ...cut, source: { name: source?.name, path: source?.path, rate: source?.frameRate } };
      }), track.visible);
    }
  }

  // One trailing gap is enough to extend the whole stack to its canvas floor.
  const floor = project.minimumDuration ?? 0;
  if (!Number.isFinite(floor) || floor < 0 || floor > maxSeconds) {
    throw new Error(message('Invalid timeline duration', 'Ungültige Dauer der Zeitleiste'));
  }
  if (tracks.length && floor > longest + 1e-9) {
    const track = tracks[lastTrack];
    track.children.push(gap(floor - longest, track.kind === 'Audio' ? hz : fps));
  }
  const notices = [...warnings];
  return {
    warnings: notices,
    document: {
      OTIO_SCHEMA: 'Timeline.1', name: project.name,
      metadata: { crispaudio: { cut_only: true, warnings: notices } },
      global_start_time: time(project.sequenceStartSeconds ?? 0, fps),
      tracks: { ...common(), OTIO_SCHEMA: 'Stack.1', name: 'Tracks', source_range: null, markers, children: tracks },
    },
  };
}
