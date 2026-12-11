/** Run from the repo root after npm ci with node scripts/verify-linked-playback.mjs.
 * This exercises scheduler clocks, PCM reads and lifecycle in accelerated time.
 * It does not measure disk throughput, device latency or resident process memory.
 */
import assert from 'node:assert/strict';
import {createServer} from 'vite';

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});

const rate = 48000, origin = 8192;
const flush = () => new Promise(resolve => setImmediate(resolve));

class PlanarBuffer {
  constructor({length, sampleRate, numberOfChannels}) {
    Object.assign(this, {length, sampleRate, numberOfChannels});
    this.data = Array.from({length: numberOfChannels}, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.data[channel]; }
}

// Integer copies retain the discontinuous counter. For conversion, use two
// analytic tones whose slope and amplitude approach zero at the physical
// edges, so holding the endpoint and filtering gives a known result there.
function tone(id, index, frames, sampleRate) {
  const angle = 2 * Math.PI * (index % sampleRate) / sampleRate;
  const distance = Math.min(index, frames - 1 - index);
  const edge = Math.min(1, Math.max(0, distance / (.1 * sampleRate)));
  return Math.sin(.5 * Math.PI * edge) ** 4 *
    (.6 * Math.sin((753 + 73 * id) * angle) + .3 * Math.cos((2183 + 127 * id) * angle));
}

// Recycle
// storage beyond the lookahead horizon to keep this test independent of GC.
function recording(id, sampleRate, frames) {
  const ring = [];
  let reads = 0;
  async function buffer(first, count, signal) {
    signal.throwIfAborted();
    assert(first >= 0 && first + count <= frames && count <= Math.min(131072, sampleRate) + 192 * Math.max(1, sampleRate / rate) + 2, 'source overread');
    const slot = reads++ % 5;
    if (ring[slot]?.length !== count) {
      ring[slot] = new PlanarBuffer({length: count, numberOfChannels: 2, sampleRate});
    }
    const [left, right] = ring[slot].data;
    for (let i = 0; i < count; i++) {
      const value = sampleRate === rate ? ((i + first + id * 571) & 65535) / 32768 - 1 :
        tone(id, first + i, frames, sampleRate);
      left[i] = value;
      right[i] = -value;
    }
    return ring[slot];
  }
  return {id, sampleRate, channels: 2, regions: {wav: {frames}, buffer}};
}

// A source finishes exactly one buffer length after its scheduled start.
// Wake pulses, deadlines and ordinary clips share this frame clock.
class Clock {
  sampleRate = rate;
  currentTime = 0;
  events = new Set();
  output = {};
  created = 0;
  disconnected = 0;
  peak = 0;
  maxBytes = 0;
  frames = 0;
  chunks = 0;
  compared = 0;

  createBuffer(numberOfChannels, length, sampleRate) {
    return new PlanarBuffer({length, numberOfChannels, sampleRate});
  }

  createBufferSource() {
    const clock = this;
    clock.created++;
    return {
      connect(dest) { this.dest = dest; },
      disconnect() {
        assert(this.dest, 'double disconnect');
        this.dest = null;
        clock.disconnected++;
      },
      start(at) {
        this.first = Math.round(at * rate);
        this.end = this.first + this.buffer.length;
        assert(this.first >= Math.round(clock.currentTime * rate), 'late scheduling');
        if (this.dest !== clock.output) {
          clock.chunks++;
          clock.frames += this.buffer.length;
          clock.verify(this);
        }
        clock.events.add(this);
        clock.peak = Math.max(clock.peak, clock.stream.active.size);
        clock.maxBytes = Math.max(clock.maxBytes, clock.stream.bytes);
      },
      stop() { clock.events.delete(this); },
    };
  }

  async next() {
    const now = Math.min(...[...this.events].map(node => node.end));
    assert(Number.isFinite(now) && now >= Math.round(this.currentTime * rate), 'invalid clock');
    this.currentTime = now / rate;
    for (const node of [...this.events]) if (node.end === now) {
      this.events.delete(node);
      node.onended?.();
    }
    await flush();
  }

  async run() {
    while (this.events.size) {
      await this.next();
      if (this.failure) throw this.failure;
    }
    this.checkEmpty();
    for (const d of this.destinations) assert.equal(d.next, d.expected, 'short output');
    const {frames, chunks, compared, peak, maxBytes, created} = this;
    return {frames, chunks, compared, peak, maxBytes, nodes: created};
  }

