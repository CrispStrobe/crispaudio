import type {CutTimeline} from './model';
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
  reel: string;
  rate: number;
  frames: number;
  channels: number;
  clock: Clock | null;
}
interface Clip {
  name: string;
  source: number;
  start: number;
  offset: number;
  length: number;
}
interface Track {
  name: string;
  rate: number;
  length: number;
  clips: Clip[];
}
export interface AafEdit {
  name: string;
  clock: Clock | null;
  sources: Source[];
  tracks: Track[];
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
      name: track.name, kind: 'Audio', enabled: true,
      clips: track.clips.map(c => ({
        name: c.name, mediaKey: String(c.source), startTime: c.start / track.rate,
        sourceOffset: c.offset / track.rate, duration: c.length / track.rate,
      })),
    })),
  };
}

function requireAaf(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('otio.' + reason);
}
function samples(seconds: number, rate: number) {
  const n = seconds * rate;
  requireAaf(Number.isSafeInteger(Math.round(n)) && n >= 0 && Math.abs(n - Math.round(n)) <= 0.00005, 'aafGrid');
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

/** Only enabled sound lanes are written. Keep any longer picture/mute tail as filler. */
export function toAaf(cuts: CutTimeline): AafEdit {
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
    requireAaf(m?.kind === 'Audio' && m.url && /^file:\/\/\/[^/]/.test(m.url)
      && m.duration && m.sampleRate && Number.isInteger(m.sampleRate)
      && m.sampleRate >= 8000 && m.sampleRate <= 384000 && (m.channels === 1 || m.channels === 2), 'aafLinks');
    const index = edit.sources.length;
    edit.sources.push({
      name: m.name, url: m.url, reel: m.reel ?? '', channels: m.channels, rate: m.sampleRate,
      frames: samples(m.duration, m.sampleRate),
      clock: m.sourceStart === undefined && !m.sourceRate ? null :
        clock(m.sourceStart ?? 0, m.sourceRate ?? fps, m.sourceDropFrame, m.sampleRate),
    });
    used.set(key, index);
    return index;
  }
  let items = 0;
  for (const track of cuts.tracks) {
    if (track.kind !== 'Audio' || !track.enabled || !track.clips.length) continue;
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
      return {source: id, start, offset, length, name: c.name};
    });
    edit.tracks.push({name: track.name, rate, length: end, clips});
  }
  requireAaf(edit.tracks.length, 'aafLinks');
  const longest = edit.tracks.reduce((a, b) => a.length / a.rate >= b.length / b.rate ? a : b);
  if (cuts.duration > longest.length / longest.rate) {
    const length = samples(cuts.duration, longest.rate);
    if (length > longest.length) { longest.length = length; items++; }
  }
  requireAaf(edit.tracks.length <= 128 && edit.sources.length <= 512 && items <= 10000, 'aafLimit');
  return edit;
}
