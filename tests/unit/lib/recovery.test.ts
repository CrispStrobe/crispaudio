import {Blob as NodeBlob} from 'node:buffer';
import {IDBFactory} from 'fake-indexeddb';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {readFile} from '@tauri-apps/plugin-fs';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {cacheRecovery, loadRecovery} from '../../../src/lib/recovery';
import {encodeSourceBufferWav} from '../../../src/lib/wavExport';

vi.mock('@tauri-apps/plugin-fs', () => ({readFile: vi.fn()}));
vi.mock('../../../src/lib/wavExport', () => ({encodeSourceBufferWav: vi.fn()}));

function encode(buffer: AudioBuffer) {
  return new Blob([encodeAudioBufferToWav(buffer, 32, true)], {type: 'audio/wav'});
}
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  // The Node structured clone used by fake-indexeddb supports Node Blobs.
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.mocked(encodeSourceBufferWav).mockReset().mockImplementation(async buffer => encode(buffer));
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

function recording(length = 512, numberOfChannels = 2, sampleRate = 44100) {
  const buffer = new AudioBuffer({length, numberOfChannels, sampleRate});
  buffer.getChannelData(0).set([0, 1.5, -1.125]);
  buffer.getChannelData(numberOfChannels - 1)[length - 1] = -1.875;
  return buffer;
}

function session(...items: [string, AudioBuffer, string?][]) {
  const sources = new Map<string, AudioSource>();
  const segments = items.map(([id, buffer, filePath], i) => {
    sources.set(id, {id, name: 'Take ' + id, filePath, buffer,
      sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels, duration: buffer.duration,
      provenance: {path: 'recorder', offset: i, rate: 1},
      peaks: {min: new Float32Array(), max: new Float32Array()}});
    return {id: 'clip' + i, sourceId: id, duration: buffer.duration, sourceOffset: 0};
  });
  const project = {id: 'fixture', tracks: [{id: 'track', segments}], sampleRate: 48000} as TimelineProject;
  return {project, sources};
}
function context(sampleRate = 48000) {
  return {sampleRate, decodeAudioData: vi.fn().mockRejectedValue(new Error('unexpected full decode'))} as unknown as BaseAudioContext;
}

