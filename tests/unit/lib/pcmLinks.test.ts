import {Blob as NodeBlob} from 'node:buffer';
import {createHash, webcrypto} from 'node:crypto';
import {IDBFactory} from 'fake-indexeddb';
import {fireEvent, screen} from '@testing-library/dom';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import i18n, {i18nReady} from '../../../src/i18n';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {restoreAutosave, restoreAutosaveAudio} from '../../../src/hooks/useAutosave';
import {pcmPeaks, requiredPcmIdentity} from '../../../src/lib/pcmPeaks';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';
import {cacheRecovery, loadRecovery} from '../../../src/lib/recovery';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import {useProjectStore} from '../../../src/stores/projectStore';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

beforeEach(async () => {
  await i18nReady;
  await i18n.changeLanguage('en');
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useProjectStore.setState(useProjectStore.getInitialState());
});

const signal = new AbortController().signal;
const rate = 48000;
const frames = 131072 + 9;
const name = 'Interview.wav';
function media(tail = -.875, sampleRate = rate) {
  const buffer = new AudioBuffer({length: frames, numberOfChannels: 2, sampleRate});
  buffer.getChannelData(0)[0] = 1.5;
  buffer.getChannelData(1)[frames - 1] = tail;
  const bytes = encodeAudioBufferToWav(buffer, 32, true);
  const file = new Blob([bytes]);
  vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('whole file read'));
  const slice = vi.spyOn(file, 'slice');
  return {bytes, file, slice};
}

async function fixture() {
  const {bytes, file, slice} = media();
  const wav = await inspectPcmWav(file, signal);
  const peaks = await pcmPeaks(wav, signal, undefined, true);
  const source = fileAudioSource(name, pcmRegions(wav), peaks);
  const {state, clip} = recallFixture();
  const sources = new Map<string, AudioSource>([['a', {...source, id: 'a'}], ['b', {...source, id: 'b', name: 'Duplicate'}]]);
  const project: TimelineProject = {...state.project, tracks: [{
    ...state.project.tracks[0],
    segments: ['a', 'b'].map((id, i) => ({...clip, sourceEdit: undefined, id, sourceId: id,
      sourceOffset: (frames - 480) / rate, duration: 480 / rate, startTime: i})),
  }]};
  const ctx = {sampleRate: rate, decodeAudioData: vi.fn().mockRejectedValue(new Error('full decode'))} as unknown as BaseAudioContext;
  slice.mockClear();
  return {bytes, file, slice, sources, project, ctx};
}

it('links all interleaved PCM bytes, saves no samples and opens renamed aliases with a single bounded pass', async () => {
  const {bytes, slice, project, sources, ctx} = await fixture();
  const payload = Buffer.from(bytes, 56);
  const hash = (data: Buffer) => createHash('sha256').update(data).digest();
  const expected = hash(Buffer.concat([hash(payload.subarray(0, 1048576)), hash(payload.subarray(1048576))]));
  expect(() => serializeProject(project, sources)).toThrow('Save it as a linked project');
  const json = serializeProject(project, sources, 'hybrid');
  expect(serializeProject(project, sources, 'linked')).toEqual(json);
  expect(slice).not.toHaveBeenCalled();
  const doc = JSON.parse(json);
  expect(doc.version).toBe(6);
  expect(doc.sources[0]).toEqual({id: 'a', name, sampleRate: rate, channels: 2, duration: frames / rate,
    pcmLink: {frames, codec: 3, bits: 32, sha256: expected.toString('hex')}});
  const copy = media();
  Object.assign(copy.file, {name: 'renamed.wav'});
  const locate = vi.fn(async () => copy.file);
  const loaded = await deserializeProject(json, ctx, undefined, locate);
  expect(locate).toHaveBeenCalledTimes(1);
  expect(locate).toHaveBeenCalledWith(name, expect.anything());
  expect(copy.slice.mock.calls.slice(-2)).toEqual([[56, 56 + 1048576], [56 + 1048576, bytes.byteLength]]);
  const a = loaded.sources.get('a')!, b = loaded.sources.get('b')!;
  expect(a.regions).toBe(b.regions);
  expect(a.buffer).toBeUndefined();
  expect(b.name).toBe('Duplicate');
  expect(loaded.project).toEqual(project);
  const last = await a.regions!.buffer(frames - 1, 1, signal);
  expect(last.getChannelData(1)[0]).toBe(-.875);
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
  expect(serializeProject(loaded.project, loaded.sources, 'hybrid')).toBe(json);
});

it('requires the original right-channel tail, rejects a changed clock and supports missing-file cancellation', async () => {
  const {project, sources, ctx} = await fixture();
  const json = serializeProject(project, sources, 'hybrid');
  const changed = media(.5);
  await expect(deserializeProject(json, ctx, undefined, async () => changed.file)).rejects.toThrow('does not match');
  expect(changed.slice.mock.calls.at(-1)?.[1]).toBe(changed.file.size);
  const clock = media(-.875, 44100);
  await expect(deserializeProject(json, ctx, undefined, async () => clock.file)).rejects.toThrow('does not match');
  expect(clock.slice.mock.calls.every(([, end]) => end! <= 56)).toBe(true);
  await expect(deserializeProject(json, ctx, undefined, async () => null)).rejects.toThrow(name);
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
});

