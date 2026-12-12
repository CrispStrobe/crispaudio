// Synthetic, small transfers only. Replay the webview's actual command payload
// through the native queue, then load the files it published in the editor.
import {scenario, mix} from './render-selective-otioz.mjs';
import {reviewSelectivePortable, saveSelectivePortable} from '../src/lib/interchange/selectivePortable.ts';
import {openFcpxml} from '../src/lib/interchange/readFcpxml.ts';
import {openXmeml} from '../src/lib/interchange/readXmeml.ts';
import {readOtio} from '../src/lib/interchange/readOtio.ts';
import {applyCuts, matchCutMedia} from '../src/lib/interchange/applyCuts.ts';
import {inspectPcmWav} from '../src/lib/pcmWav.ts';
import {pcmRegions} from '../src/lib/pcmRegions.ts';
import {fileAudioSource} from '../src/lib/timelineSource.ts';

function base64(bytes) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

async function transfer(plan, signal) {
  const token = crypto.randomUUID(), media = plan.files.map(file => new Uint8Array(file.size));
  let manifest, complete, progress = 0, current = 0, offset = 0;
  window.__TAURI_INTERNALS__ = {async invoke(cmd, args, options) {
    if (cmd === 'begin_selective_portable' && !manifest) {
      const {format, timeline, originals, history, waves} = args;
      manifest = {format, timeline, originals, history, waves};
      return token;
    }
    if (cmd === 'write_selective_aaf' && manifest && !complete) {
      const h = options.headers;
      if (h['x-token'] !== token || h['x-file'] !== String(current + 1) || h['x-offset'] !== String(offset)
          || !(args instanceof ArrayBuffer) || !args.byteLength || args.byteLength > 1 << 20) throw Error('IPC');
      media[current].set(new Uint8Array(args), offset);
      offset += args.byteLength;
      if (offset === media[current].length) { current++; offset = 0; }
      return;
    }
    if (cmd === 'finish_selective_aaf' && args.token === token && progress === 1 &&
        current === media.length && !complete) {
      complete = true;
      return;
    }
    throw Error('Unexpected transfer ' + cmd);
  }};
  try {
    await saveSelectivePortable('test', plan, signal, () => {}, value => { progress = value; });
  } finally {
    delete window.__TAURI_INTERNALS__;
  }
  if (!complete) throw Error('No publication');
  return window.publishPortable(manifest, media.map(base64));
}

async function fixture(format, linked, editable) {
  const {project, sources} = await scenario(linked, true);
  // The cuts fit 25 fps. The 125 ms delays end between picture frames.
  Object.assign(project, {frameRate: 25, sequenceStartSeconds: 3600, duration: 1.24});
  const [interview, pan, , bed, key] = project.tracks;
  const [first, next] = interview.segments;
  const automation = interview.automation;
  delete interview.automation;
  interview.volume = 1;
  Object.assign(first, {startTime: .12, duration: .76, fadeInCurve: 'scurve'});
  Object.assign(next, {startTime: .88, duration: .36, gain: 1, fadeInDuration: 0});
  for (const [i, clip] of [first, next].entries()) {
    clip.sourceClock = {sourceId: '1', sourceRate: 25, sourceStart: 100 + i, reel: 'Alias ' + i};
  }
  Object.assign(pan.segments[0], {startTime: .36, duration: .52});
  bed.segments[0].duration = 1.24;
  Object.assign(key.segments[0], {startTime: .24, duration: .52});
  // Check an isolated non-linear fade, gain automation without inserts, and
  // stereo static gain (editable on both XML returns, printed in loose OTIO).
  function extra(name, sourceId, startTime, duration, settings, cut) {
    const clip = {...next, id: name, name, sourceId, sourceClock: undefined, startTime, duration, ...cut};
    project.tracks.push({...interview, id: name, name, segments: [clip], ...settings});
  }
  extra('Curve', '1', .12, .32, {}, {fadeInDuration: .03, fadeInCurve: 'scurve'});
  if (editable) {
    // Trim both slopes of the same stereo ride, with a different source
    // clock, sequence timecode and timeline start. All three matter here.
    extra('Ride', '2', .20, .64, {volume: .8, automation: [
      {time: 0, value: .5}, {time: .4, value: 1}, {time: 1, value: .625},
    ]}, {gain: .75, sourceClock: {sourceId: '2', sourceRate: 25, sourceStart: 315, reel: 'Ride'}});
    // The jump at .52 s occurs halfway through the fade. Test overlap
    // separately so reapplying either printed edge would change the mix.
    extra('Step', '1', .44, .48, {volume: .8, automation: [
      {time: 0, value: .75, curve: 'step'}, {time: .52, value: .375}, {time: 1, value: .875},
    ]}, {gain: .5, fadeInDuration: .16, fadeOutDuration: .08});
    extra('Overlap', '1', .28, .48, {volume: .6, automation: [{time: 0, value: .4}, {time: 1, value: 1}]},
      {gain: .5, fadeInDuration: .36, fadeOutDuration: .32});
    // Fractional samples force a stem in both profiles. A key between
    // picture frames on the audio grid remains editable in FCPXML.
    for (const [name, time] of [['Subsample', .1234567], ['Subframe', .13]]) {
      extra(name, '1', .04, .32, {automation: [
        {time: 0, value: .5}, {time, value: .8}, {time: .4, value: .4},
      ]}, {});
    }
  } else extra('Ride', '1', .20, .64, {automation}, {});
  extra('Fader', '2', .04, .44, {volume: .8}, {gain: .75, fadeInDuration: !editable && format === 'fcpxml' ? .04 : 0});
  for (const track of project.tracks) for (const clip of track.segments) clip.sourceOffset = .24;
  return {project, sources};
}

