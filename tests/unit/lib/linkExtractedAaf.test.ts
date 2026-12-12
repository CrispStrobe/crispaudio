import {File as NodeFile} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {fromAaf} from '../../../src/lib/interchange/aaf';
import {largeExtractedAaf, linkExtractedAaf} from '../../../src/lib/interchange/linkExtractedAaf';
import {assembleCutImport} from '../../../src/lib/interchange/stageMedia';
import {pcmLink} from '../../../src/lib/pcmLinks';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';
import type {AudioSource} from '../../../src/types/audio';
import {extractedAaf} from '../../fixtures/extractedAaf';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

const signal = new AbortController().signal;
const replace = (bytes: Uint8Array, name: string) => new NodeFile([bytes], name) as unknown as File;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('indexedDB', undefined);
});
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it('verifies reversed files at their own rates and integer depths with a single bounded PCM pass', async () => {
  const {edit, files} = extractedAaf();
  const progress = vi.fn(), reads = files.map(f => vi.spyOn(f, 'slice'));
  const whole = files.map(f => vi.spyOn(f, 'arrayBuffer'));
  const staged = await linkExtractedAaf(edit, [...files].reverse(), signal, progress);
  expect(progress).toHaveBeenLastCalledWith(1);
  const fractions = progress.mock.calls.map(([n]) => n);
  expect(fractions[0]).toBeGreaterThan(0);
  expect(fractions[0]).toBeLessThan(1);
  expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
  for (const [i, file] of files.entries()) {
    const src = edit.sources[i], link = edit.pcmLinks![i];
    expect(whole[i]).not.toHaveBeenCalled();
    const requests = reads[i].mock.calls.filter(([a]) => a! >= 44);
    const lengths = requests.map(([a, b]) => b! - a!);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(1024 * 1024);
    expect(lengths.reduce((s, n) => s + n)).toBe(src.frames * src.channels * link.bits / 8);
    const item = staged.get(String(i));
    if (item?.kind !== 'Audio') throw Error('Missing audio');
    expect(pcmLink(item.source)).toEqual(link);
    expect(item.source.name).toBe(file.name);
    expect(item.source.filePath).toBeUndefined();
    expect(item.source.buffer).toBeUndefined();
    const end = await item.source.regions!.buffer(src.frames - 1, 1, signal);
    expect(end.getChannelData(src.channels - 1)[0]).toBe(-.5);
  }
});

it('shares an eight-page cache across the extracted batch and after a linked v6 reopen', async () => {
  const {files, edit} = extractedAaf(9, 3001);
  const staged = await linkExtractedAaf(edit, files, signal);
  const project = {...recallFixture().state.project, tracks: [], duration: 0};
  const result = assembleCutImport({project, sources: new Map(), bindings: new Map(), cuts: fromAaf(edit, ''), staged}, false);
  async function evicts(sources: Map<string, AudioSource>) {
    const list = [...sources.values()].map(s => s.regions!);
    const read = vi.spyOn(list[0].wav, 'readFrames');
    for (const [i, item] of list.entries()) {
      expect((await item.buffer(0, 1, signal)).getChannelData(0)[0]).toBe((32 + i) / 128);
    }
    await list[0].buffer(0, 1, signal);
    await list[0].buffer(1, 1, signal);
    expect(read).toHaveBeenCalledTimes(2);
  }
  await evicts(result.sources);
  const text = serializeProject(result.project, result.sources, 'linked');
  expect(text).not.toMatch(/file:|Radio-PCM|"wav":|"path":/);
  expect(JSON.parse(text).version).toBe(6);
  const loaded = await deserializeProject(text, {} as BaseAudioContext, undefined,
    async name => files.find(f => f.name === name) ?? null);
  expect(serializeProject(loaded.project, loaded.sources, 'linked')).toBe(text);
  await evicts(loaded.sources);
});

it('refuses duplicate, wrong, missing and noncanonical names without reading any audio', async () => {
  const {edit, files, bytes} = extractedAaf(2);
  const reads = files.map(f => vi.spyOn(f, 'slice'));
  for (const selection of [files.slice(1), [files[0], files[0]], [...files, files[0]],
    [files[0], replace(bytes[1], '0002.WAV')], [files[0], replace(bytes[1], 'other/0002.wav')]]) {
    await expect(linkExtractedAaf(edit, selection, signal)).rejects.toThrow('otio.aafLinkError');
  }
  edit.sources[1].url = edit.sources[0].url;
  await expect(linkExtractedAaf(edit, files, signal)).rejects.toThrow('otio.aafLinkError');
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

it('checks all headers before reading PCM and rejects a changed final sample of the last file', async () => {
  const {edit, files, bytes} = extractedAaf();
  const slice = vi.spyOn(files[0], 'slice');
  edit.sources[2].rate = 32000;
  await expect(linkExtractedAaf(edit, files, signal)).rejects.toThrow('otio.aafLinkError');
  expect(slice.mock.calls.every(([, end]) => end! <= 44)).toBe(true);
  edit.sources[2].rate = 48000;
  const progress = vi.fn();
  bytes[2][bytes[2].length - 1] ^= 1;
  files[2] = replace(bytes[2], files[2].name);
  await expect(linkExtractedAaf(edit, files, signal, progress)).rejects.toThrow('otio.aafLinkError');
  expect(progress).not.toHaveBeenCalledWith(1);
});

it('blocks an absent or malformed extraction digest, high-rate links and missing Web Crypto before opening files', async () => {
  const {edit, files} = extractedAaf(1);
  const read = vi.spyOn(files[0], 'slice');
  await expect(linkExtractedAaf({...edit, pcmLinks: undefined}, files, signal)).rejects.toThrow('otio.aafLinkError');
  edit.sources[0].rate = 384000;
  await expect(linkExtractedAaf(edit, files, signal)).rejects.toThrow('otio.aafLinkError');
  edit.sources[0].rate = 48000;
  edit.pcmLinks![0].sha256 = 'malformed';
  await expect(linkExtractedAaf(edit, files, signal)).rejects.toThrow('otio.aafLinkError');
  vi.stubGlobal('crypto', {});
  await expect(linkExtractedAaf(edit, files, signal)).rejects.toThrow('pcmRegion.noIdentity');
  expect(read).not.toHaveBeenCalled();
});

it('stops immediately during a page scan and never exposes a partial batch', async () => {
  const {edit, files} = extractedAaf();
  const controller = new AbortController();
  const read = vi.spyOn(files[1], 'slice');
  await expect(linkExtractedAaf(edit, files, controller.signal, () => controller.abort()))
    .rejects.toMatchObject({name: 'AbortError'});
  expect(read.mock.calls.every(([, end]) => end! <= 44)).toBe(true);
});

it('uses the aggregate decoded size even for PCM16 and includes the exact 128 MiB boundary', () => {
  const {edit} = extractedAaf(2, 100);
  edit.sources.forEach(s => {s.frames = 2 ** 24;});
  expect(largeExtractedAaf(edit)).toBe(false);
  edit.sources[1].frames++;
  expect(largeExtractedAaf(edit)).toBe(true);
});
