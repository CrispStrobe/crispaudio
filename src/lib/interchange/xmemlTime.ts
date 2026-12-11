/** Keep the nominal frame labels, the actual rate and the DF flag separate.
 * https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/FrameRate/FrameRate.html
 */
export function xmemlRate(fps: number) {
  if (!Number.isFinite(fps)) throw new RangeError('Invalid frame rate');
  if (Number.isInteger(fps) && fps >= 1 && fps <= 120) return {fps, timebase: fps, ntsc: false};
  for (const timebase of [24, 30, 60]) {
    const exact = timebase * 1000 / 1001;
    // Common decimal UI labels, not a general nearest-rate conversion.
    if (Math.abs(fps - exact) < 1e-9 || fps === timebase * 999 / 1000) {
      return {fps: exact, timebase, ntsc: true};
    }
  }
  throw new RangeError('Unsupported frame rate');
}

export function supportsDropFrame(fps?: number) {
  if (!Number.isFinite(fps) || fps === undefined) return false;
  return [30, 60].some(base => Math.abs(fps - base * 1000 / 1001) < 1e-9 || fps === base * 999 / 1000);
}

function labels(fps: number, drop: boolean) {
  if (drop && !supportsDropFrame(fps)) throw new RangeError('Invalid drop-frame clock');
  const {timebase} = xmemlRate(fps);
  return {timebase, skip: drop ? timebase / 15 : 0};
}

/** Convert a timecode address to a count of real frames from midnight. */
export function parseTimecode(text: string, fps: number, drop: boolean): number {
  const {timebase, skip} = labels(fps, drop);
  // Premiere also writes DF addresses with all three separators as semicolons.
  if (drop && /^\d{2};\d{2};\d{2};\d{2}$/.test(text)) text = text.replace(';', ':').replace(';', ':');
  const m = /^(\d{2}):(\d{2}):(\d{2})([:;])(\d{2,3})$/.exec(text);
  if (!m || (m[4] === ';' && !drop) || (m[5].length === 3 && timebase <= 100)) {
    throw new RangeError('Invalid timecode');
  }
  const hours = Number(m[1]), minutes = Number(m[2]), seconds = Number(m[3]), frames = Number(m[5]);
  if (hours >= 24 || minutes >= 60 || seconds >= 60 || frames >= timebase ||
      (minutes % 10 !== 0 && seconds === 0 && frames < skip)) throw new RangeError('Invalid frame label');
  const elapsedMinutes = hours * 60 + minutes;
  return (elapsedMinutes * 60 + seconds) * timebase + frames - skip * (elapsedMinutes - Math.floor(elapsedMinutes / 10));
}

/** Count skipped labels in completed ten-minute blocks, then in this block.
 * The first minute of a block uses all labels. A timecode must not silently wrap. */
export function formatTimecode(frame: number, fps: number, drop: boolean): string {
  const {timebase, skip} = labels(fps, drop);
  const minute = 60 * timebase - skip;
  const block = minute * 10 + skip;
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= 144 * block) throw new RangeError('Invalid timecode frame');
  const skips = 9 * Math.floor(frame / block) + Math.max(0, Math.floor((frame % block - skip) / minute));
  const nominal = frame + skips * skip;
  const seconds = Math.floor(nominal / timebase);
  const pad = (n: number) => String(n).padStart(2, '0');
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':')
    + (drop ? ';' : ':') + pad(nominal % timebase);
}
