"""Exercise partial writes and retry in the Linux desktop queue.

Run with the path to the Rust otioz example. Only the subprocess writing
the new file has a size limit. EFBIG exercises failed writes without
consuming the machine's free space. It cannot simulate a failed fsync.
"""
import argparse
import errno
import json
from pathlib import Path
import resource
import signal
import struct
import subprocess
from tempfile import TemporaryDirectory
import zipfile


def wave(path, wide):
    pcm = struct.pack('<ff', .5, -.25) * 65537
    frames = len(pcm) // 8
    if wide:
        head = struct.pack('<4sI4s4sIQQQI', b'RF64', 0xffffffff, b'WAVE', b'ds64',
                           28, len(pcm) + 84, len(pcm), frames, 0)
    else:
        head = struct.pack('<4sI4s', b'RIFF', len(pcm) + 48, b'WAVE')
    head += struct.pack('<4sIHHIIHH', b'fmt ', 16, 3, 2, 48000, 384000, 8, 32)
    head += struct.pack('<4sII4sI', b'fact', 4, 0xffffffff if wide else frames,
                        b'data', 0xffffffff if wide else len(pcm))
    path.write_bytes(head + pcm)
    return [('wav', 0, len(head)), ('wav', len(head), len(pcm))]


def archive(path, wav):
    records = []
    with zipfile.ZipFile(path, 'x') as out:
        for name, data in [('version.txt', b'1.0.0'), ('content.otio', b'{"OTIO_SCHEMA":"Timeline.1"}'),
                           ('media/0001.wav', wav.read_bytes())]:
            entry = zipfile.ZipInfo(name)
            entry.create_system = 0
            entry.create_version = entry.extract_version = 10
            entry.external_attr = 32
            out.writestr(entry, data)
            start = entry.header_offset
            header = 30 + len(name)
            records.extend([('header', start, header), ('data', start + header, len(data)),
                            ('crc', start + 14, 4)])
    index = start + header + len(data)
    records.append(('index', index, path.stat().st_size - index))
    return records


def check(native, path, records):
    target = path.with_name('published-' + path.name)
    trace = json.dumps(dict(input=str(path), output=str(target), records=records)).encode()
    size = path.stat().st_size
    before = set(path.parent.iterdir())
    for cap in [0, 37, size // 2, size - 1]:
        def limit():
            # This driver is single-threaded. A normal write error lets
            # the queue drop its stage instead of killing the process.
            signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
            resource.setrlimit(resource.RLIMIT_FSIZE, (cap, cap))

        result = subprocess.run([native], input=trace, capture_output=True, preexec_fn=limit)
        assert result.returncode == 1 and f'code: {errno.EFBIG},'.encode() in result.stderr, result
        assert set(path.parent.iterdir()) == before, (path, cap)
    subprocess.run([native], input=trace, check=True)
    assert target.read_bytes() == path.read_bytes()
    assert subprocess.run([native], input=trace).returncode == 2
    assert set(path.parent.iterdir()) == before | {target}
    assert target.read_bytes() == path.read_bytes()
    print('PASS', path.name, size, 'bytes, four failed writes, cleanup, retry and overwrite refusal')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('native', type=Path)
    native = parser.parse_args().native.resolve(strict=True)
    with TemporaryDirectory() as temp:
        riff, rf64, packed = [Path(temp) / name for name in ('riff.wav', 'rf64.wav', 'edit.otioz')]
        check(native, riff, wave(riff, False))
        check(native, rf64, wave(rf64, True))
        check(native, packed, archive(packed, riff))


if __name__ == '__main__':
    main()
