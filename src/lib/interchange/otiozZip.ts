import {nativeOutputLimit} from '../nativeOutputLimit';
import {OTIO_MAX_BYTES} from './readOtio';

// Single-disk ZIP32 and ZIP64 without descriptors or comments.
export const otiozMemoryLimit = 64 * 1024 * 1024;
const localHeader = 30, directoryHeader = 46, endRecord = 22;
const crcTable = Uint32Array.from({length: 256}, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

function check(ok: boolean) {
  if (!ok) throw new Error('otio.otiozLimit');
}

const sentinel = 0xffffffff;
const zip64End = 56, zip64Locator = 20;
type Entry = {name: string; size: number};
type Placement = Entry & {offset: number; localExtra: number; centralExtra: number; wideOffset: boolean};

// STORE with fixed ASCII names. Compute both sets of fields before touching
// the sink. ZIP64 values are required *at* the reserved 32-bit sentinel.
// The count and directory size always fit their classic fields (514 entries).
function layout(members: Entry[], force: boolean) {
  check(members.length >= 3 && members.length <= 514);
  let offset = 0, directorySize = 0;
  const entries: Placement[] = [];
  for (let i = 0; i < members.length; i++) {
    const expected = i === 0 ? 'version.txt' : i === 1 ? 'content.otio' :
      'media/' + String(i - 1).padStart(4, '0') + '.wav';
    check(members[i]?.name === expected);
    const {name, size} = members[i];
    check(Number.isSafeInteger(size) && size >= 0);
    const wideSize = force || size >= sentinel, wideOffset = force || offset >= sentinel;
    const localExtra = wideSize ? 20 : 0;
    const centralExtra = wideOffset ? (wideSize ? 28 : 12) : localExtra;
    entries.push({name, size, offset, localExtra, centralExtra, wideOffset});
    offset += localHeader + name.length + localExtra + size;
    directorySize += directoryHeader + name.length + centralExtra;
  }
  const wide = force || offset >= sentinel;
  const trailer = endRecord + (wide ? zip64End + zip64Locator : 0);
  const size = offset + directorySize + trailer;
  check(Number.isSafeInteger(size));
  return {size, entries, directorySize, trailer, wide};
}

// The desktop queue can stream a larger archive to a private file. Keep
// this separate from the memory limits on downloads and resident imports.
export function otiozOutput(members: Entry[], target: 'desktop' | 'browser') {
  const desktop = target === 'desktop';
  const error = desktop ? 'otio.otiozNativeLimit' : 'otio.otiozLimit';
  if (members.length > 514) throw new Error(error);
  const {size, wide} = layout(members, false);
  if (size > (desktop ? nativeOutputLimit : otiozMemoryLimit)) throw new Error(error);
  return {size, zip64: wide};
}

export function otiozSize(members: Entry[]): number {
  return otiozOutput(members, 'browser').size;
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

function memberRange(blob: BlobRange, start: number, size: number): BlobRange {
  return {
    size,
    ...('name' in blob && typeof blob.name === 'string' ? {name: blob.name} : {}),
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

function updateCrc(previous: number, bytes: Uint8Array) {
  let crc = ~previous;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  return ~crc >>> 0;
}

// Share the work budget across members. Many small WAVs must also yield.
function makeChecksum(signal: AbortSignal) {
  let budget = ioChunk;
  return async (source: BlobRange | Uint8Array, previous = 0) => {
    let crc = previous;
    const size = ArrayBuffer.isView(source) ? source.length : source.size;
    for (let offset = 0; offset < size;) {
      const length = Math.min(budget, size - offset);
      const bytes = ArrayBuffer.isView(source)
        ? source.subarray(offset, offset + length)
        : await range(source, offset, length, signal);
      crc = updateCrc(crc, bytes);
      offset += length;
      budget -= length;
      if (!budget) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        budget = ioChunk;
      }
    }
    return crc;
  };
}

type Block = Uint8Array<ArrayBuffer>;
type StreamMember = Entry & {blocks: AsyncIterable<Block>};
/** Consume or copy data before resolving. WAV storage can be reused on the next pull. */
export type OtiozSink = (kind: 'header' | 'data' | 'crc' | 'index', offset: number, bytes: Block) => Promise<void>;

/** Low-level seekable writer for native staging and large-file qualification.
 * The wire size is independent of admission. The review and Blob builder
 * enforce their own limits. Force all fields wide to
 * exercise the full native protocol on small recordings. */
export function planOtiozStream(members: StreamMember[], mode: 'auto' | 'zip64' = 'auto') {
  const plan = layout(members, mode === 'zip64');
  const blocks = members.map(m => m.blocks);
  return {
    size: plan.size,
    stream: (signal: AbortSignal, write: OtiozSink) => writeZip(plan, blocks, signal, write),
  };
}

export async function streamOtiozZip(members: StreamMember[], signal: AbortSignal, write: OtiozSink) {
  signal.throwIfAborted();
  const plan = planOtiozStream(members);
  check(plan.size <= otiozMemoryLimit);
  await plan.stream(signal, write);
}

function zip64Extra(view: DataView, at: number, length: number, size?: number, offset?: number) {
  if (!length) return;
  view.setUint16(at, 1, true);
  view.setUint16(at + 2, length - 4, true);
  if (size !== undefined) {
    view.setBigUint64(at + 4, BigInt(size), true);
    view.setBigUint64(at + 12, BigInt(size), true);
  }
  if (offset !== undefined) view.setBigUint64(at + length - 8, BigInt(offset), true);
}

/** STORE requires a checksum before the payload. Fill it in once per member
 * after consuming its blocks. Never re-encode a source to compute its CRC. */
async function writeZip(
  {size, entries, directorySize, trailer, wide}: ReturnType<typeof layout>,
  blocks: AsyncIterable<Block>[], signal: AbortSignal, write: OtiozSink,
) {
  signal.throwIfAborted();
  const encoder = new TextEncoder();
  const checksum = makeChecksum(signal);
  const directory = new Uint8Array(directorySize + trailer);
  const c = new DataView(directory.buffer);
  let offset = 0, pos = 0;
  for (const [i, entry] of entries.entries()) {
    signal.throwIfAborted();
    const {localExtra, centralExtra, wideOffset} = entry;
    check(offset === entry.offset);
    const filename = encoder.encode(entry.name);
    const local = new Uint8Array(localHeader + filename.length + localExtra);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    c.setUint32(pos, 0x02014b50, true);
    c.setUint16(pos + 4, centralExtra ? 45 : 10, true);
    c.setUint32(pos + 38, 32, true);
    c.setUint32(pos + 42, wideOffset ? sentinel : offset, true);
    for (const [view, start, length] of [[l, 4, localExtra], [c, pos + 6, centralExtra]] as const) {
      view.setUint16(start, length ? 45 : 10, true);
      view.setUint16(start + 8, 33, true);
      view.setUint32(start + 14, localExtra ? sentinel : entry.size, true);
      view.setUint32(start + 18, localExtra ? sentinel : entry.size, true);
      view.setUint16(start + 22, filename.length, true);
      view.setUint16(start + 24, length, true);
    }
    local.set(filename, localHeader);
    directory.set(filename, pos + directoryHeader);
    zip64Extra(l, localHeader + filename.length, localExtra, entry.size);
    zip64Extra(c, pos + directoryHeader + filename.length, centralExtra,
      localExtra ? entry.size : undefined, wideOffset ? offset : undefined);
    const patch = offset + 14;
    const start = offset;
    offset += local.length;
    await write('header', start, local);
    signal.throwIfAborted();
    const end = offset + entry.size;
    let crc = 0;
    for await (const bytes of blocks[i]) {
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
    pos += directoryHeader + filename.length + centralExtra;
  }
  check(pos === directorySize && offset + directory.length === size);
  if (wide) {
    c.setUint32(pos, 0x06064b50, true);
    c.setBigUint64(pos + 4, 44n, true);
    c.setUint16(pos + 12, 45, true);
    c.setUint16(pos + 14, 45, true);
    c.setBigUint64(pos + 24, BigInt(entries.length), true);
    c.setBigUint64(pos + 32, BigInt(entries.length), true);
    c.setBigUint64(pos + 40, BigInt(directorySize), true);
    c.setBigUint64(pos + 48, BigInt(offset), true);
    pos += zip64End;
    c.setUint32(pos, 0x07064b50, true);
    c.setBigUint64(pos + 8, BigInt(offset + directorySize), true);
    c.setUint32(pos + 16, 1, true);
    pos += zip64Locator;
  }
  c.setUint32(pos, 0x06054b50, true);
  c.setUint16(pos + 8, entries.length, true);
  c.setUint16(pos + 10, entries.length, true);
  c.setUint32(pos + 12, directorySize, true);
  c.setUint32(pos + 16, wide ? sentinel : offset, true);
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

// No accepted size, offset or count can exceed the archive admission cap.
// Narrow to Number only after the exact unsigned 64-bit comparison.
function bounded64(view: DataView, at: number) {
  const value = view.getBigUint64(at, true);
  check(value <= BigInt(nativeOutputLimit));
  return Number(value);
}

async function directoryInfo(blob: BlobRange, signal: AbortSignal) {
  let end = blob.size - endRecord;
  const trailer = await range(blob, end, endRecord, signal);
  const e = new DataView(trailer.buffer);
  valid(e.getUint32(0, true) === 0x06054b50 && e.getUint32(4, true) === 0 && e.getUint16(20, true) === 0);
  let count = e.getUint16(10, true), directory = e.getUint32(16, true), directorySize = e.getUint32(12, true);
  valid(e.getUint16(8, true) === count);

  // ZIP64 v1 ends in a 56-byte record and 20-byte locator. Python may
  // mirror all the values in the classic trailer instead of using sentinels.
  if (directory + directorySize !== end || count === 0xffff) {
    end -= 76;
    const tail = new DataView((await range(blob, end, 76, signal)).buffer);
    valid(tail.getUint32(56, true) === 0x07064b50 && tail.getUint32(60, true) === 0 &&
      bounded64(tail, 64) === end && tail.getUint32(72, true) === 1);
    valid(tail.getUint32(0, true) === 0x06064b50 && tail.getBigUint64(4, true) === 44n &&
      tail.getUint16(14, true) === 45 && tail.getBigUint64(16, true) === 0n);
    const total = bounded64(tail, 32), size = bounded64(tail, 40), start = bounded64(tail, 48);
    valid(bounded64(tail, 24) === total && (count === 0xffff || count === total) &&
      (directorySize === sentinel || directorySize === size) && (directory === sentinel || directory === start));
    count = total;
    directorySize = size;
    directory = start;
  }
  check(count <= 514);
  valid(count >= 3 && directory + directorySize === end && directorySize >= count * directoryHeader);
  check(directorySize <= count * (directoryHeader + 1024 + 28));
  return {count, directory, directorySize};
}

// Accept exactly one ZIP64 field, containing only the missing values in
// APPNOTE order. No unaccounted bytes, disk numbers or unrelated extras.
function dimensions(view: DataView, at: number, extra: number, size: number, packed: number, offset = 0) {
  const missing = Number(size === sentinel) + Number(packed === sentinel) + Number(offset === sentinel);
  if (!missing) {
    valid(extra === 0);
  } else {
    valid(extra === 4 + missing * 8 && view.getUint16(at, true) === 1 &&
      view.getUint16(at + 2, true) === extra - 4);
    at += 4;
    if (size === sentinel) { size = bounded64(view, at); at += 8; }
    if (packed === sentinel) { packed = bounded64(view, at); at += 8; }
    if (offset === sentinel) offset = bounded64(view, at);
  }
  return {size, packed, offset};
}

export function isOtiozMember(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 1024 && name.startsWith('media/') &&
    /^[^/\\:*?"<>|]+\.wav$/i.test(name.slice(6)) && !/\p{Cc}|%2f|%5c/iu.test(name);
}

async function zipMembers(blob: BlobRange, signal: AbortSignal, limit: number) {
  const {count, directory, directorySize} = await directoryInfo(blob, signal);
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
      local + localHeader <= directory);
    const flags = u16(central + 8), method = u16(central + 10), attributes = u32(central + 38);
    const version = u16(central + 6), length = u16(central + 28), extra = u16(central + 30);
    valid((flags === 0 || flags === 0x800) && u32(central + 32) === 0 &&
      (attributes & 0x18) === 0 && [0, 8].includes(attributes >>> 28));
    check(length <= 1024);
    const field = central + directoryHeader + length;
    const next = field + extra;
    valid(next <= table.length && local + localHeader + length <= directory);
    const {size, packed, offset} = dimensions(view, field, extra, u32(central + 24),
      u32(central + 20), u32(central + 42));
    valid(offset === local && packed > 0 && size > 0);
    const filename = table.subarray(central + directoryHeader, field);
    const header = await range(blob, local, localHeader + length, signal);
    const h = new DataView(header.buffer);
    const localVersion = h.getUint16(4, true), localExtra = h.getUint16(28, true);
    // Flags, compression, timestamp and CRC must still match byte for byte.
    valid(h.getUint32(0, true) === 0x04034b50 && h.getUint16(26, true) === length &&
      header.subarray(6, 18).every((byte, j) => byte === table[central + 8 + j]) &&
      filename.every((byte, j) => byte === header[localHeader + j] && (byte < 128 || flags === 0x800)));
    const start = local + header.length + localExtra;
    valid(start + packed <= directory && (localExtra === 0 || localExtra === 20));
    if (localExtra) {
      // A forced ZIP64 local header can have ordinary central sizes.
      valid(localVersion === 45 && version === 45);
      const extended = await range(blob, start - localExtra, localExtra, signal);
      const lengths = dimensions(new DataView(extended.buffer), 0, localExtra,
        h.getUint32(22, true), h.getUint32(18, true));
      valid(lengths.size === size && lengths.packed === packed);
    } else {
      // Only the directory knows whether the local offset requires 64 bits.
      valid([10, 20].includes(localVersion) &&
        (extra ? version === 45 && extra === 12 && u32(central + 42) === sentinel : version === localVersion) &&
        h.getUint32(18, true) === packed && h.getUint32(22, true) === size);
    }
    const name = decoder.decode(filename);
    const key = name.normalize('NFC').toLowerCase();
    valid(!names.has(key));
    names.add(key);

    // Names are exact map keys, never resolved as URLs or filesystem paths.
    const document = name === 'version.txt' || name === 'content.otio';
    if (!document) {
      valid(isOtiozMember(name));
    }
    valid(method === 0 ? packed === size : method === 8 && document);
    // A compressed document must not consume gigabytes of input to
    // produce a short timeline, even on the linked-media path.
    if (document) check(packed <= otiozMemoryLimit);
    if (name === 'version.txt') valid(size === 5);
    if (name === 'content.otio') check(size <= OTIO_MAX_BYTES);
    expanded += size;
    check(expanded <= limit);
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

type StoredWav = BlobRange & {crc: number};

/** The small resident reader verifies every CRC before any decoding.
 * Linked import checks the payloads during the mandatory PCM scan. */
export async function readOtiozZip(blob: BlobRange, signal: AbortSignal) {
  return indexOtioz(blob, signal, false);
}

/** Index only. Linked callers must use wavChecksum before staging audio. */
export async function indexOtioz(blob: BlobRange, signal: AbortSignal, linked = true) {
  signal.throwIfAborted();
  const limit = linked ? nativeOutputLimit : otiozMemoryLimit;
  check(Number.isSafeInteger(blob.size) && blob.size <= limit);
  const wavs = new Map<string, StoredWav>();
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const checksum = makeChecksum(signal);
  let text = '';
  try {
    for (const entry of await zipMembers(blob, signal, limit)) {
      const packed = memberRange(blob, entry.start, entry.packed);
      if (entry.name.startsWith('media/')) {
        if (!linked) valid(await checksum(packed) === entry.crc);
        wavs.set(entry.name, {...packed, crc: entry.crc});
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

/** CRC covers the complete stored member, including headers, metadata
 * chunks and pad bytes. Feed the PCM bytes from the identity pass rather
 * than rereading gigabytes of audio. Do not publish peaks before finish. */
export async function wavChecksum(
  member: StoredWav, dataOffset: number, signal: AbortSignal, progress: (bytes: number) => void,
) {
  const checksum = makeChecksum(signal);
  let pos = 0, crc = 0;
  function advance(length: number) {
    pos += length;
    progress(pos);
    signal.throwIfAborted();
  }
  async function through(end: number) {
    while (pos < end) {
      const bytes = await range(member, pos, Math.min(ioChunk, end - pos), signal);
      crc = await checksum(bytes, crc);
      advance(bytes.length);
    }
  }
  await through(dataOffset);
  return async (bytes: ArrayBuffer, last: boolean) => {
    valid(pos + bytes.byteLength <= member.size);
    // pcmPeaks already yields between blocks. Avoid a second timer per MiB.
    crc = updateCrc(crc, new Uint8Array(bytes));
    advance(bytes.byteLength);
    if (last) {
      await through(member.size);
      valid(crc === member.crc);
    }
  };
}
