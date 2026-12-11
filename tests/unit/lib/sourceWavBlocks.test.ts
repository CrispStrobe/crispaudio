import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { encodeAudioBufferToWav } from '../../../src/audio/utils/audioBufferUtils';
import { runCodec } from '../../../src/lib/codecClient';
import type { CodecRequest, CodecResponse } from '../../../src/lib/codecProtocol';
import { sourceWavBlocks } from '../../../src/lib/wavExport';
import { recoveryWav } from '../../../src/lib/recovery';

// Exercise the real worker and transfer its inputs, without a browser Worker.
vi.mock('../../../src/lib/codecClient', () => ({ runCodec: vi.fn() }));
const worker = {
  onmessage: null as unknown as (event: { data: CodecRequest }) => Promise<void>,
  postMessage: vi.fn<(data: CodecResponse, transfer: Transferable[]) => void>(),
};
beforeAll(async () => {
  vi.stubGlobal('self', worker);
  try { await import('../../../src/lib/codec.worker'); }
  finally { vi.unstubAllGlobals(); }
});
beforeEach(() => {
  vi.mocked(runCodec).mockReset().mockImplementation(async (job, transfer) => {
    if (job.type === 'wav') {
      expect(job.mode).toBe('ieee-float');
      expect(job.channelData.reduce((n, b) => n + b.byteLength, 0) + 56).toBeLessThanOrEqual(1024 * 1024);
    } else if (job.type === 'float-block') {
      expect(transfer).toHaveLength(1);
      expect(transfer[0]).toBe(job.pcm);
      expect(job.pcm.byteLength).toBeLessThanOrEqual(1024 * 1024);
    } else throw new Error('Unexpected codec');
    worker.postMessage.mockClear();
    await worker.onmessage({ data: structuredClone({ ...job, id: 1 }, { transfer }) });
    const [reply, buffers] = worker.postMessage.mock.calls[0];
    if (reply.type === 'error') throw new Error(reply.message);
    return structuredClone(reply, { transfer: buffers });
  });
});

function recording(length: number, numberOfChannels = 2) {
  const channels = Array.from({ length: numberOfChannels }, (_, c) => {
    const data = new Float32Array(length);
    for (let i = 0; i < length; i++) data[i] = (i % 127) / (c ? -32 : 27);
    data[length - 1] = c ? -1.25 : -0;
    return data;
  });
  return { length, numberOfChannels, sampleRate: 44100,
    getChannelData: (c: number) => channels[c] } as AudioBuffer;
}

it.each([[1, 1], [1, 3], [2, 2], [2, 3]])('streams exact %i-channel float WAV bytes in %i blocks',
  async (count, blocks) => {
    const perBlock = (1024 * 1024 - 56) / (4 * count);
    const buffer = recording(perBlock * (blocks - 1) + (blocks === 2 ? perBlock : 1), count);
    const expected = Buffer.from(encodeAudioBufferToWav(buffer, 32, true));
    const channels = Array.from({ length: count }, (_, c) => buffer.getChannelData(c));
    buffer.copyFromChannel = (dest, c, start = 0) => dest.set(channels[c].subarray(start, start + dest.length));
    buffer.getChannelData = () => { throw new Error('Whole channel access'); };
    const signal = new AbortController().signal;
    const chunks: Buffer[] = [];
    for await (const part of sourceWavBlocks(buffer, signal)) {
      expect(part.byteLength).toBeLessThanOrEqual(1024 * 1024);
      expect(part.byteLength).toBe(part.buffer.byteLength);
      expect(part.byteLength % (4 * count)).toBe(0);
      // A sink can transfer each reply immediately, including the first.
      chunks.push(Buffer.from(structuredClone(part.buffer, { transfer: [part.buffer] })));
    }
    expect(chunks).toHaveLength(blocks);
    expect(vi.mocked(runCodec).mock.calls.every(([, , s]) => s === signal)).toBe(true);
    expect(Buffer.concat(chunks).equals(expected)).toBe(true);
  });

