// Only this synthetic browser fixture retains all transferred bytes at once.
import {scenario, mix} from './render-selective-otioz.mjs';
import {reviewSelectiveAaf, saveSelectiveAaf} from '../src/lib/interchange/selectiveAaf.ts';
import {fromAaf} from '../src/lib/interchange/aaf.ts';
import {applyCuts, matchCutMedia} from '../src/lib/interchange/applyCuts.ts';
import {inspectPcmWav} from '../src/lib/pcmWav.ts';
import {pcmRegions} from '../src/lib/pcmRegions.ts';
import {fileAudioSource} from '../src/lib/timelineSource.ts';

function base64(bytes) {
  let raw = '';
  for (let pos = 0; pos < bytes.length; pos += 8192) raw += String.fromCharCode(...bytes.subarray(pos, pos + 8192));
  return btoa(raw);
}

// Capture the exact command arguments and blocks and replay through the
// native queue. The test host picks all paths outside the browser.
async function transfer(plan, signal) {
  const token = crypto.randomUUID(), media = plan.files.map(file => new Uint8Array(file.size));
  let manifest, completed, progress = 0, received = 0, current = 0, offset = 0;
  window.__TAURI_INTERNALS__ = {async invoke(cmd, args, options) {
    if (cmd === 'begin_selective_aaf' && !manifest) {
      const {edit, originals, history} = args;
      manifest = {edit, originals, history};
      return token;
    }
    if (cmd === 'write_selective_aaf' && manifest && !completed) {
      const h = options.headers;
      if (h['x-token'] !== token || h['x-file'] !== String(current+1) || h['x-offset'] !== String(offset)
          || !(args instanceof ArrayBuffer) || !args.byteLength || args.byteLength > 1 << 20) throw Error('IPC');
      media[current].set(new Uint8Array(args), offset);
      received += args.byteLength;
      offset += args.byteLength;
      if (offset === media[current].length) { current++; offset = 0; }
      return;
    }
    if (cmd === 'finish_selective_aaf' && args.token === token && progress === 1 &&
        received === plan.size && current === media.length && !completed) {
      completed = true;
      return;
    }
    throw Error('Unexpected transfer ' + cmd);
  }};
  try {
    await saveSelectiveAaf('test', plan, signal, () => {}, value => { progress = value; });
  } finally {
    delete window.__TAURI_INTERNALS__;
  }
  if (!completed) throw Error('No publication');
  return window.publishAaf(manifest, media.map(base64));
}

export async function check(linked) {
  const signal = new AbortController().signal;
  const {project, sources} = await scenario(linked, true);
  // Both dry clips land on exact 44.1 kHz samples. The first is printed
  // at 48 kHz, with a 125 ms tail overlapping its editable neighbour.
  const [first, next] = project.tracks[0].segments;
  Object.assign(first, {startTime: .12, fadeInCurve: 'scurve'});
  Object.assign(next, {startTime: .87, duration: .38});
  for (const [i, clip] of [first, next].entries()) {
    clip.sourceClock = {sourceId: '1', sourceRate: 25, sourceStart: 100 + i, reel: 'Alias ' + i};
  }
  const reference = await mix({project, sources});
  const review = reviewSelectiveAaf(project, sources, linked ? 'combined' : 'separate', linked ? 'de' : 'en', signal);
  if (review.files.length !== 5 || review.files.filter(f => f.rendered).length !== 3) throw Error('Render count');
  const {edit, files} = await transfer(review, signal);
  const returned = new Map();
  for (const [path, base64] of files) {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const file = new File([bytes], 'fixture.wav');
    const regions = pcmRegions(await inspectPcmWav(file,signal));
    const audio = fileAudioSource('Returned',regions,undefined);
    returned.set(audio.id,{...audio, filePath: path});
  }
  const cuts = fromAaf(edit,'');
  const blank = {id:'empty',name:'Return',sampleRate:48000,tracks:[],masterEffects:[],duration:0};
  const restored = applyCuts(cuts,blank,returned,matchCutMedia(cuts,blank,returned));
  const actual = await mix({project:restored, sources:returned});
  let peak = 0, tail = 0;
  for (const ch of [0,1]) {
    if (actual[ch].length !== 66000 || reference[ch].length !== 66000) throw Error('Tail length');
    for (let i=0; i<66000; i++) {
      peak = Math.max(peak,Math.abs(actual[ch][i]-reference[ch][i]));
      if (i >= 60000) tail = Math.max(tail,Math.abs(actual[ch][i]));
    }
  }
  if (!(peak < 1e-6 && tail > .001)) throw Error('Selective AAF mix error ' + peak + ', tail ' + tail);
  return {peak, tail, frames: actual[0].length, files: files.length};
}
