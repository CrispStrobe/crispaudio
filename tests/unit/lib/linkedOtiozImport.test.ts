import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {fireEvent, screen} from '@testing-library/dom';
import {IDBFactory} from 'fake-indexeddb';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import i18n, {i18nReady} from '../../../src/i18n';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {verifySpeedExport} from '../../../src/lib/interchange/otioSpeed';
import {reviewOtioz} from '../../../src/lib/interchange/otioz';
import {otiozZip} from '../../../src/lib/interchange/otiozZip';
import {readOtioz} from '../../../src/lib/interchange/readOtioz';
import {assembleCutImport, assembleTimedCutImport} from '../../../src/lib/interchange/stageMedia';
import {cacheRecovery, loadRecovery} from '../../../src/lib/recovery';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';
import {useProjectStore} from '../../../src/stores/projectStore';
import {linkedArchive} from '../../fixtures/linkedArchive';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';

const signal = new AbortController().signal;
beforeEach(async () => {
  await i18nReady;
  await i18n.changeLanguage('en');
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => vi.unstubAllGlobals());

it('auto-links over 64 MiB, makes one PCM pass and shares one LRU across ZIP64 recordings and aliases', async () => {
  const {file, reads, frames, pcm, pcmEnd} = linkedArchive();
  const progress: number[] = [];
  const allocate = vi.fn();
  vi.stubGlobal('AudioBuffer', allocate);
  const {archive, staged} = await readOtioz(file, 'de', signal, n => progress.push(n));
  expect(allocate).not.toHaveBeenCalled();
  expect(archive).toMatchObject({linked: true, bytes: file.size, files: [
    {name: 'media/0001.wav', channels: 2, clips: 2, frames}, {name: 'media/0002.wav', channels: 1, clips: 1, frames: 1},
  ]});
  expect(progress.length).toBeGreaterThanOrEqual(2);
  expect(progress.at(-1)).toBe(1);
  expect(progress.every((x, i) => x >= (progress[i - 1] ?? 0) && x <= 1)).toBe(true);
  let next = pcm;
  for (const [a, b] of reads) {
    if (a >= pcmEnd || b <= pcm) continue;
    expect(a).toBe(next);
    next = b;
  }
  expect(next).toBe(pcmEnd);
  const [a, alias, b] = staged.values();
  expect(a).toBe(alias);
  if (a.kind !== 'Audio' || b.kind !== 'Audio') throw Error('Expected audio');
  expect(a.source.buffer).toBeUndefined();
  expect(a.source.regions!.wav).toMatchObject({rf64: true, fileName: file.name});
  expect(a.source.peaks.max.at(-1)).toBe(.75);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  reads.length = 0;
  for (let i = 0; i < 8; i++) await a.source.regions!.buffer(i * 131072, 1, signal);
  expect(reads).toHaveLength(8);
  const single = await b.source.regions!.buffer(0, 1, signal);
  expect(single.getChannelData(0)[0]).toBe(.5);
  await a.source.regions!.buffer(0, 1, signal);
  expect(reads).toHaveLength(10);
  const end = await a.source.regions!.buffer(frames - 1, 1, signal);
  expect(end.getChannelData(1)[0]).toBe(-1.25);
}, 15000);

it('checks CRC over header, final channel and trailing metadata even on a warm peak cache', async () => {
  const fixture = linkedArchive(256);
  const open = () => readOtioz(fixture.file, 'en', signal, undefined, {link: true});
  await open();
  for (const [part, index] of [[fixture.header, 37], [fixture.last, 4], [fixture.metadata, 8]] as const) {
    const previous = part[index];
    part[index] = 0;
    if (part === fixture.last) part[index] ^= 1;
    await expect(open()).rejects.toThrow('otio.otiozInvalid');
    part[index] = previous;
  }
});

it('rejects over 64 GiB before reading, and stops on cancellation without scanning the rest', async () => {
  const slice = vi.fn();
  await expect(readOtioz({size: 64 * 1024 ** 3 + 1, slice}, 'en', signal)).rejects.toThrow('otio.otiozLimit');
  expect(slice).not.toHaveBeenCalled();
  const {file, pcm, reads} = linkedArchive(500000);
  const cancel = new AbortController();
  await expect(readOtioz(file, 'en', cancel.signal, () => cancel.abort(), {link: true})).rejects.toMatchObject({name: 'AbortError'});
  expect(reads.every(([a]) => a < pcm || a >= pcm + 500000 * 8)).toBe(true);
  vi.stubGlobal('crypto', {});
  await expect(readOtioz(file, 'en', signal, undefined, {link: true})).rejects.toThrow('pcmRegion.noIdentity');
});

it('reopens linked projects and recovery from one archive selection or exact extracted audio, never from names alone', async () => {
  const {file, wav, riff} = linkedArchive(500);
  const packed = await readOtioz(file, 'en', signal, undefined, {link: true});
  const {project, sources} = assembleCutImport({...packed, project: useProjectStore.getInitialState().project,
    sources: new Map(), bindings: new Map()}, false);
  const json = serializeProject(project, sources, 'linked');
  expect(json).not.toMatch(/private-archive|"wav"|"path"/);
  const doc = JSON.parse(json);
  expect(doc.sources[0].pcmLink.otiozMember).toBe('media/0001.wav');
  const ctx = {decodeAudioData: vi.fn()} as unknown as BaseAudioContext;
  const renamed = {...file, name: 'renamed.otioz'};
  const locate = vi.fn(async () => renamed);
  const loaded = await deserializeProject(json, ctx, undefined, locate);
  expect(locate).toHaveBeenCalledTimes(1);
  expect(serializeProject(loaded.project, loaded.sources, 'linked')).toBe(json);
  const extracted = await deserializeProject(json, ctx, undefined, async name => name === '0001.wav' ? wav : riff);
  expect(serializeProject(extracted.project, extracted.sources, 'linked')).toBe(json);
  const wrong = linkedArchive(501);
  await expect(deserializeProject(json, ctx, undefined, async () => wrong.file)).rejects.toThrow('does not match');
  expect(wrong.reads.every(([a]) => a < wrong.pcm || a >= wrong.pcmEnd)).toBe(true);
  const changed = linkedArchive(500, .125).file;
  await expect(deserializeProject(json, ctx, undefined, async () => changed)).rejects.toThrow('does not match');
  doc.sources[1].pcmLink.otiozMember = 'media/../x.wav';
  locate.mockClear();
  await expect(deserializeProject(JSON.stringify(doc), ctx, undefined, locate)).rejects.toThrow('Invalid linked');
  expect(locate).not.toHaveBeenCalled();
  await cacheRecovery(project, sources);
  const restore = loadRecovery(ctx, signal);
  const picker = await screen.findByLabelText(/Select the original OTIOZ/);
  expect(picker.getAttribute('accept')).toContain('.otioz');
  fireEvent.change(picker, {target: {files: [changed]}});
  expect(await screen.findByRole('alert')).toHaveTextContent('does not match');
  fireEvent.change(picker, {target: {files: [renamed]}});
  const result = await restore;
  expect(result.sources.size).toBe(2);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(ctx.decodeAudioData).not.toHaveBeenCalled();
});

it.each([.25, 1.25, 4])('renders linked %sx with bounded trim reads and reproduces the resident derivative bit for bit', async speed => {
  const output = 8192, input = output * speed, offset = 17;
  const source = new AudioBuffer({sampleRate: 48000, length: input + 2 * offset, numberOfChannels: 2});
  for (const ch of [0, 1]) {
    const data = source.getChannelData(ch);
    data.fill(5);
    for (let i = offset; i < input + offset; i++) data[i] = Math.sin(i * (ch === 0 ? .19 : .37));
  }
  const time = (value: number) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate: 48000});
  const content = JSON.stringify({OTIO_SCHEMA: 'Timeline.1', tracks: {OTIO_SCHEMA: 'Stack.1', children: [
    {OTIO_SCHEMA: 'Track.1', kind: 'Audio', children: [{
      OTIO_SCHEMA: 'Clip.1', source_range: {OTIO_SCHEMA: 'TimeRange.1', start_time: time(offset), duration: time(output)},
      media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'media/0001.wav'},
      effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: speed}],
    }]},
  ]}});
  const file = await otiozZip([
    {name: 'version.txt', bytes: new TextEncoder().encode('1.0.0')},
    {name: 'content.otio', bytes: new TextEncoder().encode(content)},
    {name: 'media/0001.wav', bytes: new Uint8Array(encodeAudioBufferToWav(source, 32, true))},
  ], signal);
  async function render(linked: boolean) {
    const packed = await readOtioz(file, 'en', signal, undefined, linked ? {link: true} : undefined);
    const [first] = packed.staged.values();
    if (first.kind !== 'Audio') throw Error('Expected audio');
    const reads = first.source.regions && vi.spyOn(first.source.regions.wav, 'readFrames');
    const {project, sources} = await assembleTimedCutImport({...packed,
      project: {...useProjectStore.getInitialState().project, sampleRate: 48000},
      sources: new Map(), bindings: new Map()}, false, true, signal);
    if (reads) {
      expect(reads).toHaveBeenCalledTimes(4);
      for (const [start, length] of reads.mock.calls) {
        expect(start).toBeGreaterThanOrEqual(offset);
        expect(start + length).toBeLessThanOrEqual(offset + input);
        expect(length).toBeLessThanOrEqual(2048 * speed + 206);
      }
    }
    return {project, sources, buffer: sources.get(project.tracks[0].segments[0].sourceId)!.buffer!};
  }
  const {project, sources, buffer} = await render(true);
  const resident = await render(false);
  for (const ch of [0, 1]) {
    expect(Buffer.from(buffer.getChannelData(ch).buffer).equals(Buffer.from(resident.buffer.getChannelData(ch).buffer))).toBe(true);
  }
  await verifySpeedExport(project, sources, signal);
  expect(reviewOtioz(project, sources, 'Clip.2', 'en', true, 'desktop').files[0].linked).toBe(true);
  buffer.getChannelData(1)[2048] += .5;
  await expect(verifySpeedExport(project, sources, signal)).rejects.toThrow('otio.speedChanged');
});
