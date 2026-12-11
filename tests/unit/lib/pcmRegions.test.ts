import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {auditionPcm} from '../../../src/audio/engine/PcmAudition';
import {inspectOtiozWav} from '../../../src/lib/interchange/otiozWav';
import {frameTimeText, pcmRegions, pcmSelection, regionBytes} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';

const signal = new AbortController().signal;
const rate = 48000, frames = 4 * 3600 * rate, stride = 8;
const page = 131072;
beforeEach(() => vi.stubGlobal('AudioBuffer', RecallBuffer));
afterEach(() => vi.unstubAllGlobals());

// FFmpeg -rf64 always -c:a pcm_f32le. ds64 sample count excludes channels.
const fixture = Buffer.from(
  '52463634ffffffff57415645647336341c000000a00000000000000028000000' +
  '00000000050000000000000000000000666d7420120000000300020080bb0000' +
  '00dc05000800200000006661637404000000ffffffff4c4953541a000000494e' +
  '464f495346540d0000004c61766636312e372e313033000064617461ffffffff' +
  '0000003e000000bf0000003e000000bf0000003e000000bf0000003e000000bf' +
  '0000003e000000bf', 'hex');

function longFile() {
  const header = Buffer.from(fixture.subarray(0, 128));
  const size = frames * stride + header.length;
  header.writeBigUInt64LE(BigInt(size - 8), 20);
  header.writeBigUInt64LE(BigInt(frames * stride), 28);
  header.writeBigUInt64LE(BigInt(frames), 36);
  const slice = vi.fn((from: number, to: number) => {
    if (from < header.length) return new Blob([header.subarray(from, to)]);
    if (to > size || from < 0 || to - from > 1048576) throw new Error('Invalid read');
    const pcm = new Float32Array((to - from) / 4);
    for (let i = 0, n = (from - header.length) / stride; i < pcm.length; i += 2, n++) {
      pcm[i] = n % 239;
      pcm[i + 1] = -(n % 251);
    }
    return new Blob([pcm]);
  });
  return {size, slice};
}

it('reads FFmpeg RF64 and keeps packed OTIOZ restricted to RIFF', async () => {
  const blob = new Blob([fixture]);
  const wav = await inspectPcmWav(blob, signal);
  expect(wav).toMatchObject({frames: 5, channels: 2, sampleRate: rate, rf64: true});
  const data = await wav.readFrames(1, 4, signal);
  expect(data).toEqual([new Float32Array(4).fill(.125), new Float32Array(4).fill(-.5)]);
  await expect(inspectOtiozWav(blob, signal)).rejects.toThrow('otio.otiozWav');
});

it('rejects invalid sentinels, duplicate or oversized ds64, count and payload mismatches', async () => {
  for (const pos of [4, 12, 16, 20, 27, 28, 35, 36, 43, 44, 70, 124]) {
    const bad = Buffer.from(fixture);
    bad[pos] ^= 1;
    await expect(inspectPcmWav(new Blob([bad]), signal), 'byte ' + pos).rejects.toThrow();
  }
  const duplicate = Buffer.from(fixture);
  duplicate.write('ds64', 74);
  await expect(inspectPcmWav(new Blob([duplicate]), signal)).rejects.toThrow();
  await expect(inspectPcmWav({...longFile(), size: 2 ** 53}, signal)).rejects.toThrow();
});

it('decodes the last sample beyond 4 GiB, reuses pages across edits and returns isolated copies', async () => {
  const file = longFile();
  const wav = await inspectPcmWav(file, signal);
  expect(wav.frames).toBe(frames);
  expect(file.slice.mock.calls.every(([, to]) => to <= 128)).toBe(true);
  file.slice.mockClear();
  const source = pcmRegions(wav);
  const count = frames % page + 1;
  const tail = await source.buffer(frames - count, count, signal);
  expect(file.slice).toHaveBeenCalledTimes(2);
  expect(file.slice.mock.calls[0][0]).toBeGreaterThan(2 ** 32);
  expect(file.slice.mock.calls[1][1]).toBe(file.size);
  expect(tail.getChannelData(0)[0]).toBe((frames - count) % 239);
  expect(tail.getChannelData(1)[count - 1]).toBe(-((frames - 1) % 251));
  tail.getChannelData(1).fill(0);
  expect((await source.buffer(frames - 1, 1, signal)).getChannelData(1)[0]).toBe(-((frames - 1) % 251));
  expect(file.slice).toHaveBeenCalledTimes(2);
});

