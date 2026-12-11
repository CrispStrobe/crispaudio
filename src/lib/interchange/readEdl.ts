import { edlContext } from './edl';
import { fitsDissolve, isAlignment } from './dissolves';
import type { CutItem, CutMedia, CutTimeline } from './model';
export { edlRates } from './edl';

interface Edit {
  id: number;
  reel: string;
  sourceIn: number;
  sourceOut: number;
  start: number;
  end: number;
  fade: number;
  comments: Map<string, string>;
  outgoing?: Edit;
}

/** Read one picture list. The first record address (including a BL event)
 * defines zero. Media labels remain inert until the normal relink review. */
export function readEdl(text: string, frameRate: number, language: 'en' | 'de' = 'en'): CutTimeline {
  const {at, tr, warn, fail, limit, fps, rateText, readTime, time, field, checkSize, warnings} = edlContext(frameRate, language);
  function invalid(): never {
    return fail('Invalid or unsupported CMX 3600 event.', 'Ungültiges oder nicht unterstütztes CMX-3600-Ereignis.');
  }
  function badFade(): never {
    return fail('Expected a matching outgoing cut and incoming dissolve with full handles.',
      'Passender ausgehender Schnitt und eingehende Überblendung mit vollständigen Überhängen erforderlich.');
  }
  checkSize(text);
  const events: Edit[] = [];
  const ids = new Set<number>();
  let name: string | undefined, drop: boolean | undefined, lineNo = 0;
  let explicitFcm = false;
  for (const [line] of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    if (++lineNo > 30000 || line.length > 9000) limit();
    const s = line.trim();
    if (!s) continue;
    at(tr('Line ', 'Zeile ') + lineNo);
    if (/^TITLE:/i.test(s)) {
      if (events.length || name !== undefined) invalid();
      name = field(s.slice(6));
      continue;
    }
    if (/^FCM:/i.test(s)) {
      const mode = /^FCM:\s*(NON[- ]?)?DROP\s*FRAME$/i.exec(s);
      if (!mode || (drop !== undefined && drop !== !mode[1])) {
        fail('Invalid or mixed FCM modes.', 'Ungültige oder gemischte FCM-Modi.');
      }
      explicitFcm = true;
      drop = !mode![1];
      time(0, drop);
      continue;
    }
    const previous = events.at(-1);
    if (/^(?:M2|FREEZE\s+FRAME|SPLIT)\b/i.test(s.replace(/^[*\s]+/, ''))) {
      fail('Retiming, freeze frames and split events require another format.',
        'Tempoänderungen, Standbilder und getrennte Bild- und Tonereignisse erfordern ein anderes Format.');
    }
    if (s.startsWith('*')) {
      const match = /^\*\s*([^:]+):\s*(.*)$/.exec(s);
      const key = match?.[1].trim().toUpperCase();
      const value = match?.[2] ?? '';
      if (key === 'CRISPAUDIO RATE') {
        if (value !== rateText) fail('Selected frame rate conflicts with the EDL.', 'Gewählte Bildrate widerspricht der EDL.');
        continue;
      }
      if (previous && key && /^(?:(?:FROM|TO) (?:CLIP(?: NAME)?|FILE)|SOURCE FILE|OTIO REFERENCE (?:FROM|TO)|CRISPAUDIO (?:REEL|SOURCE NAME|SOURCE START|ALIGNMENT))$/.test(key)) {
        const prior = previous.comments.get(key);
        if (prior !== undefined && prior !== value) invalid();
        previous.comments.set(key, field(value, /(?:FILE| CLIP|REFERENCE (?:FROM|TO))$/.test(key) ? 8192 : 512));
      } else {
        warn('Other EDL comments and effects are omitted.', 'Weitere EDL-Kommentare und Effekte entfallen.');
      }
      continue;
    }
    const words = s.split(/\s+/);
    const [number, reel, channel, type] = words;
    if (!/^\d{1,3}$/.test(number) || !/^[!-~]{1,64}$/.test(reel ?? '') ||
        !(type === 'C' && words.length === 8 || type === 'D' && words.length === 9 && /^\d{1,3}$/.test(words[4]) && +words[4])) invalid();
    if (channel !== 'V') {
      if (!/^(?:B|A(?:A|[12])?\/V)$/.test(channel)) {
        fail('Use a single picture EDL without separate sound events.', 'Eine Bild-EDL ohne separate Tonereignisse verwenden.');
      }
      warn('Only picture transfers. Sound channels are omitted.', 'Nur das Bild wird übernommen. Tonkanäle entfallen.');
    }
    const labels = words.slice(-4);
    if (drop === undefined) {
      drop = labels[0].includes(';');
      warn('Missing FCM. Check the mode inferred from the first timecode.',
        'FCM fehlt. Den aus dem ersten Timecode abgeleiteten Modus prüfen.');
    }
    if (!explicitFcm && labels.some(label => label.includes(';') !== drop)) invalid();
    const [sourceIn, sourceOut, start, end] = labels.map(label => readTime(label, drop!));
    const id = Number(number);
    const edit: Edit = {id, reel, sourceIn, sourceOut, start, end, fade: type === 'D' ? +words[4] : 0, comments: new Map()};
    if (type === 'D') {
      if (!previous || previous.id !== id || previous.fade || previous.start !== start ||
          previous.end !== start || previous.sourceIn !== previous.sourceOut) badFade();
      edit.outgoing = previous;
      edit.comments = previous.comments;
      events.pop();
    } else if (ids.has(id)) invalid();
    ids.add(id);
    events.push(edit);
    if (events.length > 999) limit();
  }

  const origin = events[0]?.start ?? 0;
  const files = new Map<string, CutMedia>();
  const reels = new Set<string>();
  const clips: CutItem[] = [];
  let cursor = origin;
  for (const [index, event] of events.entries()) {
    const {id, start, end, sourceIn, sourceOut, reel, fade, outgoing, comments} = event;
    at(tr('Event ', 'Ereignis ') + id);
    if (start < cursor || end <= start || end - start !== sourceOut - sourceIn) {
      fail('Overlapping or empty event, or source and record durations differ.',
        'Überlappendes oder leeres Ereignis oder abweichende Quell- und Schnittdauer.');
    }
    cursor = end;
    if (/^(BL|BLACK)$/i.test(reel)) {
      if (fade || comments.has('CRISPAUDIO ALIGNMENT')) invalid();
      continue;
    }
    if (/^BARS$/i.test(reel)) invalid();
    const side = fade ? 'TO' : 'FROM';
    const label = comments.get(side + ' CLIP NAME');
    const paths = [side + ' CLIP', side + ' FILE', 'OTIO REFERENCE ' + side, 'SOURCE FILE']
      .map(k => comments.get(k)).filter(Boolean);
    const url = paths[0];
    if (paths.some(path => path !== url) || (!fade && (comments.has('CRISPAUDIO ALIGNMENT') ||
        [...comments.keys()].some(k => k.startsWith('TO ') || k === 'OTIO REFERENCE TO')))) invalid();
    const sourceName = comments.get('CRISPAUDIO SOURCE NAME') || url?.split(/[\\/]/).pop() || label || reel;
    const tape = comments.get('CRISPAUDIO REEL') || reel;
    const tc = comments.get('CRISPAUDIO SOURCE START');
    let sourceDrop = drop!, base = 0;
    if (tc !== undefined) {
      const m = /^(NDF|DF) (\S+)$/.exec(tc);
      if (!m) invalid();
      sourceDrop = m[1] === 'DF';
      base = readTime(m[2], sourceDrop);
    } else {
      warn('Missing file start timecode defaults to zero. Set each file start before relinking timecoded media.',
        'Fehlender Datei-Timecode beginnt bei null. Bei Quellen mit Timecode vor dem Verknüpfen den Dateistart einstellen.');
    }
    if (sourceIn < base) fail('Cut precedes file start.', 'Schnitt liegt vor dem Dateistart.');
    // Never identify a file by a truncated reel alone when labels differ.
    const identity = JSON.stringify([reel, url || sourceName, reel === 'AX' && !label && !url ? id : undefined]);
    let media = files.get(identity);
    if (!media) {
      if (files.size >= 512) limit();
      if (reels.has(reel)) warn('Some reels identify multiple files. Check their bindings.',
        'Einige Bandnamen bezeichnen mehrere Dateien. Zuordnungen prüfen.');
      reels.add(reel);
      media = {kind: 'Video', key: 'edl-' + files.size, name: field(sourceName), url, reel: tape,
        sourceStart: base / fps, sourceRate: fps, sourceDropFrame: sourceDrop};
      files.set(identity, media);
    } else if (media.reel !== tape || media.sourceStart !== base / fps || media.sourceDropFrame !== sourceDrop) invalid();
    const clip: CutItem = {name: label || media.name, mediaKey: media.key, sourceOffset: (sourceIn - base) / fps,
      startTime: (start - origin) / fps, duration: (end - start) / fps};
    if (outgoing) {
      // CMX moves the nominal cut to the start of the overlap. Its zero-span
      // line identifies the outgoing source and its first extra handle frame.
      const prev = events[index - 1], left = clips.at(-1);
      const alignment = comments.get('CRISPAUDIO ALIGNMENT') ?? 'start';
      if (!prev || !left || /^(BL|BLACK)$/i.test(prev.reel) || prev.reel !== outgoing.reel || prev.end !== start ||
          prev.sourceOut !== outgoing.sourceIn || !isAlignment(alignment)) badFade();
      time(prev.sourceOut + fade, drop!);
      left.duration = (prev.end - prev.start + fade) / fps;
      clip.dissolve = {duration: fade / fps, alignment};
      if (!fitsDissolve(left, clip)) badFade();
    }
    clips.push(clip);
  }
  at('');
  if (!clips.length) fail('No picture clips in EDL.', 'Keine Bildclips in der EDL.');
  return {name: name || 'CMX 3600', globalStart: origin / fps, duration: (cursor - origin) / fps,
    tracks: [{kind: 'Video', name: 'V1', enabled: true, clips}], media: [...files.values()],
    markers: [], frameRate: fps, dropFrame: drop, warnings: [...warnings]};
}

/** Change the reel-to-file mapping for all uses without moving an edit or
 * changing any absolute source address. The caller can keep a failed review. */
export function withEdlSourceStart(
  cuts: CutTimeline, mediaKey: string, timecode: string, language: 'en' | 'de' = 'en',
): CutTimeline {
  const {readTime, fps, fail} = edlContext(cuts.frameRate, language);
  const source = cuts.media.find(m => m.key === mediaKey);
  if (!source) return fail('Unknown EDL source.', 'Unbekannte EDL-Quelle.');
  const first = readTime(timecode.trim(), !!source.sourceDropFrame);
  const shift = Math.round((source.sourceStart ?? 0) * fps) - first;
  const media = cuts.media.map(m => m === source ? {...m, sourceStart: first / fps} : m);
  const tracks = cuts.tracks.map(track => ({...track, clips: track.clips.map(clip => {
    if (clip.mediaKey !== mediaKey) return clip;
    const frames = Math.round(clip.sourceOffset * fps) + shift;
    if (frames < 0) fail('File start is after a source in point.', 'Dateistart liegt nach einem Quell-In-Punkt.');
    return {...clip, sourceOffset: frames / fps};
  })}));
  return {...cuts, media, tracks};
}
