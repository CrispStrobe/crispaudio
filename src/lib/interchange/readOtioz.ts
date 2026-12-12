import {prepareDecodedAudio} from '../audioImport';
import {readOtio} from './readOtio';
import {inspectOtiozWav} from './otiozWav';
import {indexOtioz, otiozMemoryLimit, readOtiozZip, wavChecksum, type BlobRange} from './otiozZip';
import {inspectPcmWav, type PcmWav} from '../pcmWav';
import {pcmPeaks, requiredPcmIdentity} from '../pcmPeaks';
import {pcmPageCache, pcmRegions} from '../pcmRegions';
import {fileAudioSource} from '../timelineSource';
import type {StagedMedia} from './stageMedia';

export interface PackedAudioReview {
  bytes: number;
  linked?: true;
  files: {name: string; bytes: number; frames: number; sampleRate: number; channels: number; clips: number}[];
}

/** Stage a complete cut list and its recordings without opening any paths
 * or consulting the destination project's sources. Publish only on Apply. */
export async function readOtioz(
  blob: BlobRange, language: 'en' | 'de', signal: AbortSignal,
  progress?: (fraction: number) => void,
  options?: {link: true; checkHeaders?: (recordings: ReadonlyMap<string, PcmWav>) => void},
) {
  signal.throwIfAborted();
  const linked = options?.link || blob.size > otiozMemoryLimit;
  if (linked && !globalThis.crypto?.subtle) throw new Error('pcmRegion.noIdentity');
  const {text, wavs} = linked ? await indexOtioz(blob, signal) : await readOtiozZip(blob, signal);
  signal.throwIfAborted();
  const recordings = new Map<string, PcmWav>();
  // Many short recordings can finish below each decoder's yield threshold.
  let last = performance.now();
  async function checkpoint() {
    if (performance.now() - last >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      last = performance.now();
    }
    signal.throwIfAborted();
  }
  let decodedBytes = 0;
  for (const [name, wav] of wavs) {
    await checkpoint();
    const info = linked ? await inspectPcmWav(wav, signal) : await inspectOtiozWav(wav, signal);
    decodedBytes += info.frames * info.channels * Float32Array.BYTES_PER_ELEMENT;
    if (!linked && decodedBytes > 128 * 1024 * 1024) throw new Error('otio.otiozLimit');
    recordings.set(name, info);
  }
  signal.throwIfAborted();
  options?.checkHeaders?.(recordings);
  const cuts = readOtio(text, language, recordings);
  const names = new Map(cuts.media.map(m => [m.key, m.url!]));
  const counts = new Map<string, number>();
  for (const track of cuts.tracks) {
    for (const clip of track.clips) {
      const name = names.get(clip.mediaKey)!;
      const {frames, sampleRate} = recordings.get(name)!;
      // A reference with no available_range still needs a real end trim.
      const end = clip.sourceOffset + clip.duration * (clip.speed ?? 1);
      if (end > frames / sampleRate + 1e-9) throw new Error('otio.otiozMismatch');
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  if (counts.size !== recordings.size) throw new Error('otio.otiozReferences');

  // One recording may supply several distinct timecode origins.
  const archive: PackedAudioReview = {bytes: blob.size, files: []};
  const byName = new Map<string, StagedMedia>();
  const cache = pcmPageCache();
  const total = [...wavs.values()].reduce((sum, member) => sum + member.size, 0);
  let scanned = 0, lastReport = -Infinity;
  if (linked) archive.linked = true;
  for (const [name, wav] of recordings) {
    await checkpoint();
    const {frames, sampleRate, channels} = wav;
    const label = name.slice('media/'.length);
    const member = wavs.get(name)!;
    if (linked) {
      const inspect = await wavChecksum(member, wav.dataOffset, signal, bytes => {
        const now = performance.now();
        if (progress && scanned + bytes < total && now - lastReport >= 80) {
          progress((scanned + bytes) / total);
          lastReport = now;
        }
      });
      const peaks = await pcmPeaks(wav, signal, undefined, true, inspect);
      requiredPcmIdentity(wav);
      const regions = {...pcmRegions(wav, cache), otiozMember: name};
      byName.set(name, {kind: 'Audio', source: fileAudioSource(label, regions, peaks)});
      scanned += member.size;
    } else {
      const buffer = await wav.decode(signal);
      const source = await prepareDecodedAudio(buffer, {name: label}, signal);
      byName.set(name, {kind: 'Audio', source});
    }
    archive.files.push({name, frames, channels, sampleRate, bytes: member.size, clips: counts.get(name)!});
  }
  if (linked) progress?.(1);
  signal.throwIfAborted();
  const staged = new Map(cuts.media.map(m => [m.key, byName.get(m.url!)!]));
  return {cuts, staged, archive};
}
