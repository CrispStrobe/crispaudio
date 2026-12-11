// Browser bridge for verify-otioz.py. The package must use the live decoded
// recordings, including unsaved changes and the speed derivative, exactly once.
import {reviewOtioz} from '../src/lib/interchange/otioz.ts';
import {readOtio} from '../src/lib/interchange/readOtio.ts';
import {assembleTimedCutImport} from '../src/lib/interchange/stageMedia.ts';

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
