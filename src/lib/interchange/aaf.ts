import type {CutAudio, CutMedia, CutMix, CutTimeline} from './model';
import {mixLossWarnings, validCutAudio, validCutMix} from './audioLevels';
import {supportsDropFrame, xmemlRate} from './xmemlTime';

// Mirrors aaf/src/lib.rs. The Rust boundary validates every count and range.
interface Clock {
  num: number;
  den: number;
  frame: number;
  drop: boolean;
  sub: [number, number] | null;
}
interface Source {
  name: string;
  url: string;
  /** Review only. Bind a picked path and send the identity separately at preview. */
  pcmLink?: CutMedia['pcmLink'];
  reel: string;
  rate: number;
  frames: number;
  channels: number;
  clock: Clock | null;
}
interface Clip {
  gain?: number;
  fadeIn?: number;
  fadeOut?: number;
  name: string;
  source: number;
  start: number;
  offset: number;
  length: number;
}
interface Track {
  volume?: number;
  gainPoints?: {sample: number; value: number}[];
  name: string;
  rate: number;
  length: number;
  clips: Clip[];
}
export type AafLevels = 'separate' | 'combined' | 'dry';
export interface AafEdit {
  name: string;
  clock: Clock | null;
  sources: Source[];
  tracks: Track[];
}

export function initialAafDelivery(edit: AafEdit) {
  return edit.sources.some(s => s.pcmLink) ? {embedded: true, channels: 'keep', handles: 0} as const : undefined;
}

