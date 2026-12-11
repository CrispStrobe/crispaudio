import type {AudioSource, GainPoint, TimelineProject, TimelineTrack} from '../types/audio';
import {envelopeValue} from './audioEnvelope';
import {routingOrder} from './audioRouting';
import {normalizeGainPoints, normalizePanPoints} from './mixAutomation';
import {hasNativeEffects} from './nativeEffects';
import {readTimelineFrames, timelineSource, usesFileAudio} from './timelineSource';
import {audibleTracks} from './timelineView';
import {sourceWavBlocks, type StreamingPcm} from './wavExport';

type Range = TimelineProject['editRange'];

export const streamingMixEvent = 'crispaudio-streaming-mix';
export type StreamingRequest = {project: TimelineProject; sources: Map<string, AudioSource>; range?: Range};

/** Intercept only actual timeline references, never unused files retained for undo. */
export function openStreamingMixdown(project: TimelineProject, sources: Map<string, AudioSource>, range?: Range) {
  if (!usesFileAudio(project, sources)) return false;
  window.dispatchEvent(new CustomEvent<StreamingRequest>(streamingMixEvent, {detail: {project, sources, range}}));
  return true;
}

function invalid(): never {
  throw new Error('streamingMix.invalid');
}

// Like gainAt/panAt, but normalize only once and advance one cursor per lane.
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

function trackPlan(track: TimelineTrack, sources: Map<string, AudioSource>, rate: number) {
  const clips = track.segments.map(clip => {
    const source = sources.get(clip.sourceId);
    if (!source || source.id !== clip.sourceId || (!source.buffer && !source.regions)) invalid();
    const media = timelineSource(source);
    const start = Math.round(clip.startTime * rate);
    const end = Math.round((clip.startTime + clip.duration) * rate);
    if (![1, 2].includes(media.channels) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        clip.startTime < 0 || end <= start || !Number.isFinite(clip.sourceOffset) || clip.sourceOffset < 0 ||
        Math.round((clip.sourceOffset + clip.duration) * media.sampleRate) > media.frames ||
        !Number.isFinite(clip.gain)) invalid();
    return {clip, start, end, source, channels: media.channels};
  });
  // A StereoPannerNode switches its channel matrix when a different channel
  // count is connected. Do not guess its transition quantum offline.
  const mono = clips[0].channels === 1;
  if (clips.some(item => (item.channels === 1) !== mono)) throw new Error('streamingMix.channels');
  const start = Math.min(...clips.map(c => c.start));
  const end = Math.max(...clips.map(c => c.end));
  return {track, clips, mono, start, end,
    gain: normalizeGainPoints(track.automation), pan: normalizePanPoints(track.panAutomation)};
}

/** Plain tracks have no DSP history. Every range and every block uses the
 * same absolute frame clock and original fade spans, including overlaps. */
