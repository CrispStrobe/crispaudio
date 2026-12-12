import {pcmIdentity, pcmIdentityFrames, requiredPcmIdentity} from '../pcmPeaks';
import type {PcmWav} from '../pcmWav';
import {pcmPageCache, pcmRegions} from '../pcmRegions';
import type {AudioSource} from '../../types/audio';
import type {StreamingPcm} from '../wavExport';

// Only selective packages have a second pass over linked audio. One digest
// per 131072-frame page costs under 4.1 MiB at the 64 GiB archive ceiling.
const hashSize = 32;
export type PageDigests = Map<PcmWav, Uint8Array>;

// Capture the approved identity now, but allocate a fresh cursor and scratch
// page only when the ZIP writer reaches this recording, including on retry.
export function otiozPcm(owner: AudioBuffer | PcmWav) {
  if (!('readBlock' in owner)) return () => owner;
  try {
    const expected = requiredPcmIdentity(owner);
    return (digests?: PageDigests) => linkedOtiozPcm(owner, expected, digests);
  } catch (cause) {
    throw new Error('otio.otiozChanged', {cause});
  }
}

/** Recheck the v6 link on the same raw bytes that supply the encoder.
 * Bypass playback pages, including any surviving a drive disconnect. The
 * last block must match before the ZIP writer can patch the member CRC. */
function linkedOtiozPcm(wav: PcmWav, expected: string, digests?: PageDigests): StreamingPcm {
  const {frames, sampleRate, channels} = wav;
  const hashes = digests && new Uint8Array(Math.ceil(frames / pcmIdentityFrames) * hashSize);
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
          const block = position / pcmIdentityFrames;
          const {identity, hash} = await identify(raw.bytes, block, final);
          signal.throwIfAborted();
          if (final && identity !== expected) throw new Error('otio.otiozChanged');
          hashes?.set(hash, block * hashSize);
          if (final && hashes) digests!.set(wav, hashes);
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

/** Each derivative gets a fresh, bounded cache. Hash the same raw bytes we
 * decode, after the retained recording's full identity has been verified.
 * A changed source during either pass must prevent publication. */
export function renderInputs(sources: Map<string, AudioSource>, digests?: PageDigests) {
  if (!digests?.size) return sources;
  const inputs = new Map(sources);
  const cache = pcmPageCache();
  for (const [id, source] of sources) {
    if (!source.regions) continue;
    const {wav} = source.regions;
    const hashes = digests.get(wav);
    const checked = {...wav, async readFrames(first: number, count: number, signal: AbortSignal) {
      const block = first / pcmIdentityFrames;
      if (!hashes || !Number.isInteger(block) || count !== Math.min(pcmIdentityFrames, wav.frames - first))
        throw new Error('otio.otiozChanged');
      const raw = await wav.readBlock(first, count, signal);
      signal.throwIfAborted();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw.bytes));
      signal.throwIfAborted();
      if (digest.some((n, i) => n !== hashes[block * hashSize + i])) throw new Error('otio.otiozChanged');
      return raw.decode();
    }};
    inputs.set(id, {...source, regions: {...source.regions, ...pcmRegions(checked, cache)}});
  }
  return inputs;
}
