import type {GainPoint} from '../../types/audio';
import {validCutMix} from './audioLevels';
import type {CutItem, CutMix, CutTimeline, CutTrack} from './model';
import {maxXmlLevel} from './xmemlLevels';

const epsilon = 1e-9;
const maxKeys = 10000;
type Format = 'fcpxml' | 'xmeml';
type Warn = (en: string, de: string) => void;

/** A clip envelope is already multiplied by the fader. Never let it change
 * another, unkeyed clip. Use alternating lanes at butt edits so two different
 * values can occupy the same clock without a ramp through the cut. */
export function restoreXmlGain(cuts: CutTimeline, warn: Warn) {
  const result: CutTrack[] = [];
  let keyed = false;
  for (const track of cuts.tracks) {
    if (!track.clips.some(c => c.xmlGain)) { result.push(track); continue; }
    keyed = true;
    const plain: CutTrack = {...track, clips: []};
    const lanes: CutTrack[] = [];
    for (const [i, clip] of track.clips.entries()) {
      if (!clip.xmlGain) { plain.clips.push(clip); continue; }
      if (track.kind !== 'Audio' || track.mix || clip.dissolve || track.clips[i + 1]?.dissolve ||
          (clip.audio?.gain ?? 1) !== 1) throw new Error('otio.invalidLevels');
      const {xmlGain, ...item} = clip;
      const keys = xmlGain.map(({time, value}) => {
        // Cancel clock subtraction noise, especially on the two samples
        // bounding a step. Do not quantize arbitrary imported subframes.
        const hz = cuts.sampleRate;
        const at = hz ? Math.round(time * hz) / hz : time;
        return {time: Math.abs(at - time) <= epsilon ? at : time, value};
      });
      if (keys.length < 2 || Math.abs(keys[0].time - item.startTime) > epsilon ||
          Math.abs(keys.at(-1)!.time - item.startTime - item.duration) > epsilon ||
          xmlGain.some(k => k.curve === 'step') || !validCutMix({volume: 1, automation: keys}))
        throw new Error('otio.invalidLevels');
      let lane = lanes.find(t => t.mix!.automation.length + keys.length <= maxKeys &&
        t.mix!.automation.at(-1)!.time < keys[0].time - epsilon);
      if (!lane) {
        if (result.length + lanes.length >= 128) throw new Error('otio.limit');
        lane = {...track, clips: [], mix: {volume: 1, automation: []}};
        lanes.push(lane);
      }
      lane.clips.push(item);
      lane.mix!.automation.push(...keys);
    }
    if (plain.clips.length) result.push(plain);
    result.push(...lanes);
  }
  if (keyed) {
    if (result.length > 128) throw new Error('otio.limit');
    cuts.tracks = result;
    warn('Clip keyframes become track automation with linear amplitude between points. Adjacent clips can use separate tracks.',
      'Clip-Keyframes werden zu Spurautomation mit linearer Amplitude zwischen den Punkten. Angrenzende Clips können auf getrennten Spuren liegen.');
  }
}

function onGrid(time: number, rate: number) {
  return Math.abs(time - Math.round(time * rate) / rate) <= epsilon;
}

// First clock strictly after t. An exact step belongs to the new value.
function upper(points: GainPoint[], t: number) {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Project only the visible, half-open window. The last key is an endpoint
 * for interpolation. A jump exactly on the out point belongs to the next
 * clip. Return undefined if a stem is required, never round a jump to fit. */
export function projectXmlGain(format: Format, mix: CutMix, startTime: number, duration: number,
  gain: number, hz: number, fps: number, sourceFps: number): GainPoint[][] | undefined {
  const fcpx = format === 'fcpxml';
  const first = Math.round(startTime * hz), last = Math.round((startTime + duration) * hz);
  const start = first / hz, end = last / hz;
  if (last <= first || Math.abs(start - startTime) > epsilon || Math.abs(end - startTime - duration) > epsilon ||
      !fcpx && (!onGrid(start, fps) || !onGrid(end, fps) || !onGrid(duration, sourceFps))) return;
  const points = mix.automation;
  const scale = mix.volume * gain;
  const limit = fcpx ? 10 ** (12 / 20) : maxXmlLevel;
  const min = fcpx ? 10 ** (-96 / 20) : -1;
  const inside = (value: number) => value >= 0 && value > min && value <= limit;
  function at(t: number, i: number) {
    if (!i) return points[0].value;
    const a = points[i - 1], b = points[i];
    return !b || a.curve === 'step' ? a.value :
      a.value + (b.value - a.value) * (t - a.time) / (b.time - a.time);
  }
  let i = upper(points, start);
  const initial = at(start, i) * scale;
  if (!inside(initial)) return;
  let part = [{time: start, value: initial}];
  const parts = [part];
  let count = 1;

  // Limit the error even for a reader that interpolates in dB. The
  // linear interpolation error of exp(x) is at most max(exp(x)) * dx²/8.
  // Stop at adjacent samples, which have no interior sample to approximate.
  function add(frame: number, value: number): boolean {
    const a = part.at(-1)!;
    const from = Math.round(a.time * hz);
    if (frame <= from || !inside(value) || count >= maxKeys) return false;
    if (fcpx && frame > from + 1 && Math.max(value, a.value) * Math.log(value / a.value) ** 2 > 8e-5) {
      const mid = Math.floor((from + frame) / 2);
      const level = a.value + (value - a.value) * (mid - from) / (frame - from);
      if (!add(mid, level) || !add(frame, value)) return false;
    } else {
      part.push({time: frame / hz, value});
      count++;
    }
    return true;
  }
  for (; i < points.length && points[i].time < end; i++) {
    const p = points[i], frame = Math.round(p.time * hz);
    if (p.time !== frame / hz || !fcpx && !onGrid(p.time - start, sourceFps)) return;
    const value = p.value * scale;
    if (i && points[i - 1].curve === 'step' && points[i - 1].value !== p.value) {
      const held = points[i - 1].value * scale;
      if (fcpx) {
        if ((frame - 1) / hz > part.at(-1)!.time && !add(frame - 1, held)) return;
      } else {
        if (!onGrid(p.time, fps) || !add(frame, held) || !inside(value) || count >= maxKeys) return;
        part = [{time: p.time, value}];
        parts.push(part);
        count++;
        continue;
      }
    }
    if (!add(frame, value)) return;
  }
  if (!add(last, at(end, i) * scale)) return;
  return parts;
}

/** Both XML writers consume the same projected points used during planning. */
export function keyXmlClip(clip: CutItem, keys: GainPoint[][]): CutItem[] {
  return keys.map(xmlGain => {
    const startTime = xmlGain[0].time;
    const duration = xmlGain.at(-1)!.time - startTime;
    // Only an actual split advances the source. Normalizing the timeline
    // clock must never turn an exact source sample into a fractional one.
    const sourceOffset = clip.sourceOffset + (startTime - keys[0][0].time);
    return {...clip, startTime, duration, sourceOffset, xmlGain,
      audio: clip.audio ? {...clip.audio, gain: 1} : undefined};
  });
}
