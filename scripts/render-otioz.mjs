// Browser bridge for verify-otioz.py. Use the live decoded recordings,
// including unsaved changes and the speed derivative, exactly once. Reopen
// from the relocated archive alone and send a fresh export to the oracle.
import {reviewOtioz} from '../src/lib/interchange/otioz.ts';
import {serializeProject, deserializeProject} from '../src/lib/projectFile.ts';
import {verifySpeedExport} from '../src/lib/interchange/otioSpeed.ts';
import {readOtio} from '../src/lib/interchange/readOtio.ts';
import {readOtioz} from '../src/lib/interchange/readOtioz.ts';
import {assembleCutImport, assembleTimedCutImport} from '../src/lib/interchange/stageMedia.ts';

async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

export async function exchange({text, hz, recordings}) {
  const ctx = new OfflineAudioContext(2, 1, hz);
  const cuts = readOtio(text);
  const originals = new Map(), bindings = new Map();
  for (const {id, path, url, data} of recordings) {
    const buffer = await ctx.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer);
    const source = {id, name: path, filePath: path, channels: buffer.numberOfChannels,
      duration: buffer.duration, sampleRate: hz, buffer};
    originals.set(id, source);
    for (const ref of cuts.media) if (ref.url === url) bindings.set(ref.key, id);
  }
  const signal = new AbortController().signal;
  const {project, sources} = await assembleTimedCutImport({
    project: {id: 'p', name: recordings[0].path, duration: 0, sampleRate: hz, frameRate: 25, masterEffects: [], tracks: []},
    sources: originals, cuts, bindings, staged: new Map(),
  }, false, true, signal);
  const [main, muted, speed] = project.tracks;
  if (!muted.muted || !speed.segments[0].retime || sources.size !== 5) throw Error('Incomplete Apply fixture');
  const stereo = sources.get('main');
  // The first and last sample sit outside the selected cuts. Keep full
  // handles, distinct channels and float headroom, even on linked originals.
  stereo.buffer.getChannelData(0)[0] = 1.25;
  stereo.buffer.getChannelData(1)[stereo.buffer.length - 1] = -1.125;
  main.segments[0].gain = .375;
  main.segments[0].fadeInDuration = 7 / hz;
  main.segments[1].gain = 0;
  main.volume = .75;
  main.automation = [{time: 0, value: .5, curve: 'step'}, {time: 129 / hz, value: 1}];
  const alias = main.segments[2];
  sources.set('alias', {...stereo, id: 'alias', name: 'Alias'});
  alias.sourceId = 'alias';
  alias.sourceClock = {sourceId: 'alias', sourceStart: 10, reel: stereo.filePath};
  alias.linkGroup = stereo.filePath;
  project.markers = [{id: 'mark', name: stereo.filePath, time: 1 / hz}];

  const results = {};
  for (const [schema, language] of [['Clip.1', 'en'], ['Clip.2', 'de']]) {
    const {build, ...review} = reviewOtioz(project, sources, schema, language);
    results[schema] = {review, data: await base64(await build(signal))};
  }
  if (alias.sourceClock.reel !== stereo.filePath || speed.segments[0].retime.original.sourceId !== 'raw') {
    throw Error('Packaging mutated the edit');
  }
  return results;
}

export async function reopen({data, schema, rate}) {
  const signal = new AbortController().signal;
  const language = schema === 'Clip.2' ? 'de' : 'en';
  const blob = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]);
  const {cuts, staged, archive} = await readOtioz(blob, language, signal);
  const empty = {id: 'new', name: cuts.name, duration: 0, sampleRate: rate, masterEffects: [], tracks: []};
  const input = {project: empty, sources: new Map(), bindings: new Map(), cuts, staged};
  const timed = cuts.tracks.some(track => track.clips.some(c => c.speed !== undefined));
  const applied = timed ? await assembleTimedCutImport(input, false, true, signal)
    : assembleCutImport(input, false);
  // Project save must embed the staged WAV buffers even in linked mode.
  // Use the destination rate on reopen, then check the native WAV rates.
  const saved = serializeProject(applied.project, applied.sources, schema === 'Clip.2' ? 'linked' : 'portable');
  const {project, sources} = await deserializeProject(saved, new OfflineAudioContext(2, 1, rate));
  if (JSON.stringify(project) !== JSON.stringify(applied.project)) throw Error('Project changed on reopen');
  if (archive.bytes !== blob.size || staged.size !== cuts.media.length || project.sampleRate !== rate ||
      archive.files.length + Number(timed) !== sources.size || empty.tracks.length ||
      [...sources.values()].some(s => s.filePath != null)) {
    throw Error('Expected a self-contained import without changing the destination sample rate');
  }
  // The first track always reuses one recording, even when its third clip
  // has a different reel clock. Apply must not create new sources per alias.
  const main = new Set(project.tracks[0].segments.map(s => s.sourceId));
  const rendered = project.tracks.flatMap(t => t.segments.filter(s => s.retime));
  if (main.size !== 1 || rendered.length !== Number(timed) ||
      (timed && (!main.has(rendered[0].retime.original.sourceId) || rendered[0].retime.rate !== .5))) {
    throw Error('Duplicate WAV or unexpected speed effect');
  }
  async function pack(originalSpeed) {
    const {build, ...review} = reviewOtioz(project, sources, schema, language, originalSpeed);
    return {review, data: await base64(await build(signal))};
  }
  const results = {Return: await pack(false)};
  if (timed) {
    await verifySpeedExport(project, sources, signal);
    results.Editable = await pack(true);
  }
  return {archive, results};
}

