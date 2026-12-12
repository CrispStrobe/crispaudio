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

// Start in a new browser context with only the user-selected archive.
// Count explicit File reads independently of the decoder and page cache.
export async function reopenArchive(large) {
  const {readOtioz} = await import('../src/lib/interchange/readOtioz.ts');
  const {assembleCutImport} = await import('../src/lib/interchange/stageMedia.ts');
  const {serializeProject, deserializeProject} = await import('../src/lib/projectFile.ts');
  const {cacheRecovery, loadRecovery} = await import('../src/lib/recovery.ts');
  const {timelineSource} = await import('../src/lib/timelineSource.ts');
  const file = document.querySelector('input').files[0], signal = new AbortController().signal;
  let last = 0, maxSlice = 0, read = 0;
  const monitored = {size: file.size, name: file.name, slice(a, b) {
    if (a < 0 || b <= a || b > file.size || b - a > 1048576) throw Error('Unbounded ZIP read');
    maxSlice = Math.max(maxSlice, b - a);
    read += b - a;
    return file.slice(a, b);
  }};
  const scan = await readOtioz(monitored, 'en', signal, progress => {
    if (!(progress >= last && progress <= 1)) throw Error('Invalid scan progress');
    last = progress;
  });
  const scanned = read;
  if (!!scan.archive.linked !== large || scan.staged.size !== 2 ||
      (large && (last !== 1 || scanned < file.size || scanned > file.size + 1048576))) {
    throw Error('Expected exactly one pass over linked audio');
  }
  const target = {id: 'p', name: 'Reopen', sampleRate: 48000, duration: 0, tracks: [], masterEffects: []};
  const applied = assembleCutImport({...scan, project: target, sources: new Map(), bindings: new Map()}, false);
  async function check({project, sources}) {
    const [a, b] = project.tracks[0].segments;
    const first = sources.get(a.sourceId), next = sources.get(b.sourceId);
    const frames = (large ? 2 ** 29 : 2 ** 17) + 1;
    if (Math.round(a.sourceOffset * 48000) !== frames - 1 || Math.round(b.startTime * 48000) !== 1 ||
        Math.round(project.duration * 48000) !== 3 || sources.size !== 2 ||
        [first, next].some(src => !!src.buffer === large || !!src.regions !== large)) {
      throw Error('Incorrect file-backed cuts');
    }
    const head = await timelineSource(first).read(0, 1, signal);
    const tail = await timelineSource(first).read(frames - 1, 1, signal);
    const join = await timelineSource(next).read(0, 2, signal);
    if (head.getChannelData(0)[0] !== .5 || head.getChannelData(1)[0] !== -.5 ||
        tail.getChannelData(0)[0] !== .25 || tail.getChannelData(1)[0] !== -1 ||
        join.getChannelData(0)[0] !== 1.25 || join.getChannelData(0)[1] !== -1.5) {
      throw Error('Incorrect decoded handles, edit or following member');
    }
  }
  await check(applied);
  let picks = 0;
  if (large) {
    const saved = serializeProject(applied.project, applied.sources, 'linked');
    const doc = JSON.parse(saved);
    if (doc.version !== 6 || saved.length >= 16384 || saved.includes(file.name) ||
        doc.sources.some(s => s.wav || s.path || !s.pcmLink?.otiozMember)) throw Error('Unexpected saved payload');
    await cacheRecovery(applied.project, applied.sources);
    const ctx = new OfflineAudioContext(2, 1, 48000);
    const locate = async () => { picks++; return monitored; };
    await check(await deserializeProject(saved, ctx, undefined, locate, signal));
    if (picks !== 1) throw Error('Multiple archive picks for project');
    await check(await loadRecovery(ctx, signal, locate));
    if (picks !== 2) throw Error('Multiple archive picks for recovery');
  }
  return {linked: large, scanned, maxSlice, picks};
}
