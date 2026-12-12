import type {AudioSource} from '../types/audio';
import type {PcmWav} from './pcmWav';

type Peaks = AudioSource['peaks'];
type Entry = {data: ArrayBuffer; checksum: string; saved: number};
export const pcmIdentityFrames = 131072;
const hashBytes = 32;
const maxEntries = 16;

// Only a completed scan of this immutable snapshot can supply a link. A
// matching name, size, mtime, old peak entry or first block is insufficient.
const identities = new WeakMap<PcmWav, string>();

export function requiredPcmIdentity(source: PcmWav) {
  const hash = identities.get(source);
  if (!hash) throw new Error('pcmRegion.noIdentity');
  return hash;
}

// v6 project identity. Group SHA-256 digests of the raw interleaved blocks
// in runs of 1024. Hash each run prefixed by the preceding run's digest
// (empty for run zero). Memory stays bounded even beyond the peak cache.
export function pcmIdentity() {
  const group = new Uint8Array((1024 + 1) * hashBytes);
  let offset = 0;
  return async (bytes: ArrayBuffer, block: number, final: boolean) => {
    const hash = await digest(bytes);
    group.set(hash, offset);
    offset += hashBytes;
    if (final || (block + 1) % 1024 === 0) {
      group.set(await digest(group.buffer.slice(0, offset)));
      offset = hashBytes;
    }
    return {hash, identity: final ? hex(group.subarray(0, hashBytes)) : undefined};
  };
}

function openCache(signal: AbortSignal): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('crispaudio-pcm-peaks', 1);
    let blocked = false;
    const stop = () => {
      blocked = true;
      signal.removeEventListener('abort', stop);
      reject(new Error('Peak cache unavailable'));
    };
    signal.addEventListener('abort', stop, {once: true});
    request.onblocked = request.onerror = stop;
    request.onupgradeneeded = () => {
      request.result.createObjectStore('peaks').createIndex('saved', 'saved');
    };
    request.onsuccess = () => {
      signal.removeEventListener('abort', stop);
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

function cacheEntry(db: IDBDatabase, key: string, entry?: Entry): Promise<Entry | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('peaks', entry ? 'readwrite' : 'readonly');
    const store = tx.objectStore('peaks');
    tx.onabort = tx.onerror = () => reject(tx.error);
    if (entry) {
      store.put(entry, key);
      const keys = store.index('saved').getAllKeys();
      keys.onsuccess = () => {
        for (const id of keys.result.slice(0, -maxEntries)) store.delete(id);
      };
      tx.oncomplete = () => resolve(undefined);
    } else {
      const read = store.get(key);
      tx.oncomplete = () => resolve(read.result);
    }
  });
}

async function digest(bytes: ArrayBuffer) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// One hash per raw PCM block followed by min/max pairs in file order. Each
// block boundary can split at most one bin. Keep both halves independently
// so editing either side cannot leave a stale peak on the other side.
async function loadCache(db: IDBDatabase, key: string, blocks: number, bins: number) {
  const size = hashBytes * blocks + 8 * (bins + blocks - 1);
  const entry = await cacheEntry(db, key);
  const hit = entry?.data?.byteLength === size && !ArrayBuffer.isView(entry.data) &&
    hex(await digest(entry.data)) === entry.checksum;
  const data = hit ? entry.data : new ArrayBuffer(size);
  return {
    data, key, hit, dirty: !hit,
    hashes: new Uint8Array(data, 0, hashBytes * blocks),
    pairs: new Float32Array(data, hashBytes * blocks),
  };
}

/** Channel-zero overview with the same overlapping fractional bins as
 * computeWaveformPeaks. Previews are independent snapshots. Persistence
 * needs a single sequential read, even on a cold cache. A warm hit still
 * reads and hashes every block before trusting any corresponding peaks. */