// Compare the desktop writer's output directly with the completed download.
// The initial CRC placeholder must be patched once per header, in place.
// Use the uninstrumented reader here to exclude the oracle's own I/O.
async function compareSink(plan, signal, blob, read) {
  let end = 0, patch, busy = false;
  const stats = {records: [], largest: 0, patches: 0};
  await plan.stream(signal, async (kind, offset, bytes) => {
    if (busy || !bytes.length || bytes.length > 1024 * 1024) throw Error('Unbounded sink transfer');
    busy = true;
    stats.records.push([kind, offset, bytes.length]);
    stats.largest = Math.max(stats.largest, bytes.length);
    if (kind === 'crc') {
      if (offset !== patch || bytes.length !== 4) throw Error('Incorrect CRC patch');
      stats.patches++;
      patch = undefined;
    } else {
      if (offset !== end) throw Error('Out-of-order sink write');
      end += bytes.length;
    }
    const expected = new Uint8Array(await read.call(blob.slice(offset, offset + bytes.length)));
    if (kind === 'header') {
      if (patch !== undefined) throw Error('Missing CRC patch');
      patch = offset + 14;
      expected.fill(0, 14, 18);
    }
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== expected[i]) throw Error(`Sink mismatch at byte ${offset + i}`);
    }
    busy = false;
  });
  if (end !== blob.size || patch !== undefined || busy) throw Error('Incomplete sink output');
  return stats;
}

const sampleRate = 48000;
const left = i => (i - 2 ** 22) / 2 ** 21;
const right = i => ((53 * i + 7) % 2 ** 23 - 2 ** 22) / 2 ** 21;

// Reuse exactly the same input in the optional process memory measurements.
export function nearLimitPlan(frames) {
  const buffer = new AudioBuffer({length: frames, numberOfChannels: 2, sampleRate});
  const l = buffer.getChannelData(0), r = buffer.getChannelData(1);
  for (let i = 0; i < frames; i++) {
    l[i] = left(i);
    r[i] = right(i);
  }
  const source = {id: 's', name: 'Stereo', buffer, sampleRate, channels: 2, duration: buffer.duration};
  const clip = {id: 'c', sourceId: 's', startTime: 0, sourceOffset: 3 / sampleRate,
    duration: (frames - 4) / sampleRate};
  const project = {name: 'Near limit', sampleRate, duration: clip.duration, masterEffects: [],
    tracks: [{id: 't', name: 'Track', volume: 1, segments: [clip]}]};
  return reviewOtioz(project, new Map([[source.id, source]]), 'Clip.2', 'en');
}

// Use a real download and a fresh document's File input for the large probe.
// Only counters and offsets cross the bridge. The monotone left channel makes
// every frame unique, even for errors exactly one encoder block apart.
export async function nearLimit({phase, frames}) {
  const signal = new AbortController().signal;
  const stats = {reads: 0, bytes: 0, largest: 0, pcmBytes: 0, largestPCM: 0};
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (job, ...args) {
    if (job?.type === 'wav' || job?.type === 'float-block') {
      const size = job.type === 'float-block' ? job.pcm.byteLength :
        job.channelData.reduce((n, channel) => n + channel.byteLength, 0);
      if (size > 1024 * 1024) throw Error('Unbounded WAV worker transfer');
      stats.pcmBytes += size;
      stats.largestPCM = Math.max(stats.largestPCM, size);
    }
    return post.call(this, job, ...args);
  };
  const read = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = function () {
    if (this.size > 1024 * 1024) throw Error(`${phase} requested ${this.size} bytes`);
    stats.reads++;
    stats.bytes += this.size;
    stats.largest = Math.max(stats.largest, this.size);
    return read.call(this);
  };
  try {
    if (phase === 'export') {
      const plan = nearLimitPlan(frames);
      const blob = await plan.build(signal);
      if (plan.size !== blob.size) throw Error('Incorrect predicted archive size');
      const sink = await compareSink(plan, signal, blob, read);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'Near-limit.otioz';
      link.click(); // The next page navigation releases this Blob URL.
      return {...stats, size: blob.size, sink};
    }
    const file = document.querySelector('input[type=file]').files[0];
    const {archive, staged} = await readOtioz(file, 'en', signal);
    const {buffer} = staged.values().next().value.source;
    if (staged.size !== 1 || archive.files.length !== 1 || buffer.sampleRate !== sampleRate ||
        buffer.numberOfChannels !== 2 || buffer.length !== frames) throw Error('Unexpected WAV layout');
    const l = buffer.getChannelData(0), r = buffer.getChannelData(1);
    for (let i = 0; i < frames; i++) {
      if (l[i] !== left(i) || r[i] !== right(i)) throw Error(`Incorrect stereo frame ${i}`);
    }
    return {...stats, size: archive.bytes};
  } finally {
    Blob.prototype.arrayBuffer = read;
    Worker.prototype.postMessage = post;
  }
}
