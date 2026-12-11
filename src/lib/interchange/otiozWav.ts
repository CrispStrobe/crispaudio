function requireWav(ok: boolean) {
  if (!ok) throw new Error('otio.otiozWav');
}

/** Inspect a stored member in place so the caller can check all media and
 * budget the decoded samples before allocating any AudioBuffers. */
export function inspectOtiozWav(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (at: number) => view.getUint16(at, true);
  const size = (at: number) => view.getUint32(at, true);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  requireWav(bytes.length >= 44 && bytes.length <= 64 * 1024 * 1024 &&
    tag(0) === 'RIFF' && size(4) + 8 === bytes.length && tag(8) === 'WAVE');

  let codec = 0, channels = 0, sampleRate = 0, block = 0, bits = 0;
  let data = 0, frames = 0, chunks = 0;
  let fact: number | undefined;
  for (let pos = 12; pos < bytes.length;) {
    requireWav(++chunks <= 4096 && pos + 8 <= bytes.length);
    const id = tag(pos), length = size(pos + 4), start = pos + 8, end = start + length;
    requireWav(end <= bytes.length);
    if (id === 'fmt ') {
      requireWav(!channels && length >= 16);
      codec = word(start);
      channels = word(start + 2);
      sampleRate = size(start + 4);
      block = word(start + 12);
      bits = word(start + 14);
      if (codec === 0xfffe) { // WAVE_FORMAT_EXTENSIBLE with full precision and ordinary speaker order
        requireWav(length === 40 && word(start + 16) === 22 && word(start + 18) === bits &&
          [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113].every((b, i) => bytes[start + 28 + i] === b));
        const mask = size(start + 20);
        requireWav(mask === 0 || mask === (channels === 1 ? 4 : 3));
        codec = size(start + 24);
      } else {
        requireWav(length === 16 || (length === 18 && word(start + 16) === 0));
      }
      requireWav((channels === 1 || channels === 2) && sampleRate >= 8000 && sampleRate <= 192000 &&
        block === channels * bits / 8 && size(start + 8) === sampleRate * block &&
        ((codec === 1 && [16, 24, 32].includes(bits)) || (codec === 3 && bits === 32)));
    } else if (id === 'fact') {
      requireWav(fact === undefined && length >= 4);
      fact = size(start);
    } else if (id === 'data') {
      requireWav(block !== 0 && !data && length > 0 && length % block === 0);
      data = start;
      frames = length / block;
    }
    // Python's wave writer omits the final pad byte on odd-length mono PCM24.
    pos = id === 'data' && end === bytes.length ? end : end + length % 2;
    requireWav(pos <= bytes.length);
  }
  requireWav(frames > 0 && (fact === undefined || fact === frames));

  // Avoid decodeAudioData here. Its implicit conversion to the context rate
  // can drop an end sample. Float WAVs may deliberately exceed full scale.
  function sample(at: number) {
    if (codec === 3) {
      const value = view.getFloat32(at, true);
      requireWav(Number.isFinite(value));
      return value;
    }
    if (bits === 16) return view.getInt16(at, true) / 32768;
    if (bits === 24) return (word(at) | (view.getInt8(at + 2) << 16)) / 8388608;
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
    let pos = data;
    const batch = 262144 / channels;
    for (let first = 0; first < frames; first += batch) {
      if (first) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
      }
      const end = Math.min(first + batch, frames);
      for (let i = first; i < end; i++) {
        for (let ch = 0; ch < channels; ch++, pos += bits / 8) planes[ch][i] = sample(pos);
      }
    }
    return buffer;
  }
  return {sampleRate, channels, frames, decode};
}
