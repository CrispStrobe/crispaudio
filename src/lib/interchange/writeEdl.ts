import { edlContext } from './edl';
import { fitsDissolve } from './dissolves';
import type { CutMedia, CutTimeline } from './model';

interface Reel {
  id: string;
  name: string;
  reel?: string;
  url?: string;
}

const epsilon = 1e-9;
const reserved = new Set(['BL', 'BLACK', 'BARS', 'AX']);

/** trackIndex is absolute in CutTimeline.tracks, including any sound lanes.
 * Keep source and record decisions in ordinary CMX columns. Comments carry
 * the file-start mapping, original reel names and optional alignment hint. */
export function writeEdl(cuts: CutTimeline, trackIndex: number, language: 'en' | 'de' = 'en') {
  const {at, tr, warn, fail, limit, rate, fps, rateText, time, field, checkSize, warnings} = edlContext(cuts.frameRate, language);
  const track = cuts.tracks[trackIndex];
  if (!Number.isInteger(trackIndex) || track?.kind !== 'Video' || !track.clips.length) {
    return fail('Choose a picture track with clips.', 'Eine Bildspur mit Clips wählen.');
  }
  if (track.clips.length > 999 || cuts.media.length > 512) limit();
  const drop = !!cuts.dropFrame;
  warn('Only the selected picture track transfers. Other layers, sound, links and markers are omitted.',
    'Nur die gewählte Bildspur wird übertragen. Weitere Ebenen, Ton, Verknüpfungen und Marker entfallen.');
  if (!track.enabled) warn('The hidden picture track becomes visible.', 'Die ausgeblendete Bildspur wird sichtbar.');
  warn('Keep the reel map. Check file start timecodes when other editors discard comments.',
    'Bandzuordnung aufbewahren. Datei-Timecodes prüfen, wenn andere Programme Kommentare verwerfen.');
  for (const warning of cuts.warnings) warn(warning, warning);

  const media = new Map(cuts.media.map(m => [m.key, m]));
  if (media.size !== cuts.media.length) fail('Duplicate media key.', 'Doppelter Medienschlüssel.');
  const reels = new Map<string, Reel>();
  const used = new Set(reserved);
  // Reserve short original IDs before assigning aliases for longer ones.
  const requested = new Set(track.clips.map(clip => media.get(clip.mediaKey)?.reel?.toUpperCase()));
  function reelFor(source: CutMedia) {
    const existing = reels.get(source.key);
    if (existing) return existing;
    const name = field(source.name);
    const reel = source.reel ? field(source.reel) : undefined;
    const url = source.url ? field(source.url, 8192) : undefined;
    const raw = reel || name.replace(/\.[^.]+$/, '');
    const base = raw.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 8) || 'REEL';
    const available = (key: string) => !used.has(key) && (!requested.has(key) || reel?.toUpperCase() === key);
    let id = base;
    for (let n = 1; !available(id); n++) {
      const suffix = String(n).padStart(3, '0');
      id = base.slice(0, 8 - suffix.length) + suffix;
    }
    if (id !== raw || !reel) warn('Reel mapped to ' + id + ' for ' + name + '. Check collisions in the reel map.',
      'Band für ' + name + ' auf ' + id + ' abgebildet. Namenskonflikte in der Zuordnung prüfen.');
    used.add(id);
    const row = {id, name, reel, url};
    reels.set(source.key, row);
    return row;
  }

  function frame(seconds: number, label: string, exact = false) {
    if (!Number.isFinite(seconds) || seconds < 0) fail('Invalid EDL time.', 'Ungültige EDL-Zeit.');
    const n = Math.round((seconds + epsilon / 2) * fps);
    const delta = n / fps - seconds;
    if (Math.abs(delta) > epsilon) {
      if (exact) fail('A dissolve requires exact frame boundaries.', 'Überblendungen erfordern exakte Bildgrenzen.');
      const ms = ' (' + (delta * 1000).toFixed(3) + ' ms).';
      warn(label + ' rounded' + ms, label + ' gerundet' + ms);
    }
    return n;
  }
  const origin = frame(cuts.globalStart, 'TC');
  const length = frame(cuts.duration, tr('Sequence', 'Sequenz'));
  time(origin + length, drop);
  const lines = ['TITLE: ' + field(cuts.name), 'FCM: ' + (drop ? 'DROP FRAME' : 'NON-DROP FRAME')];
  let count = 0;
  function begin() {
    if (++count > 999) limit();
    lines.push('');
  }
  function line(id: string, start: number, end: number, input: number, fade = 0) {
    const op = fade ? 'D ' + String(fade).padStart(3, '0') + '    ' : 'C        ';
    const codes = [input, input + end - start, origin + start, origin + end].map(n => time(n, drop));
    lines.push(String(count).padStart(3, '0') + '  ' + id.padEnd(8) + ' V     ' + op + codes.join(' '));
    if (count === 1) lines.push('* CRISPAUDIO RATE: ' + rateText);
  }

  let previous: {id: string; name: string; output: number} | undefined;
  let cursor = 0, lastEnd = 0;
  for (const [index, clip] of track.clips.entries()) {
    const source = media.get(clip.mediaKey);
    const event = 'Clip ' + (index + 1);
    at(event);
    if (source?.kind !== 'Video') return fail('Missing picture source.', 'Bildquelle fehlt.');
    if (rate(source.sourceRate ?? fps).fps !== fps) {
      fail('Use one frame rate for picture and record.', 'Für Quelle und Sequenz dieselbe Bildrate verwenden.');
    }
    const {id, name, reel, url} = reelFor(source);
    const clipName = field(clip.name) || name || id;
    const next = track.clips[index + 1];
    const exact = !!(clip.dissolve || next?.dissolve);
    const start = frame(clip.startTime, event + ' In', exact);
    const endTime = clip.startTime + clip.duration;
    const end = frame(endTime, event + ' Out', exact);
    const offset = frame(clip.sourceOffset, event + ' · ' + tr('Source', 'Quelle'), exact);
    const base = frame(source.sourceStart ?? 0, event + ' · TC', exact);
    const sourceDrop = source.sourceDropFrame ?? drop;
    const tc = time(base, sourceDrop);
    if (sourceDrop !== drop) warn('Source labels use the sequence FCM. Original file mode is stored in comments.',
      'Quellangaben verwenden den FCM-Modus der Sequenz. Der Dateimodus steht in den Kommentaren.');
    const input = base + offset;
    time(input + end - start, drop); // Include the outgoing handle in clock and file bounds checks.
    if (source.duration !== undefined && (!Number.isFinite(source.duration) ||
        Math.max(clip.sourceOffset + clip.duration, (offset + end - start) / fps) > source.duration + 1e-6)) {
      fail('Cut or handle exceeds the source.', 'Schnitt oder Überhang überschreitet die Quelllänge.');
    }
    if (source.duration === undefined) warn('Unknown file length. Verify available media and handles.',
      'Dateilänge unbekannt. Verfügbare Medien und Überhänge prüfen.');
    if (endTime > cuts.duration + epsilon || end <= start || start < cursor ||
        (!clip.dissolve && clip.startTime < lastEnd - epsilon) ||
        (clip.startTime > lastEnd + epsilon && start === cursor)) {
      fail('Overlap, out-of-range event or lost clip or gap on the frame grid.',
        'Überlappung, Bereichsüberschreitung oder Verlust von Clip oder Lücke im Bildraster.');
    }
    if (start > cursor) {
      begin();
      line('BL', cursor, start, 0);
    }
    begin();
    const recordOut = next?.dissolve ? frame(next.startTime, event, true) : end;
    if (clip.dissolve) {
      const fade = frame(clip.dissolve.duration, 'D', true);
      if (!previous || fade < 1 || fade > 999 || start !== cursor || !fitsDissolve(track.clips[index - 1], clip)) {
        return fail('Invalid two-clip dissolve or duration outside 1–999 frames.',
          'Ungültige Überblendung zwischen zwei Clips oder Dauer außerhalb von 1–999 Bildern.');
      }
      line(previous.id, start, start, previous.output);
      line(id, start, recordOut, input, fade);
      lines.push('* FROM CLIP NAME:  ' + previous.name, '* CRISPAUDIO ALIGNMENT: ' + clip.dissolve.alignment);
    } else {
      line(id, start, recordOut, input);
    }
    const side = clip.dissolve ? 'TO' : 'FROM';
    lines.push('* ' + side + ' CLIP NAME:  ' + clipName);
    if (url) {
      lines.push('* ' + side + ' CLIP: ' + url);
      // OTIO 1.0.0 understands TO CLIP NAME but only this spelling for the new file.
      if (clip.dissolve) lines.push('* OTIO REFERENCE TO: ' + url);
    }
    if (name) lines.push('* CRISPAUDIO SOURCE NAME: ' + name);
    if (reel) lines.push('* CRISPAUDIO REEL: ' + reel);
    lines.push('* CRISPAUDIO SOURCE START: ' + (sourceDrop ? 'DF ' : 'NDF ') + tc);
    cursor = recordOut;
    lastEnd = endTime;
    previous = {id, name: clipName, output: input + cursor - start};
  }
  if (cuts.duration > lastEnd + epsilon && cursor === length) {
    fail('Trailing gap disappears on the EDL frame grid.', 'Die letzte Lücke entfällt im EDL-Bildraster.');
  }
  if (cursor < length) {
    begin();
    line('BL', cursor, length, 0);
  }
  const document = lines.join('\r\n') + '\r\n';
  checkSize(document);
  return {document, warnings: [...warnings], reels: [...reels.values()]};
}
