import {validAutomationCurve} from '../mixAutomation';
import type {CutAudio, CutMix, CutTimeline, CutTrack} from './model';

const validGain = (n: number) => Number.isFinite(n) && n >= 0 && n <= 4;
const validCurve = (c: string) => c === 'linear' || c === 'exponential' || c === 'scurve';

export function validCutAudio(audio: CutAudio, duration: number): boolean {
  return !!audio && validGain(audio.gain) && Number.isFinite(duration) && duration > 0 &&
    validCurve(audio.fadeInCurve) && validCurve(audio.fadeOutCurve) &&
    [audio.fadeInDuration, audio.fadeOutDuration].every(n =>
      Number.isFinite(n) && n >= 0 && n <= duration + 1e-9);
}

function keysOnly(value: object, allowed: string[]) {
  return Object.keys(value).every(key => allowed.includes(key));
}

export function validCutMix(mix: CutMix): boolean {
  return !!mix && validGain(mix.volume) && Array.isArray(mix.automation) && mix.automation.length <= 10000 &&
    mix.automation.every((point, i, lane) => {
      if (!point || !Number.isFinite(point.time) || point.time < 0 || point.time > 7 * 86400 ||
          (i && lane[i - 1].time >= point.time) || !validGain(point.value) || !validAutomationCurve(point) ||
          !keysOnly(point, ['time', 'value', 'curve', 'shapeReview'])) return false;
      const review = point.shapeReview;
      return !review || (keysOnly(review, ['shape', 'intervals', 'controls']) &&
        (!review.controls || keysOnly(review.controls, ['x1', 'y1', 'x2', 'y2'])));
    });
}

export function levelCounts(tracks: CutTrack[]) {
  let gains = 0, fades = 0, faders = 0, points = 0;
  for (const track of tracks) {
    if (track.kind !== 'Audio') continue;
    if (track.mix) {
      faders += Number(track.mix.volume !== 1);
      points += track.mix.automation.length;
    }
    for (const {audio} of track.clips) {
      if (!audio) continue;
      gains += Number(audio.gain !== 1);
      fades += Number(audio.fadeInDuration > 0) + Number(audio.fadeOutDuration > 0);
    }
  }
  return {gains, fades, faders, points};
}

/** Count only active mappings lost in this output. With multiple portable
 * formats the same source track can have a different outcome in each edit. */
export function mixLossWarnings(cuts: CutTimeline, format: 'FCPXML' | 'xmeml' | 'AAF', language: 'en' | 'de') {
  const {gains, fades, faders, points} = levelCounts(cuts.tracks.filter(t => format !== 'AAF' || t.enabled));
  const de = language === 'de';
  const losses: string[] = [];
  if (format === 'xmeml' && fades) losses.push((de ? 'separate Clip-Blenden' : 'independent clip fades') + ' × ' + fades);
  if (format === 'AAF') {
    if (gains) losses.push((de ? 'Clip-Pegel' : 'clip gains') + ' × ' + gains);
    if (fades) losses.push((de ? 'Clip-Blenden' : 'clip fades') + ' × ' + fades);
  }
  if (faders) losses.push((de ? 'Spurpegel' : 'track faders') + ' × ' + faders);
  if (points) losses.push((de ? 'Punkte der Pegelautomation' : 'gain automation points') + ' × ' + points);
  if (!losses.length) return [];
  const silent = cuts.tracks.some(t => t.kind === 'Audio' && (format !== 'AAF' || t.enabled) &&
    (t.mix?.volume === 0 || t.mix?.automation.some(p => p.value === 0) ||
     (format === 'AAF' && t.clips.some(c => c.audio?.gain === 0))));
  const notice = silent ? (de ? ' Stumme Abschnitte können hörbar werden.' : ' Silent passages may become audible.') : '';
  return [format + (de ? ' lässt folgende Einstellungen aus · ' : ' omits ') + losses.join(', ') + '.' + notice];
}
