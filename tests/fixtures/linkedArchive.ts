import {crc32} from 'node:zlib';

// Independent, sparse ZIP64 STORE fixture. A stereo RF64 member has >64 MiB
// of zeros, a nonzero final frame, and a trailing metadata chunk. A second
// regular RIFF member makes it possible to check shared paging and relinking.
// No allocation ever scales with the generated silence.
export function linkedArchive(frames = 2 ** 23 + 9, tail = -1.25) {
  const audio = frames * 8;
  const header = Buffer.from(
    '52463634ffffffff57415645647336341c000000000000000000000000000000' +
    '00000000000000000000000000000000666d7420100000000300020080bb0000' +
    '00dc05000800200064617461ffffffff', 'hex');
  const last = Buffer.alloc(8);
  last.writeFloatLE(.75, 0);
  last.writeFloatLE(tail, 4);
  const metadata = Buffer.from('4a554e4b0300000061626300', 'hex');
  const size = header.length + audio + metadata.length;
  header.writeBigUInt64LE(BigInt(size - 8), 20);
  header.writeBigUInt64LE(BigInt(audio), 28);
  header.writeBigUInt64LE(BigInt(frames), 36);
  const riff = Buffer.from('524946462600000057415645666d7420100000000100010080bb0000007701000200100064617461020000000040', 'hex');
  const first = 'media/0001.wav', second = 'media/0002.wav';
  const time = (value: number) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate: 48000});
  const clip = (file: string, start: number, count: number, origin = 0) => ({
    OTIO_SCHEMA: 'Clip.1',
    media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: file,
      available_range: {OTIO_SCHEMA: 'TimeRange.1', start_time: time(origin), duration: time(file === first ? frames : 1)}},
    source_range: {OTIO_SCHEMA: 'TimeRange.1', start_time: time(start + origin), duration: time(count)},
  });
  const content = JSON.stringify({OTIO_SCHEMA: 'Timeline.1', tracks: {OTIO_SCHEMA: 'Stack.1', children: [
    {OTIO_SCHEMA: 'Track.1', kind: 'Audio', children: [
      clip(first, 0, 1), clip(first, frames - 2, 2, 100.5), clip(second, 0, 1),
    ]},
  ]}});
  const parts = new Map<number, Buffer>();
  const central: Buffer[] = [];
  let at = 0;
  const add = (bytes: Buffer) => { parts.set(at, bytes); at += bytes.length; };
  function member(name: string, length: number, crc: number) {
    const filename = Buffer.from(name);
    const local = Buffer.alloc(30), record = Buffer.alloc(46), extra = Buffer.alloc(28);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(45, 4);
    local.writeUInt32LE(crc, 14);
    local.fill(255, 18, 26);
    local.writeUInt16LE(filename.length, 26);
    local.writeUInt16LE(20, 28);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(45, 4);
    local.copy(record, 6, 4);
    record.writeUInt16LE(28, 30);
    record.writeUInt32LE(0xffffffff, 42);
    extra.writeUInt16LE(1);
    extra.writeUInt16LE(24, 2);
    extra.writeBigUInt64LE(BigInt(length), 4);
    extra.writeBigUInt64LE(BigInt(length), 12);
    extra.writeBigUInt64LE(BigInt(at), 20);
    central.push(record, filename, extra);
    add(local);
    add(filename);
    const localExtra = Buffer.from(extra.subarray(0, 20));
    localExtra.writeUInt16LE(16, 2);
    add(localExtra);
  }
  function store(name: string, raw: Buffer) {
    member(name, raw.length, crc32(raw));
    add(raw);
  }
  store('version.txt', Buffer.from('1.0.0'));
  store('content.otio', Buffer.from(content));
  let crc = crc32(header);
  const zeros = Buffer.alloc(1048576);
  for (let n = audio - last.length; n > 0; n -= zeros.length) crc = crc32(zeros.subarray(0, n), crc);
  member(first, size, crc32(metadata, crc32(last, crc)));
  const wavStart = at;
  add(header);
  const pcm = at;
  at += audio - last.length;
  add(last);
  const pcmEnd = at;
  add(metadata);
  store(second, riff);
  const directory = at;
  const table = Buffer.concat(central);
  add(table);
  const end = Buffer.alloc(98);
  end.writeUInt32LE(0x06064b50);
  end.writeBigUInt64LE(44n, 4);
  end.writeUInt16LE(45, 12);
  end.writeUInt16LE(45, 14);
  end.writeBigUInt64LE(4n, 24);
  end.writeBigUInt64LE(4n, 32);
  end.writeBigUInt64LE(BigInt(table.length), 40);
  end.writeBigUInt64LE(BigInt(directory), 48);
  end.writeUInt32LE(0x07064b50, 56);
  end.writeBigUInt64LE(BigInt(at), 64);
  end.writeUInt32LE(1, 72);
  end.writeUInt32LE(0x06054b50, 76);
  end.fill(255, 84, 96);
  add(end);
  const reads: [number, number][] = [];
  function file(start: number, size: number) {
    return {name: 'private-archive.otioz', size, slice(from: number, to: number) {
      if (from < 0 || to > size || to - from > 1048576) throw new Error('Invalid read');
      reads.push([start + from, start + to]);
      const out = Buffer.alloc(to - from);
      for (const [pos, bytes] of parts) {
        const left = Math.max(pos, start + from), right = Math.min(pos + bytes.length, start + to);
        if (left < right) bytes.copy(out, left - start - from, left - pos, right - pos);
      }
      return new Blob([out]);
    }};
  }
  return {file: file(0, at), wav: file(wavStart, size), riff: new Blob([riff]), frames, reads, pcm, pcmEnd, header, last, metadata};
}