it('requests only one block at a time and stops after cancellation', async () => {
  const token = new AbortController();
  const stream = sourceWavBlocks(recording(300000), token.signal);
  expect(runCodec).not.toHaveBeenCalled();
  expect((await stream.next()).done).toBe(false);
  expect(runCodec).toHaveBeenCalledTimes(1);
  token.abort();
  await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(runCodec).toHaveBeenCalledTimes(1);
});

it('drops a late worker result when cancellation races its reply', async () => {
  const token = new AbortController();
  const buffer = recording(8);
  vi.mocked(runCodec).mockImplementationOnce(async () => {
    token.abort();
    return { type: 'encoded', bytes: encodeAudioBufferToWav(buffer, 32, true) };
  });
  await expect(sourceWavBlocks(buffer, token.signal).next()).rejects.toMatchObject({ name: 'AbortError' });
  await expect(sourceWavBlocks(buffer, token.signal).next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(runCodec).toHaveBeenCalledTimes(1);
});

it('rejects non-finite PCM in the last frame, after a successful block', async () => {
  const buffer = recording(150000);
  buffer.getChannelData(1)[buffer.length - 1] = Infinity;
  const stream = sourceWavBlocks(buffer, new AbortController().signal);
  expect((await stream.next()).done).toBe(false);
  await expect(stream.next()).rejects.toThrow('Non-finite source PCM');
});

it('rejects RIFF overflow and truncated channel or worker data', async () => {
  const signal = new AbortController().signal;
  const buffer = recording(8);
  const huge = { ...buffer, length: 2 ** 29 - 6 };
  await expect(sourceWavBlocks(huge, signal).next()).rejects.toThrow('RIFF size');
  await expect(sourceWavBlocks({ ...buffer, length: 9 }, signal).next()).rejects.toThrow('Truncated WAV channel');
  expect(runCodec).not.toHaveBeenCalled();
  vi.mocked(runCodec).mockResolvedValueOnce({ type: 'encoded', bytes: new ArrayBuffer(56) });
  await expect(sourceWavBlocks(buffer, signal).next()).rejects.toThrow('Unexpected WAV block');
});

it.each(['owned', 'borrowed'] as const)('respects %s storage across full blocks and a short tail', async ownership => {
  const frames = (1024 * 1024 - 56) / 8;
  const source = recording(3 * frames + 7);
  const reference = Buffer.from(encodeAudioBufferToWav(source, 32, true));
  const stream = sourceWavBlocks(source, new AbortController().signal, ownership);
  const blocks: Uint8Array[] = [];
  const saved: Buffer[] = [];
  for await (const part of stream) {
    blocks.push(part);
    saved.push(Buffer.from(part));
  }
  expect(blocks).toHaveLength(4);
  const calls = vi.mocked(runCodec).mock.calls;
  expect(calls.map(([job]) => job.type)).toEqual(['wav', 'float-block', 'float-block', 'float-block']);
  // The mock actually transfers (detaches) both ways. Only borrowed storage
  // of exactly the right length should cross back into the worker.
  expect(calls[2][1][0] === blocks[1].buffer).toBe(ownership === 'borrowed');
  expect(blocks[1].byteLength).toBe(ownership === 'borrowed' ? 0 : frames * 8);
  expect(blocks[2].byteLength).toBe(frames * 8);
  expect(blocks[3].byteLength).toBe(56);
  if (ownership === 'owned') expect(Buffer.concat(blocks).equals(reference)).toBe(true);
  expect(Buffer.concat(saved).equals(reference)).toBe(true);
});

it('continues when a sink transfers a borrowed block away before the next pull', async () => {
  const source = recording(4 * (1024 * 1024 - 56) / 8);
  const saved: Buffer[] = [];
  for await (const part of sourceWavBlocks(source, new AbortController().signal, 'borrowed')) {
    saved.push(Buffer.from(structuredClone(part.buffer, {transfer: [part.buffer]})));
  }
  expect(Buffer.concat(saved).equals(Buffer.from(encodeAudioBufferToWav(source, 32, true)))).toBe(true);
});

it.each([[1, 0], [2, 12], [3, 12], [1, 1024 * 1024 + 4]])(
  'rejects invalid continuation layout with %i channels and %i bytes', async (channels, size) => {
    worker.postMessage.mockClear();
    await worker.onmessage({data: {id: 9, type: 'float-block', channels, pcm: new ArrayBuffer(size)}});
    expect(worker.postMessage).toHaveBeenCalledWith(
      {id: 9, type: 'error', message: 'Invalid float PCM block'}, []);
  });

it('refuses a truncated continuation instead of writing a partial file', async () => {
  const stream = sourceWavBlocks(recording(200000), new AbortController().signal, 'borrowed');
  await stream.next();
  vi.mocked(runCodec).mockResolvedValueOnce({type: 'encoded', bytes: new ArrayBuffer(4)});
  await expect(stream.next()).rejects.toThrow('Unexpected WAV block response');
});

it.each([1, 2])('snapshots %i-channel recovery WAVs before reusing worker storage', async channels => {
  const source = recording(3 * (1024 * 1024 - 56) / (4 * channels) + 17, channels);
  const expected = Buffer.from(encodeAudioBufferToWav(source, 32, true));
  const blob = await recoveryWav(source);
  source.getChannelData(0).fill(0);
  expect(blob.type).toBe('audio/wav');
  expect(blob.size).toBe(expected.length);
  expect(Buffer.from(await blob.arrayBuffer()).equals(expected)).toBe(true);
  expect(vi.mocked(runCodec).mock.calls.map(([job]) => job.type))
    .toEqual(['wav', 'float-block', 'float-block', 'float-block']);
});

it.each([[2, 48000], [3, 44100], [1, 4000]])(
  'preserves existing recovery behavior for %i channels at %i Hz', async (channels, rate) => {
    const source = {...recording(80, channels), sampleRate: rate};
    const blob = await recoveryWav(source);
    expect(Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(encodeAudioBufferToWav(source, 32, true)))).toBe(true);
    expect(vi.mocked(runCodec).mock.calls[0][2]).toBeUndefined();
  });

