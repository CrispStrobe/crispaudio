import type {AudioSource, TimelineProject} from '../types/audio';
import {prepareDecodedAudio} from './audioImport';
import {validMixVersions} from './mixVersions';
import {validProjectNativeEffects} from './nativeEffects';
import {inspectPcmWav} from './pcmWav';
import {pcmLink, restorePcmLinks, type PcmLink, type LocatePcm} from './pcmLinks';
import {projectSourceIds, validateFrozenProjectAudio} from './projectFile';
import {encodeSourceBufferWav, sourceWavBlocks} from './wavExport';

interface RecoverySource {
  id: string;
  name: string;
  path?: string;
  sampleRate: number;
  channels: number;
  provenance?: AudioSource['provenance'];
  // Embedded audio in v4. Earlier snapshots used the source ID as the media key.
  mediaId?: string;
  frames?: number;
  // v5 links never have an embedded media key or a native path.
  pcmLink?: PcmLink;
  duration?: number;
}
interface Snapshot {project: TimelineProject; sources: RecoverySource[]; savedAt: string}

const maxPcmBytes = 256 * 1024 * 1024;
// Source IDs can be renamed or reused by another project. Only the same
// immutable AudioBuffer proves identity, including across Undo and Redo.
const savedMedia = new WeakMap<AudioBuffer, string>();

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Preserve v1–4 stores. Older readers would interpret a file link
    // as a legacy audio key and could play unrelated media under its ID.
    const request = indexedDB.open('crispaudio-recovery', 5);
    request.onupgradeneeded = () => {
      for (const store of ['audio', 'snapshot']) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Recovery transaction aborted'));
  });
}

function supported(channels: number, rate: number) {
  return (channels === 1 || channels === 2) && Number.isInteger(rate) && rate >= 8000 && rate <= 192000;
}

/** Keep a single immutable WAV for the existing IndexedDB schema. Copy each
 * borrowed block into its own Blob before the encoder reuses its storage. */
export async function recoveryWav(buffer: AudioBuffer): Promise<Blob> {
  const {length, numberOfChannels, sampleRate} = buffer;
  if (!supported(numberOfChannels, sampleRate) || 56 + length * numberOfChannels * 4 <= 1024 * 1024) {
    return encodeSourceBufferWav(buffer);
  }
  const parts: Blob[] = [];
  const signal = new AbortController().signal;
  for await (const block of sourceWavBlocks(buffer, signal, 'borrowed')) {
    parts.push(new Blob([block]));
  }
  return new Blob(parts, {type: 'audio/wav'});
}

async function stage(db: IDBDatabase, buffer: AudioBuffer) {
  const previous = savedMedia.get(buffer);
  if (previous && await result(db.transaction('audio').objectStore('audio').getKey(previous)) !== undefined) {
    return previous;
  }
  if (buffer.length * buffer.numberOfChannels * 4 > maxPcmBytes) {
    throw new Error('Recovery cache: save long recordings as a linked desktop project');
  }
  // A replacement must never overwrite audio used by the published snapshot.
  const key = crypto.randomUUID();
  const blob = await recoveryWav(buffer);
  const tx = db.transaction('audio', 'readwrite');
  tx.objectStore('audio').add(blob, key);
  await transactionDone(tx);
  savedMedia.set(buffer, key);
  return key;
}

export async function cacheRecovery(project: TimelineProject, sources: Map<string, AudioSource>): Promise<void> {
  if (!validProjectNativeEffects(project) || !validMixVersions(project)) {
    throw new Error('Invalid native effect rack or mix versions');
  }
  validateFrozenProjectAudio(project, sources);
  const db = await database();
  try {
    const metadata: RecoverySource[] = [];
    const keys = new Map<AudioBuffer, string>();
    for (const id of projectSourceIds(project)) {
      const source = sources.get(id);
      if (!source) throw new Error('Recovery: missing audio source');
      const {name, provenance} = source;
      const path = '__TAURI_INTERNALS__' in window ? source.filePath : undefined;
      if (source.regions) {
        metadata.push({id, name, pcmLink: pcmLink(source), duration: source.duration,
          sampleRate: source.sampleRate, channels: source.channels});
      } else if (path) {
        metadata.push({id, name, path, sampleRate: source.sampleRate, channels: source.channels, provenance});
      } else {
        const {buffer} = source;
        if (!buffer) throw new Error('Recovery: missing audio buffer');
        const mediaId = keys.get(buffer) ?? await stage(db, buffer);
        keys.set(buffer, mediaId);
        metadata.push({id, name, mediaId, frames: buffer.length, sampleRate: buffer.sampleRate,
          channels: buffer.numberOfChannels, provenance});
      }
    }
    // Check all staged keys in the publication transaction. A concurrent
    // tab's cleanup during encoding must not leave a dangling snapshot.
    const retained = new Set(keys.values());
    const tx = db.transaction(['audio', 'snapshot'], 'readwrite');
    tx.objectStore('snapshot').put({project, sources: metadata, savedAt: new Date().toISOString()} satisfies Snapshot, 'latest');
    const audio = tx.objectStore('audio');
    const cursor = audio.openKeyCursor();
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (entry) {
        if (typeof entry.key !== 'string' || !retained.delete(entry.key)) audio.delete(entry.key);
        entry.continue();
      } else if (retained.size) tx.abort();
    };
    await transactionDone(tx);
    localStorage.setItem('crispaudio-recovery-ready', '1');
  } finally {
    db.close();
  }
}