export async function pcmPeaks(
  source: PcmWav, signal: AbortSignal, progress?: (peaks: Peaks, fraction: number) => void, persist = false,
  inspectBlock?: (bytes: ArrayBuffer, last: boolean) => Promise<void>,
): Promise<Peaks> {
  signal.throwIfAborted();
  const {frames, sampleRate, channels, codec, bits} = source;
  const bins = Math.max(1, Math.min(8000, Math.ceil(frames / sampleRate * 200)));
  const width = frames / bins, blocks = Math.ceil(frames / pcmIdentityFrames);
  const min = new Float32Array(bins), max = new Float32Array(bins);
  let identify = persist && globalThis.crypto?.subtle ? pcmIdentity() : undefined;
  let identity: string | undefined;
  let db: IDBDatabase | undefined;
  let cache: Awaited<ReturnType<typeof loadCache>> | undefined;
  try {
    // Up to 24,576 hashes and 32,575 pairs fit in 1 MiB. Larger recordings
    // still get the same incremental waveform without disk caching.
    if (identify && blocks <= 24576) {
      db = await openCache(signal).catch(() => undefined);
    }
    let planes: Float32Array[] | undefined;
    let bin = 0, pair = 0, lastPreview = -Infinity, lastYield = performance.now();
    for (let block = 0; block < blocks; block++) {
      signal.throwIfAborted();
      const first = block * pcmIdentityFrames, end = Math.min(frames, first + pcmIdentityFrames);
      const raw = await source.readBlock(first, end - first, signal);
      signal.throwIfAborted();
      // Archive CRC and link identity cover the exact same PCM bytes,
      // even if a warm peak-cache hit avoids decoding this block.
      if (inspectBlock) await inspectBlock(raw.bytes, end === frames);
      signal.throwIfAborted();
      let reuse = false;
      let hash: Uint8Array | undefined;
      if (identify) {
        try {
          ({hash, identity} = await identify(raw.bytes, block, end === frames));
        } catch {
          // Plain overviews still work if Web Crypto is unavailable.
          identify = undefined;
          db?.close();
          db = cache = undefined;
        }
      }
      if (db && hash) {
        try {
          // The first block locates a candidate only. Names, paths, mtimes
          // and opening silence are never used as proof of a match.
          if (!cache) {
            const key = ['v1', frames, sampleRate, channels, codec, bits, hex(hash)].join('/');
            cache = await loadCache(db, key, blocks, bins);
          }
          const offset = block * hashBytes;
          const {hashes} = cache;
          reuse = cache.hit && hash.every((byte, i) => byte === hashes[offset + i]);
          if (!reuse) {
            hashes.set(hash, offset);
            cache.dirty = true;
          }
        } catch {
          db.close();
          db = cache = undefined;
        }
      }
      signal.throwIfAborted();
      // Reuse the same planar scratch space, including for the short tail.
      let samples: Float32Array | undefined;
      if (!reuse) {
        planes ??= Array.from({length: channels}, () => new Float32Array(Math.min(frames, pcmIdentityFrames)));
        raw.copy(planes, 0);
        samples = planes[0];
      }
      while (bin < bins && Math.floor(bin * width) < end) {
        const start = Math.floor(bin * width), stop = Math.min(frames, Math.ceil((bin + 1) * width));
        let lo = Infinity, hi = -Infinity;
        if (samples) {
          const limit = Math.min(stop, end) - first;
          for (let i = Math.max(0, start - first); i < limit; i++) {
            const value = samples[i];
            if (value < lo) lo = value;
            if (value > hi) hi = value;
          }
          if (cache) {
            cache.pairs[pair] = lo;
            cache.pairs[pair + 1] = hi;
          }
        } else {
          lo = cache!.pairs[pair];
          hi = cache!.pairs[pair + 1];
        }
        pair += 2;
        if (start >= first || lo < min[bin]) min[bin] = lo;
        if (start >= first || hi > max[bin]) max[bin] = hi;
        if (stop > end) break;
        bin++;
      }
      const now = performance.now();
      if (progress && (now - lastPreview >= 75 || end === frames)) {
        progress({min: min.slice(), max: max.slice()}, end / frames);
        signal.throwIfAborted();
        lastPreview = now;
      }
      if (now - lastYield > 8 && end < frames) {
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    if (db && cache?.dirty) {
      try {
        const {data, key} = cache;
        const checksum = hex(await digest(data));
        signal.throwIfAborted();
        await cacheEntry(db, key, {data, checksum, saved: Date.now()});
      } catch {
        // Quota, permission and storage errors must never prevent editing.
      }
    }
    signal.throwIfAborted();
    if (identity) identities.set(source, identity);
    return {min, max};
  } finally {
    db?.close();
  }
}
