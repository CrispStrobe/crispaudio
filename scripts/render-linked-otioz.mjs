// Browser probe for verify-linked-otioz.py. Every sample goes through the
// real block reader, fingerprint, worker, ZIP checksum and seekable sink.
import {reviewOtioz} from '../src/lib/interchange/otioz.ts';
import {pcmPeaks} from '../src/lib/pcmPeaks.ts';
import {pcmRegions} from '../src/lib/pcmRegions.ts';
import {inspectPcmWav} from '../src/lib/pcmWav.ts';
import {fileAudioSource} from '../src/lib/timelineSource.ts';

export async function linkedArchive(large) {
  const signal = new AbortController().signal;
  const frames = (large ? 2 ** 29 : 2 ** 17) + 1, rate = 48000;
  // A PCM16 stereo take whose full Float32 derivative crosses 4 GiB.
  // The two impulses outside/inside the cut exercise both source handles.
  const size = frames * 4 + 44;
  const header = new ArrayBuffer(44), h = new DataView(header);
  const put = (i, text) => new Uint8Array(header).set(new TextEncoder().encode(text), i);
  put(0, 'RIFF'); put(8, 'WAVEfmt '); put(36, 'data');
  for (const [i, n] of [[4, size - 8], [16, 16], [24, rate], [28, rate * 4], [40, size - 44]]) h.setUint32(i, n, true);
  for (const [i, n] of [[20, 1], [22, 2], [32, 4], [34, 16]]) h.setUint16(i, n, true);
  let maxRead = 0, read = 0;
  const file = {size, slice(a, b) {
    if (a < 44) return new Blob([header.slice(a, b)]);
    if (a >= b || b > size || b - a > 1048576) throw Error('Unbounded source read');
    maxRead = Math.max(maxRead, b - a);
    read += b - a;
    const part = new Uint8Array(b - a);
    if (a === 44) part.set([0, 64, 0, 192]);
    if (b === size) part.set([0, 32, 0, 128], part.length - 4);
    return new Blob([part]);
  }};
  const wav = await inspectPcmWav(file, signal);
  const peaks = await pcmPeaks(wav, signal, undefined, true);
  const take = fileAudioSource('Long', pcmRegions(wav), peaks);
  const buffer = new AudioBuffer({numberOfChannels: 1, length: 2, sampleRate: rate});
  buffer.getChannelData(0).set([1.25, -1.5]);
  const next = {id: 'next', name: 'Next', buffer, channels: 1, sampleRate: rate, duration: 2 / rate};
  const project = {name: 'Join', duration: 3 / rate, sampleRate: rate, masterEffects: [],
    tracks: [{id: 't', name: 'Edit', segments: [
      {name: 'End', sourceId: take.id, duration: 1 / rate, sourceOffset: (frames - 1) / rate, startTime: 0},
      {name: 'Join', sourceId: next.id, duration: 2 / rate, sourceOffset: 0, startTime: 1 / rate},
    ]}]};
  const sources = new Map([[take.id, take], [next.id, next]]);
  read = 0;
  const review = reviewOtioz(project, sources, 'Clip.2', 'en', false, 'desktop');
  if (read || !review.files[0].linked || review.zip64 !== large || !!review.files[0].rf64 !== large) {
    throw Error('Invalid linked recording review');
  }
  let end = 0, maxWrite = 0;
  const records = [], parts = [];
  await review.stream(signal, async (kind, at, bytes) => {
    if (kind !== 'crc') {
      if (at !== end) throw Error('Non-sequential transfer');
      end += bytes.length;
    }
    maxWrite = Math.max(maxWrite, bytes.length);
    records.push([kind, at, bytes.length]);
    // Retain the byte ranges needed to reconstruct this sparse fixture.
    // Only leading/trailing bytes proven zero can be omitted from the replay.
    let lo = 0, hi = bytes.length;
    while (lo < hi && !bytes[lo]) lo++;
    while (hi > lo && !bytes[hi - 1]) hi--;
    if (hi > lo) {
      if (hi - lo > 32768 || parts.length > 32) throw Error('Unexpected non-zero payload');
      parts.push([at + lo, btoa(String.fromCharCode(...bytes.subarray(lo, hi)))]);
    }
  });
  if (end !== review.size || read !== frames * 4 || maxWrite > 1048576) throw Error('Incomplete transfer');
  return {size: end, maxRead, maxWrite, records, parts};
}
