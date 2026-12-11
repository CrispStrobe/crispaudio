import {xmemlRate} from './xmemlTime';

// https://ppro-scripting.docsforadobe.dev/other/time/
// A tick position exceeds Number.MAX_SAFE_INTEGER in less than ten hours.
export const premiereTicksPerSecond = 254016000000n;

export function premiereSeconds(ticks: bigint) {
  return Number(ticks / premiereTicksPerSecond) + Number(ticks % premiereTicksPerSecond) / Number(premiereTicksPerSecond);
}

/** Only report an exact integral tick count, including at 1000/1001 rates. */
export function ticksForFrames(frames: number, fps: number): bigint | undefined {
  const {timebase, ntsc} = xmemlRate(fps);
  const scaled = BigInt(frames) * premiereTicksPerSecond * (ntsc ? 1001n : 1n);
  const divisor = BigInt(timebase) * (ntsc ? 1000n : 1n);
  if (scaled % divisor === 0n) return scaled / divisor;
}

/**
 * Compare Premiere's file-relative trims against the independently validated
 * XML in/out. Some exports use different handles for the tick and frame
 * fields (e.g. otio-fcp-adapter 1.0.0 premiere_example.xml, items 23–24).
 * A subframe slip must move both endpoints equally. Never move record time.
 */
export function premiereSourceOffset(
  input: string, output: string, from: number, to: number, fps: number, audio: boolean,
): number | undefined {
  if (!/^\d{1,18}$/.test(input) || !/^\d{1,18}$/.test(output)) return;
  const start = ticksForFrames(from, fps), end = ticksForFrames(to, fps);
  if (start === undefined || end === undefined) return;
  const slip = BigInt(input) - start;
  if (slip !== BigInt(output) - end) return;
  if (slip === 0n) return from / fps;
  const frame = ticksForFrames(1, fps);
  if (!audio || !frame || slip * 2n < -frame || slip * 2n > frame) return;
  // No conversion of the absolute tick position to a floating-point integer.
  const time = start + slip;
  return premiereSeconds(time);
}

/** Emit a source slip only when the PCM sample or sample displacement is
 * recoverable exactly. The caller also checks span and file availability. */
export function premiereAudioTicks(
  offset: number, hz: number, from: number, to: number, fps: number,
): string | undefined {
  if (!Number.isSafeInteger(hz) || hz <= 0 || premiereTicksPerSecond % BigInt(hz)) return;
  const sampleTicks = premiereTicksPerSecond / BigInt(hz);
  const frame = ticksForFrames(1, fps);
  if (!frame) return;
  const nominal = BigInt(from) * frame;
  const samples = Math.round(offset * hz);
  const delta = offset - from / fps;
  const shift = Math.round(delta * hz);
  // At fractional frame rates the frame origin itself may lie between samples.
  let slip: bigint;
  if (Number.isSafeInteger(samples) && Math.abs(samples / hz - offset) < 1e-9) {
    slip = BigInt(samples) * sampleTicks - nominal;
  } else if (Math.abs(shift / hz - delta) < 1e-9) slip = BigInt(shift) * sampleTicks;
  else return;
  if (!slip || slip * 2n < -frame || slip * 2n > frame) return;
  return `<pproTicksIn>${nominal + slip}</pproTicksIn><pproTicksOut>${BigInt(to) * frame + slip}</pproTicksOut>`;
}
