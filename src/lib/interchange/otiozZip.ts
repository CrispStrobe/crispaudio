import {OTIO_MAX_BYTES} from './readOtio';

// ZIP32 only. No extras, descriptors, split archives or comments.
const maxBytes = 64 * 1024 * 1024;
const localHeader = 30, directoryHeader = 46, endRecord = 22;
const crcTable = Uint32Array.from({length: 256}, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

function check(ok: boolean) {
  if (!ok) throw new Error('otio.otiozLimit');
}

// The writer uses STORE and fixed ASCII names for all members.
export function otiozSize(members: {name: string; size: number}[]): number {
  check(members.length >= 3 && members.length <= 514);
  let total = endRecord;
  for (let i = 0; i < members.length; i++) {
    const expected = i === 0 ? 'version.txt' : i === 1 ? 'content.otio' :
      'media/' + String(i - 1).padStart(4, '0') + '.wav';
    check(members[i]?.name === expected);
    const {name, size} = members[i];
    check(Number.isSafeInteger(size) && size >= 0);
    total += localHeader + directoryHeader + 2 * name.length + size;
    check(total <= maxBytes);
  }
  return total;
}

// The Blob boundary provides an immutable snapshot. Read it in bounded slices
// and keep ZIP headers separate from media; never allocate a whole ZIP array.
const ioChunk = 1024 * 1024;
type Member = {name: string; bytes: Uint8Array | Blob};

// A stored WAV keeps just its coordinates in the archive. Even creating a
// whole-member Blob slice can copy the payload in some implementations.
export interface BlobRange {
  readonly size: number;
  slice(start: number, end: number): Blob;
}

function memberRange(blob: Blob, start: number, size: number): BlobRange {
  return {
    size,
    slice(from, to) {
      valid(Number.isSafeInteger(from) && Number.isSafeInteger(to) &&
        from >= 0 && from <= to && to <= size && to - from <= ioChunk);
      return blob.slice(start + from, start + to);
    },
  };
}

async function range(blob: BlobRange, start: number, size: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  valid(Number.isSafeInteger(start) && Number.isSafeInteger(size) &&
    start >= 0 && size >= 0 && start + size <= blob.size);
  if (size <= ioChunk) {
    const bytes = new Uint8Array(await blob.slice(start, start + size).arrayBuffer());
    signal.throwIfAborted();
    valid(bytes.length === size);
    return bytes;
  }
  // Only the bounded OTIO document needs a contiguous array.
  const bytes = new Uint8Array(size);
  for (let pos = 0; pos < size; pos += ioChunk) {
    bytes.set(await range(blob, start + pos, Math.min(ioChunk, size - pos), signal), pos);
  }
  return bytes;
}

// Share the work budget across members. Many small WAVs must also yield.
function makeChecksum(signal: AbortSignal) {
  let budget = ioChunk;
  return async (source: BlobRange | Uint8Array, previous = 0) => {
    let crc = ~previous;
    const size = ArrayBuffer.isView(source) ? source.length : source.size;
    for (let offset = 0; offset < size;) {
      const length = Math.min(budget, size - offset);
      const bytes = ArrayBuffer.isView(source)
        ? source.subarray(offset, offset + length)
        : await range(source, offset, length, signal);
      for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      offset += length;
      budget -= length;
      if (!budget) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        budget = ioChunk;
      }
    }
    return ~crc >>> 0;
  };
}

type Block = Uint8Array<ArrayBuffer>;
type StreamMember = {name: string; size: number; blocks: AsyncIterable<Block>};
export type OtiozSink = (kind: 'header' | 'data' | 'crc' | 'index', offset: number, bytes: Block) => Promise<void>;

/** STORE requires a checksum before the payload. Fill it in once per member
 * after consuming its blocks. Never re-encode a source to compute its CRC. */
