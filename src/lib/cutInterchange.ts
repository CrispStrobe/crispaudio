import {pictureBudget} from './interchange/otioPictureLimits';
import {pictureWindow} from './interchange/otioPictureSpeed';
import {maxSpeedClips, speedWindow} from './interchange/otioSpeed';
import type { AudioSource, TimelineProject } from '../types/audio';
import type { CutItem, CutMix, CutTimeline } from './interchange/model';
import {sourceSpan} from './interchange/model';
import { validCutAudio, validCutMix } from './interchange/audioLevels';
import { projectCuts } from './interchange/projectCuts';
import { OTIO_MAX_GAIN_POINTS, otioAudioWarnings } from './interchange/readOtio';

const common = () => ({ metadata: {}, effects: [], markers: [], enabled: true });
const maxSeconds = 7 * 24 * 3600;

/** Keep Clip.1 for older consumers. Clip.2 selects one entry from a media map. */
export function cutInterchange(
  project: TimelineProject,
  sources: Map<string, AudioSource>,
  schema: 'Clip.1' | 'Clip.2' = 'Clip.1',
  language: 'en' | 'de' = 'en',
  originalSpeed = false,
) {
  return writeOtio(projectCuts(project, sources, language, 'flat', originalSpeed), schema, language);
}

export function writeOtio(cuts: CutTimeline, schema: 'Clip.1' | 'Clip.2', language: 'en' | 'de') {
  const message = (en: string, de: string) => language === 'de' ? de : en;
  const fps = cuts.frameRate!, hz = cuts.sampleRate!;
  const media = new Map(cuts.media.map(m => [m.key, m]));
  let audioClips = 0, mixTracks = 0, gainPoints = 0, speeds = 0, pictures = 0, freezes = 0, reverses = 0;
  const chargePicture = pictureBudget();
  function limit(): never {
    throw new Error(message('This edit exceeds OTIO import limits. Count gaps as items and each offline clip as a reference.',
      'Der Schnitt überschreitet die OTIO-Importgrenzen. Pausen zählen als Elemente und Offline-Clips jeweils als eigene Referenz.'));
  }
  if (cuts.tracks.length > 128 || cuts.markers.length > 2000 || cuts.media.length > 512) limit();
  let items = 0, offline = 0;
  const references = new Set<string>();
  function invalidAudio(name: string): never {
    throw new Error(name + ' · ' + message('Invalid OTIO audio settings.', 'Ungültige OTIO-Toneinstellungen.'));
  }
  // RationalTime.value can be fractional. Preserve off-grid trims and remove
  // arithmetic noise only when the position is already on a frame or sample.
  const time = (seconds: number, rate: number) => {
    const units = seconds * rate;
    if (!Number.isFinite(rate) || rate < 1 || rate > 1e9 || !Number.isFinite(units) || Math.abs(seconds) > maxSeconds) {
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
  const markers = cuts.markers.map(m => {
    if (m.start < 0 || m.duration < 0 || m.start + m.duration > maxSeconds) {
      throw new Error(message('Invalid timeline marker', 'Ungültiger Timeline-Marker'));
    }
    return marker(m.name, m.start, m.duration);
  });

  const clipItem = (cut: CutItem, rate: number, sound: boolean) => {
    const source = media.get(cut.mediaKey)!;
    if (source.url) references.add(cut.mediaKey);
    else offline++;
    if (references.size + offline > 512) limit();
    const {url: target, sourceStart, sourceRate, sourceDropFrame, reel} = source;
    const clock = source.kind === 'Audio' ? source.sampleRate ?? rate : sourceRate ?? rate;
    const start = sourceStart ?? 0;
    const available = (cut.speed !== undefined || sourceStart !== undefined) && source.duration !== undefined
      ? range(start, source.duration, clock) : null;
    const reference = {
      metadata: {crispaudio: {
        reel, source_rate: sourceRate, drop_frame: sourceDropFrame, sample_rate: source.sampleRate,
        channels: source.channels, width: source.width, height: source.height,
      }},
      name: source.name, available_range: available,
      ...(target ? { OTIO_SCHEMA: 'ExternalReference.1', target_url: target } : { OTIO_SCHEMA: 'MissingReference.1' }),
    };
    // Version 1 stores seconds and linear gain factors. Keep native metadata
    // separate from OTIO effects so readers never apply a guessed effect.
    const {audio, sourceOffset, duration, linkGroup} = cut;
    if (audio !== undefined) {
      if (!sound || source.kind !== 'Audio' || !validCutAudio(audio, duration)) invalidAudio(cut.name);
      audioClips++;
    }
    if (cut.speed !== undefined) {
      if (sound) {
        if (source.kind !== 'Audio' || !source.sampleRate) throw new Error('otio.speedChanged');
        speedWindow(cut, source.sampleRate);
        speeds++;
      } else {
        const span = pictureWindow(cut, source, fps);
        if (!target || !chargePicture(span)) throw new Error('otio.pictureSpeedLimit');
        pictures++;
        if (cut.speed === 0) freezes++;
        if (cut.speed < 0) reverses++;
      }
      if (pictures + speeds > maxSpeedClips) throw new Error('otio.speedChanged');
      if (source.duration !== undefined && cut.sourceOffset + sourceSpan(duration, cut.speed, clock) > source.duration + 1e-9) {
        throw new Error('otio.speedMedia');
      }
    }
    const sourceRange = range(cut.sourceOffset + (available ? start : 0), cut.duration, clock);
    if (cut.speed !== undefined && available) {
      // Preserve a fractional origin even when adding a short trim to a
      // multi-hour clock. Add the verified trim in whole source samples.
      sourceRange.start_time.value = available.start_time.value + Math.round(cut.sourceOffset * clock);
      // Canonical exports name the first displayed (highest) source frame.
      if (cut.speed < 0) sourceRange.start_time.value += Math.round(sourceSpan(cut.duration, cut.speed, clock) * clock) - 1;
    }
    const effect = cut.speed === 0 ? 'FreezeFrame' : 'LinearTimeWarp';
    return {
      ...common(), OTIO_SCHEMA: schema, name: cut.name,
      ...(cut.speed !== undefined && {effects: [{
        OTIO_SCHEMA: effect + '.1', enabled: true, name: '', effect_name: effect, metadata: {},
        time_scalar: cut.speed,
      }]}),
      metadata: audio || linkGroup ? {crispaudio: {
        ...(linkGroup && {link_group: linkGroup}),
        ...(audio && {audio: {
          version: 1, sourceOffset, duration, gain: audio.gain,
          fadeInDuration: audio.fadeInDuration, fadeOutDuration: audio.fadeOutDuration,
          fadeInCurve: audio.fadeInCurve, fadeOutCurve: audio.fadeOutCurve,
        }}),
      }} : {},
      source_range: sourceRange,
      ...(schema === 'Clip.2'
        ? { active_media_reference_key: 'DEFAULT_MEDIA', media_references: { DEFAULT_MEDIA: reference } }
        : { media_reference: reference }),
    };
  };
  type Item = ReturnType<typeof gap> | ReturnType<typeof clipItem>;
  const tracks: {
    kind: 'Audio' | 'Video'; name: string; enabled: boolean; children: Item[]; OTIO_SCHEMA: string; source_range: null;
    metadata: {crispaudio?: {mix: CutMix & {version: number; placements?: number[][]}}};
  }[] = [];
  let longest = 0;
  let lastTrack = 0;
  for (const {kind, enabled, name, clips, mix} of cuts.tracks) {
    const rate = kind === 'Audio' ? hz : fps;
    let cursor = 0;
    const children: Item[] = [];
    for (const cut of clips) {
      if (cut.startTime > cursor + 1e-9) children.push(gap(cut.startTime - cursor, rate));
      if (items + children.length >= 10000) limit();
      children.push(clipItem(cut, rate, kind === 'Audio'));
      cursor = cut.startTime + cut.duration;
    }
    items += children.length;
    if (cursor > longest) {
      longest = cursor;
      lastTrack = tracks.length;
    }
    if (mix !== undefined) {
      if (kind !== 'Audio' || !validCutMix(mix)) invalidAudio(name);
      gainPoints += mix.automation.length;
      if (gainPoints > OTIO_MAX_GAIN_POINTS) throw new Error(message(
        'CrispAudio exports up to 50,000 gain points per OTIO file.',
        'CrispAudio exportiert bis zu 50.000 Pegelpunkte pro OTIO-Datei.'));
      mixTracks++;
    }
    const metadata = mix ? {crispaudio: {mix: {
      version: 1, volume: mix.volume, automation: structuredClone(mix.automation),
      ...(mix.automation.length > 0 && {placements: clips.map(c => [c.startTime, c.sourceOffset, c.duration])}),
    }}} : {};
    tracks.push({...common(), metadata, enabled, OTIO_SCHEMA: 'Track.1', kind, name, source_range: null, children});
  }

  // One trailing gap is enough to extend the whole stack to its canvas floor.
  const floor = cuts.duration;
  if (tracks.length && floor > longest + 1e-9) {
    if (items === 10000) limit();
    const track = tracks[lastTrack];
    track.children.push(gap(floor - longest, track.kind === 'Audio' ? hz : fps));
  }
  // An external adapter can strip item metadata and leave timeline metadata
  // intact. Carry counts for an advisory comparison on return.
  const hasAudioSettings = audioClips + mixTracks > 0;
  const notices = hasAudioSettings ? otioAudioWarnings(language, cuts.warnings) : cuts.warnings;
  return {
    warnings: notices,
    document: {
      OTIO_SCHEMA: 'Timeline.1', name: cuts.name,
      metadata: {crispaudio: {
        cut_only: !hasAudioSettings && !speeds && !pictures, warnings: notices, drop_frame: cuts.dropFrame,
        ...(speeds && {audio_speed_clips: speeds}),
        ...(pictures && {picture_speed_clips: pictures, picture_freeze_clips: freezes}),
        ...(reverses && {picture_reverse_clips: reverses, picture_reverse_anchor: 'first-displayed-frame'}),
        ...(hasAudioSettings && {audio_settings: {version: 1, clips: audioClips, tracks: mixTracks, points: gainPoints}}),
      }},
      global_start_time: time(cuts.globalStart, fps),
      tracks: { ...common(), OTIO_SCHEMA: 'Stack.1', name: 'Tracks', source_range: null, markers, children: tracks },
    },
  };
}