it('rejects incomplete, duplicate, downgraded and conflicting documents before selecting a file', async () => {
  const {project, sources, ctx} = await fixture();
  const doc = JSON.parse(serializeProject(project, sources, 'linked'));
  const [first, second] = doc.sources;
  const locate = vi.fn(async () => null);
  for (const bad of [
    {...doc, version: 5}, {...doc, sources: [first]}, {...doc, sources: [first, second, second]},
    ...[{path: '/external'}, {wav: 'FAKE'}, {duration: 99}, {pcmLink: null},
      {pcmLink: {...second.pcmLink, sha256: 'wrong'}}].map(patch =>
        ({...doc, sources: [first, {...second, ...patch}]})),
  ]) {
    await expect(deserializeProject(JSON.stringify(bad), ctx, undefined, locate)).rejects.toThrow();
  }
  expect(locate).not.toHaveBeenCalled();
  project.tracks[0].segments[0].duration += 1 / rate;
  expect(() => serializeProject(project, sources, 'hybrid')).toThrow('outside linked recording');
});

it('verifies identity without a peak database and never marks a cancelled scan complete', async () => {
  vi.stubGlobal('indexedDB', undefined);
  const {file} = media();
  const wav = await inspectPcmWav(file, signal);
  const cancel = new AbortController();
  await expect(pcmPeaks(wav, cancel.signal, () => cancel.abort(), true)).rejects.toMatchObject({name: 'AbortError'});
  expect(() => requiredPcmIdentity(wav)).toThrow('pcmRegion.noIdentity');
  await pcmPeaks(wav, signal, undefined, true);
  expect(requiredPcmIdentity(wav)).toMatch(/^[0-9a-f]{64}$/);
});

it('embeds a resident take in hybrid mode and fails the whole load if that take cannot be decoded', async () => {
  const {file, project, sources, ctx} = await fixture();
  const {source} = recallFixture();
  project.tracks[0].segments[0].sourceOffset = 0;
  sources.set('a', {...source, id: 'a'});
  const json = serializeProject(project, sources, 'hybrid');
  expect(JSON.parse(json).sources[0].wav).toBeTruthy();
  expect(JSON.parse(serializeProject(project, sources, 'linked')).sources[0].path).toBe(source.filePath);
  await expect(deserializeProject(json, ctx, undefined, async () => file)).rejects.toThrow('Cannot load project audio');
  vi.mocked(ctx.decodeAudioData).mockResolvedValueOnce(source.buffer!);
  const loaded = await deserializeProject(json, ctx, undefined, async () => file);
  expect([...loaded.sources.keys()]).toEqual(['a', 'b']);
  expect(loaded.sources.get('a')!.buffer).toBe(source.buffer);
  expect(loaded.sources.get('b')!.regions).toBeDefined();
});

it('publishes only links in recovery v5, keeps the last snapshot on failure and restores aliases once', async () => {
  const {file, project, sources, ctx, slice} = await fixture();
  await cacheRecovery(project, sources);
  const db = await new Promise<IDBDatabase>(resolve => {
    const req = indexedDB.open('crispaudio-recovery');
    req.onsuccess = () => resolve(req.result);
  });
  expect(db.version).toBe(5);
  const count = await new Promise<number>(resolve => {
    const req = db.transaction('audio').objectStore('audio').count();
    req.onsuccess = () => resolve(req.result);
  });
  db.close();
  expect(count).toBe(0);
  expect(slice).not.toHaveBeenCalled();
  const unscanned = await inspectPcmWav(file, signal);
  sources.set('b', {...fileAudioSource(name, pcmRegions(unscanned), sources.get('a')!.peaks), id: 'b'});
  await expect(cacheRecovery({...project, id: 'broken'}, sources)).rejects.toThrow('pcmRegion.noIdentity');
  await expect(loadRecovery(ctx, signal, async () => media(.5).file)).rejects.toThrow('does not match');
  const locate = vi.fn(async () => file);
  const restored = await loadRecovery(ctx, signal, locate);
  expect(restored.project.id).toBe(project.id);
  expect(locate).toHaveBeenCalledTimes(1);
  expect(restored.sources.get('a')!.regions).toBe(restored.sources.get('b')!.regions);
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
});

it('keeps recovery atomic through a wrong-file retry and a cancellation in the actual picker', async () => {
  const {file, project, sources, ctx} = await fixture();
  await cacheRecovery(project, sources);
  const before = useProjectStore.getState().project;
  localStorage.setItem('crispaudio-autosave', JSON.stringify({project, needsRelink: true}));
  expect(restoreAutosave()).toBe(false);
  const cancelled = restoreAutosaveAudio(ctx);
  const dialog = await screen.findByRole('dialog', {name: 'Locate missing media'});
  const rejected = expect(cancelled).rejects.toThrow(name);
  fireEvent.click(screen.getByText('Cancel'));
  await rejected;
  expect(dialog.isConnected).toBe(false);
  expect(useProjectStore.getState().project).toBe(before);
  const restore = restoreAutosaveAudio(ctx);
  const input = await screen.findByLabelText(/Select the original WAV/);
  fireEvent.change(input, {target: {files: [media(.5).file]}});
  expect(await screen.findByRole('alert')).toHaveTextContent('does not match');
  expect(useProjectStore.getState().project).toBe(before);
  fireEvent.change(input, {target: {files: [file]}});
  await restore;
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(useProjectStore.getState().project.id).toBe(project.id);
  expect(useProjectStore.getState().sources.get('a')!.regions).toBeDefined();
});
