import {invoke} from '@tauri-apps/api/core';
import type {OtiozSink} from './interchange/otiozZip';
import {nativeOutputLimit} from './nativeOutputLimit';
export {nativeOutputLimit};
type Kind = Parameters<OtiozSink>[0] | 'wav';

/** Desktop staging has one owner and one acknowledged block in flight. The
 * native queue checks the file format, offsets and expected length again. */
export async function nativeTransfer(format: 'otioz' | 'wav', output: string, size: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(size) || size <= 0 || size > nativeOutputLimit) {
    throw new Error(format === 'wav' ? 'streamingMix.nativeLimit' : 'otio.otiozNativeLimit');
  }
  const token = await invoke<string>(format === 'wav' ? 'wav_begin' : 'otioz_begin', {output, size});
  let written = 0;
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= invoke<void>('otioz_cancel', {token}).catch(() => {});
    return cancellation;
  };
  const detach = () => signal.removeEventListener('abort', cancel);
  async function abort() {
    detach();
    await cancel();
  }
  // Closing the dialog while the native picker or reservation was pending
  // must also release a token received after cancellation.
  if (signal.aborted) {
    await abort();
    signal.throwIfAborted();
  }
  signal.addEventListener('abort', cancel, {once: true});
  async function send(kind: Kind, offset: number, bytes: Uint8Array<ArrayBuffer>) {
    signal.throwIfAborted();
    const length = bytes.byteLength;
    if (!length || length > 1024 * 1024 || (kind === 'wav') !== (format === 'wav') ||
        (kind !== 'crc' && (offset !== written || written + length > size))) {
      throw new Error('Unexpected OTIOZ or WAV block');
    }
    // A slice may share a larger backing store. Limit the raw IPC body too.
    const body = length === bytes.buffer.byteLength ? bytes.buffer : new Uint8Array(bytes).buffer;
    await invoke('otioz_write', body, {headers: {
      'x-otioz-token': token, 'x-otioz-kind': kind, 'x-otioz-offset': String(offset),
    }});
    if (kind !== 'crc') written += length;
    signal.throwIfAborted();
  }
  async function close() {
    signal.throwIfAborted();
    if (written !== size) throw new Error('Unexpected OTIOZ or WAV size');
    detach();
    await invoke('otioz_publish', {token});
  }
  return {send, abort, close, get written() {return written;}};
}

export async function nativeWavSink(output: string, size: number, signal: AbortSignal) {
  const transfer = await nativeTransfer('wav', output, size, signal);
  return {
    write: (block: Uint8Array<ArrayBuffer>) => transfer.send('wav', transfer.written, block),
    abort: transfer.abort, close: transfer.close,
  };
}
