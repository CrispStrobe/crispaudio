"""PCM inspection and lossless handle copies for the optional AAF tool.

Only explicitly selected local media are opened. Descriptor summaries are
data, never instructions for opening files. All offsets count complete
interleaved sample frames.
"""
from dataclasses import dataclass
import os
from pathlib import Path
from stat import S_ISREG
import struct


@dataclass(frozen=True)
class Pcm:
    path: Path
    rate: int
    channels: int
    bits: int
    frames: int
    kind: str
    summary: bytes
    offset: int
    identity: tuple

    @property
    def block_align(self):
        return self.channels * (self.bits // 8)


def _require(ok, message='Inconsistent PCM header or truncated audio'):
    if not ok:
        raise ValueError(message)


def _container(header):
    if header[:4] == b'RIFF' and header[8:12] == b'WAVE':
        return '<', b'fmt ', b'data'
    if header[:4] == b'FORM' and header[8:12] == b'AIFF':
        return '>', b'COMM', b'SSND'
    raise ValueError('Expected RIFF WAVE or uncompressed AIFF')


def parse_summary(summary: bytes):
    """Validate a compact WAVE/AIFF descriptor without following its locator."""
    endian, fmt, _ = _container(summary)
    _require(20 <= len(summary) <= 84 and summary[12:16] == fmt)
    n, = struct.unpack_from(endian + 'I', summary, 16)
    _require(n == len(summary) - 20)
    if fmt == b'fmt ':
        _require(n in (16, 18, 40))
        codec, channels, rate, byte_rate, stride, bits = struct.unpack_from('<HHIIHH', summary, 20)
        if codec == 0xfffe:  # WAVE_FORMAT_EXTENSIBLE, integer PCM subformat
            _require(n == 40 and summary[44:] == bytes.fromhex('0100000000001000800000aa00389b71'))
            size, valid, mask = struct.unpack_from('<HHI', summary, 36)
            _require(size == 22 and valid == bits and mask in (0, 4 if channels == 1 else 3))
        else:
            _require(codec == 1 and (n == 16 or summary[36:] == b'\0\0'), 'Expected integer PCM')
        _require(stride * 8 == channels * bits and byte_rate == stride * rate)
    else:
        _require(n == 18)
        channels, frames, bits, exponent, mantissa = struct.unpack_from('>HIHHQ', summary, 20)
        # Unpack the positive 80-bit extended rate without rounding.
        _require(frames > 0 and 16383 <= exponent <= 16402 and mantissa >= 1 << 63)
        rate, fraction = divmod(mantissa, 1 << (16383 + 63 - exponent))
        _require(fraction == 0)
    _require(channels in (1, 2) and bits in (16, 24, 32) and 8000 <= rate <= 384000,
             'Expected 16/24/32-bit mono or stereo PCM at 8–384 kHz')
    return summary[8:12].decode('ascii'), rate, channels, bits


def _identity(stream):
    s = os.fstat(stream.fileno())
    return s.st_dev, s.st_ino, s.st_mtime_ns, s.st_size


def read_pcm(path: Path) -> Pcm:
    path = Path(path).absolute()
    _require(S_ISREG(path.stat().st_mode), 'Select a regular PCM file')
    with path.open('rb') as stream:
        identity = _identity(stream)
        total = identity[-1]
        header = stream.read(12)
        endian, fmt, data = _container(header)
        _require(struct.unpack_from(endian + 'I', header, 4)[0] + 8 == total)
        pos, summary, offset, size = 12, None, None, 0
        for _ in range(4096):
            if pos == total:
                break
            _require(pos + 8 <= total)
            stream.seek(pos)
            chunk = stream.read(8)
            _require(len(chunk) == 8)
            tag, n = struct.unpack(endian + '4sI', chunk)
            pos += 8
            _require(pos + n <= total)
            if tag == fmt:
                _require(summary is None and n <= 64)
                summary = header + chunk + stream.read(n)
            elif tag == data:
                _require(offset is None and n > 0)
                offset, size = pos, n
                if tag == b'SSND':
                    _require(n >= 8 and stream.read(8) == bytes(8), 'Unsupported AIFF offset or block size')
                    offset += 8
                    size -= 8
            # Some WAV writers omit the final odd-byte pad.
            pos += n
            if pos != total:
                pos += n % 2
        _require(pos == total and summary and offset and size > 0 and _identity(stream) == identity)
        kind, rate, channels, bits = parse_summary(summary)
        frames, remainder = divmod(size, channels * (bits // 8))
        _require(not remainder)
        if kind == 'AIFF':
            _require(struct.unpack_from('>I', summary, 22)[0] == frames)
        return Pcm(path, rate, channels, bits, frames, kind, summary, offset, identity)


def sample_window(pcm: Pcm, start: int, length: int, handles: int):
    """Return source bounds and the exact byte count of the consolidated WAV."""
    _require(all(type(x) is int for x in (start, length, handles)) and handles in (0, 1, 2, 5, 10)
             and start >= 0 and length > 0 and start + length <= pcm.frames, 'Invalid PCM cut or handle length')
    first = max(0, start - handles * pcm.rate)
    stop = min(pcm.frames, start + length + handles * pcm.rate)
    payload = (stop - first) * pcm.block_align
    total = payload + payload % 2 + 44
    _require(total - 8 <= 0xffffffff, 'Consolidated WAV exceeds the RIFF size limit')
    return first, stop, total


def trim_pcm(pcm: Pcm, destination: Path, start: int, length: int, handles: int):
    """Copy the clamped interval only. Omit unused audio and ancillary chunks."""
    first, stop, total = sample_window(pcm, start, length, handles)
    stride = pcm.block_align
    remaining = (stop - first) * stride
    pad = remaining % 2
    header = struct.pack('<4sI4s4sIHHIIHH4sI', b'RIFF', total - 8, b'WAVE', b'fmt ',
                         16, 1, pcm.channels, pcm.rate, pcm.rate * stride, stride, pcm.bits, b'data', remaining)
    destination = Path(destination)
    with pcm.path.open('rb') as src:
        _require(_identity(src) == pcm.identity, 'PCM source changed since review')
        src.seek(pcm.offset + first * stride)
        with destination.open('xb') as out:
            out.write(header)
            while remaining:
                amount = min(remaining, 65536 * stride)
                chunk = src.read(amount)
                _require(len(chunk) == amount)
                if pcm.kind == 'AIFF':
                    # Change byte order within each integer, never exchange channels.
                    width = pcm.bits // 8
                    little = bytearray(amount)
                    for i in range(width):
                        little[i::width] = chunk[width - 1 - i::width]
                    chunk = little
                out.write(chunk)
                remaining -= amount
            out.write(bytes(pad))
            _require(_identity(src) == pcm.identity, 'PCM source changed during consolidation')
    return read_pcm(destination), start - first
