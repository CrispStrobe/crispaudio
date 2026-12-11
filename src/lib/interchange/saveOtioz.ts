import {nativeTransfer} from '../nativeTransfer';
import type {reviewOtioz} from './otioz';

/** Cancellation stays available through the final disk sync. Once the
 * publish command starts, the native no-replace rename decides. */
export async function saveOtioz(
  output: string, review: Pick<ReturnType<typeof reviewOtioz>, 'size' | 'stream'>,
  signal: AbortSignal, publishing: () => void, progress?: (fraction: number) => void,
) {
  const transfer = await nativeTransfer('otioz', output, review.size, signal);
  try {
    let last = 0;
    await review.stream(signal, async (kind, offset, bytes) => {
      await transfer.send(kind, offset, bytes);
      const fraction = transfer.written / review.size;
      if (kind !== 'crc' && (fraction === 1 || fraction - last >= .001)) {
        progress?.(fraction);
        last = fraction;
      }
    });
    signal.throwIfAborted();
    if (transfer.written !== review.size) throw new Error('Unexpected OTIOZ size');
    publishing();
    await transfer.close();
  } catch (error) {
    await transfer.abort();
    signal.throwIfAborted();
    throw error;
  }
}
