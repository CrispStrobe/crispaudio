import {crc32, deflateRawSync} from 'node:zlib';
import {expect, it, vi} from 'vitest';
import {otiozZip, readOtiozZip} from '../../../src/lib/interchange/otiozZip';

const signal = new AbortController().signal;
const encode = (s: string) => Uint8Array.from(new TextEncoder().encode(s));
const version = {name: 'version.txt', bytes: encode('1.0.0')};
const text = '{"name":"München"}';
const content = {name: 'content.otio', bytes: encode(text)};
const wav = {name: 'media/0001.wav', bytes: Uint8Array.of(0, 42, 255, 64)};
const invalid = 'otio.otiozInvalid', limit = 'otio.otiozLimit';

// Independent ZIP records matching the Python OTIOZ writer. Deflate only the
// two text files. Allow deliberately inconsistent fields for negative cases.
interface Entry {
  name: string;
  bytes: Uint8Array;
  compressed?: boolean;
  size?: number;
  flags?: number;
}
const docs = [{...version, compressed: true}, {...content, compressed: true}];
function archive(entries: Entry[]) {
  const locals: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const {name, bytes, compressed, size, flags} of entries) {
    const filename = Buffer.from(name);
    const data = compressed ? deflateRawSync(bytes) : bytes;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags ?? (filename.length === name.length ? 0 : 0x800), 6);
    local.writeUInt16LE(compressed ? 8 : 0, 8);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size ?? bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(compressed ? 0x01800000 : 0x81a40000, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, filename, Buffer.from(data));
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22), table = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, table, end]);
}
const read = (data: Uint8Array) => readOtiozZip(new Blob([Uint8Array.from(data)]), signal);

it('reads CrispAudio STORE and Python-style DEFLATE with exact UTF-8 filenames', async () => {
  const stored = await otiozZip([version, content, wav], signal);
  const first = await readOtiozZip(stored, signal);
  expect(first.text).toBe(text);
  expect([...first.wavs.keys()]).toEqual([wav.name]);
  const member = first.wavs.get(wav.name)!;
  expect(new Uint8Array(await member.slice(0, member.size).arrayBuffer())).toEqual(wav.bytes);
  const name = 'media/Töne #1 50%.WAV';
  const second = 'media/Trial 2.wav';
  const bundle = archive([...docs, {...wav, name}, {name: second, bytes: encode('abc')}]);
  const result = await read(bundle);
  expect(result.text).toBe(text);
  expect([...result.wavs.keys()]).toEqual([name, second]);
  for (const [key, entry] of result.wavs) {
    expect(new Uint8Array(await entry.slice(0, entry.size).arrayBuffer())).toEqual(key === name ? wav.bytes : encode('abc'));
  }
});

it('inflates a multi-chunk document and verifies its uncompressed CRC before handing it back', async () => {
  const json = JSON.stringify(Array.from({length: 40000}, (_, i) => 'Ton ' + i));
  const bundle = archive([version, {...docs[1], bytes: encode(json)}, wav]);
  expect((await read(bundle)).text).toBe(json);
  const second = 30 + version.name.length + version.bytes.length;
  const central = bundle.readUInt32LE(bundle.length - 6) + 46 + version.name.length;
  bundle[second + 14] ^= 1;
  bundle[central + 16] ^= 1;
  await expect(read(bundle)).rejects.toThrow(invalid);
  const damaged = archive([version, docs[1], wav]);
  damaged[second + 30 + content.name.length] = 0xff;
  await expect(read(damaged)).rejects.toThrow(invalid);
});

it('rejects ambiguous names, nested paths, invalid UTF-8, non-WAV members and wrong versions', async () => {
  for (const name of ['media/../a.wav', 'media/dir/a.wav', 'media/a%2Fb.wav', 'media/a%5cb.wav',
    '/media/a.wav', 'media/d:a.wav', 'media/a\\b.wav', 'media/b\0.wav', 'media/a.wav\n',
    'media/.wav', 'media/a.mp4', 'other/a.wav', 'version.txt', 'content.otio']) {
    await expect(read(archive([version, content, {...wav, name}]))).rejects.toThrow(invalid);
  }
  for (const name of ['media/Ä.wav', 'media/ä.WAV', 'media/A\u0308.wav']) {
    await expect(read(archive([version, content, {...wav, name: 'media/Ä.wav'}, {...wav, name}]))).rejects.toThrow(invalid);
  }
  for (const entries of [
    [{...version, bytes: encode('1.1.0')}, content, wav],
    [version, {...content, bytes: Uint8Array.of(0xff)}, wav],
    [version, content, {...wav, name: 'media/ä.wav', flags: 0}],
    [version, content, {...wav, compressed: true}],
    [version, content], [version, wav, {...wav, name: 'media/a.wav'}],
  ]) await expect(read(archive(entries))).rejects.toThrow(invalid);
});

