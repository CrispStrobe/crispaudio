import i18n from 'i18next';
import type {AudioSource} from '../types/audio';
import {pcmPeaks, requiredPcmIdentity} from './pcmPeaks';
import {pcmRegions} from './pcmRegions';
import {fileAudioSource} from './timelineSource';
import {inspectPcmWav, type PcmFile} from './pcmWav';

/** A link represents PCM content, never a path, permission, Blob or decoded audio. */
export interface PcmLink {
  frames: number;
  codec: number;
  bits: number;
  sha256: string;
}

type Entry = Pick<AudioSource, 'name' | 'id' | 'sampleRate' | 'channels'> & {
  pcmLink?: PcmLink;
  path?: string;
  wav?: string;
  duration?: number;
  mediaId?: string;
  frames?: number;
};

export function pcmLink(source: AudioSource): PcmLink {
  const wav = source.regions!.wav;
  const {frames, sampleRate, channels, codec, bits} = wav;
  if (source.sampleRate !== sampleRate || source.channels !== channels || source.duration !== frames / sampleRate) {
    throw new Error('Invalid linked recording format');
  }
  return {frames, codec, bits, sha256: requiredPcmIdentity(wav)};
}

function identity(entry: Entry) {
  const {id, name, channels, sampleRate, pcmLink: link} = entry;
  if (!link || entry.path !== undefined || entry.wav !== undefined || entry.mediaId !== undefined ||
      entry.frames !== undefined || typeof id !== 'string' || !id || typeof name !== 'string' || !name ||
      !Number.isSafeInteger(link.frames) || link.frames <= 0 ||
      // Native JSON round trips may move the displayed seconds by an ULP.
      // Integer frame count remains authoritative and is checked against PCM.
      typeof entry.duration !== 'number' || Math.round(entry.duration * sampleRate) !== link.frames ||
      !Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000 ||
      ![1, 2].includes(channels) ||
      !(link.codec === 1 && [16, 24, 32].includes(link.bits) || link.codec === 3 && link.bits === 32) ||
      typeof link.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(link.sha256)) {
    throw new Error('Invalid linked recording reference');
  }
  return [channels, sampleRate, link.frames, link.bits, link.codec, link.sha256].join('/');
}

export type VerifyPcm = (file: PcmFile, signal: AbortSignal, progress?: (fraction: number) => void) => Promise<AudioSource>;

/** Host-supplied picker for non-interactive clients. Always verify the selected content. */
export type LocatePcm = (name: string, signal: AbortSignal) => Promise<PcmFile | null>;

/** Validate all references before prompting. Aliases share a single verified
 * reader, overview and page cache. Nothing reaches the store before success. */
export async function restorePcmLinks(
  entries: Entry[], signal: AbortSignal, locate?: LocatePcm,
) {
  const links = entries.filter(entry => entry.pcmLink !== undefined).map(entry => ({entry, key: identity(entry)}));
  const restored = new Map<string, AudioSource>();
  const verified = new Map<string, AudioSource>();
  for (const {entry, key} of links) {
    signal.throwIfAborted();
    const {id, name, channels, sampleRate} = entry;
    const {frames, bits, codec, sha256} = entry.pcmLink!;
    const verify: VerifyPcm = async (file, signal, progress) => {
      const mismatch = () => new Error(i18n.t('pcmRegion.mismatch', {name}));
      const wav = await inspectPcmWav(file, signal);
      if (wav.frames !== frames || wav.bits !== bits || wav.codec !== codec ||
          wav.sampleRate !== sampleRate || wav.channels !== channels) throw mismatch();
      const peaks = await pcmPeaks(wav, signal, progress && ((_, fraction) => progress(fraction)), true);
      signal.throwIfAborted();
      if (requiredPcmIdentity(wav) !== sha256) throw mismatch();
      return fileAudioSource(name, pcmRegions(wav), peaks);
    };
    let source = verified.get(key);
    if (!source) {
      if (locate) {
        const file = await locate(name, signal);
        signal.throwIfAborted();
        if (!file) throw new Error(i18n.t('pcmRegion.missing', {name}));
        source = await verify(file, signal);
      } else {
        const {requestPcmRelink} = await import('../components/timeline/requestPcmRelink');
        source = await requestPcmRelink(name, signal, verify);
      }
      signal.throwIfAborted();
      verified.set(key, source);
    }
    restored.set(id, {...source, id, name});
  }
  return restored;
}