it('evicts the least recently used page and never caches aborted reads', async () => {
  const file = longFile();
  const source = pcmRegions(await inspectPcmWav(file, signal));
  file.slice.mockClear();
  const read = (n: number) => source.buffer(n * page, 1, signal);
  for (let i = 0; i < 8; i++) await read(i);
  await read(0);
  await read(8);
  await read(0);
  expect(file.slice).toHaveBeenCalledTimes(9);
  await read(1);
  expect(file.slice).toHaveBeenCalledTimes(10);
  const token = new AbortController();
  const pending = source.buffer(12 * page, 1, token.signal);
  token.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  await read(12);
  expect(file.slice).toHaveBeenCalledTimes(12);
});

it('checks range and budget before allocating or reading PCM', async () => {
  const file = longFile();
  const source = pcmRegions(await inspectPcmWav(file, signal));
  file.slice.mockClear();
  const allocate = vi.fn();
  vi.stubGlobal('AudioBuffer', allocate);
  await expect(source.wav.decode(signal)).rejects.toThrow();
  await expect(source.wav.readFrames(0, page + 1, signal)).rejects.toThrow();
  for (const [a, b] of [[-1, 1], [0, 0], [1.1, 1], [frames - 1, 2], [0, regionBytes / 8 + 1]]) {
    await expect(source.buffer(a, b, signal)).rejects.toThrow();
  }
  expect(allocate).not.toHaveBeenCalled();
  expect(file.slice).not.toHaveBeenCalled();
});

it('parses decimal commas and round-trips the last frame at all supported clock extremes', async () => {
  const wav = await inspectPcmWav(longFile(), signal);
  for (const sampleRate of [8000, 44100, 48000, 192000]) {
    const end = sampleRate * 14400, take = {...wav, sampleRate, frames: end};
    expect(pcmSelection(take, frameTimeText(end - 1, sampleRate), '04:00:00'))
      .toEqual({first: end - 1, end, count: 1, bytes: 8});
    expect(pcmSelection(take, '0,5', '1')?.first).toBe(sampleRate / 2);
    for (const time of ['-1', '1', '00:60:00', '14401', '', 'x']) expect(pcmSelection(take, '1', time)).toBeNull();
  }
});

function playback() {
  const voices: AudioBufferSourceNode[] = [];
  const gain = {gain: {value: 1}, connect: vi.fn(), disconnect: vi.fn()};
  const context = {currentTime: 1, createGain: () => gain, createBufferSource: () => {
    const node = {start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn()} as unknown as AudioBufferSourceNode;
    voices.push(node);
    return node;
  }};
  return {output: {context} as unknown as AudioNode, gain, voices, context};
}

it('bounds preview scheduling, stops queued nodes on cancel and detects underruns', async () => {
  for (const cancel of [true, false]) {
    const {output, voices, context, gain} = playback();
    const token = new AbortController();
    const source = pcmRegions(await inspectPcmWav(longFile(), signal));
    const pending = auditionPcm(source, frames - 3600 * rate, frames, output, token.signal, vi.fn());
    await vi.waitFor(() => expect(voices.length).toBe(3));
    expect(voices[2].start).toHaveBeenCalledWith(3.05);
    if (cancel) {
      token.abort();
      await expect(pending).rejects.toMatchObject({name: 'AbortError'});
      expect(voices.every(node => vi.mocked(node.stop).mock.calls.length === 1)).toBe(true);
    } else {
      context.currentTime = 100;
      voices[0].onended!(new Event('ended'));
      await expect(pending).rejects.toThrow('pcmRegion.underrun');
    }
    expect(gain.disconnect).toHaveBeenCalledTimes(1);
  }
});
