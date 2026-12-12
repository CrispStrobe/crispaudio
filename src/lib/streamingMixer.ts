import {Ducking} from '../audio/dsp/ducking';
import {limiterParameters, SamplePeakLimiter, validOutputLimiter} from '../audio/dsp/samplePeakLimiter';
import type {AudioSegment, AudioSource, GainPoint, TimelineProject, TimelineTrack} from '../types/audio';
import {envelopeValue} from './audioEnvelope';
import {routingOrder} from './audioRouting';
import {normalizeGainPoints, normalizePanPoints} from './mixAutomation';
import {hasNativeEffects} from './nativeEffects';
import {prepareEffects} from './streamingEffects';
import {readTimelineFrames, timelineSource} from './timelineSource';
import {audibleTracks} from './timelineView';
import type {StreamingPcm} from './wavExport';

export const mixBlock = 32768;
type Stereo = [Float32Array, Float32Array];
const stereo = (): Stereo => [new Float32Array(mixBlock), new Float32Array(mixBlock)];

function invalid(): never {
  throw new Error('streamingMix.invalid');
}

// Advance only forward. A new pass, including a backwards seek, creates new cursors.
function lane(points: GainPoint[], fallback: number) {
  let next = 0;
  return (time: number) => {
    if (!points.length) return fallback;
    while (next < points.length && points[next].time <= time) next++;
    if (!next) return points[0].value;
    const a = points[next - 1], b = points[next];
    return !b || a.curve === 'step' ? a.value :
      a.value + (b.value - a.value) * (time - a.time) / (b.time - a.time);
  };
}

function clipsFor(clips: AudioSegment[], sources: Map<string, AudioSource>, rate: number) {
  return clips.map(clip => {
    const source = sources.get(clip.sourceId);
    if (!source || source.id !== clip.sourceId || (!source.buffer && !source.regions)) invalid();
    const media = timelineSource(source);
    const start = Math.round(clip.startTime * rate);
    const end = Math.round((clip.startTime + clip.duration) * rate);
    if (![1, 2].includes(media.channels) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        clip.startTime < 0 || end <= start || !Number.isFinite(clip.sourceOffset) || clip.sourceOffset < 0 ||
        Math.round((clip.sourceOffset + clip.duration) * media.sampleRate) > media.frames ||
        !Number.isFinite(clip.gain)) invalid();
    const effects = prepareEffects(clip.effects, rate, media.channels === 1);
    // A completed fade holds zero downstream of the clip rack.
    const stop = end + (clip.fadeOutDuration ? 0 : effects.tailFrames);
    return {clip, start, end, stop, source, channels: media.channels, effects};
  });
}

type ClipPlan = ReturnType<typeof clipsFor>[number];
type Rack = ReturnType<ClipPlan['effects']['create']>;
type Checkpoint = (signal: AbortSignal) => Promise<void>;

// A single expensive chain must also yield to Cancel. Preserve the absolute
// sample clock and processor state even when subdividing one codec pull.
async function processRack(rack: Rack, inserts: number, [left, right]: Stereo, frames: number,
  first: number, checkpoint: Checkpoint, signal: AbortSignal) {
  const quantum = Math.max(1, Math.floor(8192 / inserts));
  for (let i = 0; i < frames; i += quantum) {
    await checkpoint(signal);
    rack.process(left, right, i, Math.min(i + quantum, frames), first + i);
  }
}

async function addClip(item: ClipPlan, rack: Rack, from: number, count: number,
  rate: number, track: Stereo, scratch: Stereo, checkpoint: Checkpoint, signal: AbortSignal) {
  const {start, end, stop, clip, source, channels, effects} = item;
  const lo = Math.max(from, start), hi = Math.min(from + count, stop);
  if (hi <= lo) return;
  const size = hi - lo, input = Math.max(0, Math.min(end, hi) - lo);
  const [left, right] = scratch;
  if (input) {
    const block = await readTimelineFrames(source, clip.sourceOffset, lo - start, input, rate, signal);
    signal.throwIfAborted();
    if (block.length !== input || block.numberOfChannels !== channels || block.sampleRate !== rate) invalid();
    for (let ch = 0; ch < channels; ch++) {
      const samples = block.getChannelData(ch), plane = scratch[ch];
      if (clip.gain === 1) plane.set(samples);
      else for (let i = 0; i < input; i++) plane[i] = samples[i] * clip.gain;
    }
  }
  left.fill(0, input, size);
  right.fill(0, channels === 1 ? 0 : input, size);
  if (effects.active) await processRack(rack, effects.count, scratch, size, lo, checkpoint, signal);
  const faded = clip.fadeInDuration || clip.fadeOutDuration;
  for (let i = 0, j = lo - from; i < size; i++, j++) {
    const level = !faded ? 1 : envelopeValue(Math.min(clip.duration, (lo + i - start) / rate), clip.duration,
      clip.fadeInDuration, clip.fadeOutDuration, clip.fadeInCurve, clip.fadeOutCurve);
    track[0][j] += left[i] * level;
    if (!effects.mono) track[1][j] += right[i] * level;
  }
}

