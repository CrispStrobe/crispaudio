import {invoke} from '@tauri-apps/api/core';
import {nativeOutputLimit} from '../nativeOutputLimit';
import {mixBlock} from '../streamingMixer';
import type {StreamingPcm} from '../wavExport';
import type {PageDigests} from './otiozLinked';
import type {prepareAudioFiles} from './otioz';

type Write = (file: number, offset: number, block: ArrayBuffer) => Promise<void>;

// Selective folders use the linked AAF integer PCM profile. Never clip a float
// recording or a processor tail to make it fit. Reject the whole stage.
async function writeWav(pcm: AudioBuffer | StreamingPcm, size: number, file: number, signal: AbortSignal, write: Write) {
  const {numberOfChannels: channels, length, sampleRate} = pcm;
  const stride = channels * 4;
  if (size !== 44 + length * stride || (channels !== 1 && channels !== 2)) throw new Error('otio.aafRenderSource');
  const buffers = Array.from({length: channels}, () => new Float32Array(Math.min(mixBlock, length)));
  let offset = 0;
  for (let first = 0; first < length; first += mixBlock) {
    signal.throwIfAborted();
    const n = Math.min(mixBlock, length - first);
    const planes = buffers.map(b => b.subarray(0, n));
    if ('fill' in pcm) {
      await pcm.fill(first, planes, signal);
      signal.throwIfAborted();
    } else {
      planes.forEach((plane, c) => {
        if (pcm.copyFromChannel) return pcm.copyFromChannel(plane, c, first);
        const data = pcm.getChannelData(c);
        if (data.length !== length) throw new Error('otio.aafRenderSource');
        plane.set(data.subarray(first, first + n));
      });
    }
    let pos = first ? 0 : 44;
    const block = new ArrayBuffer(pos + n * stride);
    const view = new DataView(block);
    if (!first) {
      const bytes = new Uint8Array(block), encoder = new TextEncoder();
      bytes.set(encoder.encode('RIFF'));
      view.setUint32(4, size - 8, true);
      bytes.set(encoder.encode('WAVEfmt '), 8);
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, channels, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * stride, true);
      view.setUint16(32, stride, true);
      view.setUint16(34, 32, true);
      bytes.set(encoder.encode('data'), 36);
      view.setUint32(40, size - 44, true);
    }
    for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) {
      const sample = planes[c][i];
      if (!(sample >= -1 && sample <= 1)) throw new Error('otio.aafRenderPeak');
      view.setInt32(pos, sample === 1 ? 0x7fffffff : Math.round(sample * 0x80000000), true);
      pos += 4;
    }
    await write(file, offset, block);
    signal.throwIfAborted();
    offset += pos;
  }
  if (offset !== size) throw new Error('otio.aafRenderSource');
}

export function folderAudio(audio: ReturnType<typeof prepareAudioFiles>['audio'], history: string) {
  const files = Array.from(audio.values(), ({file}) => ({...file}));
  const size = files.reduce((total, f) => total + f.size, 0);
  if (files.length > 1024 || files.some(f => f.size - 8 > 0xffffffff) || size > nativeOutputLimit ||
      new TextEncoder().encode(history).length > 8 * 1024 ** 2) throw new Error('otio.aafRenderLimit');
  async function stream(signal: AbortSignal, write: Write) {
    signal.throwIfAborted();
    const digests: PageDigests = new Map();
    let id = 0;
    for (const {file, open} of audio.values()) {
      signal.throwIfAborted();
      await writeWav(open(digests), file.size, ++id, signal, write);
    }
  }
  return {files, size, stream};
}

/** One acknowledged block in flight. Closing review even during the initial
 * reservation must release the ticket. The final rename decides publication. */
export async function saveFolder(command: 'begin_selective_aaf' | 'begin_selective_portable',
  request: Record<string, unknown>, review: ReturnType<typeof folderAudio>,
  signal: AbortSignal, publishing: () => void, progress: (fraction: number) => void) {
  signal.throwIfAborted();
  const {size} = review;
  const token = await invoke<string>(command, request);
  let cancellation: Promise<void> | undefined;
  const cancel = () => cancellation ??= invoke<void>('cancel_selective_aaf', {token}).catch(() => {});
  signal.addEventListener('abort', cancel, {once: true});
  try {
    signal.throwIfAborted();
    let written = 0, last = 0;
    await review.stream(signal, async (file, offset, block) => {
      signal.throwIfAborted();
      const next = written + block.byteLength;
      if (!block.byteLength || block.byteLength > 1024 * 1024 || next > size) throw new Error('otio.aafRenderSource');
      await invoke('write_selective_aaf', block, {headers: {
        'x-token': token, 'x-file': String(file), 'x-offset': String(offset),
      }});
      signal.throwIfAborted();
      written = next;
      if (written === size || (written - last) / size >= .001) {
        progress(written / size);
        last = written;
      }
    });
    signal.throwIfAborted();
    if (written !== size) throw new Error('otio.aafRenderSource');
    publishing();
    signal.throwIfAborted();
    // Native verification rereads every staged WAV. Leave it cancellable
    // until the atomic publish wins, then honour a successful result.
    await invoke('finish_selective_aaf', {token});
  } catch (error) {
    await cancel();
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
