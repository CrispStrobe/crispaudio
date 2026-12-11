import {pcmIdentity, pcmIdentityFrames, requiredPcmIdentity} from '../pcmPeaks';
import type {PcmWav} from '../pcmWav';
import type {StreamingPcm} from '../wavExport';

// Capture the approved identity now, but allocate a fresh cursor and scratch
// page only when the ZIP writer reaches this recording, including on retry.
export function otiozPcm(owner: AudioBuffer | PcmWav) {
  if (!('readBlock' in owner)) return () => owner;
  try {
    const expected = requiredPcmIdentity(owner);
    return () => linkedOtiozPcm(owner, expected);
  } catch (cause) {
    throw new Error('otio.otiozChanged', {cause});
  }
}

/** Recheck the v6 link on the same raw bytes that supply the encoder.
 * Bypass playback pages, including any surviving a drive disconnect. The
 * last block must match before the ZIP writer can patch the member CRC. */
function linkedOtiozPcm(wav: PcmWav, expected: string): StreamingPcm {
  const {frames, sampleRate, channels} = wav;
  const identify = pcmIdentity();
  const page = Array.from({length: channels}, () => new Float32Array(Math.min(frames, pcmIdentityFrames)));
  let position = 0;
  return {
    length: frames, sampleRate, numberOfChannels: channels,
    async fill(first, planes, signal) {
      const count = planes[0].length;
      if (first !== position || first + count > frames) throw new Error('Out-of-order recording read');
      for (let written = 0; written < count;) {
        signal.throwIfAborted();
        const offset = position % pcmIdentityFrames;
        if (!offset) {
          const n = Math.min(pcmIdentityFrames, frames - position);
          const raw = await wav.readBlock(position, n, signal);
          signal.throwIfAborted();
          const final = position + n === frames;
          const {identity} = await identify(raw.bytes, position / pcmIdentityFrames, final);
          signal.throwIfAborted();
          if (final && identity !== expected) throw new Error('otio.otiozChanged');
          raw.copy(page, 0);
        }
        const n = Math.min(count - written, pcmIdentityFrames - offset);
        for (let c = 0; c < channels; c++) planes[c].set(page[c].subarray(offset, offset + n), written);
        written += n;
        position += n;
      }
    },
  };
}