const dbName = 'crispaudio-recovery';
function wait<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function write(change: (audio: IDBObjectStore, snapshot: IDBObjectStore) => void, version?: number) {
  const open = indexedDB.open(dbName, version);
  open.onupgradeneeded = () => {
    open.result.createObjectStore('audio');
    open.result.createObjectStore('snapshot');
  };
  const db = await wait(open);
  const tx = db.transaction(['audio', 'snapshot'], 'readwrite');
  change(tx.objectStore('audio'), tx.objectStore('snapshot'));
  db.close();
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
async function persisted() {
  const db = await wait(indexedDB.open(dbName));
  const tx = db.transaction(['audio', 'snapshot']);
  const [keys, latest] = await Promise.all([
    wait(tx.objectStore('audio').getAllKeys()),
    wait(tx.objectStore('snapshot').get('latest')),
  ]);
  db.close();
  return {keys, latest, version: db.version};
}

it('encodes, decodes and scans one immutable WAV for two aliases and retains it after renaming', async () => {
  const original = recording();
  const a = session(['a', original], ['b', original]);
  await cacheRecovery(a.project, a.sources);
  const {keys, latest} = await persisted();
  expect(keys).toHaveLength(1);
  expect(latest.sources.map((s: {mediaId: string}) => s.mediaId)).toEqual([keys[0], keys[0]]);
  const ctx = context();
  const loaded = await loadRecovery(ctx);
  const first = loaded.sources.get('a')!, second = loaded.sources.get('b')!;
  expect(first.name).toBe('Take a');
  expect(second.name).toBe('Take b');
  expect(second.provenance?.offset).toBe(1);
  expect(first.buffer).toBe(second.buffer);
  expect(first.peaks).toBe(second.peaks);
  expect(first.buffer).not.toBe(original);
  expect(first.buffer.sampleRate).toBe(44100);
  expect(first.buffer.getChannelData(1)).toEqual(original.getChannelData(1));
  expect(Math.max(...first.peaks.max)).toBe(1.5);
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
  for (const buffer of [original, first.buffer]) {
    const renamed = session(['c', buffer]);
    await cacheRecovery(renamed.project, renamed.sources);
    expect((await persisted()).keys).toEqual(keys);
    expect([...(await loadRecovery(ctx)).sources.keys()]).toEqual(['c']);
  }
  expect(encodeSourceBufferWav).toHaveBeenCalledTimes(1);
});

it('does not confuse a reused source ID with previous media or a reclaimed key during Undo', async () => {
  const first = recording(), second = recording();
  second.getChannelData(0)[0] = .75;
  for (const buffer of [first, second, first]) {
    const s = session(['same-id', buffer]);
    await cacheRecovery(s.project, s.sources);
    const reloaded = await loadRecovery(context());
    expect(reloaded.sources.get('same-id')!.buffer.getChannelData(0)[0]).toBe(buffer.getChannelData(0)[0]);
    expect((await persisted()).keys).toHaveLength(1);
  }
  expect(encodeSourceBufferWav).toHaveBeenCalledTimes(3);
});

it('preserves the preceding snapshot after a later encoding fails, then reclaims uncommitted media', async () => {
  const initial = session(['a', recording()]);
  await cacheRecovery(initial.project, initial.sources);
  const before = await persisted();
  const replacement = recording(), broken = recording();
  replacement.getChannelData(0)[0] = .5;
  broken.getChannelData(0)[0] = NaN;
  const next = session(['a', replacement], ['b', broken]);
  await expect(cacheRecovery(next.project, next.sources)).rejects.toThrow('Non-finite');
  expect((await persisted()).latest).toEqual(before.latest);
  expect((await loadRecovery(context())).sources.get('a')!.buffer.getChannelData(0)[0]).toBe(0);
  await cacheRecovery(initial.project, initial.sources);
  expect((await persisted()).keys).toEqual(before.keys);
});

it('aborts publication if another transaction reclaimed a required key during encoding', async () => {
  const first = recording(), other = recording();
  const initial = session(['a', first]);
  await cacheRecovery(initial.project, initial.sources);
  const concurrent = session(['other', other]);
  vi.mocked(encodeSourceBufferWav).mockImplementationOnce(async buffer => {
    await cacheRecovery(concurrent.project, concurrent.sources);
    return encode(buffer);
  });
  const competing = session(['a', first], ['b', recording()]);
  await expect(cacheRecovery(competing.project, competing.sources)).rejects.toThrow('transaction aborted');
  expect([...(await loadRecovery(context())).sources.keys()]).toEqual(['other']);
});

it.each([1, 2, 3, 4])('migrates v%i, reads only bounded slices and preserves the last stereo sample', async version => {
  const original = recording(262145);
  const {project} = session(['old', original]);
  await write((audio, snapshot) => {
    const entry = {id: 'old', name: 'Original', sampleRate: 44100, channels: 2};
    if (version === 4) {
      const shared = {...entry, mediaId: 'one-wav', frames: original.length};
      audio.put(encode(original), shared.mediaId);
      snapshot.put({project, sources: [shared, {...shared, id: 'alias'}]}, 'latest');
    } else {
      audio.put(encode(original), 'old');
      snapshot.put({project, sources: [entry]}, 'latest');
    }
  }, version);
  const calls = vi.spyOn(Blob.prototype, 'arrayBuffer');
  const loaded = await loadRecovery(context());
  const sizes = calls.mock.contexts.map(blob => blob.size);
  expect(Math.max(...sizes)).toBe(1024 * 1024);
  expect(sizes.slice(-3)).toEqual([1024 * 1024, 1024 * 1024, 8]);
  expect(loaded.sources.get('old')!.buffer.getChannelData(1).at(-1)).toBe(-1.875);
  if (version === 4) expect(loaded.sources.get('alias')!.buffer).toBe(loaded.sources.get('old')!.buffer);
  expect((await persisted()).version).toBe(5);
  await expect(wait(indexedDB.open(dbName, 4))).rejects.toMatchObject({name: 'VersionError'});
});

it.each(['missing', 'corrupt', 'rate', 'alias', 'length', 'format', 'low rate', 'linked'])('rejects %s cached media without retrying a full decode', async reason => {
  const buffer = recording(), s = session(['a', buffer], ['b', buffer]);
  await cacheRecovery(s.project, s.sources);
  const {keys, latest} = await persisted();
  await write((audio, snapshot) => {
    if (reason === 'missing') audio.delete(keys[0]);
    if (reason === 'rate') latest.sources[0].sampleRate = 48000;
    if (reason === 'low rate') latest.sources[0].sampleRate = 4000;
    if (reason === 'linked') latest.sources[0].path = '/other.wav';
    if (reason === 'length') latest.sources[0].frames--;
    if (reason === 'alias') latest.sources[1].channels = 1;
    if (reason === 'corrupt') {
      const bad = encodeAudioBufferToWav(buffer, 32, true);
      new DataView(bad).setFloat32(bad.byteLength - 4, Infinity, true);
      audio.put(new Blob([bad]), keys[0]);
    }
    if (reason === 'format') audio.put(new Blob([encodeAudioBufferToWav(buffer, 32)]), keys[0]);
    snapshot.put(latest, 'latest');
  });
  const ctx = context();
  await expect(loadRecovery(ctx)).rejects.toThrow();
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
});

it('stops between blocks when cancelled and never retries a full decode', async () => {
  const buffer = recording(262145), controller = new AbortController();
  const {project} = session(['old', buffer]);
  await write((audio, snapshot) => {
    audio.put(encode(buffer), 'old');
    snapshot.put({project, sources: [{id: 'old', name: 'Original', sampleRate: 44100, channels: 2}]}, 'latest');
  }, 3);
  const read = Blob.prototype.arrayBuffer;
  const spy = vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function(this: Blob) {
    if (this.size === 1024 * 1024) controller.abort();
    return read.call(this);
  });
  const ctx = context();
  await expect(loadRecovery(ctx, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(spy.mock.contexts.filter(blob => blob.size === 1024 * 1024)).toHaveLength(1);
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
});

it('retains ordinary decoding for a legacy integer WAV, multichannel media and linked desktop paths', async () => {
  const buffer = recording(500, 1, 48000), wav = encodeAudioBufferToWav(buffer, 16);
  const {project} = session(['legacy', buffer]);
  await write((audio, snapshot) => {
    audio.put(new Blob([wav]), 'legacy');
    snapshot.put({project, sources: [{id: 'legacy', name: 'Old PCM', sampleRate: 48000, channels: 1}]}, 'latest');
  }, 3);
  const ctx = context();
  const decoder = vi.mocked(ctx.decodeAudioData).mockResolvedValue(buffer);
  await loadRecovery(ctx);
  expect(decoder).toHaveBeenCalledWith(wav);
  const multi = recording(500, 3, 48000);
  const s = session(['linked', buffer, '/external.wav'], ['multi', multi]);
  Object.assign(window, {__TAURI_INTERNALS__: {}});
  vi.mocked(readFile).mockResolvedValue(new Uint8Array(wav));
  decoder.mockResolvedValueOnce(buffer).mockResolvedValueOnce(multi);
  await cacheRecovery(s.project, s.sources);
  expect((await persisted()).keys).toHaveLength(1);
  const loaded = await loadRecovery(ctx);
  expect(loaded.sources.get('linked')?.filePath).toBe('/external.wav');
  expect(loaded.sources.get('multi')?.buffer.numberOfChannels).toBe(3);
  expect(decoder).toHaveBeenCalledTimes(3);
  expect(readFile).toHaveBeenCalledWith('/external.wav');
});
