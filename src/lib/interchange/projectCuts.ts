import {isOtioPictureRate} from './projectClock';
import {cameraDuration, originalPictureClip} from './otioPictureSpeed';
import {originalSpeedClip} from './otioSpeed';
import {pcmLink} from '../pcmLinks';
import type {AudioSegment, AudioSource, TimelineProject, VideoClip} from '../../types/audio';
import {videoClips, videoSources} from '../videoEditing';
import {pictureTrackId, pictureTracks} from '../pictureComposition';
import type {CutAudio, CutItem, CutKind, CutMedia, CutMix, CutTimeline, CutTrack} from './model';
import {sourceSpan} from './model';
import {validCutAudio, validCutMix} from './audioLevels';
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
  profile: 'flat' | 'xmeml' | 'edl' | 'aaf' | 'fcpxmlCaptions' = 'flat', originalSpeed = false,
  generated?: ReadonlyMap<string, Pick<AudioSource, 'name' | 'filePath' | 'duration' | 'sampleRate' | 'channels'>>,
  separateOriginals = false,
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
  ) : profile === 'fcpxmlCaptions' ? message(
    'Effects, pan, track fades, routing, master processing, picture composition, titles, take comps, transcripts and retiming are omitted.',
    'Effekte, Panorama, Spurblenden, Signalwege, Master-Bearbeitung, Bildkomposition, Titel, Take-Auswahl, Transkripte und Tempoänderungen entfallen.',
  ) : separateOriginals ? message(
    'Play Timeline and Originals separately. Originals keeps the trims without live effects or routing. Take comps and transcripts are omitted.',
    'Timeline und Originals getrennt abspielen. Originals enthält die Schnitte ohne Live-Effekte und Signalwege. Take-Auswahl und Transkripte entfallen.',
  ) : generated?.size ? message(
    'The render WAVs include the selected effects and routing. Original tracks contain full recordings. Check their mute switches in the receiving editor to avoid doubled audio. Take comps and transcripts are omitted.',
    'Die Render-WAVs enthalten die gewählten Effekte und Signalwege. Die Originalspuren enthalten vollständige Aufnahmen. Stummschaltung im Zielprogramm prüfen, um doppelten Ton zu vermeiden. Take-Auswahl und Transkripte entfallen.',
  ) : message(
    'Effects, pan, track fades, routing, master processing, picture composition, titles, captions, take comps and transcripts are omitted. Retiming is lost.',
    'Effekte, Panorama, Spurblenden, Signalwege, Master-Bearbeitung, Bildkomposition, Titel, Untertitel, Take-Auswahl, Transkripte und Tempoänderungen entfallen.',
  )]);
  if (originalSpeed) {
    if (profile !== 'flat') throw new Error('otio.speedChanged');
    warnings.clear();
    warnings.add(message(
      'OTIO references the original recordings with editable timing effects. Verify speed and pitch in the receiving editor. Other effects, routing, master processing, picture composition, titles, captions and transcripts are omitted.',
      'OTIO verweist mit bearbeitbaren Zeiteffekten auf die Originalaufnahmen. Tempo und Tonhöhe im Zielprogramm prüfen. Andere Effekte, Signalwege, Master-Bearbeitung, Bildkomposition, Titel, Untertitel und Transkripte entfallen.',
    ));
  } else if (profile !== 'edl' && project.tracks.some(t => t.segments.some(c => c.retime))) {
    warnings.add(message(
      'Retimed clips use the rendered recording at normal speed. Save unlinked WAV copies and relink these in the receiving editor. Selecting the original instead changes playback.',
      'Clips mit geändertem Tempo nutzen die gerenderte Aufnahme bei normaler Geschwindigkeit. Unverknüpfte WAV-Kopien speichern und im Zielprogramm zuordnen. Mit dem Original ändert sich die Wiedergabe.',
    ));
  }
  const warn = (text: string) => {
    if (warnings.size < 63) warnings.add(text);
    else warnings.add(message('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
  };
  if (profile !== 'edl') {
    if (separateOriginals && profile === 'xmeml') warn(message(
      'Timeline renders fades. Originals preserves compatible linear crossfades.',
      'Timeline rendert Blenden. Originals erhält kompatible lineare Überblendungen.',
    ));
    else if (profile === 'xmeml') warn(message(
      'Only picture dissolves and matching linear audio crossfades transfer as transitions.',
      'Nur Bildüberblendungen und passende lineare Audioüberblendungen werden als Übergänge übernommen.',
    ));
    else if (!separateOriginals) warn(message('Picture transitions and transition links are omitted. Check overlapping clips.',
      'Bildübergänge und Übergangsverknüpfungen entfallen. Überlappende Clips prüfen.'));
    for (const t of project.tracks) {
      if (t.kind === 'bus') continue;
      const losses = [
        t.pan && message('pan', 'Panorama'),
        t.panAutomation?.length && message('pan automation', 'Panorama-Automation'),
        (t.fadeInDuration || t.fadeOutDuration) && message('track fades', 'Spurblenden'),
        (t.ducking || t.sends?.length || (t.output && t.output !== 'master')) && message('ducking or routing', 'Ducking oder Signalwege'),
        [t, ...t.segments].some(c => c.effects?.some(e => e.enabled && e.automation) ||
          c.nativeEffects?.some(e => e.enabled && !e.bypass && e.parameterAutomation)) && message('effect automation', 'Effektautomation'),
      ].filter(Boolean);
      if (losses.length) warn(t.name + message(' · omitted ', ' · entfällt ') + losses.join(', ') + '.');
    }
  }
  const media = new Map<string, CutMedia>();
  const cameras = new Map(videoSources(project.video).map(v => [v.id, v]));
  function item(cut: AudioSegment | VideoClip, kind: CutKind, enabled: boolean): CutItem {
    const speed = originalSpeed && cut.retime
      ? cut.retime.rate * (kind === 'Video' && cut.retime.reverse ? -1 : 1) : undefined;
    if (speed !== undefined) cut = kind === 'Audio' ? originalSpeedClip(cut as AudioSegment, sources)
      : originalPictureClip(cut as VideoClip, cameras, fps);
    const sourceId = cut.sourceId ?? 'legacy-video';
    // Two clips may describe the same recording with different reel timecodes.
    // Do not mutate shared sources when importing, nor retarget clocks on replacement.
    const clock = cut.sourceClock?.sourceId === sourceId ? cut.sourceClock : undefined;
    const identity = JSON.stringify([kind, sourceId, clock]);
    let ref = media.get(identity);
    if (!ref) {
      const audio = kind === 'Audio' ? sources.get(sourceId) ?? generated?.get(sourceId) : undefined;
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
    if (profile === 'flat' && kind === 'Video' && ref.duration !== undefined &&
        clock?.sourceRate && isOtioPictureRate(clock.sourceRate)) {
      // Restore clears the effect but keeps the camera clock. FFprobe can
      // round EOF down a fraction of a microsecond below the last frame.
      // Leave ordinary subframe cuts and the project's media untouched.
      const boundary = cameraDuration(ref.duration, clock.sourceRate);
      if (speed !== undefined || (boundary > ref.duration && Math.abs(cut.sourceOffset + cut.duration - boundary) <= 1e-9)) {
        ref.duration = boundary;
      }
    }
    // Only the desktop AAF review can request an original again and
    // verify its full PCM identity. A ZIP member is not a standalone WAV.
    if (profile === 'aaf' && enabled && kind === 'Audio' && !ref.url && !ref.pcmLink) {
      const audio = sources.get(sourceId);
      if (audio?.regions && !audio.filePath && audio.regions.otiozMember === undefined &&
          audio.regions.wav.codec === 1 && ref.sampleRate === audio.sampleRate) {
        ref.pcmLink = pcmLink(audio);
      }
    }
    const name = cut.name || ref.name;
    if (!ref.url && profile !== 'aaf' && profile !== 'edl') warn(message(
      `${name}: no linked file. Exported as a missing media reference.`,
      `${name}: Keine verknüpfte Datei. Die Quelle wird als fehlend gekennzeichnet.`,
    ));
    let audio: CutAudio | undefined;
    if (kind === 'Audio' && profile !== 'edl') {
      const s = cut as AudioSegment;
      const level = {
        gain: s.gain ?? 1, fadeInDuration: s.fadeInDuration ?? 0, fadeOutDuration: s.fadeOutDuration ?? 0,
        fadeInCurve: s.fadeInCurve ?? 'linear', fadeOutCurve: s.fadeOutCurve ?? 'linear',
      };
      // A native split can leave a fade longer than the visible window.
      // Shortening the ramp would change its slope. Keep the other edge.
      for (const side of ['fadeInDuration', 'fadeOutDuration'] as const) {
        if (Number.isFinite(level[side]) && level[side] > cut.duration + 1e-9) {
          warn(name + (side === 'fadeInDuration'
            ? message(' · Fade-in exceeds the trimmed clip and is omitted.',
              ' · Die Einblendung ist länger als der gekürzte Clip und entfällt.')
            : message(' · Fade-out exceeds the trimmed clip and is omitted.',
              ' · Die Ausblendung ist länger als der gekürzte Clip und entfällt.')));
          level[side] = 0;
        }
      }
      if (!validCutAudio(level, cut.duration)) {
        throw new Error(name + message(' · Invalid clip gain or fade.', ' · Ungültiger Clip-Pegel oder ungültige Blende.'));
      }
      if (level.gain !== 1 || level.fadeInDuration || level.fadeOutDuration) audio = level;
    }
    return {
      ...(audio && {audio}), ...(speed !== undefined && {speed}),
      name, mediaKey: ref.key, startTime: cut.startTime, sourceOffset: cut.sourceOffset,
      duration: cut.duration, linkGroup: cut.linkGroup,
    };
  }
  const tracks: CutTrack[] = [];
  let longest = 0;
  const append = (name: string, kind: CutKind, clips: (AudioSegment | VideoClip)[], enabled: boolean, mix?: CutMix) => {
    const lanes: CutItem[][] = [];
    const ordered = [...clips].sort((a, b) => a.startTime - b.startTime);
    let previousLane: CutItem[] | undefined, earlierEnd = 0;
    for (const [i, clip] of ordered.entries()) {
      const cut = item(clip, kind, enabled);
      if (![cut.startTime, cut.duration, cut.sourceOffset].every(Number.isFinite) ||
          cut.startTime < 0 || cut.duration < 1e-9 || cut.sourceOffset < 0 ||
          cut.startTime + cut.duration > maxSeconds || cut.sourceOffset + sourceSpan(cut.duration, cut.speed, fps) > maxSeconds) {
        throw new Error(message('Invalid interchange cut', 'Ungültige Schnittzeiten für den Austausch'));
      }
      // Neither end of a two-clip transition may be covered by a third clip.
      // Keep other overlaps on their own lanes, as for the flat formats.
      const previous = ordered[i - 1];
      if ((profile === 'xmeml' || profile === 'edl') && previousLane && previous) {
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
      `${name}: overlapping clips are placed on separate tracks. Check the mix and picture order.`,
      `${name}: Überlappende Clips liegen auf getrennten Spuren. Mischung und Bildreihenfolge prüfen.`,
    ));
    for (const [index, lane] of lanes.entries()) {
      // A matched xmeml transition owns exactly one fade at each adjoining edge.
      // Keep the independent outer edges and the static clip gains.
      if (kind === 'Audio' && profile === 'xmeml') {
        for (const [i, c] of lane.entries()) {
          if (!c.audio) continue;
          if (c.dissolve) c.audio.fadeInDuration = 0;
          if (lane[i + 1]?.dissolve) c.audio.fadeOutDuration = 0;
          if (c.audio.gain === 1 && !c.audio.fadeInDuration && !c.audio.fadeOutDuration) delete c.audio;
        }
      }
      const last = lane.at(-1)!;
      longest = Math.max(longest, last.startTime + last.duration);
      tracks.push({kind, enabled, ...(mix && {mix}), name: lanes.length > 1 ? `${name} ${index + 1}` : name, clips: lane});
    }
  };

  for (const track of project.tracks) {
    if (track.kind === 'bus') continue;
    let mix: CutMix | undefined;
    if (profile !== 'edl' && track.segments.length && ((track.volume ?? 1) !== 1 || track.automation?.length)) {
      const candidate = {volume: track.volume ?? 1, automation: track.automation ?? []};
      if (validCutMix(candidate)) mix = candidate;
      else warn(track.name + message(' · Track level and automation omitted. Check gain, point order and the 10,000 point limit.',
        ' · Spurpegel und Automation entfallen. Pegel, Reihenfolge und Grenze von 10.000 Punkten prüfen.'));
    }
    append(track.name, 'Audio', track.segments, !track.muted, mix);
  }
  if (profile !== 'edl' && project.tracks.some(t => t.solo)) warn(message(
    'Solo audition is omitted. Stored mute and visibility are retained.',
    'Solo-Abhören entfällt. Stummschaltung und Sichtbarkeit bleiben erhalten.',
  ));
  const video = project.video;
  if (video) {
    const clips = videoClips(video);
    if (originalSpeed && clips.some(c => c.retime?.rate === 0)) warn(message(
      'Check that each FreezeFrame holds the selected camera frame for the full clip.',
      'Prüfen, ob jeder FreezeFrame-Effekt das gewählte Kamerabild für die gesamte Clipdauer hält.',
    ));
    if (clips.some(c => c.retime) && profile === 'flat') warn(originalSpeed ? message(
      'Picture speed references the camera originals. Check the files, frame selection and sound sync in the receiving editor.',
      'Bildtempo verweist auf die Kameraoriginale. Dateien, Bildauswahl und Tonsynchronität im Zielprogramm prüfen.',
    ) : message(
      'Play the rendered picture files at normal speed. Replacing them with camera originals changes timing.',
      'Gerenderte Bilddateien bei normaler Geschwindigkeit abspielen. Kameraoriginale ändern das Timing.',
    ));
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

  // Captions are private text. Only the explicit, single-document
  // FCPXML option may include the visible lane. Omit IDs and word data.
  let captions: CutTimeline['captions'];
  if (profile === 'fcpxmlCaptions') {
    const lane = video?.captions;
    if (!lane?.visible || !lane.cues.length || lane.cues.length > 10000) throw new Error('otio.captionUnavailable');
    captions = lane.cues.map(({start, end, text}) => ({start, end, text})).sort((a, b) => a.start - b.start);
    for (const {end} of captions) longest = Math.max(longest, end);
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
    duration: Math.max(floor, longest), ...(captions && {captions, captionRole: video?.captions?.fcpxRole}),
    markers: [
      ...(project.markers ?? []).map(m => ({name: m.name, start: m.time, duration: 0})),
      ...(project.sections ?? []).map(s => ({name: s.name, start: s.start, duration: s.end - s.start})),
    ],
  };
}
