// Opt in with Node 24: node scripts/verify-source-wav-blocks.mjs
// Encoder only. Generate each stereo block on demand and check every sample
// without retaining the output. Peak RSS includes Node and the worker across
// all runs. This excludes a resident AudioBuffer, ZIP, disk and the app UI.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {extname} from 'node:path';
import {isMainThread, parentPort, Worker, workerData} from 'node:worker_threads';

// Resolve the app's extensionless imports and unused Vite WASM URL imports.
// The float WAV path runs entirely in the production TypeScript worker.
registerHooks({
  resolve(id, context, next) {
    if (id.endsWith('.wasm?url')) return {url: 'data:text/javascript,export default ""', shortCircuit: true};
    return next(id.startsWith('.') && !extname(id) ? id + '.ts' : id, context);
  },
});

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
  const sample = (i, c) => (((c ? (i >>> 7) * 47 : i) & 0x7fffff) - 2 ** 22) / 2 ** 21;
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
      const stream = sourceWavBlocks(source, new AbortController().signal, 'borrowed');
      if (minutes === 240) {
        await assert.rejects(stream.next(), /RIFF size/);
        assert.equal(reads, 0);
        console.log('PASS four-hour stereo source refused before PCM read');
        continue;
      }
      for await (const block of stream) {
        const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
        if (!blocks) {
          assert.equal(view.getUint32(4, true), length * 8 + 48);
          assert.equal(view.getUint32(24, true), sampleRate);
          assert.equal(view.getUint32(44, true), length);
          assert.equal(view.getUint32(52, true), length * 8);
        }
        for (let p = blocks ? 0 : 56; p < block.length; p += 8) {
          if (view.getFloat32(p, true) !== sample(frames, 0) || view.getFloat32(p + 4, true) !== sample(frames, 1)) {
            throw Error('Incorrect stereo frame ' + frames);
          }
          frames++;
        }
        bytes += block.length;
        blocks++;
        maxBlock = Math.max(maxBlock, block.length);
      }
      assert.equal(frames, length);
      assert.equal(bytes, 56 + length * 8);
      assert.ok(maxBlock <= 1024 * 1024);
      console.log(JSON.stringify({minutes, frames, bytes, blocks, maxBlock, peakRssKiB: process.resourceUsage().maxRSS}));
    }
  } finally {
    await active?.terminate();
  }
}