function renderCheckpoint(): Checkpoint {
  let slice = performance.now();
  return async signal => {
    if (performance.now() - slice >= 12) {
      await new Promise(resolve => setTimeout(resolve, 0));
      slice = performance.now();
    }
    signal.throwIfAborted();
  };
}

/** Capture just one voice before the track fader, automation and pan matrix.
 * Preserve mono unless an insert actually expands it. Use the original
 * timeline frame for modulation, even when this WAV starts hours into a cut. */
export function prepareStreamingClip(clip: AudioSegment, sources: Map<string, AudioSource>, rate: number) {
  const [item] = clipsFor([clip], sources, rate);
  const {start, end, stop, effects} = item;
  const length = stop - start, channels = effects.mono ? 1 : 2;
  function open(): StreamingPcm {
    const rack = effects.create(), scratch = stereo(), checkpoint = renderCheckpoint();
    let cursor = 0;
    return {length, sampleRate: rate, numberOfChannels: channels, async fill(first, planes, signal) {
      const size = planes[0].length;
      if (first !== cursor || first + size > length || size < 1 || size > mixBlock ||
          planes.length !== channels || planes.some(p => p.length !== size)) invalid();
      await checkpoint(signal);
      // addClip accumulates, and the WAV encoder can recycle the previous block.
      for (const plane of planes) plane.fill(0);
      await addClip(item, rack, start + first, size, rate, [planes[0], planes[1] ?? scratch[1]],
        scratch, checkpoint, signal);
      cursor += size;
    }};
  }
  return {start, length, channels, tailFrames: stop - end, open};
}

/** Prepare channel layouts, last audible frames and retained buffers before
 * opening a destination. Only bus sums and detector peaks live across strips. */
