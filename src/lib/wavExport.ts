// ---------------------------------------------------------------------------
// CrispAudio — WAV export utility
// Uses the Rust `export_wav_binary` Tauri command when available, falls back to a
// pure-JS encoder that supports 8 / 16 / 24 / 32-bit PCM.
// ---------------------------------------------------------------------------

import { runCodec } from './codecClient';
import { isIOSApp, isTauri, shareFile } from './native';
import { SOURCE_REPLAY_CHUNK_FRAMES, sourceReplayCheckpoint } from './sourceReplayPcm';

/**
 * Encode a mono Float32Array as a WAV blob.
 *
 * In a Tauri context the encoding is delegated to the Rust `export_wav_binary`
 * command (via hound). On the web (or if the Tauri call fails) a JS fallback
 * handles the encoding directly.
 */
export async function exportWav(
  buffer: Float32Array,
  sampleRate: number,
  bitDepth: number,
  signal?: AbortSignal,
): Promise<Blob> {
  signal?.throwIfAborted();
  // Avoid loading the native bridge and copying samples on the web.
  if (!isTauri()) return encodeWavWorker([buffer], sampleRate, bitDepth, 'mono-float', signal);

  // --- Tauri path (binary payload: header + interleaved f32 samples) --------
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    signal?.throwIfAborted();
    const body = new ArrayBuffer(8 + buffer.length * 4);
    const header = new DataView(body);
    header.setUint32(0, sampleRate, true);
    header.setUint16(4, bitDepth, true);
    header.setUint16(6, 1, true);
    new Float32Array(body, 8).set(buffer);
    const bytes = await invoke<ArrayBuffer | number[]>('export_wav_binary', body);
    signal?.throwIfAborted();
    return new Blob([new Uint8Array(bytes)], { type: 'audio/wav' });
  } catch {
    signal?.throwIfAborted();
    // Not running in Tauri or command failed — fall through to JS encoder.
  }

  // --- JS fallback ----------------------------------------------------------
  return encodeWavWorker([buffer], sampleRate, bitDepth, 'mono-float', signal);
}


/**
 * Save an audio Blob to disk (WAV or a compressed format — the extension is
 * taken from `filename`). In a Tauri context (desktop and mobile) this opens a
 * native save dialog and writes via @tauri-apps/plugin-fs, which works inside
 * the iOS/Android sandbox. On the web it falls back to an `<a download>` — note
 * that iOS Safari/WKWebView ignores the download attribute, which is exactly why
 * the Tauri build must not use this fallback.
 *
 * On iOS the share sheet replaces the save dialog: it offers Save to Files
 * alongside AirDrop, Messages and every other app that accepts audio.
 *
 * Returns false if the user cancels the dialog.
 */
export async function downloadWavFile(blob: Blob, filename: string): Promise<boolean> {
  const ext = filename.split('.').pop()?.toLowerCase() || 'wav';
  if (isIOSApp()) {
    try {
      return await shareFile(blob, filename);
    } catch (err) {
      console.error('Share sheet failed, falling back to save dialog:', err);
    }
  }
  if (isTauri()) {
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const { writeFile } = await import('@tauri-apps/plugin-fs');
      const path = await save({
        defaultPath: filename,
        filters: [{ name: ext === 'json' ? 'JSON' : `${ext.toUpperCase()} Audio`, extensions: [ext] }],
      });
      if (!path) return false;
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      return true;
    } catch (err) {
      console.error('Failed to save WAV:', err);
      return false;
    }
  }

  // Browser fallback.
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

async function encodeWavWorker(channels: Float32Array[], sampleRate: number, bitDepth: number, mode: 'mono-float' | 'multichannel-pcm' | 'ieee-float', signal?: AbortSignal, dither = false): Promise<Blob> {
  signal?.throwIfAborted();
  const channelData = channels.map(channel => new Float32Array(channel).buffer);
  const result = await runCodec({ type: 'wav', channelData, sampleRate, bitDepth, mode, ...(dither ? { dither } : {}) }, channelData, signal);
  if (result.type !== 'encoded') throw new Error('Unexpected WAV response');
  return new Blob([result.bytes], { type: 'audio/wav' });
}

