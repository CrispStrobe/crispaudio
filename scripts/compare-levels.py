#!/usr/bin/env python3
"""Compare stereo integer PCM WAV files in digital full-scale units.

Examples
  python compare-levels.py reference.wav returned.wav
  python compare-levels.py reference.wav returned.wav --tolerance 0
  python compare-levels.py --self-test

The peak error of each channel must be within tolerance. No level adjustment,
time alignment, channel remapping or sample-rate conversion is applied.
Exit codes are 0 for pass, 1 for mismatch and 2 for invalid input.
"""
import argparse
from contextlib import redirect_stdout
from io import StringIO
import math
from pathlib import Path
import stat
import struct
import sys
import tempfile
import wave


MAX_BYTES = 128 * 1024 * 1024
MAX_FRAMES = 10_000_000
BLOCK = 8192
PCM_GUID = bytes.fromhex('01000000 0000 1000 8000 00aa00389b71')


def header(stream, size):
    """Read only the PCM descriptor and chunk bounds, skipping ancillary data."""
    riff, length, kind = struct.unpack('<4sI4s', stream.read(12))
    if riff != b'RIFF' or kind != b'WAVE' or length + 8 != size:
        raise ValueError('Expected a complete little-endian RIFF/WAVE file')
    fmt = data = None
    for _ in range(4096):
        if stream.tell() == size:
            break
        tag, count = struct.unpack('<4sI', stream.read(8))
        start = stream.tell()
        end = start + count + (count & 1)
        if end > size:
            raise ValueError('Truncated WAV chunk')
        if tag == b'fmt ':
            if fmt is not None or count < 16:
                raise ValueError('Duplicate or incomplete WAV format')
            fmt = stream.read(min(count, 40))
            fmt_size = count
        elif tag == b'data':
            if data is not None:
                raise ValueError('Multiple WAV data chunks')
            data = start, count
        stream.seek(end)
    else:
        raise ValueError('Too many WAV chunks')
    if not fmt or not data:
        raise ValueError('Missing WAV format or data')
    code, channels, rate, byte_rate, align, bits = struct.unpack_from('<HHIIHH', fmt)
    if code == 0xfffe:
        extra, valid, mask = struct.unpack_from('<HHI', fmt, 16)
        if (extra < 22 or extra + 18 > fmt_size or valid not in (16, 24, 32) or valid > bits or
                mask not in (0, 3) or fmt[24:40] != PCM_GUID):
            raise ValueError('Expected front L/R extensible integer PCM')
    elif code != 1:
        raise ValueError('Use integer PCM instead of float or compressed WAV')
    if channels != 2 or bits not in (16, 24, 32):
        raise ValueError('Expected stereo 16-, 24- or 32-bit integer PCM')
    if not rate or align != bits // 4 or byte_rate != align * rate or data[1] % align:
        raise ValueError('Invalid WAV rate, alignment or partial sample frame')
    frames = data[1] // align
    if not 1 <= frames <= MAX_FRAMES:
        raise ValueError(f'Expected 1 to {MAX_FRAMES} sample frames')
    stream.seek(data[0])
    return rate, frames, bits


