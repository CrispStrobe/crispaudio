import type {TranscriptCue} from '../types/audio';
import {xmemlRate} from './interchange/xmemlTime';

function invalid(): never {
  throw new Error('otio.captionSidecarInvalid');
}

function plainText(raw: string, format: 'srt' | 'vtt') {
  const text = raw.replace(/\r\n?/g, '\n');
  // Empty lines delimit cues. Reject them even at the boundaries, and
  // never let UTF-8 encoding silently replace an unpaired surrogate.
  if (/[^\t\n\u0020-\u007e\u00a0-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(text) ||
      text.split('\n').some(line => !line.trim())) invalid();
  if (format === 'vtt') return text;
  // SRT players differ on HTML entities, tags and style overrides. Keep
  // ordinary ampersands verbatim and offer WebVTT for ambiguous payloads.
  if (/<[!?/a-z][^<>]*>|&(?:#[0-9]+|#x[\da-f]+|[a-z][\da-z]*);|\{(?:\\|[a-z]:)|-->/i.test(text)) {
    throw new Error('otio.captionSrtMarkup');
  }
  return text;
}

type Cue = Pick<TranscriptCue, 'start' | 'end' | 'text'>;

function subtitleClock(frameRate?: number) {
  let rate: ReturnType<typeof xmemlRate> | undefined;
  if (frameRate !== undefined) {
    try { rate = xmemlRate(frameRate); }
    catch { /* Free-time subtitles also work on nonstandard project clocks. */ }
  }
  return (time: number) => {
    // Frame 12 at 24000/1001 is exactly 500.5 ms. Recover the integer frame
    // before rounding, but leave subframe edits and range offsets untouched.
    if (rate) {
      const frame = Math.round(time * rate.fps);
      if (Math.abs(time - frame / rate.fps) <= 1e-9) {
        return Math.round(frame * (rate.ntsc ? 1001 : 1000) / rate.timebase);
      }
    }
    return Math.round(time * 1000);
  };
}

/** Format a fresh copy in playback order. A dragged cue can change position
 * without changing its position in the saved track's array. */
export function writeSubtitles(
  cues: readonly Cue[], format: 'srt' | 'vtt', frameRate?: number, maxBytes?: number,
): string {
  const milliseconds = subtitleClock(frameRate);
  const vtt = format === 'vtt';
  function timestamp(ms: number) {
    const hms = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
    return hms.map(n => String(n).padStart(2, '0')).join(':') + (vtt ? '.' : ',') + String(ms % 1000).padStart(3, '0');
  }

  const parts = [vtt ? 'WEBVTT\n\n' : ''];
  const encoder = maxBytes === undefined ? undefined : new TextEncoder();
  let bytes = parts[0].length;
  for (const [i, cue] of cues.slice().sort((a, b) => a.start - b.start).entries()) {
    const start = milliseconds(cue.start), end = milliseconds(cue.end);
    if (cue.start < 0 || cue.end <= cue.start || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) || end <= start) invalid();
    const text = plainText(cue.text, format);
    const payload = vtt ? text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') : text;
    const block = (i ? '\n' : '') + (i + 1) + '\n' + timestamp(start) + ' --> ' + timestamp(end) + '\n' + payload + '\n';
    if (encoder && maxBytes !== undefined) {
      bytes += encoder.encode(block).length;
      if (bytes > maxBytes) invalid();
    }
    parts.push(block);
  }
  return parts.join('');
}