// Capture immutable Blob handles in the same read transaction as the
// snapshot. A new publication can then reclaim old keys while we decode.
async function readSnapshot(db: IDBDatabase) {
  const tx = db.transaction(['snapshot', 'audio']);
  const snapshot: Snapshot | undefined = await result(tx.objectStore('snapshot').get('latest'));
  if (!snapshot) throw new Error('No recoverable arrangement');
  if (!validProjectNativeEffects(snapshot.project) || !validMixVersions(snapshot.project)) {
    throw new Error('Invalid recovered native effect rack or mix versions');
  }
  const ids = new Set(snapshot.sources.map(s => s.id));
  if (ids.size !== snapshot.sources.length || [...projectSourceIds(snapshot.project)].some(id => !ids.has(id))) {
    throw new Error('Invalid recovery source list');
  }
  const keys = new Set<string>();
  for (const source of snapshot.sources) {
    if (source.mediaId !== undefined && (source.path || !source.mediaId || typeof source.mediaId !== 'string')) {
      throw new Error('Invalid recovery media reference');
    }
    if (!source.path && source.pcmLink === undefined) keys.add(source.mediaId ?? source.id);
  }
  const media = new Map<string, Blob>();
  await Promise.all([...keys].map(async key => {
    const blob: Blob | undefined = await result(tx.objectStore('audio').get(key));
    if (!blob) throw new Error('Recovery media is missing');
    if (blob.size > maxPcmBytes + 56) throw new Error('Recovery WAV exceeds cache limit');
    media.set(key, blob);
  }));
  return {snapshot, media};
}

// Recognize older Float32 WAVs before selecting a decoder. Verify that an
// unsupported layout in the metadata is real before reading a whole Blob.
async function directDecode(source: RecoverySource, blob: Blob) {
  if (source.mediaId !== undefined) {
    if (!source.frames || blob.size !== 56 + source.frames * source.channels * 4) {
      throw new Error('Recovery WAV size mismatch');
    }
    if (supported(source.channels, source.sampleRate)) return true;
  }
  if (blob.size < 36) return false;
  const view = new DataView(await blob.slice(0, 36).arrayBuffer());
  const float = view.getUint32(12) === 0x666d7420 && view.getUint16(20, true) === 3 && view.getUint16(34, true) === 32;
  if (!float && source.mediaId === undefined) return false;
  if (!float || view.getUint16(22, true) !== source.channels || view.getUint32(24, true) !== Math.trunc(source.sampleRate)) {
    throw new Error('Recovery WAV format mismatch');
  }
  return supported(source.channels, source.sampleRate);
}

async function restoreBuffer(ctx: BaseAudioContext, source: RecoverySource, blob: Blob | undefined, signal: AbortSignal) {
  let bytes: ArrayBuffer;
  if (blob) {
    if (await directDecode(source, blob)) {
      const wav = await inspectPcmWav(blob, signal, false);
      if (wav.codec !== 3 || wav.bits !== 32 || wav.sampleRate !== source.sampleRate ||
          wav.channels !== source.channels || (source.mediaId !== undefined && wav.frames !== source.frames)) {
        throw new Error('Recovery WAV format mismatch');
      }
      return wav.decode(signal);
    }
    signal.throwIfAborted();
    bytes = await blob.arrayBuffer();
  } else {
    if (!source.path) throw new Error('Recovery media is missing');
    const {readFile} = await import('@tauri-apps/plugin-fs');
    const file = await readFile(source.path);
    bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  }
  signal.throwIfAborted();
  const decoder = ctx.sampleRate !== source.sampleRate ? new OfflineAudioContext(source.channels, 1, source.sampleRate) : ctx;
  return decoder.decodeAudioData(bytes);
}

export async function loadRecovery(ctx: BaseAudioContext, signal = new AbortController().signal, locatePcm?: LocatePcm) {
  signal.throwIfAborted();
  const db = await database();
  const {snapshot, media} = await readSnapshot(db).finally(() => db.close());
  const links = await restorePcmLinks(snapshot.sources, signal, locatePcm);
  const sources = new Map<string, AudioSource>();
  const decoded = new Map<string, AudioSource>();
  for (const source of snapshot.sources) {
    signal.throwIfAborted();
    if (source.pcmLink) {
      sources.set(source.id, links.get(source.id)!);
      continue;
    }
    const key = source.path ? undefined : source.mediaId ?? source.id;
    let audio = key === undefined ? undefined : decoded.get(key);
    if (!audio) {
      const buffer = await restoreBuffer(ctx, source, key === undefined ? undefined : media.get(key), signal);
      audio = await prepareDecodedAudio(buffer, {name: source.name, filePath: source.path}, signal);
      if (key !== undefined) decoded.set(key, audio);
      if (source.mediaId !== undefined) savedMedia.set(buffer, source.mediaId);
    }
    if (source.mediaId !== undefined && (audio.sampleRate !== source.sampleRate ||
        audio.channels !== source.channels || audio.buffer?.length !== source.frames)) {
      throw new Error('Recovery WAV format mismatch');
    }
    sources.set(source.id, {...audio, id: source.id, name: source.name, provenance: source.provenance});
  }
  signal.throwIfAborted();
  validateFrozenProjectAudio(snapshot.project, sources);
  return {project: snapshot.project, sources};
}
