import {beforeEach, expect, it, vi} from 'vitest';
import {nativeWavSink, nativeOutputLimit} from '../../../src/lib/nativeTransfer';
import {saveOtioz} from '../../../src/lib/interchange/saveOtioz';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));
beforeEach(() => { invoke.mockReset().mockResolvedValue('owner'); });

it('sends exact WAV slices and decimal offsets, committing only the complete file', async () => {
  const signal = new AbortController().signal;
  const sink = await nativeWavSink('mix.wav', 80, signal);
  const bytes = new Uint8Array(128).fill(31);
  await sink.write(bytes.subarray(8, 72));
  await expect(sink.close()).rejects.toThrow(/size/);
  await sink.write(bytes.subarray(72, 88));
  await sink.close();
  expect(invoke).toHaveBeenNthCalledWith(1, 'wav_begin', {output: 'mix.wav', size: 80});
  for (const [i, offset, length] of [[1, 0, 64], [2, 64, 16]]) {
    const [cmd, body, options] = invoke.mock.calls[i];
    expect(cmd).toBe('otioz_write');
    expect(new Uint8Array(body)).toEqual(new Uint8Array(length).fill(31));
    expect(options.headers).toEqual({'x-otioz-kind': 'wav', 'x-otioz-token': 'owner', 'x-otioz-offset': String(offset)});
  }
  expect(invoke).toHaveBeenLastCalledWith('otioz_publish', {token: 'owner'});
});

it('refuses excess size before reserving the destination', async () => {
  await expect(nativeWavSink('mix.wav', nativeOutputLimit + 1, new AbortController().signal))
    .rejects.toThrow('streamingMix.nativeLimit');
  expect(invoke).not.toHaveBeenCalled();
});

it.each(['begin', 'write'])('releases the native stage once when cancelled during %s', async stage => {
  const controller = new AbortController();
  invoke.mockImplementation(async cmd => {
    if (cmd === (stage === 'begin' ? 'wav_begin' : 'otioz_write')) controller.abort();
    return 'owner';
  });
  const save = async () => {
    const sink = await nativeWavSink('mix.wav', 64, controller.signal);
    await sink.write(new Uint8Array(64)).catch(async error => {await sink.abort(); throw error;});
  };
  await expect(save()).rejects.toMatchObject({name: 'AbortError'});
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'otioz_cancel')).toEqual([['otioz_cancel', {token: 'owner'}]]);
  expect(invoke.mock.calls.some(([cmd]) => cmd === 'otioz_publish')).toBe(false);
});

it('reports acknowledged archive bytes once, excluding CRC patches', async () => {
  const progress = vi.fn();
  await saveOtioz('take.otioz', {size: 100, stream: async (_, send) => {
    await send('header', 0, new Uint8Array(40));
    await send('crc', 14, new Uint8Array(4));
    await send('index', 40, new Uint8Array(60));
  }}, new AbortController().signal, vi.fn(), progress);
  expect(progress.mock.calls).toEqual([[.4], [1]]);
});