  checkEmpty() {
    assert.equal(this.events.size, 0);
    assert.equal(this.created, this.disconnected, 'node leak');
    const {bytes, active, pending, wake} = this.stream;
    assert(!bytes && !active.size && !pending.length && !wake, 'queue leak');
  }
}

function session(TimelineStream, options = {}) {
  const {rates = [rate], duration = 14400, starts = [], offsets = [], from = 0, to = duration, dense = false} = options;
  const clock = new Clock(), sources = new Map(), project = {tracks: []};
  const first = Math.round(from * rate);
  clock.destinations = rates.map((sr, id) => {
    const startTime = starts[id] ?? 0, sourceOffset = offsets[id] ?? 0;
    const clip = {sourceId: id, startTime, duration: duration - startTime, sourceOffset};
    const src = recording(id, sr, Math.ceil((sourceOffset + clip.duration) * sr));
    sources.set(id, src);
    project.tracks.push({muted: id % 2 !== 0, segments: [clip]});
    const begin = Math.round(startTime * rate), expected = Math.round(to * rate);
    return {id, src, clip, next: Math.max(first, begin), expected, begin};
  });

  clock.verify = node => {
    const dest = node.dest, {id, src, clip} = dest, at = node.first - origin + first;
    const {buffer} = node;
    assert.equal(at, dest.next, 'gap or overlap');
    dest.next += buffer.length;
    assert(buffer.sampleRate === rate && buffer.numberOfChannels === 2 && buffer.length <= rate);
    const [left, right] = buffer.data;
    const counter = index => ((index + id * 571) % 65536) / 32768 - 1;
    const check = i => {
      const last = src.regions.wav.frames - 1;
      const pos = Math.min(last, clip.sourceOffset * src.sampleRate + ((at + i - dest.begin) / rate) * src.sampleRate);
      const aligned = src.sampleRate === rate;
      const expected = aligned ? counter(Math.round(pos)) : tone(id, pos, last + 1, src.sampleRate);
      assert(Math.abs(left[i] - expected) <= (aligned ? 0 : 4e-6) && left[i] === -right[i], 'incorrect PCM');
      clock.compared += 2;
    };
    if (dense) {
      for (let i = 0; i < buffer.length; i++) check(i);
    } else {
      for (const i of [0, 1, 127, Math.floor(buffer.length / 2), buffer.length - 2, buffer.length - 1]) check(i);
    }
  };
  const stream = new TimelineStream(clock, clock.output, project, sources, from, to, error => {
    clock.failure = error;
    stream.stop();
  });
  clock.stream = stream;
  for (const d of clock.destinations) stream.connect(d.clip, d);
  clock.start = async () => { await stream.prime(); stream.start(origin); };
  return clock;
}

function gateReads(clock) {
  const blocked = Promise.withResolvers(), regions = clock.destinations[0].src.regions;
  const read = regions.buffer;
  let started = false;
  regions.buffer = async (...args) => {
    const buffer = await read(...args);
    started = true;
    await blocked.promise;
    return buffer;
  };
  return {release: blocked.resolve, started: () => started};
}

async function verify(TimelineStream) {
  const rates = [8000, 44100, 48000, 96000, 192000];
  for (const options of [
    {rates, from: 14394.00003, dense: true},
    {rates, duration: 17.9993, starts: [.567, 1.034, 4.925, 10.3, 11.91],
      offsets: [.0013, .0012345, 1, 3, 0], from: .89, to: 17.760278, dense: true},
    {rates: [44100], starts: [14395.123], offsets: [.015], dense: true},
  ]) {
    const clock = session(TimelineStream, options);
    await clock.start();
    if (options.starts?.[0] > 14000) assert.equal(clock.events.size, 1, 'prebuffered distant clip');
    console.log('Variable-rate range', await clock.run());
  }

  const prime = session(TimelineStream), initial = gateReads(prime);
  const pending = prime.start();
  await flush();
  assert(initial.started());
  prime.stream.stop();
  initial.release();
  await assert.rejects(pending, {name: 'AbortError'});
  prime.checkEmpty();

  for (const mode of ['stop', 'seek', 'missed']) {
    const clock = session(TimelineStream, {rates: [48000, 44100]});
    await clock.start();
    const gate = gateReads(clock);
    await clock.next();
    await clock.next();
    assert(gate.started());
    if (mode === 'missed') {
      for (let i = 0; i < 3; i++) await clock.next();
      assert.equal(clock.failure?.message, 'pcmRegion.missed');
    } else {
      clock.stream.stop();
    }
    if (mode === 'seek') {
      const next = session(TimelineStream, {rates: [48000, 44100], from: 14398.1577, dense: true});
      await next.start();
      await next.run();
    }
    gate.release();
    await flush();
    clock.checkEmpty();
    assert.equal(clock.chunks, 6, 'late read was queued after stop');
  }

  const crowded = session(TimelineStream, {rates: Array(30).fill(rate)});
  await assert.rejects(crowded.start(), /pcmRegion.timelineBudget/);
  crowded.stream.stop();
  crowded.checkEmpty();

  const long = session(TimelineStream, {rates: Array(4).fill(rate)});
  await long.start();
  const result = await long.run();
  assert.equal(result.frames, 4 * 14400 * rate);
  assert.equal(result.chunks, 57600);
  assert.equal(result.compared, 691200);
  assert(result.peak <= 12 && result.maxBytes <= 4608000);
  console.log('Four simultaneous four-hour recordings', result);
}

const original = globalThis.AudioBuffer;
try {
  globalThis.AudioBuffer = PlanarBuffer;
  const {TimelineStream} = await server.ssrLoadModule('/src/audio/engine/TimelineStream.ts');
  await verify(TimelineStream);
} finally {
  if (original) globalThis.AudioBuffer = original;
  else delete globalThis.AudioBuffer;
  await server.close();
}
