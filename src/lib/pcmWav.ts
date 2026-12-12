export interface PcmFile {
  readonly size: number;
  slice(start: number, end: number): Blob;
}

const sentinel = 0xffffffff;
const wholeBufferLimit = 256 * 1024 * 1024;

function requireWav(ok: boolean) {
  if (!ok) throw new Error('otio.otiozWav');
}

async function read(wav: PcmFile, start: number, size: number, signal: AbortSignal) {
  signal.throwIfAborted();
  let bytes: ArrayBuffer;
  try {
    bytes = await wav.slice(start, start + size).arrayBuffer();
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('otio.otiozInvalid', {cause});
  }
  signal.throwIfAborted();
  requireWav(bytes.byteLength === size);
  return new DataView(bytes);
}

function tag(view: DataView, at: number) {
  return String.fromCharCode(...new Uint8Array(view.buffer, at, 4));
}

/**
 * Parse headers only. Accept one interleaved PCM stream, optionally in RF64
 * with a mandatory leading ds64 and no additional oversized chunks. Check
 * BigInt fields before any conversion to a File.slice byte coordinate.
 */
export async function inspectPcmWav(wav: PcmFile, signal: AbortSignal, allowRF64 = true) {
  signal.throwIfAborted();
  requireWav(Number.isSafeInteger(wav.size) && wav.size >= 44);
  const riff = await read(wav, 0, 12, signal);
  const rf64 = allowRF64 && tag(riff, 0) === 'RF64';
  requireWav(tag(riff, 8) === 'WAVE');
  let dataSize = 0, sampleCount = 0n;
  if (rf64) {
    requireWav(wav.size >= 80 && riff.getUint32(4, true) === sentinel);
    const ds = await read(wav, 12, 36, signal);
    requireWav(tag(ds, 0) === 'ds64' && ds.getUint32(4, true) === 28 &&
      ds.getBigUint64(8, true) === BigInt(wav.size - 8) && ds.getUint32(32, true) === 0);
    const size = ds.getBigUint64(16, true);
    requireWav(size > 0n && size <= BigInt(wav.size - 80));
    dataSize = Number(size);
    sampleCount = ds.getBigUint64(24, true);
  } else {
    requireWav(tag(riff, 0) === 'RIFF' && riff.getUint32(4, true) + 8 === wav.size);
  }

  let codec = 0, channels = 0, sampleRate = 0, block = 0, bits = 0;
  let data = 0, frames = 0, chunks = 0;
  let fact: number | undefined;
  for (let pos = rf64 ? 48 : 12; pos < wav.size;) {
    requireWav(++chunks <= 4096 && pos + 8 <= wav.size);
    if (chunks % 256 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    const header = await read(wav, pos, 8, signal);
    const id = tag(header, 0), field = header.getUint32(4, true), start = pos + 8;
    requireWav(id !== 'ds64' && (rf64 && id === 'data' ? field === sentinel : field !== sentinel));
    const length = field === sentinel ? dataSize : field;
    requireWav(length <= wav.size - start);
    const end = start + length;
    if (id === 'fmt ') {
      requireWav(!channels && [16, 18, 40].includes(length));
      const fmt = await read(wav, start, length, signal);
      const word = (at: number) => fmt.getUint16(at, true);
      const size = (at: number) => fmt.getUint32(at, true);
      codec = word(0);
      channels = word(2);
      sampleRate = size(4);
      block = word(12);
      bits = word(14);
      if (codec === 0xfffe) { // WAVE_FORMAT_EXTENSIBLE with full precision and ordinary speaker order
        requireWav(length === 40 && word(16) === 22 && word(18) === bits &&
          [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113].every((b, i) => fmt.getUint8(28 + i) === b));
        const mask = size(20);
        requireWav(mask === 0 || mask === (channels === 1 ? 4 : 3));
        codec = size(24);
      } else {
        requireWav(length === 16 || (length === 18 && word(16) === 0));
      }
      requireWav((channels === 1 || channels === 2) && sampleRate >= 8000 && sampleRate <= 192000 &&
        block === channels * bits / 8 && size(8) === sampleRate * block &&
        ((codec === 1 && [16, 24, 32].includes(bits)) || (codec === 3 && bits === 32)));
    } else if (id === 'fact') {
      requireWav(fact === undefined && length >= 4);
      fact = (await read(wav, start, 4, signal)).getUint32(0, true);
    } else if (id === 'data') {
      requireWav(block !== 0 && !data && length > 0 && length % block === 0);
      data = start;
      frames = length / block;
    }
    // Python's wave writer omits the final pad byte on odd-length mono PCM24.
    pos = id === 'data' && end === wav.size ? end : end + length % 2;
    requireWav(pos <= wav.size);
  }
  requireWav(frames > 0 && (!sampleCount || sampleCount === BigInt(frames)) &&
    (fact === undefined || fact === frames || (rf64 && fact === sentinel)));

  // Avoid decodeAudioData here. Its implicit conversion to the context rate
  // can drop an end sample. Float WAVs may deliberately exceed full scale.
  function sample(view: DataView, at: number) {
    if (codec === 3) {
      const value = view.getFloat32(at, true);
      requireWav(Number.isFinite(value));
      return value;
    }
    if (bits === 16) return view.getInt16(at, true) / 32768;
    if (bits === 24) return (view.getUint16(at, true) | (view.getInt8(at + 2) << 16)) / 8388608;
    return view.getInt32(at, true) / 2147483648;
  }

  // At most 1 MiB of encoded input and 1 MiB of planar output per block.
  const batch = 262144 / channels;
  async function readBlock(first: number, count: number, signal: AbortSignal) {
    signal.throwIfAborted();
    requireWav(Number.isSafeInteger(first) && Number.isSafeInteger(count) &&
      first >= 0 && count > 0 && count <= batch && first <= frames - count);
    const view = await read(wav, data + first * block, count * block, signal);
    function copy(planes: Float32Array[], offset: number) {
      signal.throwIfAborted();
      let pos = 0;
      for (let i = offset; i < offset + count; i++) {
        for (let ch = 0; ch < channels; ch++, pos += bits / 8) planes[ch][i] = sample(view, pos);
      }
    }
    function decode() {
      const planes = Array.from({length: channels}, () => new Float32Array(count));
      copy(planes, 0);
      return planes;
    }
    return {bytes: view.buffer as ArrayBuffer, decode, copy};
  }
  async function readFrames(first: number, count: number, signal: AbortSignal) {
    return (await readBlock(first, count, signal)).decode();
  }

  // Existing bounded OTIOZ and recovery callers still need final resident
  // channels. Never use this path to browse a large recording.
  async function decode(signal: AbortSignal) {
    signal.throwIfAborted();
    requireWav(frames * channels * 4 <= wholeBufferLimit);
    let buffer: AudioBuffer;
    try {
      buffer = new AudioBuffer({numberOfChannels: channels, length: frames, sampleRate});
    } catch (cause) {
      throw new Error('otio.otiozWav', {cause});
    }
    const planes = Array.from({length: channels}, (_, i) => buffer.getChannelData(i));
    for (let first = 0; first < frames; first += batch) {
      if (first) await new Promise(resolve => setTimeout(resolve, 0));
      const block = await readBlock(first, Math.min(batch, frames - first), signal);
      block.copy(planes, first);
    }
    return buffer;
  }
  // Keep only the in-memory basename for output conflict checks. A user
  // may have relinked an original under a different name from the project.
  const fileName = 'name' in wav && typeof wav.name === 'string' ? wav.name : undefined;
  return {sampleRate, channels, frames, codec, bits, rf64, dataOffset: data, decode, readFrames, readBlock,
    ...(rf64 ? {rf64Frames: Number(sampleCount)} : {}),
    ...(fileName ? {fileName} : {})};
}

export type PcmWav = Awaited<ReturnType<typeof inspectPcmWav>>;
