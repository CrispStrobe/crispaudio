import {crc32} from 'node:zlib';
import {expect, it, vi} from 'vitest';
import {
  otiozBlob, otiozBlocks, otiozSize, planOtiozStream, readOtiozZip, streamOtiozZip,
} from '../../../src/lib/interchange/otiozZip';

const signal = new AbortController().signal;
const sentinel = 0xffffffff;
const data = ['1.0.0', '{}', 'WAV payload'].map(t => new TextEncoder().encode(t));
const names = ['version.txt', 'content.otio', 'media/0001.wav'];
const members = (size = data[2].length) => names.map((name, i) =>
  ({name, size: i === 2 ? size : data[i].length, blocks: otiozBlocks(data[i])}));

it('writes forced ZIP64 local, central and both end records with independently checked CRCs', async () => {
  const files = members();
  const plan = planOtiozStream(files, 'zip64');
  expect(plan.size).toBe(otiozSize(files) + 3 * (20 + 28) + 56 + 20);
  const zip = Buffer.alloc(plan.size);
  const trace: string[] = [];
  await plan.stream(signal, async (kind, at, bytes) => {
    trace.push(kind);
    zip.set(bytes, at);
  });
  expect(trace).toEqual([...names.flatMap(() => ['header', 'data', 'crc']), 'index']);
  const end = zip.length - 22, wide = end - 76;
  const u16 = (p: number) => zip.readUInt16LE(p);
  const u32 = (p: number) => zip.readUInt32LE(p);
  const u64 = (p: number) => Number(zip.readBigUInt64LE(p));
  expect([u32(end), u16(end + 8), u32(end + 16)]).toEqual([0x06054b50, 3, sentinel]);
  expect([u32(wide), u64(wide + 4), u16(wide + 14), u64(wide + 24), u64(wide + 32)])
    .toEqual([0x06064b50, 44, 45, 3, 3]);
  expect([u32(wide + 56), u64(wide + 64), u32(wide + 72)]).toEqual([0x07064b50, wide, 1]);
  let local = 0, central = u64(wide + 48);
  expect(u64(wide + 40)).toBe(wide - central);
  for (const [i, {name, size}] of files.entries()) {
    const le = local + 30 + name.length, ce = central + 46 + name.length;
    expect([u16(local + 4), u16(local + 28), u16(central + 6), u16(central + 30)]).toEqual([45, 20, 45, 28]);
    expect([u32(local + 14), u32(central + 16)]).toEqual([crc32(data[i]), crc32(data[i])]);
    for (const p of [local + 18, local + 22, central + 20, central + 24, central + 42]) expect(u32(p)).toBe(sentinel);
    expect([u16(le), u16(le + 2), u64(le + 4), u64(le + 12)]).toEqual([1, 16, size, size]);
    expect([u16(ce), u16(ce + 2), u64(ce + 4), u64(ce + 12), u64(ce + 20)]).toEqual([1, 24, size, size, local]);
    local = le + 20 + size;
    central = ce + 28;
  }
  expect([local, central]).toEqual([u64(wide + 48), wide]);
  const {wavs} = await readOtiozZip(new Blob([Uint8Array.from(zip)]), signal);
  expect(wavs.get(names[2])?.size).toBe(data[2].length);
});

it('widens the directory, local offsets and sizes independently at the exact reserved value', () => {
  const prefix = members(0);
  const local = prefix.reduce((n, f) => n + 30 + f.name.length + f.size, 0);
  const overhead = otiozSize(prefix);
  const planSize = (n: number) => planOtiozStream(members(n)).size;
  expect(planSize(sentinel - local - 1)).toBe(overhead + sentinel - local - 1);
  expect(planSize(sentinel - local)).toBe(overhead + sentinel - local + 76);
  expect(planSize(sentinel - 1)).toBe(overhead + sentinel - 1 + 76);
  expect(planSize(sentinel)).toBe(overhead + sentinel + 76 + 20 + 20);
  const next = {...prefix[2], size: 1, name: 'media/0002.wav'};
  const plus = (n: number) => planOtiozStream([...members(n), next]).size;
  expect(plus(sentinel - local) - plus(sentinel - local - 1)).toBe(1 + 12);
  expect(() => planOtiozStream(members(Number.MAX_SAFE_INTEGER))).toThrow('otio.otiozLimit');
});

it('keeps large archives out of the production stream and Blob builder before reading a block', async () => {
  const write = vi.fn();
  const files = members(2 ** 32 + 4);
  await expect(streamOtiozZip(files, signal, write)).rejects.toThrow('otio.otiozLimit');
  await expect(otiozBlob(files, signal)).rejects.toThrow('otio.otiozLimit');
  expect(write).not.toHaveBeenCalled();
  // The qualification writer can emit this header but must reject the
  // deliberately short producer without patching that member or indexing.
  await expect(planOtiozStream(files).stream(signal, write)).rejects.toThrow('otio.otiozLimit');
  const headers = write.mock.calls.filter(([kind]) => kind === 'header');
  const wide = Buffer.from(headers[2][2]);
  expect(wide.readBigUInt64LE(wide.length - 8)).toBe(2n ** 32n + 4n);
  expect(write.mock.calls.at(-1)?.[0]).toBe('data');
});

it('cancels a forced ZIP64 transfer at the first CRC acknowledgement', async () => {
  const controller = new AbortController(), trace: string[] = [];
  const plan = planOtiozStream(members(), 'zip64');
  await expect(plan.stream(controller.signal, async kind => {
    trace.push(kind);
    if (kind === 'crc') controller.abort();
  })).rejects.toMatchObject({name: 'AbortError'});
  expect(trace).toEqual(['header', 'data', 'crc']);
});