/** Both extraction and packaging create exactly one child of a picked directory. */
export function validAafFolder(name: string) {
  return !!name && name.trim() === name && name.length <= 128
    && !/[\\/<>:"|?*]|[.]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])([.]|$)/i.test(name)
    && !Array.from(name).some(c => c.charCodeAt(0) < 32);
}

export function aafFolderPath(parent: string, name: string) {
  if (!validAafFolder(name)) throw new Error('otio.aafFolderError');
  const separator = parent.startsWith('/') ? '/' : '\\';
  return (parent.endsWith(separator) ? parent : parent + separator) + name;
}

function seconds(clock: Clock) {
  return (clock.frame + (clock.sub ? clock.sub[0] / clock.sub[1] : 0)) * clock.den / clock.num;
}

function clipAudio(c: Clip, rate: number): CutAudio | undefined {
  if (c.gain === undefined && c.fadeIn === undefined && c.fadeOut === undefined) return;
  const audio: CutAudio = {
    gain: c.gain ?? 1, fadeInCurve: 'linear', fadeOutCurve: 'linear',
    fadeInDuration: (c.fadeIn ?? 0) / rate, fadeOutDuration: (c.fadeOut ?? 0) / rate,
  };
  requireAaf(validCutAudio(audio, c.length / rate) && [c.fadeIn, c.fadeOut].every(n =>
    n === undefined || Number.isSafeInteger(n)) && (c.fadeIn ?? 0) + (c.fadeOut ?? 0) <= c.length, 'invalidLevels');
  return audio;
}

function trackMix(t: Track): CutMix | undefined {
  if (t.volume === undefined && !t.gainPoints?.length) return;
  const mix = {volume: t.volume ?? 1, automation: (t.gainPoints ?? []).map(({sample, value}) => {
    requireAaf(Number.isSafeInteger(sample) && sample <= t.length, 'invalidLevels');
    return {time: sample / t.rate, value};
  })};
  requireAaf(validCutMix(mix), 'invalidLevels');
  return mix;
}

/** The same reviewed bindings, duration checks and Apply transaction as OTIO. */
export function fromAaf(edit: AafEdit, warning: string): CutTimeline {
  const {clock} = edit;
  return {
    name: edit.name, markers: [], warnings: [warning],
    frameRate: clock ? clock.num / clock.den : undefined, dropFrame: clock?.drop,
    globalStart: clock ? seconds(clock) : 0,
    duration: Math.max(...edit.tracks.map(track => track.length / track.rate)),
    media: edit.sources.map((src, i) => ({
      key: String(i), kind: 'Audio', name: src.name, url: src.url, reel: src.reel || undefined,
      sampleRate: src.rate, channels: src.channels, duration: src.frames / src.rate,
      sourceRate: src.clock ? src.clock.num / src.clock.den : undefined,
      sourceDropFrame: src.clock?.drop, sourceStart: src.clock ? seconds(src.clock) : undefined,
    })),
    tracks: edit.tracks.map(track => ({
      name: track.name, kind: 'Audio', enabled: true, mix: trackMix(track),
      clips: track.clips.map(c => ({
        name: c.name, mediaKey: String(c.source), audio: clipAudio(c, track.rate), startTime: c.start / track.rate,
        sourceOffset: c.offset / track.rate, duration: c.length / track.rate,
      })),
    })),
  };
}

function requireAaf(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('otio.' + reason);
}
function samples(seconds: number, rate: number, reason = 'aafGrid') {
  const n = seconds * rate;
  requireAaf(Number.isSafeInteger(Math.round(n)) && n >= 0 && Math.abs(n - Math.round(n)) <= 0.00005, reason);
  return Math.round(n);
}
function clock(start: number, fps: number, drop = false, hz?: number): Clock {
  const rate = (() => {
    try { return xmemlRate(fps); }
    catch { throw new Error('otio.aafClock'); }
  })();
  requireAaf([24,25,30,50,60].includes(rate.timebase) && (!drop || supportsDropFrame(fps))
    && Number.isFinite(start) && start >= 0 && start <= 7 * 86400, 'aafClock');
  const num = rate.timebase * (rate.ntsc ? 1000 : 1), den = rate.ntsc ? 1001 : 1;
  const value = start * rate.fps, frame = Math.round(value);
  if (Math.abs(value - frame) <= 1e-8) return {num, den, frame, drop, sub: null};
  requireAaf(hz, 'aafClock');
  // At 24 fps or NTSC a picture frame need not start on an audio sample.
  // A trimmed file can start N samples after such a frame. Recover that
  // phase only if the combined grid is unambiguous at this magnitude and
  // converting back reproduces exactly the stored seconds.
  if ((hz * den) % num !== 0 && Math.abs(start * hz - Math.round(start * hz)) > 0.00005) {
    let a = num, b = hz * den;
    while (b) [a, b] = [b, a % b];
    const step = num / a, grid = hz * den / a; // picture-frame units per sample = step / grid
    const whole = Math.floor(value), residual = Math.round((value - whole) * grid);
    const candidate: Clock = {num, den, frame: whole, drop, sub: [residual, grid]};
    requireAaf(value * Number.EPSILON * grid < 0.125 && residual > 0 && residual < grid
      && seconds(candidate) === start, 'aafGrid');
    // Look back at most one cycle for a nonnegative whole-frame origin.
    for (let back = 0; back < step && back <= whole; back++) {
      if ((back * grid + residual) % step === 0) return candidate;
    }
    throw new Error('otio.aafGrid');
  }
  const units = BigInt(samples(start, hz)) * BigInt(num);
  const divisor = BigInt(hz * den);
  return {num, den, drop, frame: Number(units / divisor), sub: [Number(units % divisor), Number(divisor)]};
}

// AAF control times are normalized signed 32-bit rationals. Never round a
// position to a different sample, even on long high-rate recordings.
function requireTime(sample: number, length: number) {
  let a = length, b = sample;
  while (b) [a, b] = [b, a % b];
  requireAaf(length / a <= 0x7fffffff, 'aafLevelGrid');
}

function level(value: number) {
  const n = Math.round(value * 1e8);
  requireAaf(n > 0 || value === 0, 'aafLevelRange');
  return n / 1e8;
}

function setClipAudio(clip: Clip, audio: CutAudio, rate: number) {
  requireAaf(validCutAudio(audio, clip.length / rate), 'invalidLevels');
  const gain = level(audio.gain);
  if (gain !== 1) clip.gain = gain;
  const start = samples(audio.fadeInDuration, rate, 'aafLevelGrid');
  const end = samples(audio.fadeOutDuration, rate, 'aafLevelGrid');
  requireAaf((!start || audio.fadeInCurve === 'linear') && (!end || audio.fadeOutCurve === 'linear') &&
    start + end <= clip.length, 'aafFadeShape');
  if (start) { requireTime(start, clip.length); clip.fadeIn = start; }
  if (end) { requireTime(end, clip.length); clip.fadeOut = end; }
}

function setTrackMix(track: Track, mix: CutMix, duration: number, combine: boolean) {
  requireAaf(validCutMix(mix), 'invalidLevels');
  // Readers which only apply one effect per track can use a combined
  // envelope. Multiplication by a constant preserves every linear span.
  const fold = combine && mix.automation.length > 0;
  const volume = fold ? 1 : level(mix.volume);
  if (volume !== 1) track.volume = volume;
  if (!mix.automation.length) return;
  const points: NonNullable<Track['gainPoints']> = [];
  for (const [i, point] of mix.automation.entries()) {
    const sample = samples(point.time, track.rate, 'aafLevelGrid');
    const factor = fold ? mix.volume : 1;
    const amplitude = point.value * factor;
    requireAaf(amplitude <= 4 && (amplitude > 0 || factor === 0 || point.value === 0), 'aafCombinedRange');
    const value = level(amplitude);
    const previous = points.at(-1);
    requireAaf(!previous || sample > previous.sample, 'aafLevelGrid');
    // A one-sample linear segment preserves a step on the source sample
    // grid. Do not add a duplicate point when the step is already adjacent.
    if (previous && mix.automation[i - 1].curve === 'step' &&
        sample > previous.sample + 1 && value !== previous.value) {
      points.push({sample: sample - 1, value: previous.value});
    }
    points.push({sample, value});
  }
  requireAaf(points.length <= 10000, 'aafPoints');
  const end = points.at(-1)!.sample;
  requireAaf(end <= duration * track.rate + 0.00005, 'aafLevelGrid');
  track.length = Math.max(track.length, end);
  track.gainPoints = points;
}

/** Only enabled sound lanes are written. Keep any longer picture/mute tail as filler. */
export function toAaf(cuts: CutTimeline, mode: AafLevels = 'separate', links: 'absolute' | 'numbered' = 'absolute'): AafEdit {
  const dry = mode === 'dry';
  const fps = cuts.frameRate ?? 25;
  const edit: AafEdit = {
    name: cuts.name, clock: clock(cuts.globalStart, fps, cuts.dropFrame), tracks: [], sources: [],
  };
  const media = new Map(cuts.media.map(m => [m.key, m]));
  const used = new Map<string, number>();
  function source(key: string) {
    const previous = used.get(key);
    if (previous !== undefined) return previous;
    const m = media.get(key);
    const link = m?.pcmLink, url = m?.url ?? '';
    requireAaf(m?.kind === 'Audio'
      && m.duration && m.sampleRate && Number.isInteger(m.sampleRate)
      && m.sampleRate >= 8000 && m.sampleRate <= 384000 && (m.channels === 1 || m.channels === 2), 'aafLinks');
    const frames = samples(m.duration, m.sampleRate);
    if (link) {
      requireAaf(links === 'absolute' && !url && link.otiozMember === undefined && link.codec === 1
        && [16, 24, 32].includes(link.bits) && link.frames === frames && /^[a-f0-9]{64}$/.test(link.sha256), 'aafLinks');
    } else {
      requireAaf((links === 'absolute' ? /^file:\/\/\/[^/]/ : /^media\/[0-9]{4}\.wav$/).test(url), 'aafLinks');
    }
    const index = edit.sources.length;
    edit.sources.push({
      name: m.name, url, reel: m.reel ?? '', channels: m.channels, rate: m.sampleRate,
      frames, ...(link && {pcmLink: link}),
      clock: m.sourceStart === undefined && !m.sourceRate ? null :
        clock(m.sourceStart ?? 0, m.sourceRate ?? fps, m.sourceDropFrame, m.sampleRate),
    });
    used.set(key, index);
    return index;
  }
  let items = 0, points = 0;
  for (const track of cuts.tracks) {
    if (track.kind !== 'Audio' || !track.enabled || !track.clips.length) continue;
    requireAaf(track.clips.every(c => c.speed === undefined), 'speedChanged');
    const rate = edit.sources[source(track.clips[0].mediaKey)].rate;
    let end = 0;
    const clips = track.clips.map(c => {
      const id = source(c.mediaKey);
      const src = edit.sources[id];
      requireAaf(src.rate === rate && !c.dissolve, 'aafGrid');
      const start = samples(c.startTime, rate), offset = samples(c.sourceOffset, rate), length = samples(c.duration, rate);
      requireAaf(start >= end && length > 0 && offset + length <= src.frames, 'aafGrid');
      items += start === end ? 1 : 2;
      end = start + length;
      const clip: Clip = {source: id, start, offset, length, name: c.name};
      if (c.audio && !dry) setClipAudio(clip, c.audio, rate);
      return clip;
    });
    const lane: Track = {name: track.name, rate, length: end, clips};
    if (!dry && track.mix) {
      requireAaf(clips.every(c => edit.sources[c.source].channels === edit.sources[clips[0].source].channels),
        'aafLevelChannels');
      setTrackMix(lane, track.mix, cuts.duration, mode === 'combined');
      points += lane.gainPoints?.length ?? 0;
      requireAaf(points <= 50000, 'aafPoints');
    }
    edit.tracks.push(lane);
  }
  requireAaf(edit.tracks.length, 'aafLinks');
  const longest = edit.tracks.reduce((a, b) => a.length / a.rate >= b.length / b.rate ? a : b);
  if (cuts.duration > longest.length / longest.rate) {
    const length = samples(cuts.duration, longest.rate);
    longest.length = Math.max(length, longest.length);
  }
  for (const lane of edit.tracks) {
    const last = lane.clips.at(-1)!;
    if (last.start + last.length < lane.length) items++;
    for (const point of lane.gainPoints ?? []) requireTime(point.sample, lane.length);
  }
  requireAaf(edit.tracks.length <= 128 && edit.sources.length <= 512 && items <= 10000, 'aafLimit');
  return edit;
}

/** Report exactly the processing delivered by the chosen desktop profile. */
export function aafWarnings(cuts: CutTimeline, language: 'en' | 'de', mode: AafLevels = 'separate', printed = false) {
  if (mode === 'dry') return mixLossWarnings(cuts, 'AAF', language);
  const tracks = cuts.tracks.filter(t => t.enabled && t.kind === 'Audio' && t.clips.length);
  if (!tracks.some(t => t.mix || t.clips.some(c => c.audio))) return [];
  const warnings = [printed ? (language === 'de'
    ? 'Prüfe die editierbaren Pegel und Blenden im Zielprogramm. Manche Programme ignorieren Stereopegel oder mehrere Pegeländerungen.'
    : 'Check editable levels and fades in the receiving editor. Some editors ignore stereo gain or stacked operations.')
    : language === 'de'
    ? 'AAF lässt die PCM-Daten unverändert. Manche Programme ignorieren Stereopegel, Stummschaltung oder mehrere Pegeländerungen. Prüfe die Mischung und teste bei Bedarf getrennte Monospuren.'
    : 'AAF leaves PCM unchanged. Some editors ignore stereo gain, mutes or stacked operations. Check the mix and try split mono tracks if needed.'];
  if (mode === 'combined' && tracks.some(t => t.mix?.automation.length && t.mix.volume !== 1)) {
    warnings.push(language === 'de'
      ? 'AAF enthält den Spurpegel in den Automationspunkten. Der getrennte Spurregler steht nach dem Import auf 1.'
      : 'AAF includes the track volume in each automation point. The separate fader returns at unity.');
  }
  if (tracks.some(t => t.mix?.automation.some(p => p.curve === 'step' || p.shapeReview))) {
    warnings.push(language === 'de'
      ? 'AAF überträgt die Pegelpunkte linear. Sprünge werden zu Rampen über ein Sample. Bearbeitungshinweise zur Kurvenform entfallen.'
      : 'AAF uses linear gain points. Steps become one-sample ramps. Curve editing notes are omitted.');
  }
  return warnings;
}
