import type {BlobRange} from './otiozZip';

function requireWav(ok: boolean) {
  if (!ok) throw new Error('otio.otiozWav');
}

async function read(wav: BlobRange, start: number, size: number, signal: AbortSignal) {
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

/** Read just the RIFF headers so the caller can validate every recording
 * and budget the decoded samples before allocating any AudioBuffers. */
export async function inspectOtiozWav(wav: BlobRange, signal: AbortSignal) {
  signal.throwIfAborted();
  requireWav(wav.size >= 44 && wav.size <= 64 * 1024 * 1024);
  const riff = await read(wav, 0, 12, signal);
  requireWav(tag(riff, 0) === 'RIFF' && riff.getUint32(4, true) + 8 === wav.size && tag(riff, 8) === 'WAVE');

  let codec = 0, channels = 0, sampleRate = 0, block = 0, bits = 0;
  let data = 0, frames = 0, chunks = 0;
  let fact: number | undefined;
  for (let pos = 12; pos < wav.size;) {
    requireWav(++chunks <= 4096 && pos + 8 <= wav.size);
    if (chunks % 256 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    const header = await read(wav, pos, 8, signal);
    const id = tag(header, 0), length = header.getUint32(4, true), start = pos + 8, end = start + length;
    requireWav(end <= wav.size);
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
  requireWav(frames > 0 && (fact === undefined || fact === frames));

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

  async function decode(signal: AbortSignal) {
    signal.throwIfAborted();
    let buffer: AudioBuffer;
    try {
      buffer = new AudioBuffer({numberOfChannels: channels, length: frames, sampleRate});
    } catch (cause) {
      throw new Error('otio.otiozWav', {cause});
    }
    const planes = Array.from({length: channels}, (_, i) => buffer.getChannelData(i));
    // Keep whole frames together even for three-byte PCM. The largest read
    // is 262144 Float32 samples (1 MiB) regardless of channel count.
    const batch = 262144 / channels;
    for (let first = 0; first < frames; first += batch) {
      if (first) await new Promise(resolve => setTimeout(resolve, 0));
      const end = Math.min(first + batch, frames);
      const view = await read(wav, data + first * block, (end - first) * block, signal);
      let pos = 0;
      for (let i = first; i < end; i++) {
        for (let ch = 0; ch < channels; ch++, pos += bits / 8) planes[ch][i] = sample(view, pos);
      }
    }
    return buffer;
  }
  return {sampleRate, channels, frames, decode};
}
