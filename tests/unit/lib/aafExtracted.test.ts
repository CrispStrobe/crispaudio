import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {aafFolderPath, validAafFolder, type AafEdit} from '../../../src/lib/interchange/aaf';
import {chooseExtractedWavs} from '../../../src/lib/interchange/stageMedia';

const {open, readFile} = vi.hoisted(() => ({open: vi.fn(), readFile: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({open}));
vi.mock('@tauri-apps/plugin-fs', () => ({readFile}));

const folder = "/Review's #1 %2F";
const paths = ['0001.wav', '0002.wav'].map(name => aafFolderPath(folder, name));
const edit: AafEdit = {
  name: 'Dialog', clock: null, tracks: [],
  sources: ['0001.wav', '0002.wav'].map((name, i) => ({
    name: 'Repeated label', url: 'file:///Review%27s%20%231%20%252F/' + name,
    rate: i === 0 ? 44100 : 48000, channels: 1, frames: 16, reel: '', clock: null,
  })),
};

beforeEach(() => {
  vi.resetAllMocks();
  readFile.mockResolvedValue(new Uint8Array([16, 1]));
  vi.stubGlobal('OfflineAudioContext', class {
    sampleRate: number;
    constructor(_channels: number, _length: number, rate: number) { this.sampleRate = rate; }
    async decodeAudioData(data: ArrayBuffer) {
      const [length, numberOfChannels] = new Uint8Array(data);
      return {length, numberOfChannels, sampleRate: this.sampleRate, duration: length / this.sampleRate,
        getChannelData: () => new Float32Array(length)};
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

it('joins a single portable child to the exact native destination', () => {
  expect(aafFolderPath('D:\\', 'Dialog ü')).toBe('D:\\Dialog ü');
  expect(aafFolderPath('/Volumes/Files/', 'Dialog ü')).toBe('/Volumes/Files/Dialog ü');
  for (const name of ['', ' ', '.', '..', 'a/', 'a\\b', '../Review', 'NUL.txt', 'a\0b', 'a.', 'a'.repeat(129)]) {
    expect(validAafFolder(name)).toBe(false);
    expect(() => aafFolderPath(folder, name)).toThrow('otio.aafFolderError');
  }
});

it('matches the complete reverse-order selection by URL and decodes each source at its own sample rate', async () => {
  open.mockResolvedValueOnce(paths.toReversed());
  const staged = await chooseExtractedWavs(edit, folder, new AbortController().signal);
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({defaultPath: folder, multiple: true}));
  for (const [i, path] of paths.entries()) {
    expect(readFile).toHaveBeenNthCalledWith(i + 1, path);
    expect(staged?.get(String(i))).toMatchObject({kind: 'Audio', source: {
      filePath: path, channels: 1, sampleRate: edit.sources[i].rate, buffer: {length: 16},
    }});
  }
});

it('does not read anything for cancelled, incomplete, duplicate or mismatched selections', async () => {
  const {signal} = new AbortController();
  open.mockResolvedValueOnce(null);
  expect(await chooseExtractedWavs(edit, folder, signal)).toBeUndefined();
  for (const selection of [[paths[0]], [paths[1], paths[1]], [paths[0], '/other/0002.wav'], [...paths, '/extra.wav']]) {
    open.mockResolvedValueOnce(selection);
    await expect(chooseExtractedWavs(edit, folder, signal)).rejects.toThrow('otio.aafBatchError');
  }
  open.mockResolvedValueOnce(paths);
  await expect(chooseExtractedWavs({...edit, sources: [edit.sources[0], edit.sources[0]]}, folder, signal))
    .rejects.toThrow('otio.aafBatchError');
  expect(readFile).not.toHaveBeenCalled();
});

it('refuses the entire batch if one decoded file has a different frame count or layout', async () => {
  for (const invalid of [[15, 1], [16, 2]]) {
    open.mockResolvedValueOnce(paths);
    readFile.mockResolvedValueOnce(new Uint8Array([16, 1])).mockResolvedValueOnce(new Uint8Array(invalid));
    await expect(chooseExtractedWavs(edit, folder, new AbortController().signal)).rejects.toThrow('otio.aafBatchError');
  }
});

it('stops before the next WAV when the review expires during a read', async () => {
  const token = new AbortController();
  open.mockResolvedValueOnce(paths);
  readFile.mockImplementationOnce(async () => {token.abort(); return new Uint8Array([16, 1]);});
  await expect(chooseExtractedWavs(edit, folder, token.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(readFile).toHaveBeenCalledOnce();
});
