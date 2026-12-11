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
