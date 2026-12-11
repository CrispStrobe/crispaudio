// Stored ZIP32 with one fixed ASCII layout. No extras, descriptors or comments.
const maxBytes = 64 * 1024 * 1024;
const localHeader = 30, directoryHeader = 46, endRecord = 22;
const crcTable = Uint32Array.from({length: 256}, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

function check(ok: boolean) {
  if (!ok) throw new Error('otio.otiozLimit');
}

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
  const chunk = 1024 * 1024;
  let budget = chunk;
  for (const {name, size} of entries) {
    let crc = 0xffffffff;
    let pos = local + localHeader + name.length;
    const stop = pos + size;
    while (pos < stop) {
      const next = Math.min(stop, pos + budget);
      budget -= next - pos;
      for (; pos < next; pos++) crc = (crc >>> 8) ^ crcTable[(crc ^ archive[pos]) & 255];
      if (budget === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        budget = chunk;
      }
    }
    view.setUint32(local + 14, ~crc, true);
    view.setUint32(central + 16, ~crc, true);
    local = stop;
    central += directoryHeader + name.length;
  }
  return new Blob([archive], {type: 'application/zip'});
}