export async function check(format, withReference = false, editable = false) {
  const linked = format === 'fcpxml' || format === 'Clip.2';
  const signal = new AbortController().signal;
  const input = await fixture(format, linked, editable);
  const reference = await mix(input);
  const review = reviewSelectivePortable(input.project, input.sources, format, linked ? 'de' : 'en', signal,
    editable ? 'editable' : undefined);
  const {timeline, originals, files, controls} = await transfer(review, signal);
  const returned = new Map(), names = new Map();
  for (const [path, name, encoded] of files) {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const wav = await inspectPcmWav(new File([bytes], name), signal);
    const audio = fileAudioSource(name, pcmRegions(wav), undefined);
    returned.set(audio.id, {...audio, filePath: path});
    names.set(name, audio.id);
  }
  const loose = format.startsWith('Clip.');
  function restore(text) {
    const cuts = loose ? readOtio(text) : (format === 'fcpxml' ? openFcpxml(text) : openXmeml(text)).read(0);
    const blank = {id: 'empty', name: 'Return', sampleRate: 48000, tracks: [], masterEffects: [], duration: 0};
    // Loose OTIO needs deliberate relative-file relinking. Never open a path supplied by the document.
    const bindings = loose ? new Map(cuts.media.map(m => [m.key, names.get(m.url)])) : matchCutMedia(cuts, blank, returned);
    const project = applyCuts(cuts, blank, returned, bindings);
    if (project.sequenceStartSeconds !== 3600 || project.tracks.some(t => t.muted)) throw Error('Clock or mute');
    return project;
  }
  const dry = restore(originals), wet = restore(timeline);
  const find = (project, name) => project.tracks.flatMap(t => t.segments).find(c => c.name === name);
  if (find(dry, 'Edited').sourceId !== find(wet, 'Untouched').sourceId ||
      find(wet, 'Untouched').sourceClock.sourceStart !== 101 ||
      Math.abs(find(dry, 'Fader').gain - .75) > 1e-12) throw Error('Original or shared recording');
  if (loose) {
    if (dry.tracks.find(t => t.name === 'Ride').automation.length !== 2 ||
        dry.tracks.find(t => t.name === 'Fader').volume !== .8) throw Error('Dry mix controls');
  } else {
    const fader = find(wet, 'Fader');
    if (Math.abs(fader.gain - .6) > 1e-12 || fader.fadeInDuration !== (!editable && format === 'fcpxml' ? .04 : 0))
      throw Error('Editable XML level');
  }
  const result = await mix({project: wet, sources: returned});
  let peak = 0, tail = 0;
  for (const ch of [0, 1]) {
    if (reference[ch].length !== 65520 || result[ch].length !== (loose ? 65520 : 67200)) throw Error('Extent');
    for (let i = 0; i < result[ch].length; i++) {
      if (i >= 65520 && result[ch][i] !== 0) throw Error('Non-silent frame padding');
      peak = Math.max(peak, Math.abs(result[ch][i] - (reference[ch][i] ?? 0)));
      if (i >= 59520) tail = Math.max(tail, Math.abs(result[ch][i]));
    }
  }
  if (!(peak < 1e-6 && tail > .001)) throw Error('Mix mismatch ' + peak + ', tail ' + tail);
  const metrics = {linked, files: files.length, frames: result[0].length, peak, tail, ...controls};
  if (editable) {
    const lanes = wet.tracks.filter(t => t.automation?.length);
    for (const name of ['Ride', 'Step', 'Overlap']) {
      if (!lanes.some(t => t.segments.some(c => c.name === name))) throw Error('Missing automation on ' + name);
    }
    metrics.appliedPoints = lanes.reduce((total, track) => total + track.automation.length, 0);
  }
  if (withReference) {
    // Export the independent pre-delivery mix for workstation comparisons.
    // Match the expected timeline duration including XML end silence.
    const bytes = new Uint8Array(result[0].length * 8);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < result[0].length; i++) for (const ch of [0, 1]) {
      const sample = reference[ch][i] ?? 0;
      if (!(Math.abs(sample) <= 1)) throw Error('Unexpected reference level');
      view.setInt32(i * 8 + ch * 4, Math.min(2147483647, Math.round(sample * 2147483648)), true);
    }
    metrics.reference = base64(bytes);
  }
  return metrics;
}
