import {originalPictureClip} from './otioPictureSpeed';
import {videoSources} from '../videoEditing';
import type {AudioSegment, AudioSource, Retime, TimelineProject} from '../../types/audio';
import type {PcmWav} from '../pcmWav';
import type {CutItem, CutTimeline} from './model';

export const maxSpeedClips = 64;
const maxSamples = 16 * 1024 * 1024; // 64 MiB of new Float32 PCM across all channels.

function requireSpeed(ok: unknown, key = 'otio.speedGrid'): asserts ok {
  if (!ok) throw new Error(key);
}

export function speedWindow(clip: CutItem, hz: number) {
  const {speed} = clip;
  requireSpeed(speed !== undefined && Number.isFinite(speed) && speed >= .25 && speed <= 4 &&
    Number.isInteger(hz) && hz >= 8000 && hz <= 192000 && !clip.linkGroup && !clip.dissolve);
  const frame = (n: number) => {
    const i = Math.round(n);
    requireSpeed(Number.isSafeInteger(i) && n >= 0 && Math.abs(n - i) <= Math.min(.00005, Math.max(1e-7, n * Number.EPSILON * 4)));
    return i;
  };
  frame(clip.startTime * hz);
  const offset = frame(clip.sourceOffset * hz);
  const output = frame(clip.duration * hz);
  const input = frame(output * speed);
  requireSpeed(input && output);
  return {offset, input, output};
}

// Blackman-windowed sinc with 24 zero crossings on either side. Speed-ups
// need a narrower passband and a longer kernel to suppress folded frequencies.
// A normalized kernel preserves DC. Clamp at the selected window, never read
// handles or neighbouring clips. The phase is calculated from integer sample
// counts each time, without a cumulative fractional playback cursor.
function interpolator(inputFrames: number, outputFrames: number) {
  const speed = inputFrames / outputFrames;
  const cutoff = speed > 1 ? .94 / speed : 1;
  const radius = Math.ceil(24 / cutoff);
  const phases = 1024;
  const kernels = new Map<number, Float64Array>();
  function kernel(phase: number) {
    let weights = kernels.get(phase);
    if (!weights) {
      weights = new Float64Array(2 * radius);
      let sum = 0;
      for (let j = 0; j < weights.length; j++) {
        const x = Math.PI * (j + 1 - radius - phase / phases);
        const sinc = x === 0 ? cutoff : Math.sin(cutoff * x) / x;
        weights[j] = sinc * (.42 + .5 * Math.cos(x / radius) + .08 * Math.cos(2 * x / radius));
        sum += weights[j];
      }
      for (let j = 0; j < weights.length; j++) weights[j] /= sum;
      kernels.set(phase, weights);
    }
    return weights;
  }
  const position = (i: number) => (i * inputFrames) / outputFrames;
  function bounds(first: number, end: number) {
    return {
      start: Math.max(0, Math.floor(position(first)) + 1 - radius),
      stop: Math.min(inputFrames, Math.floor(position(end - 1)) + radius + 1),
    };
  }
  function sampleAt(input: Float32Array, start: number, i: number) {
    const pos = position(i);
    const whole = Math.floor(pos);
    if (cutoff === 1 && pos === whole) return input[whole - start];
    const phase = (pos - whole) * phases;
    const lo = Math.floor(phase), blend = phase - lo;
    const left = kernel(lo), right = blend ? kernel(lo + 1) : left;
    let sample = 0;
    for (let j = 0; j < left.length; j++) {
      const index = Math.min(inputFrames - 1, Math.max(0, whole + 1 - radius + j));
      sample += input[index - start] * (left[j] + blend * (right[j] - left[j]));
    }
    return sample;
  }
  return {bounds, sampleAt};
}

type Window = ReturnType<typeof speedWindow>;
type Job = Window & {source: AudioSource; clip: CutItem};
export type PreparedSpeed = {sourceId: string; retime: Retime};

// A loaded project can have replaced media. A native OTIO export requires
// evidence for these exact buffers, acquired at render or verified by replay.
const verified = new WeakMap<AudioBuffer, Window & {
  original: AudioBuffer | PcmWav; sourceId: string; speed: number;
}>();

function checkSource(source: AudioSource | undefined, hz: number, span: Window): asserts source is AudioSource {
  const wav = source?.regions?.wav;
  requireSpeed(source && source.sampleRate === hz && (source.buffer?.sampleRate ?? wav?.sampleRate) === hz &&
    (source.channels === 1 || source.channels === 2) &&
    (source.buffer?.numberOfChannels ?? wav?.channels) === source.channels &&
    span.offset + span.input <= (source.buffer?.length ?? wav?.frames ?? 0), 'otio.speedMedia');
}

