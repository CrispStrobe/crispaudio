import {subtitleBlock} from '../transcript';
import {validCaptions} from './fcpxmlCaptions';
import type {CutTimeline} from './model';
import {xmemlRate} from './xmemlTime';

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

/** Export only the cues in the reviewed flat FCPXML. Both files start on
 * the record clock at zero, independent of source and sequence timecode. */
export function captionSidecar(cuts: CutTimeline, format: 'srt' | 'vtt'): string {
  if (!cuts.captions?.length || !cuts.frameRate || cuts.duration > 7 * 86400 ||
      (format !== 'srt' && format !== 'vtt') || !validCaptions(cuts)) invalid();
  const rate = xmemlRate(cuts.frameRate);

  function milliseconds(time: number) {
    // Round each absolute frame independently. At 24000/1001, frame 12 is
    // exactly 500.5 ms, even if the edit's floating seconds are a hair low.
    const frame = Math.round(time * rate.fps);
    return Math.round(frame * (rate.ntsc ? 1001 : 1000) / rate.timebase);
  }

  const parts = [format === 'vtt' ? 'WEBVTT\n\n' : ''];
  const encoder = new TextEncoder();
  let bytes = parts[0].length;
  for (const [i, {start, end, text}] of cuts.captions.entries()) {
    const cue = {start, end, text: plainText(text, format)};
    const block = (i ? '\n' : '') + subtitleBlock(cue, i, format, milliseconds);
    bytes += encoder.encode(block).length;
    if (bytes > 8 * 1024 * 1024) invalid();
    parts.push(block);
  }
  return parts.join('');
}