it('discards an incomplete recovery WAV on a late non-finite sample', async () => {
  const source = recording(350000);
  source.getChannelData(1)[source.length - 1] = NaN;
  await expect(recoveryWav(source)).rejects.toThrow('Non-finite source PCM');
  expect(runCodec).toHaveBeenCalledTimes(3);
});

it.each([1, 2])('streams %i-channel RF64 with exact ds64 lengths and unmodified PCM', async channels => {
  const source = recording(310001, channels);
  const signal = new AbortController().signal;
  const expected = Buffer.from(encodeAudioBufferToWav(source, 32, true));
  const blocks: Buffer[] = [];
  for await (const bytes of sourceWavBlocks(source, signal, 'borrowed', 'rf64')) {
    expect(bytes.byteLength).toBeLessThanOrEqual(1048576);
    blocks.push(Buffer.from(bytes));
  }
  const bytes = Buffer.concat(blocks);
  expect(bytes.toString('ascii', 0, 4)).toBe('RF64');
  expect(bytes.toString('ascii', 8, 16)).toBe('WAVEds64');
  expect(bytes.readUInt32LE(16)).toBe(28);
  expect(bytes.readBigUInt64LE(20)).toBe(BigInt(bytes.length - 8));
  expect(bytes.readBigUInt64LE(28)).toBe(BigInt(expected.length - 56));
  expect(bytes.readBigUInt64LE(36)).toBe(BigInt(source.length));
  expect(bytes.subarray(92).equals(expected.subarray(56))).toBe(true);
  const {inspectPcmWav} = await import('../../../src/lib/pcmWav');
  const wav = await inspectPcmWav(new Blob([bytes]), signal);
  const last = await wav.readFrames(source.length - 1, 1, signal);
  expect(last[channels - 1][0]).toBe(channels === 2 ? -1.25 : -0);
});
