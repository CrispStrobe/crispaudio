import type {PcmRegions} from '../../lib/pcmRegions';

/** Source-only rolling preview. Queue at most three seconds in Web Audio,
 * derive every scheduled time from integer source frames, and fail visibly
 * on an underrun instead of silently playing a shifted edit. */
export async function auditionPcm(
  regions: PcmRegions, first: number, end: number, output: AudioNode, signal: AbortSignal,
  onPosition: (frame: number) => void,
) {
  signal.throwIfAborted();
  const ctx = output.context, rate = regions.wav.sampleRate;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(end) ||
      first < 0 || first >= end || end > regions.wav.frames) throw new RangeError('Invalid audition');
  const active = new Map<AudioBufferSourceNode, Promise<void>>();
  const gain = ctx.createGain();
  gain.gain.value = 0.5;
  gain.connect(output);
  let wake: () => void;
  const cancelled = new Promise<void>(resolve => { wake = resolve; });
  const stop = () => {
    for (const node of active.keys()) {
      node.onended = null;
      try { node.stop(); } catch { /* A failed start has no scheduled voice. */ }
      node.disconnect();
    }
    active.clear();
    gain.disconnect();
    wake();
  };
  signal.addEventListener('abort', stop, {once: true});
  let origin = 0;
  try {
    for (let pos = first; pos < end;) {
      signal.throwIfAborted();
      const count = Math.min(rate, end - pos);
      const buffer = await regions.buffer(pos, count, signal);
      signal.throwIfAborted();
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      if (pos === first) origin = ctx.currentTime + 0.05;
      const at = origin + (pos - first) / rate;
      if (at < ctx.currentTime) throw new Error('pcmRegion.underrun');
      const next = pos + count;
      active.set(node, new Promise<void>(resolve => {
        node.onended = () => {
          node.disconnect();
          active.delete(node);
          onPosition(next);
          resolve();
        };
      }));
      node.connect(gain);
      node.start(at);
      pos = next;
      if (active.size >= 3) await Promise.race([cancelled, ...active.values()]);
    }
    await Promise.race([cancelled, Promise.all(active.values())]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', stop);
    if (!signal.aborted) stop();
  }
}
