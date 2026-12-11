// Run with Node, Python 3 and opentimelineio==0.18.1. Optional arguments:
// --native aaf/target/debug/examples/otioz replays the small ZIP64 transfer.
// --large streams a 4 GiB WAV from a reusable block. Use a sparse filesystem
// for the temporary directory. No output enters the editor or the native queue
// above their production limits.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {createServer} from 'vite';

const {values} = parseArgs({options: {native: {type: 'string'}, large: {type: 'boolean'}}});
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
const dir = mkdtempSync(join(tmpdir(), 'otioz-zip64-'));
const zero = Buffer.alloc(1024 * 1024);
const signal = new AbortController().signal;

// Valid mono PCM16 RIFF: the 32-bit RIFF length excludes the first eight
// bytes, so a 4 GiB + 4 byte file fits while requiring a ZIP64 size field.
async function* wav(size, tail) {
  const header = Buffer.from('524946462600000057415645666d7420100000000100010080bb000000770100020010006461746102000000', 'hex');
  header.writeUInt32LE(size - 8, 4);
  header.writeUInt32LE(size - header.length, 40);
  yield header;
  let left = size - header.length;
  while (left > zero.length) {
    yield zero;
    left -= zero.length;
  }
  const last = Buffer.alloc(left);
  tail.forEach((sample, i) => last.writeInt16LE(sample, left - (tail.length - i) * 2));
  yield last;
}

try {
  const [{otiozBlocks, planOtiozStream, streamOtiozZip}, {writeOtio}] = await Promise.all([
    server.ssrLoadModule('/src/lib/interchange/otiozZip.ts'),
    server.ssrLoadModule('/src/lib/cutInterchange.ts'),
  ]);
  for (const large of values.large ? [false, true] : [false]) {
    const size = large ? 2 ** 32 + 4 : 46;
    const hz = 48000;
    const media = [size, 48].map((bytes, i) => ({
      key: String(i), name: 'Take ' + i, kind: 'Audio', url: 'media/000' + (i + 1) + '.wav',
      sampleRate: hz, channels: 1, sourceStart: 0, duration: (bytes - 44) / (2 * hz),
    }));
    // The edit joins the last sample of the long take to the second WAV.
    const clips = media.map(({name, key, duration}, i) => ({
      name, mediaKey: key, startTime: i / hz, sourceOffset: i ? 0 : duration - 1 / hz, duration: (i + 1) / hz,
    }));
    const {document} = writeOtio({
      name: 'Wide fields', media, frameRate: 25, sampleRate: hz, duration: 3 / hz, globalStart: 0,
      warnings: [], markers: [], tracks: [{name: 'Join', kind: 'Audio', enabled: true, clips}],
    }, 'Clip.2', 'en');
    const text = Buffer.from(JSON.stringify(document));
    const files = [
      {name: 'version.txt', size: 5, blocks: otiozBlocks(Buffer.from('1.0.0'))},
      {name: 'content.otio', size: text.length, blocks: otiozBlocks(text)},
      {name: 'media/0001.wav', size, blocks: wav(size, [16384])},
      {name: 'media/0002.wav', size: 48, blocks: wav(48, [-16384, 8192])},
    ];
    if (large) await assert.rejects(streamOtiozZip(files, signal, assert.fail), /otiozLimit/);
    const plan = planOtiozStream(files, large ? 'auto' : 'zip64');
    const input = join(dir, large ? 'large.otioz' : 'small.otioz');
    const records = [], fd = openSync(input, 'wx');
    let written = 0, largest = 0;
    try {
      await plan.stream(signal, async (kind, offset, bytes) => {
        assert(bytes.length && bytes.length <= zero.length);
        largest = Math.max(largest, bytes.length);
        if (kind === 'crc') assert.equal(bytes.length, 4);
        else {
          assert.equal(offset, written);
          written += bytes.length;
        }
        records.push([kind, offset, bytes.length]);
        // Only the known zero payload becomes holes. Calculate every CRC
        // with the real streaming writer and check it again in Python.
        if (bytes.buffer !== zero.buffer) {
          assert.equal(writeSync(fd, bytes, 0, bytes.length, offset), bytes.length);
        }
      });
    } finally {
      closeSync(fd);
    }
    assert.equal(statSync(input).size, plan.size);
    assert.equal(written, plan.size);
    if (values.native && !large) {
      const output = join(dir, 'published.otioz');
      execFileSync(values.native, [], {input: JSON.stringify({input, output, records})});
      assert.deepEqual(readFileSync(output), readFileSync(input));
    }
    execFileSync('python3', ['-', input, String(size)], {input: `
import sys, wave, zipfile
import opentimelineio as otio
size = int(sys.argv[2])
edit = otio.adapters.read_from_file(sys.argv[1], adapter_name='otioz')
first_clip, second_clip = edit.find_clips()
assert first_clip.source_range.start_time.value_rescaled_to(48000) == (size - 44) // 2 - 1
assert edit.duration().value_rescaled_to(48000) == 3
with zipfile.ZipFile(sys.argv[1]) as archive:
    assert archive.namelist() == ['version.txt', 'content.otio', 'media/0001.wav', 'media/0002.wav']
    assert archive.testzip() is None
    assert archive.read('version.txt') == b'1.0.0'
    first, second = archive.infolist()[2:]
    assert first_clip.media_reference.target_url == first.filename
    assert second_clip.media_reference.target_url == second.filename
    assert first.file_size == first.compress_size == size
    assert first.extract_version == second.extract_version == 45
    assert second.header_offset == first.header_offset + 30 + len(first.filename) + 20 + size
    assert second.file_size == second.compress_size == 48
    for entry in [first, second]:
        with archive.open(entry) as raw, wave.open(raw) as f:
            assert f.getnframes() == (entry.file_size - 44) // 2
            assert f.getframerate() == 48000
            if entry == second:
                assert f.readframes(2) == bytes.fromhex('00c00020')
    # Seek directly to the final stored sample, checking the full address
    # without relying on the writer's index or allocating a large PCM array.
    with open(sys.argv[1], 'rb') as raw:
        raw.seek(second.header_offset - 2)
        assert raw.read(2) == bytes.fromhex('0040')
`});
    console.log('PASS ZIP64', plan.size, 'bytes,', records.length, 'writes, largest', largest,
      'bytes, OpenTimelineIO, Python CRC and WAV readback', values.native && !large ? '+ native publication' : '');
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
  await server.close();
}