export function prepareStreamingMixer(project: TimelineProject, sources: Map<string, AudioSource>) {
  const rate = project.sampleRate;
  if (hasNativeEffects(project)) throw new Error('streamingMix.unsupported');
  if (!validOutputLimiter(project.outputLimiter)) invalid();
  let order: TimelineTrack[];
  try { order = routingOrder(project.tracks); }
  catch { throw new Error('streamingMix.unsupported'); }
  const audible = new Set(audibleTracks(project.tracks).map(t => t.id));
  const inputs = new Map<string, {end: number; mono: boolean}>();
  const detectors = new Set<string>();
  const strips = order.filter(t => audible.has(t.id) && (t.kind === 'bus' || t.segments.length)).map(track => {
    if (!Number.isFinite(track.volume) || !Number.isFinite(track.pan)) invalid();
    const bus = track.kind === 'bus';
    const clips = clipsFor(track.segments, sources, rate);
    const mono = bus ? !!inputs.get(track.id)?.mono : clips[0].effects.mono;
    // A panner switches matrix at a browser-dependent quantum if the channel layout changes.
    if (clips.some(item => item.effects.mono !== mono)) throw new Error('streamingMix.channels');
    const start = bus ? 0 : Math.min(...clips.map(c => c.start));
    const end = bus ? inputs.get(track.id)?.end ?? 0 : Math.max(...clips.map(c => c.end));
    const last = bus || track.fadeOutDuration ? end : Math.max(...clips.map(c => c.stop));
    const effects = prepareEffects(track.effects, rate, mono);
    const stop = last ? last + effects.tailFrames : 0;
    if (track.ducking) detectors.add(track.ducking.source);
    const preMono = effects.mono && !track.ducking;
    const routes = [{target: track.output ?? 'master', gain: 1, preFader: false}, ...(track.sends ?? [])]
      .filter(r => r.target === 'master' || audible.has(r.target));
    for (const route of routes) {
      const old = inputs.get(route.target);
      inputs.set(route.target, {end: Math.max(old?.end ?? 0, route.gain ? stop : 0),
        mono: (old?.mono ?? true) && route.preFader && preMono});
    }
    return {track, clips, effects, start, end, stop, mono, preMono, routes, bus};
  });
  const master = prepareEffects(project.masterEffects, rate, !!inputs.get('master')?.mono);
  const racks = [master, ...strips.flatMap(s => [s.effects, ...s.clips.map(c => c.effects)])];
  const stateBytes = racks.reduce((n, rack) => n + rack.stateBytes, 0);
  const planes = 4 + detectors.size + 2 * strips.filter(s => s.bus).length;
  if (planes * mixBlock * 4 > 32 * 1024 ** 2 || stateBytes > 64 * 1024 ** 2 ||
      racks.reduce((n, rack) => n + rack.count, 0) > 1024) throw new Error('streamingMix.memory');
  const history = !!(detectors.size || project.outputLimiter?.enabled || racks.some(r => r.active));
  const last = inputs.get('master')?.end ?? 0;
  const tailFrames = Math.max(0, last + (last ? master.tailFrames : 0) - Math.round(project.duration * rate));
  if (tailFrames > 60 * rate) throw new Error('streamingMix.tailLimit');

  function create() {
    const work = stereo(), scratch = stereo();
    const buses = new Map(strips.filter(s => s.bus).map(s => [s.track.id, stereo()]));
    const peaks = new Map(Array.from(detectors, id => [id, new Float32Array(mixBlock)]));
    const tracks = strips.map(s => ({...s, rack: s.effects.create(), voices: s.clips.map(c => c.effects.create()),
      follower: s.track.ducking && new Ducking(rate), gain: lane(normalizeGainPoints(s.track.automation), 1),
      pan: lane(normalizePanPoints(s.track.panAutomation), Math.min(1, Math.max(-1, s.track.pan)))}));
    const masterRack = master.create();
    const limiter = project.outputLimiter?.enabled ? new SamplePeakLimiter(rate) : undefined;
    const {ceiling, release} = limiterParameters(project.outputLimiter);
    limiter?.configure(ceiling, release);
    const checkpoint = renderCheckpoint();

    async function render(from: number, out: Stereo, signal: AbortSignal) {
      const block = out[0].length;
      const target = (id: string) => id === 'master' ? out : buses.get(id)!;
      out[0].fill(0);
      out[1].fill(0);
      for (const pair of buses.values()) for (const side of pair) side.fill(0, 0, block);
      for (const detector of peaks.values()) detector.fill(0, 0, block);
      for (const s of tracks) {
        const {track, clips, start, end, stop, mono, preMono, follower} = s;
        if (from >= stop) continue;
        const count = Math.min(block, stop - from);
        await checkpoint(signal);
        const pair = s.bus ? buses.get(track.id)! : work;
        const [left, right] = pair;
        if (!s.bus) {
          left.fill(0, 0, count);
          right.fill(0, 0, count);
          for (let i = 0; i < clips.length; i++) {
            const item = clips[i];
            if (item.start >= from + count || item.stop <= from) continue;
            await checkpoint(signal);
            await addClip(item, s.voices[i], from, count, rate, pair, scratch, checkpoint, signal);
          }
        }
        const faded = !s.bus && (track.fadeInDuration || track.fadeOutDuration);
        if (faded || track.automation?.length) for (let i = 0; i < count; i++) {
          const fade = !faded ? 1 : envelopeValue((Math.min(from + i, end) - start) / rate, (end - start) / rate,
            track.fadeInDuration ?? 0, track.fadeOutDuration ?? 0, track.fadeInCurve ?? 'linear', track.fadeOutCurve ?? 'linear');
          const level = fade * s.gain((from + i) / rate);
          left[i] *= level;
          if (!mono) right[i] *= level;
        }
        if (s.effects.active) await processRack(s.rack, s.effects.count, pair, count, from, checkpoint, signal);
        if (track.ducking && follower) {
          const detector = peaks.get(track.ducking.source)!;
          for (let i = 0; i < count; i++) {
            const gain = follower.gain(detector[i], track.ducking);
            right[i] = (s.effects.mono ? left[i] : right[i]) * gain;
            left[i] *= gain;
          }
        }
        // Pre-fader sends follow inserts and ducking, before volume and pan.
        for (const route of s.routes) if (route.preFader) {
          const [l, r] = target(route.target);
          for (let i = 0; i < count; i++) {
            l[i] += left[i] * route.gain;
            r[i] += (preMono ? left[i] : right[i]) * route.gain;
          }
        }
        const detector = peaks.get(track.id);
        for (let i = 0; i < count; i++) {
          const p = s.pan((from + i) / rate), l = left[i] * track.volume, r = right[i] * track.volume;
          if (preMono) {
            const angle = (p + 1) * Math.PI / 4;
            left[i] = l * Math.cos(angle);
            right[i] = l * Math.sin(angle);
          } else if (p < 0) {
            const angle = (p + 1) * Math.PI / 2;
            left[i] = l + r * Math.cos(angle);
            right[i] = r * Math.sin(angle);
          } else {
            const angle = p * Math.PI / 2;
            left[i] = l * Math.cos(angle);
            right[i] = r + l * Math.sin(angle);
          }
          if (detector) detector[i] = Math.max(Math.abs(left[i]), Math.abs(right[i]));
        }
        for (const route of s.routes) if (!route.preFader) {
          const [l, r] = target(route.target);
          for (let i = 0; i < count; i++) {
            l[i] += left[i] * route.gain;
            r[i] += right[i] * route.gain;
          }
        }
      }
      const [left, right] = out, volume = project.masterVolume ?? 1;
      if (master.active) await processRack(masterRack, master.count, out, block, from, checkpoint, signal);
      for (let i = 0; i < block; i++) {
        const l = left[i] * volume, r = (master.mono ? left[i] : right[i]) * volume;
        const gain = limiter?.step(l, r) ?? 1;
        left[i] = l * gain;
        right[i] = r * gain;
        if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) invalid();
      }
    }
    return render;
  }
  return {create, history, tailFrames, stateBytes};
}
