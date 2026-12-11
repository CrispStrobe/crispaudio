import { formatTimecode, parseTimecode, xmemlRate } from './xmemlTime';

export const edlRates = [24000 / 1001, 24, 25, 30000 / 1001, 30, 50, 60000 / 1001, 60] as const;

/** One document rate and record mode. An FCM header alone does not identify fps. */
export function edlContext(frameRate: number | undefined, language: 'en' | 'de') {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  const warnings = new Set<string>();
  let context = '';
  function at(label: string) {
    context = label ? label + ' · ' : '';
  }
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function warn(en: string, de: string) {
    if (warnings.size < 63) warnings.add(tr(en, de));
    else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
  }
  function limit(): never {
    return fail('CMX 3600 exchange limit exceeded.', 'Austauschgrenze für CMX 3600 überschritten.');
  }
  function rate(value?: number) {
    if (value !== undefined) {
      try {
        const r = xmemlRate(value);
        if (edlRates.some(f => f === r.fps)) return r;
      } catch { /* Report the invalid rate in the review language. */ }
    }
    return fail('Select a supported EDL frame rate.', 'Eine unterstützte EDL-Bildrate wählen.');
  }
  const {fps, timebase, ntsc} = rate(frameRate);
  const rateText = ntsc ? String(timebase * 1000) + '/1001' : String(fps);
  function readTime(value: string, drop: boolean) {
    try { return parseTimecode(value, fps, drop); }
    catch { return fail('Invalid EDL timecode or drop-frame mode.', 'Ungültiger EDL-Timecode oder Drop-Frame-Modus.'); }
  }
  function time(frames: number, drop: boolean) {
    try { return formatTimecode(frames, fps, drop); }
    catch { return fail('Invalid EDL timecode. Check FCM and the 24-hour limit.',
      'Ungültiger EDL-Timecode. FCM und 24-Stunden-Grenze prüfen.'); }
  }
  function field(value: string, max = 512) {
    if (value.length > max) limit();
    // Comments are physical lines. A label must never introduce another event.
    if (/[^\u0020-\u007e\u00a0-\u2027\u202a-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value)) {
      fail('Invalid character in EDL field.', 'Ungültiges Zeichen in einem EDL-Feld.');
    }
    return value.trim();
  }
  function checkSize(text: string) {
    const max = 8 * 1024 * 1024;
    if (text.length > max || new TextEncoder().encode(text).length > max) limit();
  }
  return {at, tr, fail, warn, warnings, limit, rate, fps, rateText, readTime, time, field, checkSize};
}