function checkpoint(signal: AbortSignal) {
  let last = performance.now();
  return async (force = false) => {
    signal.throwIfAborted();
    if (force || performance.now() - last >= 6) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      last = performance.now();
    }
  };
}

async function process(job: Job, pause: ReturnType<typeof checkpoint>, signal: AbortSignal, compare?: AudioBuffer) {
  const {source, output, offset, input} = job;
  if (compare) verified.delete(compare);
  const buffer = compare ?? new AudioBuffer({numberOfChannels: source.channels, length: output, sampleRate: source.sampleRate});
  const bins = Math.max(1, Math.min(8000, Math.ceil(buffer.duration * 200), output));
  const peaks = {min: new Float32Array(bins).fill(Infinity), max: new Float32Array(bins).fill(-Infinity)};
  // Even at 4x, a 2048-frame output block plus both filter wings
  // fits one bounded PCM read. Never replay a derivative from stale pages.
  const {bounds, sampleAt} = interpolator(input, output);
  for (let block = 0; block < output; block += 2048) {
    await pause();
    const end = Math.min(block + 2048, output);
    const {start, stop} = bounds(block, end);
    const planes = await source.regions?.wav.readFrames(offset + start, stop - start, signal);
    for (let ch = 0; ch < source.channels; ch++) {
      const samples = planes?.[ch] ?? source.buffer!.getChannelData(ch).subarray(offset + start, offset + stop);
      const data = buffer.getChannelData(ch);
      for (let i = block; i < end; i++) {
        const value = Math.fround(sampleAt(samples, start, i));
        requireSpeed(Number.isFinite(value), 'otio.speedMedia');
        if (compare) requireSpeed(data[i] === value, 'otio.speedChanged');
        else data[i] = value;
        if (ch === 0) {
          const bin = Math.floor(i * bins / output);
          peaks.min[bin] = Math.min(peaks.min[bin], value);
          peaks.max[bin] = Math.max(peaks.max[bin], value);
        }
      }
    }
  }
  verified.set(buffer, {original: source.buffer ?? source.regions.wav, sourceId: source.id,
    offset, input, output, speed: job.clip.speed!});
  return {buffer, peaks};
}

/** Preflight the entire set before allocating any derivatives. Mutate only the staged map. */
export async function prepareSpeeds(
  edit: CutTimeline, sources: Map<string, AudioSource>, bindings: Map<string, string>, signal: AbortSignal,
) {
  signal.throwIfAborted();
  const jobs: Job[] = [];
  let total = 0;
  const media = new Map(edit.media.map(m => [m.key, m]));
  for (const track of edit.tracks) {
    if (track.kind === 'Video') continue;
    for (const [i, clip] of track.clips.entries()) {
      if (clip.speed === undefined) continue;
      const ref = media.get(clip.mediaKey);
      requireSpeed(track.kind === 'Audio' && !track.clips[i + 1]?.dissolve && ref?.kind === 'Audio' && ref.sampleRate);
      const span = speedWindow(clip, ref.sampleRate);
      const source = sources.get(bindings.get(clip.mediaKey) ?? '');
      checkSource(source, ref.sampleRate, span);
      requireSpeed(ref.channels === undefined || source.channels === ref.channels, 'otio.channels');
      total += span.output * source.channels;
      requireSpeed(jobs.length < maxSpeedClips && total <= maxSamples, 'otio.speedLimit');
      jobs.push({...span, clip, source});
    }
  }
  const pause = checkpoint(signal);
  const result = new Map<CutItem, PreparedSpeed>();
  if (jobs.length) await pause(true);
  for (const job of jobs) {
    const {clip, source} = job;
    const {buffer, peaks} = await process(job, pause, signal);
    const id = crypto.randomUUID();
    const name = 'Speed-' + id + '.wav';
    sources.set(id, {id, name, buffer, peaks, sampleRate: source.sampleRate, channels: source.channels, duration: buffer.duration});
    result.set(clip, {sourceId: id, retime: {
      rate: clip.speed!, reverse: false, semitones: 0, preservePitch: false, renderDuration: buffer.duration,
      original: {sourceId: source.id, offset: job.offset / source.sampleRate, duration: job.input / source.sampleRate},
    }});
  }
  signal.throwIfAborted();
  return result;
}

