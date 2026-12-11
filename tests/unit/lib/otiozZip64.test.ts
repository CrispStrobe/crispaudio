import {crc32, deflateRawSync} from 'node:zlib';
import {expect, it} from 'vitest';
import {readOtiozZip} from '../../../src/lib/interchange/otiozZip';

const text = '{"name":"München"}';
const wav = Buffer.from('524946462600000057415645666d7420100000000100010080bb0000007701000200100064617461020000000040', 'hex');
const files = [['version.txt', Buffer.from('1.0.0')], ['content.otio', Buffer.from(text)], ['media/0001.wav', wav]] as const;
const read = (zip: Buffer) => readOtiozZip(new Blob([Uint8Array.from(zip)]), new AbortController().signal);
const rejected = /otio\.otioz(Invalid|Limit)/;

function extra(values: number[], tail?: 'duplicate' | 'unknown') {
  if (!values.length) return Buffer.alloc(0);
  const field = Buffer.alloc(4 + 8 * values.length);
  field.writeUInt16LE(1);
  field.writeUInt16LE(field.length - 4, 2);
  values.forEach((v, i) => field.writeBigUInt64LE(BigInt(v), 4 + 8 * i));
  return tail ? Buffer.concat([field, tail === 'duplicate' ? field : Buffer.of(0x34, 0x12, 0, 0)]) : field;
}

// Independent STORE/DEFLATE records. Python force_zip64 can keep a classic
// directory. An extended central offset alone needs no local extension.
type Profile = 'forced' | 'offset' | 'sentinels' | 'mirrored' | 'unused';
function archive(profile: Profile, append?: {at: 'local' | 'central'; kind: 'duplicate' | 'unknown'}) {
  const extended = profile === 'mirrored' || profile === 'sentinels';
  const local64 = extended || profile === 'forced';
  const offset64 = extended || profile === 'offset';
  const locals: Buffer[] = [], directory: Buffer[] = [];
  let start = 0;
  for (const [name, raw] of files) {
    const filename = Buffer.from(name);
    const bytes = raw === wav ? raw : deflateRawSync(raw);
    const sizes = [raw.length, bytes.length];
    const le = extra(local64 ? sizes : [], append?.at === 'local' ? append.kind : undefined);
    const ce = extra(offset64 ? [...(extended ? sizes : []), start] : [], append?.at === 'central' ? append.kind : undefined);
    const l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50);
    l.writeUInt16LE(profile === 'offset' ? 20 : 45, 4);
    l.writeUInt16LE(raw === wav ? 0 : 8, 8);
    l.writeUInt32LE(crc32(raw), 14);
    l.writeUInt32LE(local64 ? 0xffffffff : bytes.length, 18);
    l.writeUInt32LE(local64 ? 0xffffffff : raw.length, 22);
    l.writeUInt16LE(filename.length, 26);
    l.writeUInt16LE(le.length, 28);
    c.writeUInt32LE(0x02014b50);
    c.writeUInt16LE(0x032d, 4);
    l.copy(c, 6, 4);
    c.writeUInt16LE(45, 6);
    c.writeUInt32LE(extended ? 0xffffffff : bytes.length, 20);
    c.writeUInt32LE(extended ? 0xffffffff : raw.length, 24);
    c.writeUInt16LE(ce.length, 30);
    c.writeUInt32LE(offset64 ? 0xffffffff : start, 42);
    locals.push(l, filename, le, bytes);
    directory.push(c, filename, ce);
    start += l.length + filename.length + le.length + bytes.length;
  }
  const table = Buffer.concat(directory), record = start + table.length, locator = record + 56;
  const end = Buffer.alloc(22), wide = Buffer.alloc(56), pointer = Buffer.alloc(20);
  wide.writeUInt32LE(0x06064b50);
  wide.writeBigUInt64LE(44n, 4);
  wide.writeUInt16LE(0x032d, 12);
  wide.writeUInt16LE(45, 14);
  wide.writeBigUInt64LE(3n, 24);
  wide.writeBigUInt64LE(3n, 32);
  wide.writeBigUInt64LE(BigInt(table.length), 40);
  wide.writeBigUInt64LE(BigInt(start), 48);
  pointer.writeUInt32LE(0x07064b50);
  pointer.writeBigUInt64LE(BigInt(record), 8);
  pointer.writeUInt32LE(1, 16);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(3, 8);
  end.writeUInt16LE(3, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(start, 16);
  if (profile === 'sentinels') end.fill(0xff, 8, 20);
  const zip = Buffer.concat([...locals, table, ...(extended ? [wide, pointer] : []), end]);
  const local = 30 + files[0][0].length, central = start + 46 + files[0][0].length;
  return {zip, start, local, central, record, locator, trailer: zip.length - 22};
}

it.each(['forced', 'offset', 'sentinels', 'mirrored'] as const)('reads bounded ZIP64 with %s fields', async profile => {
  const result = await read(archive(profile).zip);
  expect(result.text).toBe(text);
  expect([...result.wavs.keys()]).toEqual([files[2][0]]);
  const media = result.wavs.get(files[2][0])!;
  expect(Buffer.from(await media.slice(0, media.size).arrayBuffer())).toEqual(wav);
});

it('rejects unnecessary version 4.5 and duplicate or unknown extra fields', async () => {
  const {zip} = archive('unused');
  await expect(read(zip)).rejects.toThrow(rejected);
  for (const version of [20, 45]) {
    const bad = archive('offset');
    bad.zip.writeUInt16LE(version, 4);
    bad.zip.writeUInt16LE(version, bad.start + 6);
    await expect(read(bad.zip)).rejects.toThrow(rejected);
  }
  for (const at of ['local', 'central'] as const) {
    for (const kind of ['unknown', 'duplicate'] as const) {
      await expect(read(archive('sentinels', {at, kind}).zip)).rejects.toThrow(rejected);
    }
  }
});

it('rejects disagreement in headers, sizes, offsets, disk numbers, lengths and end records', async () => {
  const {zip, local, start, central, record, locator, trailer} = archive('mirrored');
  for (const [base, offsets] of [
    [0, [4, 6, 8, 10, 14, 18, 22, 26, 28, 30]], [local, [0, 2, 4, 12]],
    [start, [6, 8, 20, 24, 30, 32, 34, 42]], [central, [0, 2, 4, 12, 20]],
    [record, [0, 4, 14, 16, 20, 24, 32, 40, 48]], [locator, [0, 4, 8, 16]],
    [trailer, [4, 6, 8, 10, 12, 16, 20]],
  ] as const) {
    for (const i of offsets) {
      const bad = Buffer.from(zip);
      bad[base + i] ^= 1;
      await expect(read(bad), 'byte ' + (base + i)).rejects.toThrow(rejected);
    }
  }
  const descriptors = Buffer.from(zip);
  descriptors[6] = descriptors[start + 8] = 8;
  await expect(read(descriptors)).rejects.toThrow(rejected);
});

it('rejects unsafe or oversized ZIP64 values even when the low 32 bits agree', async () => {
  const {zip, local, central, record, locator} = archive('sentinels');
  for (const at of [local + 4, local + 12, central + 4, central + 12, central + 20,
    record + 4, record + 24, record + 32, record + 40, record + 48, locator + 8]) {
    for (const high of [1n << 32n, 1n << 53n]) {
      const bad = Buffer.from(zip);
      bad.writeBigUInt64LE(bad.readBigUInt64LE(at) | high, at);
      await expect(read(bad), 'uint64 at ' + at).rejects.toThrow(rejected);
    }
  }
});
