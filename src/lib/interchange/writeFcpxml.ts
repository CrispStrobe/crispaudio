import type {CutCaption, CutItem, CutMedia, CutTimeline, CutTrack} from './model';
import {validCaptions} from './fcpxmlCaptions';
import {fcpxTime} from './fcpxmlTime';
import {writeFcpxVolume} from './fcpxmlLevels';
import {mixLossWarnings} from './audioLevels';
import {supportsDropFrame, xmemlRate} from './xmemlTime';

const limitSeconds = 7 * 86400;
const epsilon = 1e-9;
interface Entry {
  clip: CutItem;
  track: CutTrack;
  source: CutMedia;
  lane: number;
  audio?: Entry;
  combined?: boolean;
}
interface Anchor {
  record: number;
  local: number;
  duration: number;
  entry?: Entry;
  connected: Entry[];
  captions?: CutCaption[];
  markers: CutTimeline['markers'];
}

// A split edit in one asset can move either end of the sound trim while
// retaining sync. A slipped take or a separate recording needs its own lane.
function pairMedia(group: Entry[]) {
  const video = group.find(e => e.track.kind === 'Video');
  const audio = group.find(e => e.track.kind === 'Audio');
  if (!video || !audio || group.length !== 2 || !video.source.url ||
      video.source.url !== audio.source.url || video.track.enabled !== audio.track.enabled ||
      video.clip.name !== audio.clip.name || video.source.reel !== audio.source.reel ||
      video.source.sourceDropFrame !== audio.source.sourceDropFrame ||
      (video.source.sourceRate ?? 0) !== (audio.source.sourceRate ?? 0) ||
      Math.abs((video.source.sourceStart ?? 0) - (audio.source.sourceStart ?? 0)) > epsilon ||
      Math.abs((video.source.duration ?? 0) - (audio.source.duration ?? 0)) > epsilon ||
      Math.abs((video.clip.startTime - audio.clip.startTime) -
        (video.clip.sourceOffset - audio.clip.sourceOffset)) > epsilon) return false;
  video.audio = audio;
  audio.combined = true;
  return true;
}

/** FCPXML 1.10. Offset is on the immediate parent's clock. A child can
 * extend past its anchor, so splitting it at every picture cut loses edits.
 * https://developer.apple.com/documentation/professional-video-applications/timing-attributes */
