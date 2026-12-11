import {invoke} from '@tauri-apps/api/core';
import type {reviewOtioz} from './otioz';

/** Keep one write in flight. Cancellation stays available through the final
 * index write and disk sync. After publish starts, the native rename decides. */
export async function saveOtioz(
  output: string, review: Pick<ReturnType<typeof reviewOtioz>, 'size' | 'stream'>,
  signal: AbortSignal, publishing: () => void,
) {
  signal.throwIfAborted();
  const token = await invoke<string>('otioz_begin', {output, size: review.size});
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= invoke<void>('otioz_cancel', {token}).catch(() => {});
  };
  signal.addEventListener('abort', cancel, {once: true});
  try {
    signal.throwIfAborted();
    let written = 0;
    await review.stream(signal, async (kind, offset, bytes) => {
      signal.throwIfAborted();
      if (!bytes.length || bytes.length > 1024 * 1024 ||
          (kind !== 'crc' && (offset !== written || written + bytes.length > review.size))) {
        throw new Error('Unexpected OTIOZ block');
      }
      // A subarray may reference a larger document. Restrict the raw IPC
      // body itself, even on runtimes that transfer the entire backing store.
      const length = bytes.byteLength;
      const body = length === bytes.buffer.byteLength ? bytes.buffer : new Uint8Array(bytes).buffer;
      await invoke('otioz_write', body, {headers: {
        'x-otioz-token': token, 'x-otioz-kind': kind, 'x-otioz-offset': String(offset),
      }});
      if (kind !== 'crc') written += length;
      signal.throwIfAborted();
    });
    signal.throwIfAborted();
    if (written !== review.size) throw new Error('Unexpected OTIOZ size');
    signal.removeEventListener('abort', cancel);
    publishing();
    await invoke('otioz_publish', {token});
  } catch (error) {
    cancel();
    await cancellation;
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
