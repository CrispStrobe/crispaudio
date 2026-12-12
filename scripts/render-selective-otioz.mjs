// Exercise the actual WAV worker on independent clips, a strip and a bus.
// One input serves multiple routes. The next cut overlaps a delay tail.
import {encodeAudioBufferToWav} from '../src/audio/utils/audioBufferUtils.ts';
import {fileAudioSource} from '../src/lib/timelineSource.ts';
import {pcmRegions} from '../src/lib/pcmRegions.ts';
import {pcmPeaks} from '../src/lib/pcmPeaks.ts';
import {inspectPcmWav} from '../src/lib/pcmWav.ts';
import {streamingMixPlan} from '../src/lib/streamingMixdown.ts';
import {reviewSelectiveOtioz} from '../src/lib/interchange/selectiveOtioz.ts';
import {readOtioz} from '../src/lib/interchange/readOtioz.ts';
import {assembleCutImport} from '../src/lib/interchange/stageMedia.ts';

const rate = 48000, signal = new AbortController().signal;
const echo = {type: 'delay', enabled: true, params: {time: .125, mix: .65, feedback: 0}};

function clip(id, sourceId, startTime, duration) {
  return {id, name: id, sourceId, startTime, duration, sourceOffset: .25, gain: .75, effects: [],
    fadeInDuration: .01, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
}
function track(id, ...segments) {
  return {id, name: id, segments, muted: false, solo: false, volume: 1, pan: 0};
}

export async function mix(edit) {
  const plan = streamingMixPlan(edit, true);
  const pair = [new Float32Array(plan.end), new Float32Array(plan.end)];
  await plan.pcm.fill(0, pair, signal);
  return pair;
}

export async function scenario(linked, integer = false) {
  const sources = new Map();
  for (const channels of [1, 2]) {
    const hz = channels === 1 ? 44100 : rate, id = String(channels);
    const buffer = new AudioBuffer({length: hz * 2, numberOfChannels: channels, sampleRate: hz});
    for (let ch = 0; ch < channels; ch++) {
      const a = buffer.getChannelData(ch);
      for (let i = 0; i < a.length; i++) a[i] = .1 * Math.sin(2 * Math.PI * (channels * 317 + ch * 134) * i / hz);
      a[0] = integer ? 1 : 1.25;
      a[a.length - 1] = integer ? -1 : -1.375;
    }
    const name = '/PrivateSession/' + id + '.wav';
    if (linked) {
      const file = new File([encodeAudioBufferToWav(buffer, 32, true)], id + '.wav');
      const wav = await inspectPcmWav(file, signal);
      const peaks = await pcmPeaks(wav, signal, undefined, true);
      sources.set(id, {...fileAudioSource(name, pcmRegions(wav), peaks), id});
    } else {
      sources.set(id, {id, name, sampleRate: hz, duration: 2, buffer, channels});
    }
  }
  const project = {id: 'p', name: 'Selective', sampleRate: rate, masterEffects: [], duration: 1.25, tracks: [
    {...track('Interview', {...clip('Edited', '1', .125, .75), effects: [echo]}, clip('Untouched', '1', .875, .375)),
      volume: .8, automation: [{time: 0, value: .5}, {time: .9, value: 1}]},
    {...track('Pan', clip('Side', '2', .375, .5)), pan: -.7, fadeOutDuration: .2},
    {...track('Bus'), kind: 'bus', effects: [echo], volume: .65,
      ducking: {source: 'Key', threshold: -30, ratio: 4, attack: .01, release: .15, maximum: 12}},
    {...track('Bed', clip('Music', '2', 0, 1.25)), output: 'Bus'},
    {...track('Key', clip('Speech', '1', .25, .5)), sends: [{id:'s', target:'Bus', gain:.25, preFader:true}]},
  ]};
  return {project, sources};
}

export async function render(schema) {
  const linked = schema === 'Clip.2';
  const {project, sources} = await scenario(linked);
  const reference = await mix({project, sources});
  const plan = reviewSelectiveOtioz(project, sources, schema, linked ? 'de' : 'en', signal, linked ? 'desktop' : 'browser');
  if (plan.files.length !== 5 || plan.files.filter(f => f.rendered).length !== 3) throw Error('Expected three renders');
  // Only this small fixture retains the seekable output for independent readback.
  let blob;
  if (linked) {
    const data = new Uint8Array(plan.size);
    await plan.stream(signal, async (_, at, bytes) => data.set(bytes, at));
    blob = new Blob([data]);
  } else blob = await plan.build(signal);
  const packed = await readOtioz(blob, 'en', signal);
  const dest = {id: 'empty', name: 'Return', sampleRate: rate, tracks: [], masterEffects: [], duration: 0};
  const edit = assembleCutImport({...packed, project: dest, sources: new Map(), bindings: new Map()}, false);
  const enabled = edit.project.tracks.filter(t => !t.muted);
  const untouched = enabled.flatMap(t => t.segments).find(c => c.name === 'Untouched');
  if (!untouched || untouched.gain !== .75 || untouched.sourceOffset !== .25 ||
      edit.sources.get(untouched.sourceId).sampleRate !== 44100) throw Error('Lost editable neighbour');
  const result = await mix(edit);
  let peak = 0, tail = 0;
  for (const ch of [0, 1]) {
    if (result[ch].length !== 66000 || reference[ch].length !== 66000) throw Error('Wrong tail length');
    for (let i = 0; i < result[ch].length; i++) {
      peak = Math.max(peak, Math.abs(result[ch][i] - reference[ch][i]));
      if (i >= 60000) tail = Math.max(tail, Math.abs(result[ch][i]));
    }
  }
  if (!(peak < 1e-6 && tail > .001)) throw Error('Mix mismatch ' + peak + ', tail ' + tail);
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return {peak, tail, data: url.split(',')[1]};
}
