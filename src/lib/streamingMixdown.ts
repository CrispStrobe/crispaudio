import type {AudioSource, TimelineProject} from '../types/audio';
import {mixBlock, prepareStreamingMixer} from './streamingMixer';
import {usesFileAudio} from './timelineSource';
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

/** Ranges are exact crops of a continuous render. Rebuild processor history
 * from zero for a new pass, but jump directly for stateless tracks. */
export function streamingMixPlan({project, sources, range}: StreamingRequest, extend = false) {
  const rate = project.sampleRate;
  const a = range?.start ?? 0, b = range?.end ?? project.duration;
  const first = Math.round(a * rate), last = Math.round(b * rate);
  if (!Number.isSafeInteger(rate) || rate < 8000 || rate > 192000 || !Number.isFinite(project.masterVolume ?? 1) ||
      !Number.isFinite(project.duration) || a < 0 || b > project.duration ||
      !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first >= last) invalid();
  const mixer = prepareStreamingMixer(project, sources);
  const tailFrames = range ? 0 : mixer.tailFrames;
  const end = last + (extend ? tailFrames : 0), length = end - first;
  const rf64 = 48 + length * 8 > 0xffffffff;
  const size = (rf64 ? 92 : 56) + length * 8;
  if (!Number.isSafeInteger(size)) invalid();

  function createPcm(warming?: (frame: number) => void): StreamingPcm {
    let render: ReturnType<typeof mixer.create> | undefined, cursor = 0;
    return {
      sampleRate: rate, length, numberOfChannels: 2,
      async fill(offset, [left, right], signal) {
        signal.throwIfAborted();
        const from = first + offset, count = left.length;
        if (!Number.isSafeInteger(offset) || offset < 0 || from + count > end || !count || right.length !== count) invalid();
        if (!render || cursor > from || (!mixer.history && cursor !== from)) {
          render = mixer.create();
          cursor = mixer.history ? 0 : from;
        }
        try {
          if (cursor < from) {
            const l = new Float32Array(mixBlock), r = new Float32Array(mixBlock);
            let slice = performance.now();
            while (cursor < from) {
              const frames = Math.min(mixBlock, from - cursor);
              await render(cursor, [l.subarray(0, frames), r.subarray(0, frames)], signal);
              cursor += frames;
              warming?.(cursor);
              if (performance.now() - slice > 12) {
                await new Promise(resolve => setTimeout(resolve, 0));
                slice = performance.now();
              }
              signal.throwIfAborted();
            }
          }
          for (let pos = 0; pos < count; pos += mixBlock) {
            const stop = Math.min(pos + mixBlock, count);
            await render(cursor, [left.subarray(pos, stop), right.subarray(pos, stop)], signal);
            signal.throwIfAborted();
            cursor += stop - pos;
          }
        } catch (error) {
          render = undefined;
          throw error;
        }
      },
    };
  }
  return {pcm: createPcm(), createPcm, size, rf64, first, end, tailFrames,
    preroll: mixer.history ? first : 0, processed: mixer.history};
}

export type StreamingMixPlan = ReturnType<typeof streamingMixPlan>;
type Sink = {
  write(block: Uint8Array<ArrayBuffer>): Promise<void>;
  abort(): Promise<void>;
  close(): Promise<void>;
};

/** Acknowledge each block before another read. close() is the only commit. */
export async function writeStreamingMix(plan: StreamingMixPlan, sink: Sink, signal: AbortSignal,
  progress: (fraction: number) => void) {
  let written = 0;
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= sink.abort().catch(() => {});
    return cancellation;
  };
  signal.addEventListener('abort', cancel, {once: true});
  const total = plan.preroll * 8 + plan.size;
  const pcm = plan.createPcm(frame => progress(frame * 8 / total));
  try {
    for await (const block of sourceWavBlocks(pcm, signal, 'borrowed', plan.rf64 ? 'rf64' : 'riff')) {
      signal.throwIfAborted();
      written += block.byteLength;
      if (written > plan.size) invalid();
      await sink.write(block);
      signal.throwIfAborted();
      if (written < plan.size) progress((plan.preroll * 8 + written) / total);
    }
    if (written !== plan.size) invalid();
    signal.throwIfAborted();
    progress(1);
    signal.throwIfAborted();
    signal.removeEventListener('abort', cancel);
    await sink.close();
  } catch (error) {
    await cancel();
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