export function writeFcpxml(cuts: CutTimeline, language: 'en' | 'de' = 'en') {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  const warnings = new Set<string>();
  const warn = (en: string, de: string) => {
    if (warnings.size < 63) warnings.add(tr(en, de));
    else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
  };
  for (const message of mixLossWarnings(cuts, 'FCPXML', language)) warn(message, message);
  for (const message of cuts.warnings) warn(message, message);
  let context = '';
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function limit(): never {
    return fail('This edit exceeds FCPXML limits.', 'Der Schnitt überschreitet die FCPXML-Grenzen.');
  }
  function attr(value: string, max = 512) {
    if (value.length > max) limit();
    if (/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value)) {
      fail('Invalid XML character.', 'Ungültiges XML-Zeichen.');
    }
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
  }
  function positive(n: number) {
    if (!Number.isSafeInteger(n) || n < 1) fail('Invalid media properties.', 'Ungültige Medieneigenschaften.');
    return n;
  }
  function validTime(n: number) {
    if (!Number.isFinite(n) || n < 0 || n > limitSeconds) fail('Invalid FCPXML time.', 'Ungültige FCPXML-Zeit.');
    return n;
  }
  function rate(n?: number, drop?: boolean) {
    if (n !== undefined && (!drop || supportsDropFrame(n))) {
      try { return xmemlRate(n).fps; } catch { /* Report with context below. */ }
    }
    return fail('Invalid frame rate or drop-frame flag.', 'Ungültige Bildrate oder Drop-Frame-Angabe.');
  }
  function onGrid(time: number, fps: number) {
    return Math.abs(Math.round(time * fps) / fps - time) <= epsilon;
  }

  if (cuts.tracks.length > 128 || cuts.media.length > 512 || cuts.markers.length > 2000) limit();
  const fps = rate(cuts.frameRate, cuts.dropFrame);
  const hz = cuts.sampleRate ?? 48000;
  if (![32000, 44100, 48000, 88200, 96000, 176400, 192000].includes(hz)) {
    fail('Unsupported sequence sample rate.', 'Nicht unterstützte Abtastrate der Sequenz.');
  }
  const origin = validTime(cuts.globalStart);
  if (!onGrid(origin, fps)) warn('Check the off-frame timecode origin in Final Cut.', 'Timecode-Start zwischen Bildern in Final Cut prüfen.');
  const length = validTime(cuts.duration);
  const duration = onGrid(length, fps) ? length : validTime(Math.ceil(length * fps) / fps);
  if (duration !== length) warn('The storyline ends at the next frame. Audio boundaries stay unchanged.',
    'Die Handlung endet am nächsten Bild. Audiogrenzen bleiben unverändert.');
  const media = new Map<string, CutMedia>();
  for (const source of cuts.media) {
    if (media.has(source.key)) fail('Duplicate media key.', 'Doppelter Medienschlüssel.');
    media.set(source.key, source);
  }
  const video = cuts.tracks.filter(t => t.kind === 'Video' && t.clips.length);
  // An enabled gap gives all connected items a live anchor when the
  // background picture track itself is hidden.
  const primary = video[0]?.enabled ? video[0] : undefined;
  const groups = new Map<string, Entry[]>();
  const entries: Entry[] = [];
  const ends = new Map<string, number>();
  let audioLane = 0;
  for (const track of cuts.tracks) {
    if (!track.clips.length) continue;
    const lane = track.kind === 'Audio' ? --audioLane : video.indexOf(track) + (primary ? 0 : 1);
    let last = 0;
    for (const clip of track.clips) {
      if (entries.length >= 10000) limit();
      context = clip.name + ' · ';
      const source = media.get(clip.mediaKey);
      if (clip.speed !== undefined) fail('Render speed changes to WAV before exporting.',
        'Tempoänderungen vor dem Export als WAV rendern.');
      if (!source || source.kind !== track.kind) fail('Missing or mismatched source.', 'Fehlende oder falsche Quelle.');
      if ((clip.audio || clip.xmlGain) && track.kind !== 'Audio') fail('Clip gain requires audio.', 'Ein Clip-Pegel erfordert Audio.');
      const end = validTime(clip.startTime) + validTime(clip.duration);
      const out = validTime(clip.sourceOffset) + clip.duration;
      if (clip.dissolve || clip.duration < epsilon || clip.startTime < last - epsilon ||
          end > length + epsilon || out > limitSeconds || (source.duration !== undefined && out > validTime(source.duration) + 1e-6)) {
        fail('Overlapping or out-of-range cut.', 'Überlappender Schnitt oder Schnitt außerhalb des gültigen Bereichs.');
      }
      if (track.kind === 'Video' && (!onGrid(clip.startTime, fps) || !onGrid(end, fps) ||
          !onGrid(clip.sourceOffset, rate(source.sourceRate ?? fps)))) {
        fail('Picture cut between frames. Use OTIO or align to frames.',
          'Bildschnitt zwischen Einzelbildern. OTIO verwenden oder am Bildraster ausrichten.');
      }
      validTime(source.sourceStart ?? 0);
      last = end;
      const entry = {clip, source, lane, track};
      entries.push(entry);
      ends.set(source.key, Math.max(ends.get(source.key) ?? 0, out));
      if (clip.linkGroup) {
        const group = groups.get(clip.linkGroup) ?? [];
        group.push(entry);
        groups.set(clip.linkGroup, group);
      }
    }
  }
  context = '';
  if (!entries.length) fail('No cuts to export.', 'Keine Schnitte für den Export.');
  for (const group of groups.values()) {
    if (!pairMedia(group)) warn('Separate edits keep their timing but lose link groups. Check connected clips.',
      'Getrennte Schnitte behalten ihre Zeiten, verlieren aber die Verknüpfung. Verbundene Clips prüfen.');
  }

  const spine: Anchor[] = [];
  let cursor = 0;
  function gap(to: number) {
    if (to > cursor + epsilon) spine.push({record: cursor, local: 0, duration: to - cursor, connected: [], markers: []});
  }
  for (const entry of entries) {
    if (entry.lane !== 0) continue;
    const {clip, source} = entry;
    gap(clip.startTime);
    spine.push({record: clip.startTime, local: (source.sourceStart ?? 0) + clip.sourceOffset,
      duration: clip.duration, entry, connected: [], markers: []});
    cursor = clip.startTime + clip.duration;
  }
  gap(duration);
  function anchor(record: number) {
    let lo = 0, hi = spine.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (spine[mid].record <= record + epsilon) lo = mid;
      else hi = mid;
    }
    if (!spine[lo]) limit();
    return spine[lo];
  }
  for (const entry of entries) {
    if (entry.lane && !entry.combined) anchor(entry.clip.startTime).connected.push(entry);
  }
  if (cuts.captionTracks) fail('Choose one caption role or skip captions.',
    'Eine Untertitelrolle wählen oder Untertitel überspringen.');
  if (cuts.captions?.length) {
    if (!validCaptions(cuts)) fail(
      'Captions need picture and non-overlapping, frame-aligned ranges within the sequence.',
      'Untertitel benötigen Bild und überlappungsfreie, bildgenaue Bereiche innerhalb der Sequenz.');
    for (const cue of cuts.captions) (anchor(cue.start).captions ??= []).push(cue);
    warn('Check the caption language and appearance in Final Cut. Styling and placement are omitted.',
      'Untertitelsprache und Darstellung in Final Cut prüfen. Gestaltung und Position entfallen.');
  }
  for (const m of cuts.markers) {
    if (validTime(m.start) >= duration || validTime(m.duration) + m.start > duration + epsilon) {
      fail('Marker outside the storyline.', 'Marker außerhalb der Handlung.');
    }
    const base = anchor(m.start);
    if (m.start + m.duration > base.record + base.duration + epsilon) warn(
      'A region crosses a storyline edit. Check its end on return.',
      'Ein Bereich geht über einen Schnitt der Handlung hinaus. Ende nach dem Rückimport prüfen.');
    base.markers.push(m);
  }

  const formats = new Map<string, string>();
  const assets = new Map<string, string>();
  const chunks: string[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  function emit(value: string) {
    bytes += encoder.encode(value).length;
    if (bytes > 8 * 1024 * 1024) limit();
    chunks.push(value);
  }
  function format(clock: number, width = cuts.width ?? 1920, height = cuts.height ?? 1080) {
    const key = [clock, positive(width), positive(height)].join('/');
    let id = formats.get(key);
    if (!id) {
      id = 'f' + (formats.size + 1);
      formats.set(key, id);
      emit(`<format id="${id}" frameDuration="${fcpxTime(1/clock, clock)}" width="${width}" height="${height}"/>\n`);
    }
    return id;
  }
  const assetKey = (entry: Entry) => JSON.stringify([entry.source.key, entry.audio?.source.key]);
  function asset(entry: Entry) {
    const key = assetKey(entry);
    if (assets.has(key)) return;
    if (assets.size >= 512) limit();
    const id = 'r' + (assets.size + 1);
    assets.set(key, id);
    const {source} = entry;
    const audio = source.kind === 'Audio' ? source : entry.audio?.source;
    context = source.name + ' · ';
    const clock = rate(source.sourceRate ?? fps, source.sourceDropFrame);
    const fmt = format(clock, source.width, source.height);
    const lastOut = Math.max(ends.get(source.key)!, entry.audio ? ends.get(entry.audio.source.key)! : 0);
    const extent = source.duration ?? lastOut;
    if (source.duration === undefined) warn(context + 'File length unknown. Using the last out point.',
      context + 'Dateidauer unbekannt. Der letzte Out-Punkt wird verwendet.');
    if (extent + epsilon < lastOut) fail('Cut exceeds the file duration.', 'Schnitt überschreitet die Dateidauer.');
    let url = source.url;
    if (!url || !/^file:\/\/(?:localhost)?\/[^/]/i.test(url) || /[?#\\]/.test(url)) {
      // A media-rep requires src. This reserved path cannot auto-bind in our reader.
      url = 'file:///__CrispAudio_Offline__/' + id + '/' + encodeURIComponent(source.name.replace(/[/\\]/g, '_') || id);
      warn(context + 'Offline placeholder. Relink the original file.', context + 'Offline-Platzhalter. Originaldatei neu verknüpfen.');
    }
    const reel = source.reel ? `<metadata><md key="com.apple.proapps.studio.reel" value="${attr(source.reel)}"/></metadata>` : '';
    const picture = source.kind === 'Video' ? ' hasVideo="1" videoSources="1"' : '';
    if (audio?.channels !== undefined && ![1,2].includes(audio.channels)) {
      fail('FCPXML requires mono or stereo.', 'FCPXML erfordert Mono oder Stereo.');
    }
    const channels = audio?.channels ? ` audioChannels="${audio.channels}"` : '';
    const sound = audio ? ` hasAudio="1" audioSources="1" audioRate="${positive(audio.sampleRate ?? hz)}"${channels}` : '';
    const grid = picture ? clock : audio?.sampleRate ?? hz;
    emit(`<asset id="${id}" name="${attr(source.name || id)}" start="${fcpxTime(source.sourceStart ?? 0, grid)}" ` +
      `duration="${fcpxTime(extent, grid)}" format="${fmt}"${picture}${sound}>` +
      `<media-rep kind="original-media" src="${attr(url, 8192)}"/>${reel}</asset>\n`);
  }
  function item(entry: Entry, offset: number) {
    const {source, clip, track, lane, audio} = entry;
    context = clip.name + ' · ';
    const sound = track.kind === 'Audio';
    const grid = sound ? source.sampleRate ?? hz : rate(source.sourceRate ?? fps);
    const start = validTime((source.sourceStart ?? 0) + clip.sourceOffset);
    let split = '';
    if (audio && (Math.abs(audio.clip.sourceOffset - clip.sourceOffset) > epsilon ||
        Math.abs(audio.clip.duration - clip.duration) > epsilon)) {
      const audioGrid = audio.source.sampleRate ?? hz;
      const local = validTime((source.sourceStart ?? 0) + audio.clip.sourceOffset);
      split = ` audioStart="${fcpxTime(local, audioGrid)}" audioDuration="${fcpxTime(audio.clip.duration, audioGrid)}"`;
    }
    const selection = audio ? 'all' : sound ? 'audio' : 'video';
    const roles = sound ? ` audioRole="${attr(track.name)}"` : ` videoRole="${attr(track.name)}"` +
      (audio ? ` audioRole="${attr(audio.track.name)}"` : '');
    const tag = `<asset-clip ref="${assets.get(assetKey(entry))}" name="${attr(clip.name || source.name)}"` +
      (lane ? ` lane="${lane}"` : '') + ` enabled="${track.enabled ? 1 : 0}" srcEnable="${selection}"${roles}${split}` +
      ` offset="${fcpxTime(validTime(offset), sound ? grid : fps)}" start="${fcpxTime(start, grid)}"` +
      ` duration="${fcpxTime(clip.duration, sound ? grid : fps)}" tcFormat="${source.sourceDropFrame ? 'DF' : 'NDF'}"`;
    const audible = sound ? entry : audio;
    const level = audible && writeFcpxVolume(audible.clip, audible.source.channels, audible.source.sampleRate ?? hz,
      (source.sourceStart ?? 0) + audible.clip.sourceOffset,
      (en, de) => warn(context + en, context + de), fail);
    return {tag, adjustment: level?.adjustment ?? '', component: level?.component ?? ''};
  }

  const gaps = spine.filter(base => !base.entry).length;
  if (video.length > 32 || entries.length + gaps > 10000) limit();
  if (!cuts.width || !cuts.height) warn('Missing picture dimensions default to 1920 × 1080.',
    'Fehlende Bildmaße werden mit 1920 × 1080 angesetzt.');
  emit('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="1.10">\n<resources>\n');
  const sequenceFormat = format(fps);
  for (const entry of entries) if (!entry.combined) asset(entry);
  context = '';
  emit(`</resources>\n<project name="${attr(cuts.name || 'CrispAudio')}">\n` +
    `<sequence format="${sequenceFormat}" duration="${fcpxTime(duration, fps)}" tcStart="${fcpxTime(origin, fps)}" ` +
    `tcFormat="${cuts.dropFrame ? 'DF' : 'NDF'}" audioLayout="stereo" audioRate="${hz/1000}k">\n<spine>\n`);
  for (const base of spine) {
    const offset = validTime(origin + base.record);
    // The DTD requires volume before connected items and channel overrides after markers.
    const primaryItem = base.entry && item(base.entry, offset);
    emit(primaryItem ? primaryItem.tag + '>' + primaryItem.adjustment + '\n'
      : `<gap name="Gap" offset="${fcpxTime(offset, fps)}" start="0s" duration="${fcpxTime(base.duration, fps)}">\n`);
    const local = (record: number) => validTime(base.local + Math.max(0, record - base.record));
    for (const child of base.connected) {
      const {tag, adjustment, component} = item(child, local(child.clip.startTime));
      emit(tag + (adjustment || component ? '>' + adjustment + component + '</asset-clip>\n' : '/>\n'));
    }
    for (const cue of base.captions ?? []) {
      const lane = video.length + (primary ? 0 : 1);
      const role = cuts.captionRole ? ` role="${attr(cuts.captionRole)}"` : '';
      emit(`<caption lane="${lane}"${role} offset="${fcpxTime(local(cue.start), fps)}" ` +
        `duration="${fcpxTime(cue.end - cue.start, fps)}"><text>${attr(cue.text, 4000)}</text></caption>\n`);
    }
    for (const marker of base.markers) {
      const span = marker.duration ? ` duration="${fcpxTime(marker.duration, fps)}"` : '';
      emit(`<marker start="${fcpxTime(local(marker.start), fps)}"${span} value="${attr(marker.name)}"/>\n`);
    }
    emit(primaryItem ? primaryItem.component + '</asset-clip>\n' : '</gap>\n');
  }
  emit('</spine>\n</sequence>\n</project>\n</fcpxml>\n');
  return {text: chunks.join(''), warnings: [...warnings]};
}