/** Integer delivery PCM. `dither` applies TPDF at 8/16 bits only, matching native render_pcm. */
export async function encodeAudioBufferWav(buffer: AudioBuffer, bitDepth: number, signal?: AbortSignal, dither = false): Promise<Blob> {
  signal?.throwIfAborted();
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  return encodeWavWorker(channels, buffer.sampleRate, bitDepth, 'multichannel-pcm', signal, dither);
}

/** Immutable source storage preserves float headroom; delivery PCM keeps its chosen depth. */
export async function encodeSourceBufferWav(buffer:AudioBuffer,signal?:AbortSignal):Promise<Blob>{
 const channels=Array.from({length:buffer.numberOfChannels},(_,c)=>buffer.getChannelData(c));
 return encodeSourceChannelsWav(channels,buffer.sampleRate,signal);
}
/** Float source storage without allocating another AudioBuffer for a clip view. */
export async function encodeSourceChannelsWav(channels:Float32Array[],sampleRate:number,signal?:AbortSignal):Promise<Blob>{
 return encodeWavWorker(channels,sampleRate,32,'ieee-float',signal);
}

/** Encode an admitted source-helper window without a Blob round trip.
 * Source planes are retained, even when their backing looks exclusively owned.
 * Copy them cooperatively before transfer; only the codec's returned WAV is owned
 * by the caller. The source-preview/waveform/replay plans retain their budgets. */
export async function encodeSourceChannelsWavBytes(channels: Float32Array[], sampleRate: number, signal: AbortSignal): Promise<ArrayBuffer> {
  signal.throwIfAborted();
  const inputs = channels.map(plane => ({ plane, frames: plane.length }));
  const checkpoint = sourceReplayCheckpoint(signal);
  const channelData: ArrayBuffer[] = [];
  for (const { plane, frames } of inputs) {
    signal.throwIfAborted();
    const copy = new Float32Array(frames);
    for (let first = 0; first < frames; first += SOURCE_REPLAY_CHUNK_FRAMES) {
      signal.throwIfAborted();
      copy.set(plane.subarray(first, Math.min(frames, first + SOURCE_REPLAY_CHUNK_FRAMES)), first);
      await checkpoint();
    }
    channelData.push(copy.buffer);
  }
  signal.throwIfAborted();
  const result = await runCodec({ type: 'wav', channelData, sampleRate, bitDepth: 32, mode: 'ieee-float' }, channelData, signal);
  signal.throwIfAborted();
  if (!result || result.type !== 'encoded' || !(result.bytes instanceof ArrayBuffer) ||
      result.bytes.byteLength !== 56 + (inputs[0]?.frames ?? 0) * inputs.length * 4) {
    throw new Error('Unexpected source WAV response');
  }
  return result.bytes;
}

/** Pull one frame-aligned window. Fill every sample, including silence.
 * The planes may share storage and are transferred after this call. */
export interface StreamingPcm {
  length: number;
  sampleRate: number;
  numberOfChannels: number;
  fill(first: number, planes: Float32Array[], signal: AbortSignal): Promise<void>;
}

/**
 * Stream an immutable mono/stereo source through the existing float encoder.
 * Each pull transfers one frame-aligned block. Include the 56-byte RIFF/fact
 * header by default. Explicit RF64 uses 92 bytes including ds64. Borrowed
 * blocks are valid only until the next pull.
 */
