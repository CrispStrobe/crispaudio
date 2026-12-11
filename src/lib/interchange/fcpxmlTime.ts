import { xmemlRate } from './xmemlTime';

// FCPXML 1.10, common entities. Validate the integer components before
// converting the ratio to the project's seconds representation.
export function parseFcpxTime(value: string): number {
  const match = /^(-?\d{1,19})(?:\/(\d{1,10}))?s$/.exec(value);
  if (!match) throw new RangeError('Invalid FCPXML time');
  const n = BigInt(match[1]), d = BigInt(match[2] ?? '1');
  if (n < -(1n << 63n) || n >= 1n << 63n || d === 0n || d >= 1n << 32n) {
    throw new RangeError('FCPXML time out of range');
  }
  return Number(n) / Number(d);
}

function ratio(n: number, d: number) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d < 1 || d > 0xffffffff) {
    throw new RangeError('Invalid FCPXML time');
  }
  let a = Math.abs(n), b = d;
  while (b) [a, b] = [b, a % b];
  return d === a ? (n / a) + 's' : (n / a) + '/' + (d / a) + 's';
}

/** Write exact frame and sample counts when on grid. Mixed coordinates
 * (e.g. an audio anchor relative to an NTSC trim) use a common multiple of
 * the standard audio and frame denominators. Never sum rounded durations. */
export function fcpxTime(seconds: number, rate?: number): string {
  if (rate !== undefined) {
    const {ntsc, timebase} = rate <= 120 ? xmemlRate(rate) : {ntsc: false, timebase: rate};
    const multiplier = ntsc ? 1001 : 1;
    const den = timebase * (ntsc ? 1000 : 1);
    const num = Math.round(seconds * den / multiplier) * multiplier;
    if (Math.abs(num / den - seconds) <= 5e-10) return ratio(num, den);
  }
  const scale = 1411200000;
  return ratio(Math.round(seconds * scale), scale);
}
