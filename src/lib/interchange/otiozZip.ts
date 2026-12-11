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

export async function otiozZip(members: {name: string; bytes: Uint8Array}[], signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  check(members.length <= 514);
  const entries = members.map(({name, bytes}) => ({name, size: bytes.byteLength}));
  const archive = new Uint8Array(otiozSize(entries));
  const view = new DataView(archive.buffer);
  const encoder = new TextEncoder();
  const end = archive.length - endRecord;
  const directory = end - entries.reduce((sum, e) => sum + directoryHeader + e.name.length, 0);

  // Snapshot the payloads before yielding. CRCs must describe exactly the
  // bytes we publish even if the caller reuses a buffer while we work.
  let local = 0, central = directory;
  for (const [i, {name, size}] of entries.entries()) {
    const filename = encoder.encode(name);
    view.setUint32(local, 0x04034b50, true);
    view.setUint32(central, 0x02014b50, true);
    view.setUint16(central + 4, 10, true); // MS-DOS, ZIP 1.0
    view.setUint32(central + 38, 32, true); // DOS archive attribute
    view.setUint32(central + 42, local, true);
    for (const start of [local + 4, central + 6]) {
      view.setUint16(start, 10, true);
      view.setUint16(start + 8, 33, true); // 1980-01-01 at 00:00
      view.setUint32(start + 14, size, true);
      view.setUint32(start + 18, size, true);
      view.setUint16(start + 22, filename.length, true);
    }
    archive.set(filename, local + localHeader);
    archive.set(filename, central + directoryHeader);
    archive.set(members[i].bytes, local + localHeader + filename.length);
    local += localHeader + filename.length + size;
    central += directoryHeader + filename.length;
  }
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 8, entries.length, true);
  view.setUint16(end + 10, entries.length, true);
  view.setUint32(end + 12, end - directory, true);
  view.setUint32(end + 16, directory, true);

  local = 0;
  central = directory;
  const checksum = makeChecksum(signal);
  for (const {name, size} of entries) {
    const start = local + localHeader + name.length;
    const crc = await checksum(archive.subarray(start, start + size));
    signal.throwIfAborted();
    view.setUint32(local + 14, crc, true);
    view.setUint32(central + 16, crc, true);
    local = start + size;
    central += directoryHeader + name.length;
  }
  return new Blob([archive], {type: 'application/zip'});
}

function valid(ok: boolean) {
  if (!ok) throw new Error('otio.otiozInvalid');
}

function zipMembers(data: Uint8Array<ArrayBuffer>) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const end = data.length - endRecord;
  valid(end >= 0 && u32(end) === 0x06054b50 && u32(end + 4) === 0 && u16(end + 20) === 0);
  const count = u16(end + 10), directory = u32(end + 16);
  check(count <= 514);
  valid(count >= 3 && count === u16(end + 8) && directory + u32(end + 12) === end);

  // Require one contiguous sequence of local records in directory order,
  // with exactly matching flags, methods, timestamps, CRCs, sizes and names.
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const names = new Set<string>();
  const entries = [];
  let local = 0, central = directory, expanded = 0;
  for (let i = 0; i < count; i++) {
    valid(central + directoryHeader <= end && u32(central) === 0x02014b50 &&
      local + localHeader <= directory && u32(local) === 0x04034b50 && u32(central + 42) === local);
    const flags = u16(central + 8), method = u16(central + 10), attributes = u32(central + 38);
    const packed = u32(central + 20), size = u32(central + 24), length = u16(central + 28);
    valid([10, 20].includes(u16(central + 6)) && (flags === 0 || flags === 0x800) &&
      u32(central + 30) === 0 && u16(central + 34) === 0 && (attributes & 0x18) === 0 &&
      [0, 8].includes(attributes >>> 28)); // Ordinary files only.
    const start = local + localHeader + length;
    const next = central + directoryHeader + length;
    check(length <= 1024);
    valid(next <= end && start + packed <= directory && packed > 0 && size > 0);
    const filename = data.subarray(central + directoryHeader, next);
    valid(data.subarray(local + 4, local + localHeader).every((b, j) => b === data[central + 6 + j]) &&
      filename.every((b, j) => b === data[local + localHeader + j] && (b < 128 || flags === 0x800)));
    const name = decoder.decode(filename);
    const key = name.normalize('NFC').toLowerCase();
    valid(!names.has(key));
    names.add(key);

    // The official OTIOZ adapter stores raw filenames, including UTF-8,
    // spaces, # and %. Treat them as exact map keys. Never resolve URLs.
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
    entries.push({name, size, method, crc: u32(central + 16), bytes: data.subarray(start, start + packed)});
    local = start + packed;
    central = next;
  }
  valid(local === directory && central === end &&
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

/** Read in memory. No member reaches the caller until every CRC passes. */
export async function readOtiozZip(blob: Blob, signal: AbortSignal): Promise<{
  text: string; wavs: Map<string, Uint8Array>;
}> {
  signal.throwIfAborted();
  check(blob.size <= maxBytes);
  const archive = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  valid(archive.length === blob.size);
  const wavs = new Map<string, Uint8Array>();
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const checksum = makeChecksum(signal);
  let text = '';
  try {
    for (const entry of zipMembers(archive)) {
      const bytes = entry.method === 0 ? entry.bytes : await inflate(entry.bytes, entry.size, signal);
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