export async function* sourceWavBlocks(
  buffer: AudioBuffer | StreamingPcm, signal: AbortSignal, ownership: 'owned' | 'borrowed' = 'owned',
  container: 'riff' | 'rf64' = 'riff',
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  const { length, sampleRate, numberOfChannels } = buffer;
  const rf64 = container === 'rf64';
  const header = rf64 ? 92 : 56;
  const stride = 4 * numberOfChannels;
  const dataBytes = length * stride;
  if ((numberOfChannels !== 1 && numberOfChannels !== 2) ||
      !Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000 ||
      !Number.isSafeInteger(length) || length < 1 || !Number.isSafeInteger(header + dataBytes) ||
      (!rf64 && dataBytes + header - 8 > 0xffffffff)) {
    throw new Error('Invalid float WAV source or RIFF size');
  }
  // Shorter pulls bound both resampling scratch and mixer latency on the UI thread.
  const blockFrames = 'fill' in buffer ? 32768 : Math.floor((1024 * 1024 - header) / stride);
  let reusable: ArrayBuffer | undefined;
  for (let start = 0; start < length; start += blockFrames) {
    signal.throwIfAborted();
    const frames = Math.min(blockFrames, length - start);
    const fill = async (planes: Float32Array<ArrayBuffer>[]) => {
      if ('fill' in buffer) {
        await buffer.fill(start, planes, signal);
        signal.throwIfAborted();
        return;
      }
      planes.forEach((block, c) => {
        if (buffer.copyFromChannel) buffer.copyFromChannel(block, c, start);
        else {
          const samples = buffer.getChannelData(c);
          if (samples.length !== length) throw new Error('Truncated WAV channel');
          block.set(samples.subarray(start, start + frames));
        }
      });
    };
    if (start) {
      // No repeated RIFF header or slice. Pack both planes into a single
      // transferable and reuse the returned bytes after the sink releases them.
      const size = frames * stride;
      const pcm: ArrayBuffer = reusable?.byteLength === size ? reusable : new ArrayBuffer(size);
      await fill(Array.from({length: numberOfChannels}, (_, c) =>
        new Float32Array(pcm, c * frames * 4, frames)));
      const result = await runCodec({type: 'float-block', pcm, channels: numberOfChannels}, [pcm], signal);
      signal.throwIfAborted();
      if (result.type !== 'encoded' || result.bytes.byteLength !== size) {
        throw new Error('Unexpected WAV block response');
      }
      yield new Uint8Array(result.bytes);
      if (ownership === 'borrowed') reusable = result.bytes;
      continue;
    }
    const planes = Array.from({length: numberOfChannels}, () => new Float32Array(frames));
    await fill(planes);
    const channelData = planes.map(channel => channel.buffer);
    const result = await runCodec({
      type: 'wav', mode: 'ieee-float', channelData, sampleRate, bitDepth: 32,
    }, channelData, signal);
    signal.throwIfAborted();
    if (result.type !== 'encoded' || result.bytes.byteLength !== 56 + frames * stride) {
      throw new Error('Unexpected WAV block response');
    }
    if (rf64) {
      // Insert the ds64 extension before fmt. The worker still encodes
      // just one small RIFF chunk. All subsequent PCM is unchanged.
      const first = new Uint8Array(header + frames * stride);
      first.set(new TextEncoder().encode('RF64'));
      first.set(new TextEncoder().encode('WAVEds64'), 8);
      first.set(new Uint8Array(result.bytes, 12), 48);
      const view = new DataView(first.buffer);
      view.setUint32(4, 0xffffffff, true);
      view.setUint32(16, 28, true);
      view.setBigUint64(20, BigInt(dataBytes + header - 8), true);
      view.setBigUint64(28, BigInt(dataBytes), true);
      view.setBigUint64(36, BigInt(length), true);
      view.setUint32(80, 0xffffffff, true); // fact
      view.setUint32(88, 0xffffffff, true); // data
      yield first;
      continue;
    }
    // Replace the first block's lengths with the preflighted totals.
    const view = new DataView(result.bytes);
    view.setUint32(4, dataBytes + header - 8, true);
    view.setUint32(44, length, true);
    view.setUint32(52, dataBytes, true);
    yield new Uint8Array(result.bytes);
  }
}