function originalJob(clip: AudioSegment, sources: Map<string, AudioSource>) {
  const r = clip.retime;
  const source = sources.get(r?.original.sourceId ?? '');
  const derived = sources.get(clip.sourceId);
  requireSpeed(r && !r.reverse && !r.preservePitch && r.semitones === 0 && !clip.sourceEdit && !clip.midi &&
    !clip.linkGroup && source && derived?.buffer && source !== derived && clip.sourceOffset === 0 &&
    r.renderDuration === clip.duration && derived.duration === clip.duration &&
    source.channels === derived.channels && derived.buffer.numberOfChannels === source.channels &&
    derived.buffer.sampleRate === source.sampleRate && (!clip.sourceClock ||
      (clip.sourceClock.sourceId === source.id && (!clip.sourceClock.sampleRate || clip.sourceClock.sampleRate === source.sampleRate))),
  'otio.speedChanged');
  const item = {name: clip.name, mediaKey: source.id, speed: r.rate, duration: clip.duration,
    sourceOffset: r.original.offset, startTime: clip.startTime};
  const span = speedWindow(item, source.sampleRate);
  checkSource(source, source.sampleRate, span);
  requireSpeed(span.output === derived.buffer.length && span.input / source.sampleRate === r.original.duration,
    'otio.speedChanged');
  return {job: {...span, source, clip: item}, buffer: derived.buffer};
}

/** Validate even restored or externally replaced audio before referencing originals. */
export async function verifySpeedExport(project: TimelineProject, sources: Map<string, AudioSource>, signal: AbortSignal) {
  const cameras = new Map(videoSources(project.video).map(v => [v.id, v]));
  for (const clip of project.video?.clips ?? []) {
    if (clip.retime) originalPictureClip(clip, cameras, project.frameRate ?? 25);
  }
  const jobs = project.tracks.flatMap(t => t.segments.filter(c => c.retime).map(c => originalJob(c, sources)));
  requireSpeed(jobs.length <= maxSpeedClips && jobs.reduce((sum, j) =>
    sum + j.job.output * j.job.source.channels, 0) <= maxSamples, 'otio.speedLimit');
  const pause = checkpoint(signal);
  await pause(true);
  for (const {job, buffer} of jobs) await process(job, pause, signal, buffer);
  signal.throwIfAborted();
}

export function originalSpeedClip(clip: AudioSegment, sources: Map<string, AudioSource>) {
  const {job, buffer} = originalJob(clip, sources);
  const evidence = verified.get(buffer);
  requireSpeed(evidence && evidence.original === (job.source.buffer ?? job.source.regions.wav) && evidence.sourceId === job.source.id &&
    evidence.offset === job.offset && evidence.input === job.input && evidence.output === job.output &&
    evidence.speed === job.clip.speed, 'otio.speedChanged');
  return {...clip, sourceId: job.source.id, sourceOffset: job.clip.sourceOffset};
}

export function speedReport(cuts: CutTimeline) {
  const media = new Map(cuts.media.map(m => [m.key, m]));
  return cuts.tracks.filter(t => t.kind === 'Audio').flatMap(track => track.clips.filter(c => c.speed !== undefined).map(c => {
    const sampleRate = media.get(c.mediaKey)!.sampleRate!;
    const {input, output, offset} = speedWindow(c, sampleRate);
    return {track: track.name, clip: c.name, speed: c.speed!, sampleRate, startTime: c.startTime,
      mediaKey: c.mediaKey, offset, input, output};
  }));
}

// decodeAudioData silently resamples to the OfflineAudioContext. Check the
// clock on disk first, then require an unchanged channel and sample count.
export function speedWav(bytes: ArrayBuffer, hz: number) {
  const view = new DataView(bytes);
  const word = (i: number) => view.getUint16(i, true);
  const size = (i: number) => view.getUint32(i, true);
  const tag = (i: number) => String.fromCharCode(...new Uint8Array(bytes, i, 4));
  const key = 'otio.speedWav';
  requireSpeed(bytes.byteLength >= 44 && tag(0) === 'RIFF' && tag(8) === 'WAVE', key);
  const end = size(4) + 8;
  requireSpeed(end <= bytes.byteLength, key);
  let channels = 0, block = 0, frames = 0, chunks = 0;
  for (let pos = 12; pos + 8 <= end;) {
    const id = tag(pos), length = size(pos + 4), start = pos + 8;
    requireSpeed(++chunks <= 4096 && start + length <= end, key);
    if (id === 'fmt ') {
      requireSpeed(!channels && length >= 16 && size(start + 4) === hz, key);
      let codec = word(start);
      if (codec === 65534) { // WAVE_FORMAT_EXTENSIBLE
        requireSpeed(length >= 40 && word(start + 16) >= 22 &&
          [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113].every((b, i) => view.getUint8(start + 28 + i) === b), key);
        codec = size(start + 24);
      }
      channels = word(start + 2);
      block = word(start + 12);
      const bits = word(start + 14);
      requireSpeed((channels === 1 || channels === 2) && block === channels * bits / 8 &&
        ((codec === 1 && [8, 16, 24, 32].includes(bits)) || (codec === 3 && bits === 32)), key);
    } else if (id === 'data') {
      requireSpeed(block && !frames && length && length % block === 0, key);
      frames = length / block;
    }
    pos = start + length + length % 2;
  }
  requireSpeed(frames, key);
  return {channels, frames};
}
