import type {GainPoint} from '../../types/audio';
import type {CutAudio, CutItem} from './model';
import {validCutAudio, validCutMix} from './audioLevels';
import {fcpxTime, parseFcpxTime} from './fcpxmlTime';
import {children} from './xmlPreflight';

type Warn = (en: string, de: string) => void;
type Fail = (en: string, de: string) => never;
const epsilon = 1e-9;
type Volume = CutAudio & {keys?: GainPoint[]};
const keyRange = (gain: number) => gain > 10 ** (-96 / 20) && gain <= 10 ** (12 / 20);

function checkRange(db: number, warn: Warn) {
  if (db <= -96 || db > 12) warn(
    'Check extreme clip gain in Final Cut. Finite dB values are treated as gain, including −96 dB.',
    'Extremen Clip-Pegel in Final Cut prüfen. Auch −96 dB gilt als endlicher Pegel.');
}

function overlapping(warn: Warn) {
  warn('Overlapping clip fades are omitted.', 'Überlappende Clip-Blenden entfallen.');
}

function nonlinear(side: string, warn: Warn) {
  if (side === 'fadeIn') warn('A non-linear clip fade-in is omitted.', 'Eine nichtlineare Einblendung entfällt.');
  else warn('A non-linear clip fade-out is omitted.', 'Eine nichtlineare Ausblendung entfällt.');
}

// FCPXML 1.10 DTD. Only an explicit linear curve matches our linear fade.
// A missing type defaults to easeIn or easeOut. The amount is in dB.
// https://developer.apple.com/documentation/professional-video-applications/adjust-volume
export function readFcpxVolume(volume: Element, duration: number, charge: (el: Element) => void,
                               warn: Warn, fail: Fail, local?: number): Volume | undefined {
  function invalid(): never {
    return fail('Invalid clip gain or fade.', 'Ungültiger Clip-Pegel oder ungültige Blende.');
  }
  function amount(value: string) {
    if (value.length > 64 || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)dB$/.test(value)) invalid();
    const db = Number(value.slice(0, -2));
    const gain = 10 ** (db / 20);
    if (!(gain > 0 && gain <= 4 + 1e-12)) invalid();
    checkRange(db, warn);
    return Math.min(4, gain);
  }
  charge(volume);
  const initial = volume.getAttribute('amount');
  let gain = initial === null ? 1 : amount(initial);
  const params = children(volume);
  if (params.length > 1 || (params.length && params[0].tagName !== 'param')) invalid();
  const param = params[0];
  let fadeInDuration = 0, fadeOutDuration = 0;
  let keys: GainPoint[] | undefined;
  if (param && param.getAttribute('enabled') !== '0') {
    charge(param);
    if ((param.hasAttribute('enabled') && param.getAttribute('enabled') !== '1') ||
        !param.getAttribute('name')) invalid();
    const parts = children(param);
    function unsupported() {
      warn('Keyframed or unsupported clip volume and its fades are omitted. Check the audio level.',
        'Animierter oder nicht unterstützter Clip-Pegel und zugehörige Blenden entfallen. Lautstärke prüfen.');
      return undefined;
    }
    if ((param.getAttribute('key') ?? param.getAttribute('name')) !== 'amount') return unsupported();
    // FCPXML 1.10 param order: optional fade edges, then keyframeAnimation.
    // curve defaults to smooth, even when the interpolation is linear.
    // Never substitute the static amount for an unsupported animation.
    const animation = parts.at(-1)?.tagName === 'keyframeAnimation' ? parts.pop() : undefined;
    if (parts.some(child => !['fadeIn', 'fadeOut'].includes(child.tagName))) return unsupported();
    const value = param.getAttribute('value');
    if (value !== null) {
      const given = amount(value);
      if (initial !== null && given !== gain) invalid();
      gain = given;
    }
    if (animation) {
      charge(animation);
      if (animation.childElementCount > 10000) invalid();
      if (local === undefined || animation.childElementCount < 2 || animation.hasAttributes() ||
          [...volume.attributes].some(a => a.name !== 'amount') ||
          [...param.attributes].some(a => !['name', 'key', 'value', 'enabled'].includes(a.name))) return unsupported();
      keys = [];
      for (const key of children(animation)) {
        if (key.tagName !== 'keyframe' || key.firstElementChild || key.getAttribute('curve') !== 'linear' ||
            (key.getAttribute('interp') ?? 'linear') !== 'linear' ||
            [...key.attributes].some(a => !['time', 'value', 'curve', 'interp'].includes(a.name))) return unsupported();
        let clock: number;
        try { clock = parseFcpxTime(key.getAttribute('time') ?? ''); }
        catch { return invalid(); }
        const time = clock - local, value = amount(key.getAttribute('value') ?? '');
        if (Math.abs(clock) > 7 * 86400 || (keys.length && time <= keys.at(-1)!.time)) invalid();
        if (!keyRange(value)) return unsupported();
        keys.push({time, value});
      }
      // Animation takes precedence over fallback amount/value.
      gain = 1;
    }
    if (parts.length > 2 || (parts.length === 2 &&
        (parts[0].tagName !== 'fadeIn' || parts[1].tagName !== 'fadeOut'))) invalid();
    for (const fade of parts) {
      if (fade.firstElementChild) invalid();
      let seconds: number;
      try { seconds = parseFcpxTime(fade.getAttribute('duration') ?? ''); }
      catch { return invalid(); }
      if (seconds < 0 || seconds > duration + epsilon) invalid();
      const type = fade.getAttribute('type');
      if (type !== null && !['linear', 'easeIn', 'easeOut', 'easeInOut'].includes(type)) invalid();
      if (type !== 'linear') {
        if (seconds > 0) nonlinear(fade.tagName, warn);
        continue;
      }
      if (fade.tagName === 'fadeIn') fadeInDuration = Math.min(seconds, duration);
      else fadeOutDuration = Math.min(seconds, duration);
    }
  }
  if (fadeInDuration + fadeOutDuration > duration + epsilon) {
    overlapping(warn);
    fadeInDuration = fadeOutDuration = 0;
  }
  return {gain, fadeInDuration, fadeOutDuration, fadeInCurve: 'linear', fadeOutCurve: 'linear', keys};
}

