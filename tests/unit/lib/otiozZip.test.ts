import {crc32} from 'node:zlib';
import {expect, it, vi} from 'vitest';
import {otiozSize, otiozZip} from '../../../src/lib/interchange/otiozZip';

const encode = (s: string) => new Uint8Array(new TextEncoder().encode(s));
const files = [
  {name: 'version.txt', bytes: encode('1.0.0')},
  {name: 'content.otio', bytes: encode('{"name":"Föhn"}')},
  {name: 'media/0001.wav', bytes: encode('123456789')},
  {name: 'media/0002.wav', bytes: Uint8Array.of(5, 255, 0, 8, 6).subarray(1, 4)},
];
const sizes = files.map(({name, bytes}) => ({name, size: bytes.length}));
const signal = new AbortController().signal;

it('writes deterministic stored entries with exact offsets, sizes and independently checked CRCs', async () => {
  const blob = await otiozZip(files, signal);
  expect(blob.type).toBe('application/zip');
  expect(blob.size).toBe(otiozSize(sizes));
  const data = new Uint8Array(await blob.arrayBuffer());
  expect(new Uint8Array(await (await otiozZip(files, signal)).arrayBuffer())).toEqual(data);
  const view = new DataView(data.buffer);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const end = data.length - 22;
  expect(u32(end)).toBe(0x06054b50);
  expect(u32(end + 4)).toBe(0);
  expect([u16(end + 8), u16(end + 10), u16(end + 20)]).toEqual([4, 4, 0]);
  let local = 0, central = u32(end + 16);
  expect(u32(end + 12)).toBe(end - central);
  for (const {name, bytes} of files) {
    expect(u32(local)).toBe(0x04034b50);
    expect(u32(central)).toBe(0x02014b50);
    expect(u32(central + 42)).toBe(local);
    expect(u16(local + 4)).toBe(10);
    expect(u32(local + 6)).toBe(0); // No flags, method STORE.
    expect(u32(local + 10)).toBe(0x00210000); // Midnight on Jan 1, 1980.
    expect(u32(local + 14)).toBe(crc32(bytes));
    expect([u32(local + 18), u32(local + 22)]).toEqual([bytes.length, bytes.length]);
    expect([u16(local + 26), u16(local + 28)]).toEqual([name.length, 0]);
    expect(data.slice(central + 6, central + 32)).toEqual(data.slice(local + 4, local + 30));
    expect(data.slice(central + 46, central + 46 + name.length)).toEqual(encode(name));
    expect(data.slice(local + 30, local + 30 + name.length)).toEqual(encode(name));
    local += 30 + name.length;
    expect(data.slice(local, local + bytes.length)).toEqual(bytes);
    local += bytes.length;
    central += 46 + name.length;
  }
  expect(local).toBe(u32(end + 16));
  expect(central).toBe(end);
});

it('allows 1–512 consecutively numbered WAVs after the two fixed documents only', async () => {
  const prefix = sizes.slice(0, 2);
  const media = Array.from({length: 513}, (_, i) => ({name: 'media/' + String(i + 1).padStart(4, '0') + '.wav', size: 44}));
  expect(otiozSize([...prefix, ...media.slice(0, 512)])).toBeGreaterThan(0);
  for (const bad of [[], prefix, sizes.slice().reverse(), [...prefix, ...media], [...prefix, sizes[3]],
    [...sizes, sizes[3]], ...['../0001.wav', 'media/0000.wav', 'media/0001.WAV', 'media/1.wav',
      'media/0001.wav\0', 'media/0001.wav/../x'].map(name => [...prefix, {name, size: 1}])]) {
    expect(() => otiozSize(bad)).toThrow('otio.otiozLimit');
  }
  await expect(otiozZip(files.slice(1), signal)).rejects.toThrow('otio.otiozLimit');
});

it('counts every header and filename toward the 64 MiB cap before allocation', () => {
  const sizeWith = (size: number) => otiozSize([...sizes.slice(0, 2), {name: sizes[2].name, size}]);
  const limit = 64 * 1024 * 1024;
  const available = limit - sizeWith(0);
  expect(sizeWith(available)).toBe(limit);
  for (const n of [available + 1, -1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => sizeWith(n)).toThrow('otio.otiozLimit');
  }
});

it('cancels both before allocation and during CRC work across several medium members', async () => {
  const controller = new AbortController();
  const bytes = new Uint8Array(700000);
  const pending = otiozZip(files.map((file, i) => i < 2 ? file : {...file, bytes}), controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  await expect(otiozZip(files, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
});

it('checksums an immutable snapshot across yields', async () => {
  const bytes = new Uint8Array(1200000).fill(41);
  const crc = crc32(bytes);
  const pending = otiozZip([...files.slice(0, 2), {name: sizes[2].name, bytes}], signal);
  bytes.fill(42);
  const blob = await pending;
  const view = new DataView(await blob.arrayBuffer());
  const local = sizes.slice(0, 2).reduce((p, m) => p + 30 + m.name.length + m.size, 0);
  expect(view.getUint32(local + 14, true)).toBe(crc);
  expect(view.getUint8(local + 30 + sizes[2].name.length + bytes.length - 1)).toBe(41);
});

it('accepts immutable WAV Blobs with bounded reads and identical ZIP bytes', async () => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 7).fill(73);
  bytes[bytes.length - 1] = 11;
  const wav = new Blob([bytes]);
  const whole = vi.spyOn(wav, 'arrayBuffer').mockRejectedValue(new Error('whole WAV read'));
  const slice = vi.spyOn(wav, 'slice');
  const prefix = files.slice(0, 2), name = 'media/0001.wav';
  const expected = await otiozZip([...prefix, {name, bytes}], signal);
  const actual = await otiozZip([...prefix, {name, bytes: wav}], signal);
  expect(Buffer.from(await actual.arrayBuffer()).equals(Buffer.from(await expected.arrayBuffer()))).toBe(true);
  expect(whole).not.toHaveBeenCalled();
  expect(slice.mock.calls.every(([start, end]) => end! - start! <= 1024 * 1024)).toBe(true);
});