export async function streamOtiozZip(members: StreamMember[], signal: AbortSignal, write: OtiozSink) {
  signal.throwIfAborted();
  const size = otiozSize(members);
  const encoder = new TextEncoder();
  const checksum = makeChecksum(signal);
  const directorySize = members.reduce((sum, f) => sum + directoryHeader + f.name.length, 0);
  const directory = new Uint8Array(directorySize + endRecord);
  const c = new DataView(directory.buffer);
  let offset = 0, pos = 0;
  for (const entry of members) {
    signal.throwIfAborted();
    const filename = encoder.encode(entry.name);
    const local = new Uint8Array(localHeader + filename.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    c.setUint32(pos, 0x02014b50, true);
    c.setUint16(pos + 4, 10, true);
    c.setUint32(pos + 38, 32, true);
    c.setUint32(pos + 42, offset, true);
    for (const [view, start] of [[l, 4], [c, pos + 6]] as const) {
      view.setUint16(start, 10, true);
      view.setUint16(start + 8, 33, true);
      view.setUint32(start + 14, entry.size, true);
      view.setUint32(start + 18, entry.size, true);
      view.setUint16(start + 22, filename.length, true);
    }
    local.set(filename, localHeader);
    directory.set(filename, pos + directoryHeader);
    const patch = offset + 14;
    const start = offset;
    offset += local.length;
    await write('header', start, local);
    signal.throwIfAborted();
    const end = offset + entry.size;
    let crc = 0;
    for await (const bytes of entry.blocks) {
      signal.throwIfAborted();
      check(bytes.length > 0 && bytes.length <= ioChunk && offset + bytes.length <= end);
      crc = await checksum(bytes, crc);
      signal.throwIfAborted();
      const at = offset;
      offset += bytes.length;
      await write('data', at, bytes);
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    check(offset === end);
    c.setUint32(pos + 16, crc, true);
    await write('crc', patch, directory.slice(pos + 16, pos + 20));
    pos += directoryHeader + filename.length;
  }
  check(pos === directorySize && offset + directory.length === size);
  c.setUint32(pos, 0x06054b50, true);
  c.setUint16(pos + 8, members.length, true);
  c.setUint16(pos + 10, members.length, true);
  c.setUint32(pos + 12, directorySize, true);
  c.setUint32(pos + 16, offset, true);
  signal.throwIfAborted();
  await write('index', offset, directory);
  signal.throwIfAborted();
}

/** Only browser download needs to retain the entire archive. Keep mutable
 * headers separate until patched. Freeze each PCM block as it arrives. */
export async function otiozBlob(members: StreamMember[], signal: AbortSignal): Promise<Blob> {
  const parts: BlobPart[] = [];
  let header: Block | undefined;
  await streamOtiozZip(members, signal, async (kind, _, bytes) => {
    if (kind === 'header') {
      header = bytes;
      parts.push(header);
    } else if (kind === 'crc') {
      header!.set(bytes, 14);
    } else {
      parts.push(new Blob([bytes]));
    }
  });
  return new Blob(parts, {type: 'application/zip'});
}

export async function* otiozBlocks(bytes: Uint8Array<ArrayBuffer>) {
  for (let pos = 0; pos < bytes.length; pos += ioChunk) {
    yield bytes.subarray(pos, pos + ioChunk);
  }
}

export async function otiozZip(members: Member[], signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const entries = members.map(({name, bytes}) => ({
    name, size: bytes instanceof Blob ? bytes.size : bytes.byteLength,
  }));
  otiozSize(entries);
  // Snapshot mutable inputs synchronously before any checksum yields.
  async function* blocks(blob: Blob) {
    for (let pos = 0; pos < blob.size; pos += ioChunk) {
      yield await range(blob, pos, Math.min(ioChunk, blob.size - pos), signal);
    }
  }
  return otiozBlob(entries.map((entry, i) => {
    const {bytes} = members[i];
    return {...entry, blocks: bytes instanceof Blob ? blocks(bytes) : otiozBlocks(new Uint8Array(bytes))};
  }), signal);
}

function valid(ok: boolean) {
  if (!ok) throw new Error('otio.otiozInvalid');
}

async function zipMembers(blob: Blob, signal: AbortSignal) {
  const end = blob.size - endRecord;
  valid(end >= 0);
  const trailer = await range(blob, end, endRecord, signal);
  const e = new DataView(trailer.buffer);
  valid(e.getUint32(0, true) === 0x06054b50 && e.getUint32(4, true) === 0 && e.getUint16(20, true) === 0);
  const count = e.getUint16(10, true), directory = e.getUint32(16, true);
  const directorySize = e.getUint32(12, true);
  check(count <= 514);
  valid(count >= 3 && count === e.getUint16(8, true) &&
    directory + directorySize === end && directorySize >= count * directoryHeader);
  check(directorySize <= count * (directoryHeader + 1024));

  // Read only the bounded directory and each corresponding local header.
  const table = await range(blob, directory, directorySize, signal);
  const view = new DataView(table.buffer);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const names = new Set<string>();
  const entries = [];
  let local = 0, central = 0, expanded = 0;
  for (let i = 0; i < count; i++) {
    valid(central + directoryHeader <= table.length && u32(central) === 0x02014b50 &&
      local + localHeader <= directory && u32(central + 42) === local);
    const flags = u16(central + 8), method = u16(central + 10), attributes = u32(central + 38);
    const packed = u32(central + 20), size = u32(central + 24), length = u16(central + 28);
    valid([10, 20].includes(u16(central + 6)) && (flags === 0 || flags === 0x800) &&
      u32(central + 30) === 0 && u16(central + 34) === 0 && (attributes & 0x18) === 0 &&
      [0, 8].includes(attributes >>> 28));
    const start = local + localHeader + length;
    const next = central + directoryHeader + length;
    check(length <= 1024);
    valid(next <= table.length && start + packed <= directory && packed > 0 && size > 0);
    const filename = table.subarray(central + directoryHeader, next);
    const header = await range(blob, local, localHeader + length, signal);
    valid(new DataView(header.buffer).getUint32(0, true) === 0x04034b50 &&
      header.subarray(4, localHeader).every((byte, j) => byte === table[central + 6 + j]) &&
      filename.every((byte, j) => byte === header[localHeader + j] && (byte < 128 || flags === 0x800)));
    const name = decoder.decode(filename);
    const key = name.normalize('NFC').toLowerCase();
    valid(!names.has(key));
    names.add(key);

    // Names are exact map keys, never resolved as URLs or filesystem paths.
    const document = name === 'version.txt' || name === 'content.otio';
    if (!document) {
      valid(name.startsWith('media/') && /^[^/\\:*?"<>|]+\.wav$/i.test(name.slice(6)) &&
        !/\p{Cc}|%2f|%5c/iu.test(name));
    }
    valid(method === 0 ? packed === size : method === 8 && document);
    if (name === 'version.txt') valid(size === 5);
    if (name === 'content.otio') check(size <= OTIO_MAX_BYTES);
    expanded += size;
    check(expanded <= maxBytes);
    entries.push({name, size, method, crc: u32(central + 16), start, packed});
    local = start + packed;
    central = next;
  }
  valid(local === directory && central === table.length &&
    entries.some(e => e.name === 'version.txt') && entries.some(e => e.name === 'content.otio'));
  return entries;
}

// OpenTimelineIO compresses both text members. Feed small input chunks so
// one native transform cannot queue an entire oversized output in memory.
async function inflate(input: BlobRange, size: number, signal: AbortSignal) {
  const output = new Uint8Array(size);
  let block = new Uint8Array(0), pos = 0, offset = 0, written = 0;
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (pos >= block.length) {
        if (offset >= input.size) return controller.close();
        block = await range(input, offset, Math.min(65536, input.size - offset), signal);
        offset += block.length;
        pos = 0;
      }
      controller.enqueue(block.subarray(pos, pos + 1024));
      pos += 1024;
    },
  });
  const reader = stream.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  try {
    for (;;) {
      signal.throwIfAborted();
      const {value, done} = await reader.read();
      if (done) break;
      valid(written + value.length <= size);
      output.set(value, written);
      written += value.length;
    }
    valid(written === size);
    return output;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Keep WAVs as ranges in the immutable archive. Verify every CRC before
 * exposing any member to the decoder. */
export async function readOtiozZip(blob: Blob, signal: AbortSignal): Promise<{
  text: string; wavs: Map<string, BlobRange>;
}> {
  signal.throwIfAborted();
  check(blob.size <= maxBytes);
  const wavs = new Map<string, BlobRange>();
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const checksum = makeChecksum(signal);
  let text = '';
  try {
    for (const entry of await zipMembers(blob, signal)) {
      const packed = memberRange(blob, entry.start, entry.packed);
      if (entry.name.startsWith('media/')) {
        valid(await checksum(packed) === entry.crc);
        wavs.set(entry.name, packed);
      } else {
        const bytes = entry.method === 0
          ? await range(packed, 0, entry.size, signal)
          : await inflate(packed, entry.size, signal);
        valid(await checksum(bytes) === entry.crc);
        if (entry.name === 'version.txt') valid(decoder.decode(bytes) === '1.0.0');
        else text = decoder.decode(bytes);
      }
      signal.throwIfAborted();
    }
    return {text, wavs};
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'otio.otiozLimit') throw error;
    throw new Error('otio.otiozInvalid', {cause: error});
  }
}
