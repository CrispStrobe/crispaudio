import type {FadeCurve} from '../types/audio';
export function fadeValue(progress:number,curve:FadeCurve):number {
  const p=Math.max(0,Math.min(1,progress));
  return curve==='exponential'?(Math.exp(6*p)-1)/(Math.exp(6)-1):curve==='scurve'?p*p*(3-2*p):p;
}
export function envelopeValue(time:number,duration:number,fadeIn:number,fadeOut:number,inCurve:FadeCurve,outCurve:FadeCurve):number {
  if(time<0||time>duration)return 0;
  return (fadeIn>0?fadeValue(time/fadeIn,inCurve):1)*(fadeOut>0?fadeValue((duration-time)/fadeOut,outCurve):1);
}

/** Schedule a new fade node, including direct starts inside an existing fade. */
export function scheduleEnvelope(
  param: AudioParam, start: number, offset: number, duration: number, fadeIn: number, fadeOut: number,
  inCurve: FadeCurve, outCurve: FadeCurve,
) {
  const at = (t: number) => envelopeValue(t, duration, fadeIn, fadeOut, inCurve, outCurve);
  // A source can start on the nearest sample while its first automation
  // point lies an ULP later. Never expose the GainNode's default unity.
  const initial = at(offset);
  param.value = initial;
  param.setValueAtTime(initial, start);
  if (offset >= duration || (!fadeIn && !fadeOut)) return;

  const boundaries = [offset, fadeIn, duration - fadeOut, duration]
    .filter(t => t >= offset && t <= duration).sort((a, b) => a - b);
  for (let i = 1; i < boundaries.length; i++) {
    const a = boundaries[i - 1], b = boundaries[i];
    const from = start + (a - offset), to = start + (b - offset);
    if (to <= from) continue;
    const rising = a < fadeIn, falling = b > duration - fadeOut;
    // The product of overlapping fades is curved even for two linear ramps.
    const overlap = rising && falling;
    if (!overlap && (!rising || inCurve === 'linear') && (!falling || outCurve === 'linear')) {
      param.linearRampToValueAtTime(at(b), to);
      continue;
    }
    // Sample by progress, so a millisecond fade keeps its shape. Use one
    // Web Audio curve event per interval instead of thousands of ramps.
    const steps = overlap ? 2048 : 1024;
    const values = new Float32Array(steps + 1);
    for (let j = 0; j < steps; j++) values[j] = at(a + (b - a) * j / steps);
    values[steps] = at(b);
    // AudioParam rejects overlapping events. Floating-point addition can
    // put from + (to - from) just past the following event's start time.
    const span = to - from;
    param.setValueCurveAtTime(values, from, from + span > to ? span * (1 - 2 * Number.EPSILON) : span);
  }
}
