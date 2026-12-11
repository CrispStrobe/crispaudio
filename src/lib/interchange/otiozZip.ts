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

// Share the work budget across members. Many small WAVs must also yield.
function makeChecksum(signal: AbortSignal) {
  const chunk = 1024 * 1024;
  let budget = chunk;
  return async (bytes: Uint8Array) => {
    let crc = 0xffffffff, pos = 0;
    while (pos < bytes.length) {
      const next = Math.min(bytes.length, pos + budget);
      budget -= next - pos;
      for (; pos < next; pos++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[pos]) & 255];
      if (budget === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        budget = chunk;
      }
    }
    return ~crc >>> 0;
  };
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

async function range(blob: Blob, start: number, size: number, signal: AbortSignal) {
  signal.throwIfAborted();
  valid(Number.isSafeInteger(start) && Number.isSafeInteger(size) &&
    start >= 0 && size >= 0 && start + size <= blob.size);
  const bytes = new Uint8Array(size);
  for (let pos = 0; pos < size; pos += ioChunk) {
    const count = Math.min(ioChunk, size - pos);
    const part = new Uint8Array(await blob.slice(start + pos, start + pos + count).arrayBuffer());
    signal.throwIfAborted();
    valid(part.length === count);
    bytes.set(part, pos);
  }
  return bytes;
}

function makeBlobChecksum(signal: AbortSignal) {
  let budget = ioChunk;
  return async (blob: Blob) => {
    let crc = 0xffffffff;
    for (let offset = 0; offset < blob.size;) {
      const length = Math.min(budget, blob.size - offset);
      const bytes = await range(blob, offset, length, signal);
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

export async function otiozZip(members: Member[], signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const entries = members.map(({name, bytes}) => ({
    name, size: bytes instanceof Blob ? bytes.size : bytes.byteLength,
  }));
  const size = otiozSize(entries);
  // Snapshot mutable inputs synchronously before any checksum yields.
  const payloads = members.map(({bytes}) => bytes instanceof Blob
    ? bytes : new Blob([new Uint8Array(bytes)]));
  const parts: BlobPart[] = [], directory: BlobPart[] = [];
  const encoder = new TextEncoder();
  const checksum = makeBlobChecksum(signal);
  let offset = 0, directorySize = 0;
  for (const [i, entry] of entries.entries()) {
    const filename = encoder.encode(entry.name);
    const local = new Uint8Array(localHeader + filename.length);
    const central = new Uint8Array(directoryHeader + filename.length);
    const l = new DataView(local.buffer), c = new DataView(central.buffer);
    const crc = await checksum(payloads[i]);
    signal.throwIfAborted();
    l.setUint32(0, 0x04034b50, true);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 10, true);
    c.setUint32(38, 32, true);
    c.setUint32(42, offset, true);
    for (const [view, start] of [[l, 4], [c, 6]] as const) {
      view.setUint16(start, 10, true);
      view.setUint16(start + 8, 33, true);
      view.setUint32(start + 10, crc, true);
      view.setUint32(start + 14, entry.size, true);
      view.setUint32(start + 18, entry.size, true);
      view.setUint16(start + 22, filename.length, true);
    }
    local.set(filename, localHeader);
    central.set(filename, directoryHeader);
    parts.push(local, payloads[i]);
    directory.push(central);
    offset += local.length + entry.size;
    directorySize += central.length;
  }
  const end = new Uint8Array(endRecord), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  signal.throwIfAborted();
  const result = new Blob([...parts, ...directory, end], {type: 'application/zip'});
  check(result.size === size);
  return result;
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
async function inflate(bytes: Uint8Array<ArrayBuffer>, size: number, signal: AbortSignal) {
  const output = new Uint8Array(size);
  let offset = 0, written = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + 1024));
      offset += 1024;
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

/** Read bounded Blob slices. The returned WAVs remain materialized; no member
 * reaches the caller until every CRC passes. */
export async function readOtiozZip(blob: Blob, signal: AbortSignal): Promise<{
  text: string; wavs: Map<string, Uint8Array>;
}> {
  signal.throwIfAborted();
  check(blob.size <= maxBytes);
  const wavs = new Map<string, Uint8Array>();
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const checksum = makeChecksum(signal);
  let text = '';
  try {
    for (const entry of await zipMembers(blob, signal)) {
      const packed = await range(blob, entry.start, entry.packed, signal);
      const bytes = entry.method === 0 ? packed : await inflate(packed, entry.size, signal);
      valid(await checksum(bytes) === entry.crc);
      signal.throwIfAborted();
      if (entry.name === 'version.txt') valid(decoder.decode(bytes) === '1.0.0');
      else if (entry.name === 'content.otio') text = decoder.decode(bytes);
      else wavs.set(entry.name, bytes);
    }
    return {text, wavs};
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'otio.otiozLimit') throw error;
    throw new Error('otio.otiozInvalid', {cause: error});
  }
}
