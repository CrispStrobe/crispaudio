import {webcrypto} from 'node:crypto';
import {IDBFactory, IDBObjectStore} from 'fake-indexeddb';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {computeWaveformPeaks, encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {pcmPeaks} from '../../../src/lib/pcmPeaks';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const block = 131072;
const signal = new AbortController().signal;
async function fixture(values: Float32Array, rate = 48000, badTail = false) {
  const buffer = new RecallBuffer({sampleRate: rate, length: values.length, numberOfChannels: 2});
  buffer.getChannelData(0).set(values);
  buffer.getChannelData(1).fill(99);
  const bytes = encodeAudioBufferToWav(buffer as unknown as AudioBuffer, 32, true);
  if (badTail) new DataView(bytes).setFloat32(bytes.byteLength - 4, NaN, true);
  const wav = new Blob([bytes]);
  vi.spyOn(wav, 'arrayBuffer').mockRejectedValue(new Error('whole-file read'));
  const source = await inspectPcmWav(wav, signal);
  const reads = vi.spyOn(wav, 'slice');
  const decoded: number[] = [];
  const read = source.readBlock;
  const slabs = new Set<Float32Array>();
  source.readBlock = async (first, count, signal) => {
    const raw = await read(first, count, signal);
    return {...raw, copy(planes, offset) {
      decoded.push(first);
      slabs.add(planes[0]);
      raw.copy(planes, offset);
    }};
  };
  const expected = computeWaveformPeaks(values, Math.min(8000, Math.ceil(values.length / rate * 200)));
  return {source, reads, decoded, slabs, expected};
}

it('matches the editor at fractional bin boundaries and preserves the last frame in a single bounded pass', async () => {
  const values = new Float32Array(block * 3 + 1).fill(.25);
  values.set([-2, 3, 1], block - 1);
  values.set([2, -3, 1], block * 2 - 1);
  values[values.length - 1] = -4;
  const {source, reads, expected} = await fixture(values, 8000);
  const preview = vi.fn();
  const peaks = await pcmPeaks(source, signal, preview, true);
  expect(peaks).toEqual(expected);
  expect(peaks.max.length).toBe(8000);
  expect(preview.mock.calls[0][0].min.at(-1)).toBe(0);
  expect(preview.mock.calls[0][1]).toBe(block / values.length);
  expect(preview.mock.calls.at(-1)).toEqual([expected, 1]);
  expect(reads.mock.calls).toEqual([0, 1, 2, 3].map(i =>
    [56 + i * block * 8, 56 + Math.min(values.length, (i + 1) * block) * 8]));
});

it('checks every block on reuse and replaces only the changed side of a cross-block bin', async () => {
  const values = new Float32Array(2 * block + 5).fill(-.25);
  values.set([.5, 3], block - 1);
  const cold = await fixture(values);
  expect(await pcmPeaks(cold.source, signal, undefined, true)).toEqual(cold.expected);
  expect(cold.decoded).toEqual([0, block, 2 * block]);
  expect(cold.slabs.size).toBe(1);
  const warm = await fixture(values);
  expect(await pcmPeaks(warm.source, signal, undefined, true)).toEqual(cold.expected);
  expect(warm.decoded).toEqual([]);
  expect(warm.reads).toHaveBeenCalledTimes(3);

  values[block] = -2;
  const edited = await fixture(values);
  expect(await pcmPeaks(edited.source, signal, undefined, true)).toEqual(edited.expected);
  expect(edited.decoded).toEqual([block]);
  values[values.length - 1] = 1;
  const tail = await fixture(values);
  expect(await pcmPeaks(tail.source, signal, undefined, true)).toEqual(tail.expected);
  expect(tail.decoded).toEqual([block * 2]);
  const differentRate = await fixture(values, 44100);
  expect(await pcmPeaks(differentRate.source, signal, undefined, true)).toEqual(differentRate.expected);
  expect(differentRate.decoded).toEqual([0, block, 2 * block]);
});

it('detects invalid new samples on the other channel without replacing the last good cache', async () => {
  const values = new Float32Array(block + 7).fill(.25);
  await pcmPeaks((await fixture(values)).source, signal, undefined, true);
  const damaged = await fixture(values, 48000, true);
  await expect(pcmPeaks(damaged.source, signal, undefined, true)).rejects.toThrow('otio.otiozWav');
  expect(damaged.decoded).toEqual([block]);
  const original = await fixture(values);
  expect(await pcmPeaks(original.source, signal, undefined, true)).toEqual(original.expected);
  expect(original.decoded).toEqual([]);
});

it('preserves bounded live previews beyond the persistent cache limit', async () => {
  const {source, reads} = await fixture(new Float32Array(block).fill(.5));
  source.frames = 24577 * block;
  const open = vi.spyOn(indexedDB, 'open');
  const ctrl = new AbortController();
  await expect(pcmPeaks(source, ctrl.signal, (preview, fraction) => {
    expect(preview.max[0]).toBe(.5);
    expect(preview.max[1]).toBe(0);
    expect(fraction).toBe(1 / 24577);
    ctrl.abort();
  }, true)).rejects.toMatchObject({name:'AbortError'});
  expect(open).not.toHaveBeenCalled();
  expect(reads).toHaveBeenCalledTimes(1);
});

it('honours cancellation before reading and from a preview without publishing partial peaks', async () => {
  const {source, reads} = await fixture(new Float32Array(block + 1));
  const write = vi.spyOn(IDBObjectStore.prototype, 'put');
  const ctrl = new AbortController();
  await expect(pcmPeaks(source, ctrl.signal, () => ctrl.abort(), true)).rejects.toMatchObject({name:'AbortError'});
  await expect(pcmPeaks(source, ctrl.signal, undefined, true)).rejects.toMatchObject({name:'AbortError'});
  expect(reads).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
});

it('keeps at most 16 entries and regenerates a damaged cache value', async () => {
  const {source, expected} = await fixture(Float32Array.of(-1, .5));
  let clock = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock);
  for (let i = 1; i <= 16; i++) {
    const old = await fixture(Float32Array.of(i, 0));
    await pcmPeaks(old.source, signal, undefined, true);
  }
  await pcmPeaks(source, signal, undefined, true);
  const db = await new Promise<IDBDatabase>(resolve => {
    const request = indexedDB.open('crispaudio-pcm-peaks');
    request.onsuccess = () => resolve(request.result);
  });
  const count = await new Promise<number>(resolve => {
    const tx = db.transaction('peaks', 'readwrite');
    const store = tx.objectStore('peaks');
    const count = store.count(), cursor = store.openCursor();
    cursor.onsuccess = () => {
      const item = cursor.result;
      if (!item) return;
      const entry = item.value;
      new Uint8Array(entry.data)[32] ^= 1;
      item.update(entry);
      item.continue();
    };
    tx.oncomplete = () => resolve(count.result);
  });
  db.close();
  expect(count).toBe(16);
  const again = await fixture(Float32Array.of(-1, .5));
  expect(await pcmPeaks(again.source, signal, undefined, true)).toEqual(expected);
  expect(again.decoded).toEqual([0]);
});

it('skips caching unless requested, and keeps working without crypto, storage or quota', async () => {
  const {source, expected} = await fixture(Float32Array.of(.5, -1));
  const open = vi.spyOn(indexedDB, 'open');
  expect(await pcmPeaks(source, signal)).toEqual(expected);
  vi.stubGlobal('crypto', {});
  expect(await pcmPeaks(source, signal, undefined, true)).toEqual(expected);
  expect(open).not.toHaveBeenCalled();
  vi.stubGlobal('crypto', webcrypto);
  open.mockImplementationOnce(() => {throw new Error('storage disabled');});
  expect(await pcmPeaks(source, signal, undefined, true)).toEqual(expected);
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {throw new Error('quota');});
  expect(await pcmPeaks(source, signal, undefined, true)).toEqual(expected);
  expect(put).toHaveBeenCalledOnce();
});
