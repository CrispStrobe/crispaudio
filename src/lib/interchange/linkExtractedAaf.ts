import type {PcmLink} from '../pcmLinks';
import {pcmPeaks, requiredPcmIdentity} from '../pcmPeaks';
import {pcmPageCache, pcmRegions} from '../pcmRegions';
import {inspectPcmWav} from '../pcmWav';
import {fileAudioSource} from '../timelineSource';
import type {AafEdit} from './aaf';
import type {StagedMedia} from './stageMedia';

// A linked AAF never supplies these identities. Only the native extractor
// can attest to bytes it just compared to the embedded essence.
export type ExtractedAaf = AafEdit & {pcmLinks?: Omit<PcmLink, 'otiozMember'>[]};

// Match the aggregate decoded PCM budget used for resident OTIOZ imports.
export function largeExtractedAaf(edit: AafEdit) {
  return edit.sources.reduce((n, s) => n + s.frames * s.channels * 4, 0) > 128 * 1024 ** 2;
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('otio.aafLinkError');
}

/** Bind only a complete selection of numbered PCM WAVs. A matching name
 * locates a candidate, never authorizes opening its path or proves identity.
 * All regions share one cache. The caller publishes the batch only on Apply. */
export async function linkExtractedAaf(edit: ExtractedAaf, files: readonly File[], signal: AbortSignal,
  progress?: (fraction: number) => void): Promise<Map<string, StagedMedia>> {
  signal.throwIfAborted();
  if (!globalThis.crypto?.subtle) throw new Error('pcmRegion.noIdentity');
  const {sources, pcmLinks} = edit;
  check(sources.length > 0 && sources.length <= 512 && Array.isArray(pcmLinks) &&
    pcmLinks.length === sources.length && files.length === sources.length);
  const selection = new Map(files.map(file => [file.name, file]));
  let total = 0;
  const ordered = sources.map((src, i) => {
    const link = pcmLinks[i], name = String(i + 1).padStart(4, '0') + '.wav';
    const file = selection.get(name);
    check(file && src.url.startsWith('file:///') && src.url.endsWith('/' + name) &&
      Number.isSafeInteger(src.frames) && src.frames > 0 && (src.channels === 1 || src.channels === 2) &&
      Number.isSafeInteger(src.rate) && src.rate >= 8000 && src.rate <= 192000 &&
      link && link.codec === 1 && [16, 24, 32].includes(link.bits) && link.frames === src.frames &&
      typeof link.sha256 === 'string' && /^[a-f0-9]{64}$/.test(link.sha256));
    const bytes = src.frames * src.channels * (link.bits / 8);
    // The extractor chooses RIFF whenever the complete, padded chunk fits.
    // Keep the native aggregate cap and require the exact canonical layout.
    check(Number.isSafeInteger(bytes) && bytes <= 8 * 1024 ** 3 - total);
    const rf64 = bytes + 36 + bytes % 2 > 0xffffffff;
    const header = rf64 ? 80 : 44;
    check(file.size === header + bytes + bytes % 2);
    total += bytes;
    return {src, file, link, rf64, header};
  });

  // Inspect every header first, so even a mismatch in the last file
  // cannot force a scan of all preceding recordings.
  const recordings = [];
  for (const {src, file, link, rf64, header} of ordered) {
    signal.throwIfAborted();
    const wav = await inspectPcmWav(file, signal, rf64);
    check(wav.rf64 === rf64 && (!rf64 || wav.rf64Frames === src.frames) &&
      wav.dataOffset === header && wav.frames === src.frames && wav.bits === link.bits && wav.codec === 1 &&
      wav.sampleRate === src.rate && wav.channels === src.channels);
    recordings.push({wav, name: file.name, link});
  }

  const staged = new Map<string, StagedMedia>();
  const cache = pcmPageCache();
  let scanned = 0, last = -Infinity;
  for (const [i, {wav, name, link}] of recordings.entries()) {
    signal.throwIfAborted();
    const peaks = await pcmPeaks(wav, signal, undefined, true, async bytes => {
      scanned += bytes.byteLength;
      const now = performance.now();
      if (progress && scanned < total && now - last >= 80) {
        progress(scanned / total);
        last = now;
      }
    });
    signal.throwIfAborted();
    check(requiredPcmIdentity(wav) === link.sha256);
    staged.set(String(i), {kind: 'Audio', source: fileAudioSource(name, pcmRegions(wav, cache), peaks)});
  }
  check(scanned === total);
  progress?.(1);
  signal.throwIfAborted();
  return staged;
}
