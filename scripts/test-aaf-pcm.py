"""Exercise real interleaved samples, header limits and handle boundaries."""
from pathlib import Path
import struct
import tempfile
import unittest
import wave

from aaf_pcm import parse_summary, read_pcm, trim_pcm


def aiff(frames, channels, width, samples):
    """Independent big-endian 48 kHz fixture with an odd ancillary chunk."""
    def chunk(key, payload):
        return key + struct.pack('>I', len(payload)) + payload + bytes(len(payload) % 2)

    header = struct.pack('>HIHHQ', channels, frames, width * 8, 16398, 48000 << 48)
    body = b'AIFF' + chunk(b'NAME', b'private') + chunk(b'COMM', header) + chunk(b'SSND', bytes(8) + samples)
    return b'FORM' + struct.pack('>I', len(body)) + body


class PcmTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_aiff_preserves_channel_order_integer_width_and_odd_pads(self):
        for width in (2, 3, 4):
            for channels in (1, 2):
                with self.subTest(width=width, channels=channels):
                    n = 65539
                    samples = [i % 32768 - 16384 for i in range(n * channels)]
                    raw = b''.join(i.to_bytes(width, 'big', signed=True) for i in samples)
                    src = self.root / 'Über #1.aif'
                    src.write_bytes(aiff(n, channels, width, raw))
                    pcm = read_pcm(src)
                    self.assertEqual(parse_summary(pcm.summary), ('AIFF', 48000, channels, width * 8))
                    path = self.root / f'{channels}-{width}.wav'
                    new, start = trim_pcm(pcm, path, 1, n-2, 0)
                    self.assertEqual((start, new.kind, new.frames, new.offset), (0, 'WAVE', n-2, 44))
                    with wave.open(str(path), 'rb') as f:
                        self.assertEqual(f.getparams()[:4], (channels, width, 48000, n-2))
                        expected = b''.join(i.to_bytes(width, 'little', signed=True)
                                            for i in samples[channels:-channels])
                        self.assertEqual(f.readframes(n), expected)
                        self.assertNotIn(b'private', path.read_bytes())

    def test_handles_exact_and_clamped(self):
        src = self.root / 'source.wav'
        frames = 48000 * 13 + 1
        raw = (bytes(range(256)) * ((frames * 6 // 256) + 1))[:frames * 6]
        with wave.open(str(src), 'wb') as f:
            f.setparams((2, 3, 48000, 0, 'NONE', 'NONE'))
            f.writeframes(raw)
        before = src.read_bytes()
        pcm = read_pcm(src)
        for handle in (0, 1, 2, 5, 10):
            for start in (1, 288003, frames - 4):
                dest = self.root / f'cut-{handle}-{start}.wav'
                new, offset = trim_pcm(pcm, dest, start, 3, handle)
                first = max(0, start - handle * 48000)
                stop = min(frames, start + 3 + handle * 48000)
                self.assertEqual((new.frames, offset), (stop - first, start - first))
                self.assertEqual(dest.read_bytes()[44:], raw[first * 6:stop * 6])
        with self.assertRaises(FileExistsError):
            trim_pcm(pcm, src, 1, 1, 1)
        self.assertEqual(src.read_bytes(), before)
        for args in ((-1, 1, 1), (frames, 1, 0), (0, 0, 0), (0, 1, 3)):
            with self.assertRaises(ValueError):
                trim_pcm(pcm, self.root / 'invalid.wav', *args)
        src.write_bytes(before[:-1])
        with self.assertRaises(ValueError):
            trim_pcm(pcm, self.root / 'stale.wav', 0, 1, 0)
        self.assertFalse((self.root / 'stale.wav').exists())

    def test_rejects_truncation_wrong_frame_counts_and_ambiguous_chunks(self):
        valid = aiff(1, 1, 2, b'\x01\x02')
        for data in (valid[:-1], valid.replace(b'COMM', b'SSND'), valid.replace(b'AIFF', b'AIFC'),
                     aiff(2, 1, 2, b'\0\0'), aiff(1, 3, 2, bytes(6)), aiff(1, 1, 1, b'\0')):
            src = self.root / 'invalid.aif'
            src.write_bytes(data)
            with self.assertRaises(ValueError):
                read_pcm(src)
        fmt = struct.pack('<HHIIHH', 0xfffe, 2, 48000, 384000, 8, 32)
        sub = struct.pack('<HHI', 22, 32, 3) + bytes.fromhex('0100000000001000800000aa00389b71')
        summary = b'RIFF' + bytes(4) + b'WAVEfmt ' + struct.pack('<I', 40) + fmt + sub
        self.assertEqual(parse_summary(summary), ('WAVE', 48000, 2, 32))
        with self.assertRaises(ValueError):
            parse_summary(summary[:44] + b'\x03' + summary[45:])  # IEEE float


if __name__ == '__main__':
    unittest.main(verbosity=2)
