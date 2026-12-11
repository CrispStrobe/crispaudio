import {inspectPcmWav} from '../pcmWav';
import type {BlobRange} from './otiozZip';

/** Archive admission is deliberately narrower than loose-file browsing. */
export async function inspectOtiozWav(wav: BlobRange, signal: AbortSignal) {
  signal.throwIfAborted();
  if (wav.size > 64 * 1024 * 1024) throw new Error('otio.otiozWav');
  return inspectPcmWav(wav, signal, false);
}
