// Loaded by verify-streaming-mixdown.py inside a fresh Chromium origin.
import {TimelineEngine} from '../src/audio/engine/TimelineEngine.ts';
import {encodeAudioBufferToWav} from '../src/audio/utils/audioBufferUtils.ts';
import {pcmRegions} from '../src/lib/pcmRegions.ts';
import {inspectPcmWav} from '../src/lib/pcmWav.ts';
import {streamingMixPlan, writeStreamingMix} from '../src/lib/streamingMixdown.ts';
import {fileAudioSource} from '../src/lib/timelineSource.ts';

const signal = new AbortController().signal;

function clip(id, source, startTime, duration, sourceOffset = 0) {
  return {id, sourceId: source.id, startTime, duration, sourceOffset, gain: 1, effects: [],
    fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
}

function track(id, segments) {
  return {id, segments, muted: false, solo: false, volume: 1, pan: 0};
}

export async function compare(rate, profile = 'direct') {
  const context = new OfflineAudioContext(2, 1, rate);
  const engine = new TimelineEngine(context);
  const resident = new Map(), mixed = new Map();
  for (const channels of [1, 2]) {
    const buffer = context.createBuffer(channels, 2 * rate, rate);
    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) data[i] = ((i * (c ? 7 : 11)) % 131 - 63) / 80;
    }
    const id = String(channels);
    const source = {id, name: id, channels, sampleRate: rate, duration: buffer.duration, buffer};
    resident.set(id, source);
    const file = new File([encodeAudioBufferToWav(buffer, 32, true)], id + '.wav');
    const regions = pcmRegions(await inspectPcmWav(file, signal));
    mixed.set(id, channels === 2 ? {...fileAudioSource(file.name, regions, {}), id} : source);
  }
  const stereo = mixed.get('2'), mono = mixed.get('1');
  const project = {
    id: 'p', name: 'Browser check', duration: 2, masterEffects: [], masterVolume: .7, sampleRate: rate,
    tracks: [
      {...track('interview', [
        {...clip('head', stereo, 0, 1.2, .2), gain: .8,
          fadeInDuration: .9, fadeOutDuration: .7, fadeInCurve: 'scurve', fadeOutCurve: 'exponential'},
        {...clip('tail', stereo, 1, 1, .5), gain: 1.2, fadeInDuration: .4},
      ]), volume: .9, fadeInDuration: .25, fadeOutDuration: .5,
      automation: [{time: 0, value: .75}, {time: .5, value: 1, curve: 'step'},
        {time: 1, value: .5}, {time: 1.5, value: 1}],
      panAutomation: [{time: .2, value: -.7}, {time: 1.8, value: .5}]},
      {...track('room', [clip('voice', mono, .5, 1, .2)]), volume: .4, pan: .25},
      {...track('muted', [clip('silent', stereo, 0, 2)]), muted: true},
    ],
  };
  if (profile === 'routed') {
    const [interview, room] = project.tracks;
    // Deliberately declare the destination before both of its inputs.
    project.tracks.unshift({...track('group', []), kind: 'bus', volume: .8, pan: .3,
      effects: [{type: 'highpass', enabled: true, params: {freq: 800, q: 1}}],
      ducking: {source: 'room', threshold: -22, ratio: 4, attack: .005, release: .25, maximum: 18}});
    interview.output = 'group';
    interview.sends = [{id: 'cue', target: 'master', preFader: true, gain: .25}];
    room.sends = [{id: 'ambience', target: 'group', preFader: false, gain: .5}];
    interview.segments[0].effects = [{type: 'peaking', enabled: true, params: {freq: 2000, q: .7, gain: 3}}];
    room.effects = [{type: 'lowpass', enabled: true, params: {freq: 4000, q: .5}}];
    project.masterEffects = [{type: 'highshelf', enabled: true, params: {freq: 5000, gain: -2}}];
    project.masterVolume = 2;
    project.outputLimiter = {enabled: true, ceiling: -12, release: .125};
  }
  engine.setSources(resident);
  const root = await navigator.storage.getDirectory();
  let peak = 0, frames = 0, worst = 0;
  for (const range of [undefined, {start: 32003 / rate, end: 1.7}, {start: 2 - 1 / rate, end: 2}]) {
    const plan = streamingMixPlan({project, sources: mixed, range});
    const reference = await engine.renderMixRange(project, plan.first / rate, plan.end / rate);
    const handle = await root.getFileHandle('check.wav', {create: true});
    try {
      const stream = await handle.createWritable(), writes = [];
      let offset = 0;
      await writeStreamingMix(plan, {
        async write(bytes) {
          await stream.write(bytes);
          writes.push(['wav', offset, bytes.length]);
          offset += bytes.length;
        },
        close: () => stream.close(), abort: () => stream.abort(),
      }, signal, () => {});
      const file = await handle.getFile();
      if (file.size !== plan.size) throw Error('Wrong file length');
      if (window.replayWav && profile === 'routed' && rate === 48000 && !range) {
        // Replay the actual worker's first header-plus-audio write, borrowed
        // middle block, and short final block through the desktop queue.
        const url = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        await window.replayWav(url.split(',')[1], writes);
      }
      const wav = await inspectPcmWav(file, signal);
      if (wav.frames !== reference.length || wav.sampleRate !== rate || wav.channels !== 2) {
        throw Error('Wrong file clock or channel count');
      }
      for (let start = 0; start < wav.frames; start += 32768) {
        const data = await wav.readFrames(start, Math.min(wav.frames - start, 32768), signal);
        for (let ch = 0; ch < 2; ch++) {
          const expected = reference.getChannelData(ch);
          for (let i = 0; i < data[ch].length; i++) {
            const error = Math.abs(data[ch][i] - expected[start + i]);
            if (!Number.isFinite(error)) throw Error('Non-finite audio');
            if (error > peak) { peak = error; worst = plan.first + start + i; }
          }
        }
      }
      frames += wav.frames;
    } finally {
      await root.removeEntry('check.wav');
    }
  }
  return {profile, rate, frames, peak, worst};
}