// A compound can expose only the middle of a child. Never restart a ramp
// at a new cut or stretch one to fill the shortened clip.
export function trimFcpxVolume(cut: CutItem, volume: Volume | undefined, left: number, right: number,
                               inherited: number, muted: boolean, warn: Warn, fail: Fail) {
  let gain = muted ? 0 : (volume?.gain ?? 1) * inherited;
  if (volume?.keys && !muted) {
    // Source-time keys can extend beyond both cuts, especially through a
    // trimmed compound. Preserve slopes at the boundaries on the new clock.
    const end = left + cut.duration;
    const keys = volume.keys;
    const point = (time: number, value: number) => ({time: cut.startTime + (time - left), value: value * inherited});
    function boundary(time: number) {
      // A key before the in point has a negative local time and still
      // controls the slope. Do not normalize it as a project point.
      const i = keys.findIndex(p => p.time >= time - epsilon);
      if (i < 0) return point(time, keys.at(-1)!.value);
      const a = keys[i - 1], b = keys[i];
      if (!a || b.time <= time + epsilon) return point(time, b.value);
      return point(time, a.value + (b.value - a.value) * (time - a.time) / (b.time - a.time));
    }
    cut.xmlGain = [
      boundary(left),
      ...keys.filter(k => k.time > left + epsilon && k.time < end - epsilon).map(k => point(k.time, k.value)),
      boundary(end),
    ];
    if (!validCutMix({volume: 1, automation: cut.xmlGain}) || cut.xmlGain.some(p => p.value <= 0))
      fail('Invalid combined gain keyframes.', 'Ungültige kombinierte Pegel-Keyframes.');
    gain = 1;
  }
  function retained(seconds = 0, removed: number) {
    if (seconds <= removed) return 0;
    if (removed > epsilon || seconds > cut.duration + epsilon) {
      warn('A clip fade cut by a container trim is omitted.',
        'Eine durch den Container-Ausschnitt verkürzte Clip-Blende entfällt.');
      return 0;
    }
    return Math.min(seconds, cut.duration);
  }
  const fadeInDuration = retained(volume?.fadeInDuration, left);
  const fadeOutDuration = retained(volume?.fadeOutDuration, right);
  if (gain === 1 && !fadeInDuration && !fadeOutDuration) return;
  const audio: CutAudio = {gain, fadeInDuration, fadeOutDuration, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
  if ((!muted && gain === 0) || !validCutAudio(audio, cut.duration)) {
    fail('Combined clip gain is out of range.', 'Kombinierter Clip-Pegel außerhalb des zulässigen Bereichs.');
  }
  cut.audio = audio;
}

export function writeFcpxVolume(clip: CutItem, channels: number | undefined, hz: number, start: number,
                                warn: Warn, fail: Fail) {
  const {xmlGain} = clip;
  if (!clip.audio && !xmlGain) return {adjustment: '', component: ''};
  const audio: CutAudio = clip.audio ?? {gain: 1, fadeInDuration: 0, fadeOutDuration: 0,
    fadeInCurve: 'linear', fadeOutCurve: 'linear'};
  if (!validCutAudio(audio, clip.duration)) {
    fail('Invalid clip gain or fade.', 'Ungültiger Clip-Pegel oder ungültige Blende.');
  }
  let component = '';
  // A finite attenuation is never a substitute for silence. A source-time
  // mute leaves the picture and independently connected items enabled.
  // https://developer.apple.com/documentation/professional-video-applications/mute
  if (audio.gain === 0) {
    if (channels !== 1 && channels !== 2) {
      fail('Zero gain requires a known mono or stereo layout.',
        'Ein stummer Clip erfordert ein bekanntes Mono- oder Stereoformat.');
    }
    component = `<audio-channel-source srcCh="${channels === 1 ? '1' : '1,2'}">` +
      `<mute start="${fcpxTime(start, hz)}" duration="${fcpxTime(clip.duration, hz)}"/></audio-channel-source>`;
    warn('Zero clip gain uses a full-range channel mute. Check silence in the destination editor.',
      'Bei Clip-Pegel null werden alle Kanäle für die Clip-Dauer stummgeschaltet. Stille im Zielprogramm prüfen.');
  }
  let fades = '';
  if (audio.fadeInDuration + audio.fadeOutDuration > clip.duration + epsilon) overlapping(warn);
  else for (const side of ['fadeIn', 'fadeOut'] as const) {
    const seconds = audio[`${side}Duration`];
    if (!seconds) continue;
    if (audio[`${side}Curve`] !== 'linear') {
      nonlinear(side, warn);
      continue;
    }
    const duration = fcpxTime(seconds, hz);
    if (duration === '0s') fail('Clip fade is too short.', 'Clip-Blende ist zu kurz.');
    fades += `<${side} type="linear" duration="${duration}"/>`;
  }
  const decibels = (db: number) => db.toFixed(14).replace(/\.?0+$/, '') + 'dB';
  if (xmlGain) {
    const invalid = () => fail('Invalid clip gain keyframes.', 'Ungültige Clip-Pegel-Keyframes.');
    if (audio.gain !== 1 || !validCutMix({volume: 1, automation: xmlGain}) || xmlGain.length < 2 ||
        Math.abs(xmlGain[0].time - clip.startTime) > epsilon ||
        Math.abs(xmlGain.at(-1)!.time - clip.startTime - clip.duration) > epsilon) invalid();
    let previous = -Infinity;
    const keys = xmlGain.map(p => {
      if (!keyRange(p.value) || p.curve === 'step' || p.shapeReview) invalid();
      const time = fcpxTime(start + (p.time - clip.startTime), hz);
      const clock = parseFcpxTime(time);
      if (clock <= previous || clock > 7 * 86400) invalid();
      previous = clock;
      const value = decibels(20 * Math.log10(p.value));
      return `<keyframe time="${time}" value="${value}" interp="linear" curve="linear"/>`;
    });
    return {adjustment: `<adjust-volume><param name="amount">${fades}<keyframeAnimation>` +
      keys.join('') + '</keyframeAnimation></param></adjust-volume>', component};
  }
  const db = audio.gain === 0 ? 0 : 20 * Math.log10(audio.gain);
  checkRange(db, warn);
  const adjustment = fades || db !== 0
    ? `<adjust-volume amount="${decibels(db)}"` + (fades ? `><param name="amount">${fades}</param></adjust-volume>` : '/>')
    : '';
  return {adjustment, component};
}
