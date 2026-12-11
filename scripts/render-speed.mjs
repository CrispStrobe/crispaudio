// Browser bridge for verify-otio-speed.py. Exercise Apply, real audio engine
// playback, both native OTIO writers and the refusal of stale originals.
import {TimelineEngine} from '../src/audio/engine/TimelineEngine.ts';
import {cutInterchange} from '../src/lib/cutInterchange.ts';
import {readOtio} from '../src/lib/interchange/readOtio.ts';
import {assembleTimedCutImport} from '../src/lib/interchange/stageMedia.ts';
import {verifySpeedExport} from '../src/lib/interchange/otioSpeed.ts';

function channel(data) {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

export async function exchange({text, hz, name, wav, frames}) {
  const ctx = new OfflineAudioContext(2, 1, hz);
  const buffer = await ctx.decodeAudioData(Uint8Array.from(atob(wav), c => c.charCodeAt(0)).buffer);
  const originals = new Map([['src', {id: 'src', name, filePath: '/CrispAudio-Test/' + name, buffer,
    sampleRate: hz, channels: 2, duration: buffer.duration}]]);
  const signal = new AbortController().signal;
  async function apply(document) {
    const cuts = readOtio(document);
    const bindings = new Map(cuts.media.map(m => [m.key, 'src']));
    const project = {id: 'p', name: 'Varispeed', sampleRate: hz, frameRate: 25, duration: 0, tracks: [], masterEffects: []};
    return assembleTimedCutImport({project, sources: originals, bindings, staged: new Map(), cuts}, false, true, signal);
  }
  async function play({project, sources}) {
    const engine = new TimelineEngine(ctx);
    engine.setSources(sources);
    const mix = await engine.renderMixRange(project, 0, frames / hz);
    return [channel(mix.getChannelData(0)), channel(mix.getChannelData(1))];
  }
  const {project, sources} = await apply(text);
  const pcm = await play({project, sources});
  await verifySpeedExport(project, sources, signal);
  const results = {};
  for (const schema of ['Clip.1', 'Clip.2']) {
    const {document} = cutInterchange(project, sources, schema, 'en', true);
    const returned = await play(await apply(JSON.stringify(document)));
    if (!returned.every((samples, ch) => samples === pcm[ch])) throw Error('Changed PCM after ' + schema);
    const flat = cutInterchange(project, sources, schema).document;
    if (JSON.stringify(flat).includes('LinearTimeWarp')) throw Error('Speed applied twice');
    // Send the same JSON the application writes. Passing the JS object through
    // Playwright would turn absent metadata into explicit null fields.
    results[schema] = JSON.parse(JSON.stringify(document));
  }
  buffer.getChannelData(0)[110] += .25;
  try {
    await verifySpeedExport(project, sources, signal);
  } catch (error) {
    if (error.message !== 'otio.speedChanged') throw error;
    return {pcm, results};
  }
  throw Error('Accepted a replaced recording');
}
