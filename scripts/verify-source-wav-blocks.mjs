// Opt in with Node 24: node scripts/verify-source-wav-blocks.mjs
// Encoder only. Generate each stereo block on demand and check every sample
// without retaining the output. Peak RSS includes Node and the worker across
// all runs. This excludes a resident AudioBuffer, ZIP, disk and the app UI.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {extname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {closeSync, mkdtempSync, openSync, rmSync, writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isMainThread, parentPort, Worker, workerData} from 'node:worker_threads';

// Resolve the app's extensionless imports and unused Vite WASM URL imports.
// The float WAV path runs entirely in the production TypeScript worker.
registerHooks({
  resolve(id, context, next) {
    if (id.endsWith('.wasm?url')) return {url: 'data:text/javascript,export default ""', shortCircuit: true};
    return next(id.startsWith('.') && !extname(id) ? id + '.ts' : id, context);
  },
});

const sample = (i, c) => (((c ? (i >>> 7) * 47 : i) & 0x7fffff) - 2 ** 22) / 2 ** 21;

// Optional independent sparse readback. Keep the actual first and last
// encoded blocks, with silent holes between them. FFmpeg has to seek
// past the 4 GiB boundary to return the original last stereo sample.
function checkRf64(head, tail, length, sampleRate) {
  const folder = mkdtempSync(join(tmpdir(), 'rf64-'));
  try {
    const path = join(folder, 'source.wav');
    const fd = openSync(path, 'wx');
    try {
      assert.equal(writeSync(fd, head), head.length);
      assert.equal(writeSync(fd, tail, 0, tail.length, 92 + length * 8 - tail.length), tail.length);
    } finally {
      closeSync(fd);
    }
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path]));
    assert.equal(probe.streams[0].duration_ts, length);
    assert.equal(probe.streams[0].codec_name, 'pcm_f32le');
    const end = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(length / sampleRate - 1),
      '-i', path, '-f', 'f32le', '-']);
    assert.equal(end.length, 8 * sampleRate);
    for (const c of [0, 1]) assert.equal(end.readFloatLE(end.length - 8 + 4 * c), sample(length - 1, c));
    console.log('PASS FFprobe duration and FFmpeg final stereo frame beyond 4 GiB');
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

if (!isMainThread) {
  globalThis.self = {postMessage: (body, transfer) => parentPort.postMessage(body, transfer)};
  await import(workerData);
  parentPort.on('message', data => self.onmessage({data}));
} else {
  // Adapt the browser worker boundary, retaining actual transferable buffers.
  let active;
  globalThis.Worker = class {
    constructor(url) {
      active = new Worker(new URL(import.meta.url), {workerData: url.href});
      active.on('message', data => this.onmessage({data}));
    }
    postMessage(body, transfer) { active.postMessage(body, transfer); }
    terminate() { return active.terminate(); }
  };
  const {sourceWavBlocks} = await import('../src/lib/wavExport.ts');
  const sampleRate = 48000;
  try {
    for (const minutes of [10, 30, 60, 120, 240]) {
      const length = minutes * 60 * sampleRate;
      let blocks = 0, maxBlock = 0, bytes = 0, frames = 0, reads = 0;
      const source = {
        numberOfChannels: 2, sampleRate, length,
        copyFromChannel(dest, channel, start) {
          reads++;
          for (let i = 0; i < dest.length; i++) dest[i] = sample(start + i, channel);
        },
      };
      const signal = new AbortController().signal;
      const rf64 = minutes === 240;
      const header = rf64 ? 92 : 56;
      const compare = rf64 && process.argv.includes('--ffmpeg');
      let head, tail;
      if (rf64) {
        await assert.rejects(sourceWavBlocks(source, signal).next(), /RIFF size/);
        assert.equal(reads, 0);
        console.log('PASS four-hour RIFF overflow refused before PCM read');
      }
      const stream = sourceWavBlocks(source, signal, 'borrowed', rf64 ? 'rf64' : 'riff');
      for await (const block of stream) {
        const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
        if (!blocks && rf64) {
          assert.equal(view.getUint32(0), 0x52463634);
          assert.equal(view.getUint32(12), 0x64733634);
          assert.equal(view.getBigUint64(20, true), BigInt(length * 8 + 84));
          assert.equal(view.getBigUint64(28, true), BigInt(length * 8));
          assert.equal(view.getBigUint64(36, true), BigInt(length));
          assert.equal(view.getUint32(60, true), sampleRate);
          for (const at of [4, 80, 88]) assert.equal(view.getUint32(at, true), 0xffffffff);
        } else if (!blocks) {
          assert.equal(view.getUint32(4, true), length * 8 + 48);
          assert.equal(view.getUint32(24, true), sampleRate);
          assert.equal(view.getUint32(44, true), length);
          assert.equal(view.getUint32(52, true), length * 8);
        }
        for (let p = blocks ? 0 : header; p < block.length; p += 8) {
          if (view.getFloat32(p, true) !== sample(frames, 0) || view.getFloat32(p + 4, true) !== sample(frames, 1)) {
            throw Error('Incorrect stereo frame ' + frames);
          }
          frames++;
        }
        if (compare && !blocks) head = Buffer.from(block);
        if (compare && frames === length) tail = Buffer.from(block);
        bytes += block.length;
        blocks++;
        maxBlock = Math.max(maxBlock, block.length);
      }
      assert.equal(frames, length);
      if (compare) checkRf64(head, tail, length, sampleRate);
      assert.equal(bytes, header + length * 8);
      assert.ok(maxBlock <= 1024 * 1024);
      console.log(JSON.stringify({minutes, frames, bytes, blocks, maxBlock, peakRssKiB: process.resourceUsage().maxRSS}));
    }
  } finally {
    await active?.terminate();
  }
}