// Optional stress run. Four virtual stereo RF64 files serve bounded slices.
// Verify every frame in a sequential sink, without a multi-GiB disk write.
export async function stress() {
  const rate = 48000, duration = 14400, frames = rate * duration, size = frames * 8 + 92;
  const header = new ArrayBuffer(92);
  const h = new DataView(header);
  const put = (i, text) => new Uint8Array(header).set(new TextEncoder().encode(text), i);
  put(0, 'RF64'); put(8, 'WAVEds64'); put(48, 'fmt '); put(72, 'fact'); put(84, 'data');
  for (const i of [4, 80, 88]) h.setUint32(i, 0xffffffff, true);
  for (const [i, n] of [[16, 28], [52, 16], [60, rate], [64, rate * 8], [76, 4]]) h.setUint32(i, n, true);
  for (const [i, n] of [[20, size - 8], [28, frames * 8], [36, frames]]) h.setBigUint64(i, BigInt(n), true);
  for (const [i, n] of [[56, 3], [58, 2], [68, 8], [70, 32]]) h.setUint16(i, n, true);
  let maxRead = 0, maxWrite = 0, bytes = 0, position = 0, closed = false;
  const sources = new Map(), tracks = [], read = [0, 0, 0, 0];
  for (let mic = 0; mic < 4; mic++) {
    const file = {size, slice(a, b) {
      if (a < 92) return new Blob([header.slice(a, b)]);
      if (b > size || b - a > 1048576) throw Error('Invalid source read');
      maxRead = Math.max(maxRead, b - a);
      read[mic] += b - a;
      const data = new Float32Array((b - a) / 4);
      for (let i = 0, frame = (a - 92) / 8; i < data.length; i += 2, frame++) {
        data[i] = ((frame + 17 * mic) & 1023) / 256;
        data[i + 1] = -(((frame >>> 9) + 31 * mic) & 511) / 128;
      }
      return new Blob([data]);
    }};
    const src = fileAudioSource('mic-' + mic + '.wav', pcmRegions(await inspectPcmWav(file, signal)), {});
    sources.set(src.id, src);
    tracks.push({...track('track-' + mic, [clip(String(mic), src, 0, duration)]), volume: .25});
  }
  // One delayed route and one pre-fader send. Every sample is a binary
  // fraction so the independent sum below must match both channels exactly.
  tracks[2].output = 'echo';
  tracks.push({...track('echo', []), kind: 'bus',
    effects: [{type: 'delay', enabled: true, params: {time: .125, mix: 1, feedback: 0}}]});
  tracks[3].volume = 0;
  tracks[3].sends = [{id: 'cue', target: 'master', gain: .25, preFader: true}];
  const project = {id: 'p', name: 'Long', duration, sampleRate: rate, masterEffects: [], masterVolume: .5, tracks};
  const plan = streamingMixPlan({project, sources});
  const started = performance.now();
  await writeStreamingMix(plan, {
    async write(block) {
      maxWrite = Math.max(maxWrite, block.length);
      if (!bytes && !new Uint8Array(header).every((v, i) => block[i] === v)) throw Error('Invalid RF64 header');
      const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
      for (let at = bytes ? 0 : 92; at < block.length; at += 8, position++) {
        const echo = position - 6000, right = position >>> 9;
        const l = (position & 1023) + ((position + 17) & 1023) + ((position + 51) & 1023) +
          (echo < 0 ? 0 : (echo + 34) & 1023);
        const r = (right & 511) + ((right + 31) & 511) + ((right + 93) & 511) +
          (echo < 0 ? 0 : ((echo >>> 9) + 62) & 511);
        if (view.getFloat32(at, true) !== l / 2048 || view.getFloat32(at + 4, true) !== -r / 1024) {
          throw Error('Unexpected stereo frame ' + position);
        }
      }
      bytes += block.length;
    },
    async abort() {},
    async close() { closed = true; },
  }, signal, () => {});
  if (!closed || bytes !== size || position !== frames || maxWrite > 32768 * 8 + 92) throw Error('Incomplete mix');
  if (read.some(total => total !== frames * 8)) throw Error('Incomplete or repeated source scan');
  return {frames, bytes, read, maxRead, maxWrite, seconds: (performance.now() - started) / 1000};
}