it('checks directory offsets, local header agreement, file types and CRC of every member', async () => {
  const original = archive([version, content, wav]);
  const end = original.length - 22, table = original.readUInt32LE(end + 16);
  const payload = 30 + version.name.length;
  const second = payload + version.bytes.length;
  const third = second + 30 + content.name.length + content.bytes.length;
  for (const pos of [
    0, 14, 30, payload, second + 30 + content.name.length, third + 6, table - 1,
    table, table + 20, table + 30, table + 32, table + 34, table + 42, table + 46,
    end, end + 4, end + 8, end + 12, end + 16, end + 20,
  ]) {
    const changed = Buffer.from(original);
    changed[pos] ^= 1;
    await expect(read(changed)).rejects.toThrow(invalid);
  }
  const symlink = Buffer.from(original);
  symlink.writeUInt32LE(0xa1ff0000, table + 38);
  await expect(read(symlink)).rejects.toThrow(invalid);
  for (const flags of [1, 8]) {
    await expect(read(archive([version, content, {...wav, flags}]))).rejects.toThrow(invalid);
  }
  await expect(read(original.subarray(0, -1))).rejects.toThrow(invalid);
  await expect(read(Buffer.concat([original, Buffer.of(0)]))).rejects.toThrow(invalid);
  await expect(read(Buffer.alloc(0))).rejects.toThrow(invalid);
});

it('bounds archive and document sizes before allocation and requires exact expanded sizes', async () => {
  const arrayBuffer = vi.fn();
  await expect(readOtiozZip({size: 64 * 1024 * 1024 + 1, arrayBuffer} as Blob, signal)).rejects.toThrow(limit);
  expect(arrayBuffer).not.toHaveBeenCalled();
  const media = Array.from({length: 513}, (_, i) => ({...wav, name: 'media/' + i + '.wav'}));
  expect((await read(archive([version, content, ...media.slice(1)]))).wavs.size).toBe(512);
  await expect(read(archive([version, content, ...media]))).rejects.toThrow(limit);
  await expect(read(archive([version, {...docs[1], size: 8 * 1024 * 1024 + 1}, wav]))).rejects.toThrow(limit);
  for (const size of [1, content.bytes.length + 1]) {
    await expect(read(archive([version, {...docs[1], size}, wav]))).rejects.toThrow(invalid);
  }
  const oversized = {...docs[1], bytes: new Uint8Array(2 * 1024 * 1024), size: 5};
  await expect(read(archive([version, oversized, wav]))).rejects.toThrow(invalid);
});

it('honors cancellation before reading and during checksum work across multiple WAVs', async () => {
  const controller = new AbortController();
  const bytes = new Uint8Array(700000);
  const blob = await otiozZip([version, content, {...wav, bytes}, {name: 'media/0002.wav', bytes}], signal);
  const arrayBuffer = vi.spyOn(blob, 'arrayBuffer');
  const slice = vi.spyOn(blob, 'slice');
  const input = blob;
  setTimeout(() => controller.abort(), 0);
  await expect(readOtiozZip(input, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
  await expect(readOtiozZip(input, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(arrayBuffer).not.toHaveBeenCalled();
  expect(slice).toHaveBeenCalled();
});

it('reads large stored media through bounded ranges without a whole archive read', async () => {
  const bytes = new Uint8Array(3 * 1024 * 1024 + 17).fill(91);
  bytes[bytes.length - 1] = 17;
  const blob = new Blob([Uint8Array.from(archive([version, content, {...wav, bytes}]))]);
  const whole = vi.spyOn(blob, 'arrayBuffer').mockRejectedValue(new Error('whole archive read'));
  const slice = vi.spyOn(blob, 'slice');
  const result = await readOtiozZip(blob, signal);
  expect(result.text).toBe(text);
  const member = result.wavs.get(wav.name)!;
  expect(member.size).toBe(bytes.length);
  expect(() => member.slice(-1, 1)).toThrow(invalid);
  expect(() => member.slice(0, member.size)).toThrow(invalid);
  expect(() => member.slice(member.size, member.size + 1)).toThrow(invalid);
  expect(slice.mock.calls.every(([start, end]) => end! - start! <= 1024 * 1024)).toBe(true);
  slice.mockClear();
  for (let pos = 0; pos < member.size; pos += 1024 * 1024) {
    const end = Math.min(member.size, pos + 1024 * 1024);
    const part = new Uint8Array(await member.slice(pos, end).arrayBuffer());
    expect(Buffer.from(part).equals(bytes.subarray(pos, end))).toBe(true);
  }
  expect(slice).toHaveBeenCalledTimes(4);
  expect(whole).not.toHaveBeenCalled();
  expect(slice.mock.calls.every(([start, end]) => end! - start! <= 1024 * 1024)).toBe(true);
});

it('reassembles a large STORE document exactly through bounded reads', async () => {
  const json = 'x'.repeat(1024 * 1024 - 1) + 'ü';
  const blob = new Blob([archive([version, {...content, bytes: encode(json)}, wav])]);
  const slice = vi.spyOn(blob, 'slice');
  const result = await readOtiozZip(blob, signal);
  expect(result.text).toBe(json);
  expect(Math.max(...slice.mock.calls.map(([start, end]) => end! - start!))).toBe(1024 * 1024);
});