export function streamingMixPlan({project, sources, range}: StreamingRequest) {
  const rate = project.sampleRate;
  const a = range?.start ?? 0, b = range?.end ?? project.duration;
  const first = Math.round(a * rate), end = Math.round(b * rate), length = end - first;
  const rf64 = 48 + length * 8 > 0xffffffff;
  const size = (rf64 ? 92 : 56) + length * 8;
  const master = project.masterVolume ?? 1;
  if (!Number.isSafeInteger(rate) || rate < 8000 || rate > 192000 || !Number.isFinite(master) ||
      !Number.isFinite(project.duration) || a < 0 || b > project.duration ||
      !Number.isSafeInteger(first) || !Number.isSafeInteger(end) || length <= 0 || !Number.isSafeInteger(size)) invalid();
  if (hasNativeEffects(project) || project.outputLimiter?.enabled || project.masterEffects.some(fx => fx.enabled) ||
      project.tracks.some(track => track.kind === 'bus' || track.ducking || track.sends?.length ||
        (track.output && track.output !== 'master') || track.effects?.some(fx => fx.enabled) ||
        track.segments.some(clip => clip.effects.some(fx => fx.enabled)))) {
    throw new Error('streamingMix.unsupported');
  }
  routingOrder(project.tracks);
  const tracks = audibleTracks(project.tracks).filter(track => track.segments.length)
    .map(track => trackPlan(track, sources, rate));

  const pcm: StreamingPcm = {
    sampleRate: rate, length, numberOfChannels: 2,
    async fill(offset, [outL, outR], signal) {
      signal.throwIfAborted();
      const count = outL.length, from = first + offset, to = from + count;
      if (!Number.isSafeInteger(offset) || offset < 0 || to > end || outR.length !== count) invalid();
      outL.fill(0);
      outR.fill(0);
      // One track at a time. Only the active clip window needs a source buffer.
      const left = new Float32Array(count), right = new Float32Array(count);
      let slice = performance.now();
      for (const {track, clips, mono, start, end, gain, pan} of tracks) {
        if (start >= to || end <= from) continue;
        left.fill(0);
        right.fill(0);
        for (const item of clips) {
          const {clip, source} = item;
          const lo = Math.max(from, item.start), hi = Math.min(to, item.end);
          if (hi <= lo) continue;
          if (performance.now() - slice >= 12) {
            await new Promise(resolve => setTimeout(resolve, 0));
            slice = performance.now();
          }
          signal.throwIfAborted();
          const local = lo - item.start;
          const block = await readTimelineFrames(source, clip.sourceOffset, local, hi - lo, rate, signal);
          signal.throwIfAborted();
          if (block.length !== hi - lo || block.numberOfChannels !== item.channels || block.sampleRate !== rate) invalid();
          const l = block.getChannelData(0), r = mono ? l : block.getChannelData(1);
          const faded = clip.fadeInDuration || clip.fadeOutDuration;
          for (let i = 0, j = lo - from; i < block.length; i++, j++) {
            const level = !faded ? clip.gain : clip.gain * envelopeValue((local + i) / rate, clip.duration,
              clip.fadeInDuration, clip.fadeOutDuration, clip.fadeInCurve, clip.fadeOutCurve);
            left[j] += l[i] * level;
            if (!mono) right[j] += r[i] * level;
          }
        }
        const gainAt = lane(gain, 1), panAt = lane(pan, Math.min(1, Math.max(-1, track.pan)));
        const faded = track.fadeInDuration || track.fadeOutDuration;
        for (let i = Math.max(0, start - from); i < Math.min(count, end - from); i++) {
          const time = (from + i) / rate;
          const fade = !faded ? 1 : envelopeValue((from + i - start) / rate, (end - start) / rate,
            track.fadeInDuration ?? 0, track.fadeOutDuration ?? 0,
            track.fadeInCurve ?? 'linear', track.fadeOutCurve ?? 'linear');
          const level = fade * track.volume * gainAt(time);
          const p = panAt(time), l = left[i] * level, r = right[i] * level;
          // Web Audio StereoPannerNode uses a different equal-power matrix
          // for a single input channel than for a stereo pair.
          if (mono) {
            const angle = (p + 1) * Math.PI / 4;
            outL[i] += l * Math.cos(angle);
            outR[i] += l * Math.sin(angle);
          } else if (p < 0) {
            const angle = (p + 1) * Math.PI / 2;
            outL[i] += l + r * Math.cos(angle);
            outR[i] += r * Math.sin(angle);
          } else {
            const angle = p * Math.PI / 2;
            outL[i] += l * Math.cos(angle);
            outR[i] += r + l * Math.sin(angle);
          }
        }
      }
      if (master !== 1) for (let i = 0; i < count; i++) {
        outL[i] *= master;
        outR[i] *= master;
      }
    },
  };
  return {pcm, size, rf64, first, end};
}

export type StreamingMixPlan = ReturnType<typeof streamingMixPlan>;
type Sink = Pick<FileSystemWritableFileStream, 'write' | 'abort' | 'close'>;

/** Acknowledge each block before another read. close() is the only commit. */
export async function writeStreamingMix(plan: StreamingMixPlan, sink: Sink, signal: AbortSignal,
  progress: (fraction: number) => void) {
  let written = 0;
  try {
    for await (const block of sourceWavBlocks(plan.pcm, signal, 'borrowed', plan.rf64 ? 'rf64' : 'riff')) {
      signal.throwIfAborted();
      written += block.byteLength;
      if (written > plan.size) invalid();
      await sink.write(block);
      signal.throwIfAborted();
      if (written < plan.size) progress(written / plan.size);
    }
    if (written !== plan.size) invalid();
    signal.throwIfAborted();
    progress(1);
    signal.throwIfAborted();
    await sink.close();
  } catch (error) {
    await sink.abort().catch(() => {});
    throw error;
  }
}