def samples(stream, frames, bits):
    scale = 1 / (1 << (bits - 1))
    for start in range(0, frames, BLOCK):
        count = min(BLOCK, frames - start) * (bits // 4)
        block = stream.read(count)
        if len(block) != count:
            raise ValueError(f'Short WAV read at frame {start}')
        if bits == 24:
            # Sign-extend the high byte of each little-endian 24-bit sample.
            for lo, hi, ro, ri in struct.iter_unpack('<HbHb', block):
                yield (lo + (hi << 16)) * scale, (ro + (ri << 16)) * scale
        else:
            for left, right in struct.iter_unpack('<hh' if bits == 16 else '<ii', block):
                yield left * scale, right * scale


class Channel:
    def __init__(self):
        self.peak = self.squares = self.energy = self.cross = 0.0
        self.early = self.late = self.swapped = 0.0
        self.errors = 0
        self.first = None

    def add(self, index, reference, returned, other, tolerance):
        delta = returned - reference
        self.peak = max(self.peak, abs(delta))
        self.squares += delta * delta
        self.energy += reference * reference
        self.cross += delta * reference
        self.swapped += (other - reference) ** 2
        if abs(delta) > tolerance:
            if not self.errors:
                self.first = index
            self.errors += 1
        if index:
            self.early += (self.previous_returned - reference) ** 2
            self.late += (returned - self.previous_reference) ** 2
        self.previous_reference, self.previous_returned = reference, returned

    def report(self, channel, frames):
        rms = math.sqrt(self.squares / frames)
        print(f'{channel}   peak abs {self.peak:.10g}   RMS error {rms:.10g}   samples over limit {self.errors}')
        if not self.errors:
            return
        print(f'    First failing frame {self.first} (zero-based)')
        if frames < 3:
            return
        # Diagnostic fits only. Require at least a tenfold RMS improvement.
        overlap = frames / (frames - 1)
        fits = [(self.early * overlap, 'returned audio may be one sample early'),
                (self.late * overlap, 'returned audio may be one sample late'),
                (self.swapped, 'left and right channels may be swapped')]
        if self.energy:
            gain = 1 + self.cross / self.energy
            residual = max(0, self.squares - self.cross ** 2 / self.energy)
            fits.append((residual, f'returned channel gain may be {gain:.8g} times the reference'))
        best, hint = min(fits, key=lambda pair: pair[0])
        if best < self.squares * 0.01 and sum(error < self.squares * 0.01 for error, _ in fits) == 1:
            print(f'    Hint - {hint}')


def compare(reference, returned, tolerance):
    sizes = []
    for path in (reference, returned):
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError('Use regular WAV files up to 128 MiB each')
        sizes.append(info.st_size)
    with reference.open('rb') as a, returned.open('rb') as b:
        rate, frames, bits = header(a, sizes[0])
        got_rate, got_frames, got_bits = header(b, sizes[1])
        print(f'Reference   {rate} Hz   {frames} frames   {bits}-bit stereo PCM')
        print(f'Returned    {got_rate} Hz   {got_frames} frames   {got_bits}-bit stereo PCM')
        if (rate, frames) != (got_rate, got_frames):
            print('FAIL - sample rate or frame count mismatch')
            return 1
        left, right = Channel(), Channel()
        for i, ((x, y), (u, v)) in enumerate(zip(samples(a, frames, bits), samples(b, frames, got_bits))):
            left.add(i, x, u, v, tolerance)
            right.add(i, y, v, u, tolerance)
    left.report('L', frames)
    right.report('R', frames)
    failed = bool(left.errors or right.errors)
    print(('FAIL' if failed else 'PASS') + f'   peak absolute tolerance {tolerance:.10g} of full scale')
    return int(failed)


def self_test():
    # Unequal, signed test channels cross the streaming block boundary.
    audio = [((i * 1337 % 30000) - 15000, (i * 4703 % 28000) - 14000) for i in range(BLOCK + 3)]
    with tempfile.TemporaryDirectory() as folder:
        def write(name, channels, width, rate=48000):
            path = Path(folder) / name
            with wave.open(str(path), 'wb') as wav:
                wav.setparams((2, width, rate, 0, 'NONE', ''))
                wav.writeframes(b''.join((s << (8 * width - 16)).to_bytes(width, 'little', signed=True)
                                         for pair in channels for s in pair))
            return path

        def check(label, output, status, expected, tolerance=0):
            log = StringIO()
            with redirect_stdout(log):
                result = compare(source, output, tolerance)
            if result != status or expected not in log.getvalue():
                raise ValueError(f'Self-test failed for {label}\n{log.getvalue()}')
            print(f'OK   {label}')

        source = write('reference.wav', audio, 3)
        check('unchanged', source, 0, 'PASS')
        check('same values at 16 bits', write('test.wav', audio, 2), 0, 'PASS')
        check('same values at 32 bits', write('test.wav', audio, 4), 0, 'PASS')
        check('early', write('test.wav', audio[1:] + [(0, 0)], 3), 1, 'one sample early')
        check('late', write('test.wav', [(0, 0)] + audio[:-1], 3), 1, 'one sample late')
        check('right gain', write('test.wav', [(l, r * 2) for l, r in audio], 3), 1, 'gain may be 2 times')
        check('channel swap', write('test.wav', [(r, l) for l, r in audio], 3), 1, 'swapped')
        changed = write('test.wav', audio, 3)
        with changed.open('r+b') as out:
            out.seek(-3, 2)
            out.write(b'\x01')
        check('one 24-bit step', changed, 1, f'First failing frame {len(audio) - 1}')
        check('exact tolerance boundary', changed, 0, 'PASS', 1 / (1 << 23))
        check('short return', write('test.wav', audio[:-1], 3), 1, 'frame count mismatch')
        check('different rate', write('test.wav', audio, 3, 44100), 1, 'sample rate')
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('paths', metavar='WAV', nargs='*', type=Path, help='reference.wav returned.wav')
    parser.add_argument('--tolerance', type=float, default=0.00001, help='absolute peak limit, default 0.00001')
    parser.add_argument('--self-test', action='store_true', help='verify the comparator with synthetic WAV files')
    args = parser.parse_args()
    if not math.isfinite(args.tolerance) or not 0 <= args.tolerance <= 2:
        parser.error('Tolerance must be finite and between 0 and 2')
    if args.self_test and not args.paths:
        return self_test()
    if not args.self_test and len(args.paths) == 2:
        return compare(*args.paths, args.tolerance)
    parser.error('Specify --self-test or two WAV paths in reference, returned order')


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, struct.error, wave.Error) as exc:
        print(f'Cannot compare WAV files. {exc}', file=sys.stderr)
        sys.exit(2)
