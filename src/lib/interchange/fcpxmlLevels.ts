import type {CutAudio, CutItem} from './model';
import {validCutAudio} from './audioLevels';
import {fcpxTime, parseFcpxTime} from './fcpxmlTime';
import {children} from './xmlPreflight';

type Warn = (en: string, de: string) => void;
type Fail = (en: string, de: string) => never;
const epsilon = 1e-9;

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
                               warn: Warn, fail: Fail): CutAudio | undefined {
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
  if (param && param.getAttribute('enabled') !== '0') {
    charge(param);
    if ((param.hasAttribute('enabled') && param.getAttribute('enabled') !== '1') ||
        !param.getAttribute('name')) invalid();
    const parts = children(param);
    if ((param.getAttribute('key') ?? param.getAttribute('name')) !== 'amount' ||
        parts.some(child => !['fadeIn', 'fadeOut'].includes(child.tagName))) {
      warn('Keyframed or unsupported clip volume and its fades are omitted. Check the audio level.',
        'Animierter oder nicht unterstützter Clip-Pegel und zugehörige Blenden entfallen. Lautstärke prüfen.');
      return;
    }
    const value = param.getAttribute('value');
    if (value !== null) {
      const given = amount(value);
      if (initial !== null && given !== gain) invalid();
      gain = given;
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
  return {gain, fadeInDuration, fadeOutDuration, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
}

// A compound can expose only the middle of a child. Never restart a ramp
// at a new cut or stretch one to fill the shortened clip.
export function trimFcpxVolume(cut: CutItem, volume: CutAudio | undefined, left: number, right: number,
                               inherited: number, muted: boolean, warn: Warn, fail: Fail) {
  const gain = muted ? 0 : (volume?.gain ?? 1) * inherited;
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
  const {audio} = clip;
  if (!audio) return {adjustment: '', component: ''};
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
  const db = audio.gain === 0 ? 0 : 20 * Math.log10(audio.gain);
  checkRange(db, warn);
  const value = db.toFixed(14).replace(/\.?0+$/, '');
  const adjustment = fades || db !== 0
    ? `<adjust-volume amount="${value}dB"` + (fades ? `><param name="amount">${fades}</param></adjust-volume>` : '/>')
    : '';
  return {adjustment, component};
}
