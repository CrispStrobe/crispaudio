// Browser fixture for verify-linked-transport.py. Exercise the production
// hook and engine. Only the display clock is suppressed.
import {createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {TimelineEngine} from '../src/audio/engine/TimelineEngine.ts';
import {useTimelineTransport} from '../src/hooks/useTimelineTransport.ts';
import {useProjectStore} from '../src/stores/projectStore.ts';
import {fileAudioSource} from '../src/lib/timelineSource.ts';
import {inspectPcmWav} from '../src/lib/pcmWav.ts';
import {pcmRegions} from '../src/lib/pcmRegions.ts';

const rate = 48000, duration = 14400;
const state = useProjectStore.getState;
let ctx, engine, fault;
const errors = [];

async function until(test, message) {
  const timeout = performance.now() + 10000;
  while (!test()) {
    if (errors.length) throw Error(errors.join(', '));
    if (performance.now() > timeout) throw Error(message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

export async function run(positions) {
  const tracks = [], sources = new Map();
  for (const file of document.querySelector('input').files) {
    const wav = await inspectPcmWav(file, new AbortController().signal);
    const source = fileAudioSource(file.name, pcmRegions(wav), {});
    sources.set(source.id, source);
    const id = 't' + tracks.length;
    tracks.push({id, muted: false, solo: false, volume: .5, pan: 0, segments: [
      {id: 'c' + id, trackId: id, sourceId: source.id, startTime: 0, duration, sourceOffset: 0, gain: 1,
        fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear', effects: []},
    ]});
  }
  if (tracks.length !== 4) throw Error('Missing RF64 source');
  const project = {id: 'test', name: 'Test', sampleRate: rate, duration, tracks, masterEffects: []};
  const context = () => new AudioContext({sampleRate: rate, sinkId: {type: 'none'}});
  ctx = context();
  await ctx.suspend();
  engine = new TimelineEngine(ctx);
  const engineRef = {current: engine};
  const audio = {getContext: () => ctx, resume: () => ctx.resume()};
  const begin = AudioBufferSourceNode.prototype.start, blocks = [];
  AudioBufferSourceNode.prototype.start = function(at, ...args) {
    const b = this.buffer;
    if (b && b.length > 1) blocks.push({at, length: b.length, l: b.getChannelData(0)[0], r: b.getChannelData(1)[0]});
    return begin.call(this, at, ...args);
  };
  function checkStart(offset, stride, position, length) {
    for (let k = 0; k < 4; k++) {
      const b = blocks[offset + k * stride];
      if (!b || b.length !== length || b.l !== (position + 1) / 32 || b.r !== -(k + 1) / 8) {
        throw Error('Wrong linked block at position ' + position + ', microphone ' + k + ': ' + JSON.stringify(b));
      }
      if (b.at !== blocks[offset].at) throw Error('Microphone origins diverged');
    }
  }

  // No animation callback can rescue a missed end. Wait on the store rather
  // than sleeping for an assumed amount of time between re-primes.
  let requests = 0;
  window.requestAnimationFrame = () => ++requests;
  window.cancelAnimationFrame = () => {};
  window.addEventListener('crispaudio-edit-error', event => errors.push(event.detail));
  const root = createRoot(document.querySelector('main'));
  function Transport() {
    useTimelineTransport(engineRef, audio);
    return null;
  }
  const frames = 7201, start = positions[1] / rate, end = (positions[1] + frames) / rate;
  useProjectStore.setState({project: {...project, editRange: {start, end}}, sources, loopEnabled: true});
  root.render(createElement(Transport));
  state().playEditRange();
  await until(() => blocks.length >= 12, 'No two audio-clock loop restarts');
  state().setLoopEnabled(false);
  const stopped = () => !state().isPlaying && !engine.playbackAnchor();
  await until(stopped, 'Loop did not stop on its next boundary');
  const passes = blocks.length / 4;
  if (!Number.isInteger(passes) || state().rangePlayback || state().playheadPosition !== end) throw Error('Bad loop end');
  for (let i = 0; i < blocks.length; i += 4) {
    checkStart(i, 1, 1, frames);
    if (i >= 4 && blocks[i].at < blocks[i - 4].at + frames / rate) throw Error('Overlapping passes');
  }
  // Also start a new non-looping pass when the visibility API reports a
  // hidden document. The hook should never need even its initial tick.
  Object.defineProperty(document, 'visibilityState', {value: 'hidden'});
  document.dispatchEvent(new Event('visibilitychange'));
  blocks.length = 0;
  state().playEditRange();
  await until(() => blocks.length && stopped(), 'Non-looping playback did not stop');
  if (blocks.length !== 4 || state().rangePlayback || state().playheadPosition !== end || errors.length) {
    throw Error('Incorrect single pass ' + errors.join(', '));
  }
  checkStart(0, 1, 1, frames);
  if (ctx.currentTime + 128 / rate < blocks[0].at + frames / rate) throw Error('Premature stop');
  root.unmount();
  await ctx.close();

  // Hold the device clock while issuing successive pairs of seeks. Only
  // the second generation should commit, including near the RF64 tail.
  // Use a fresh context without the UI's worklet meter for this scheduler test.
  ctx = context();
  await ctx.suspend();
  engine = new TimelineEngine(ctx);
  engine.setSources(sources);
  const fail = error => errors.push(error.message);
  for (const [i, frame] of positions.entries()) {
    const at = frame / rate;
    blocks.length = 0;
    const stale = engine.playStreaming(project, at + .1, at + 1, fail);
    const current = engine.playStreaming(project, at, at + 3, fail);
    if (await stale || !await current || blocks.length !== 12) throw Error('Wrong seek generation');
    checkStart(0, 3, i, rate);
    engine.stop();
  }
  if (errors.length) throw Error(errors.join(', '));
  if (!await engine.playStreaming(project, 123, 141, error => { fault = error; })) throw Error('Failed to prime');
  return {passes, frames, requests, seeks: positions.length, checkedStarts: positions.length * 4};
}

export async function afterRemoval() {
  try {
    await ctx.resume();
    await until(() => fault, 'Recording loss went unnoticed');
    if (engine.playbackAnchor() || !['otio.otiozInvalid', 'otio.otiozWav'].includes(fault.message)) {
      throw Error('Expected a source read failure with a stopped graph, got ' + fault.message);
    }
    return {cause: fault.message, stopped: true};
  } finally {
    engine.stop();
    await ctx.close();
  }
}
