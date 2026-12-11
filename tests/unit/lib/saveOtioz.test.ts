import {beforeEach, expect, it, vi} from 'vitest';
import {saveOtioz} from '../../../src/lib/interchange/saveOtioz';
import {otiozBlocks, otiozSize, otiozZip, streamOtiozZip, type OtiozSink} from '../../../src/lib/interchange/otiozZip';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));
const signal = new AbortController().signal;
const path = '/new.otioz';
beforeEach(() => { invoke.mockReset().mockResolvedValue('token'); });

it('serializes the real ZIP through the desktop bridge with one bounded write in flight', async () => {
  const data = new Uint8Array(2 * 1024 * 1024 + 11).fill(137);
  const files = [
    {name: 'version.txt', bytes: new TextEncoder().encode('1.0.0')},
    {name: 'content.otio', bytes: data.subarray(5, 1024 * 1024 + 13)},
    {name: 'media/0001.wav', bytes: data},
  ];
  const members = files.map(({name, bytes}) => ({name, size: bytes.length, blocks: otiozBlocks(bytes)}));
  const size = otiozSize(members);
  const actual = new Uint8Array(size);
  const publishing = vi.fn();
  let inFlight = false, patches = 0, largest = 0;
  invoke.mockImplementation(async (cmd, body, options) => {
    if (cmd === 'otioz_begin') return 'token';
    if (cmd !== 'otioz_write') return;
    expect(publishing).not.toHaveBeenCalled();
    expect(inFlight).toBe(false);
    inFlight = true;
    await Promise.resolve();
    const headers = options.headers;
    expect(headers['x-otioz-token']).toBe('token');
    const bytes = new Uint8Array(body);
    if (headers['x-otioz-kind'] === 'crc') {
      expect(bytes.length).toBe(4);
      patches++;
    }
    largest = Math.max(largest, bytes.length);
    actual.set(bytes, Number(headers['x-otioz-offset']));
    inFlight = false;
  });
  await saveOtioz(path, {size, stream: (s, sink) => streamOtiozZip(members, s, sink)}, signal, publishing);
  expect(publishing).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenLastCalledWith('otioz_publish', {token: 'token'});
  expect(patches).toBe(3);
  expect(largest).toBe(1024 * 1024);
  const expected = await otiozZip(files, signal);
  const check = Buffer.from(await expected.arrayBuffer());
  expect(check.equals(actual)).toBe(true);
});

it.each(['gap', 'short', 'overrun', 'oversized', 'empty'])('discards a %s transfer', async kind => {
  const size = kind === 'oversized' ? 1024 * 1024 + 1 : 3;
  const stream = async (_: AbortSignal, write: OtiozSink) => {
    const n = kind === 'empty' ? 0 : kind === 'short' ? 2 : kind === 'overrun' ? 4 : size;
    await write('data', kind === 'gap' ? 1 : 0, new Uint8Array(n));
  };
  const publishing = vi.fn();
  await expect(saveOtioz(path, {size, stream}, signal, publishing)).rejects.toThrow(/OTIOZ/);
  expect(publishing).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith('otioz_cancel', {token: 'token'});
});
