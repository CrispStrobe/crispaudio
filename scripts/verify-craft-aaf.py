#!/usr/bin/env python3
"""Independent AAF comparison using the isolated, pinned craft-aaf test binary.

Requires Cargo (Rust >= 1.95) and pyaaf2==1.7.1. The first build fetches Git
and registry dependencies. Generated media are removed before the external
reader runs. Use --native PATH to include the CrispAudio Rust exchange example.
"""
import argparse
from fractions import Fraction
from functools import lru_cache
from itertools import product
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
import wave

import aaf2

from aaf_exchange import HANDLES, Clock, Cut, Edit, Source, Track, convert, read_aaf, write_otio

ROOT = Path(__file__).resolve().parents[1]
FRAME_RATE = Fraction(30000, 1001)
CLOCK = Clock(107892 / FRAME_RATE, FRAME_RATE, True)
CASES = tuple(product((44100, 48000), (1, 2)))


def gap(n):
    return Cut('', None, 0, n)


@lru_cache(maxsize=6)
def ramp(hz, channels, *, right=False):
    # A unique value in every frame, opposite polarity in the second channel.
    signs = (-1,) if right else (1, -1)[:channels]
    return b''.join((i * sign).to_bytes(3, 'little', signed=True)
                    for i in range(1, 3 * hz + 1) for sign in signs)


def fixture(folder, hz, channels):
    """Two tracks, two-hour gap, adjacent one-sample gap and edit at EOF."""
    wav = folder / 'Mikro Ü%.wav'
    with wave.open(str(wav), 'wb') as output:
        output.setparams((channels, 3, hz, 0, 'NONE', ''))
        output.writeframes(ramp(hz, channels))
    src = Source(wav.as_uri(), wav.name, hz, channels, 24, 3 * hz,
                 Clock(Fraction(3600), Fraction(25), False), 'Tape 1')
    edit = Edit('Interview', CLOCK, [
        Track('Studio', hz, [gap(7200 * hz + 1), Cut('First', src, 1, hz + 1),
                             gap(1), Cut('Last', src, 3 * hz - 1, 1)]),
        Track('Boom', hz, [Cut('Middle', src, hz, 5), gap(100)]),
    ])
    otio = folder / 'edit.otio'
    write_otio(otio, edit)
    return otio, wav


def build_probe():
    manifest = ROOT / 'scripts/craft-aaf-probe/Cargo.toml'
    target = Path(os.environ.get('CARGO_TARGET_DIR', ROOT / 'media/target-cli/craft-aaf')).absolute()
    subprocess.run(['cargo', 'build', '--locked', '--manifest-path', manifest, '--target-dir', target],
                   check=True)
    return target / 'debug' / ('crispaudio-craft-qualification' + ('.exe' if os.name == 'nt' else ''))


def run(*args, data=None):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, check=True, timeout=60)
    return result.stdout


class IndependentAaf(unittest.TestCase):
    native = None
    probe = None

    @classmethod
    def setUpClass(cls):
        if cls.probe is None:
            cls.probe = build_probe()

    def check_composition(self, aaf, original, hz, handles, captured=None, media_dir=None):
        actual = json.loads(run(self.probe, 'read', aaf))
        self.assertEqual(actual['warnings'], [])
        self.assertEqual(actual['name'], 'Interview')
        tc, rate, drop = actual['clock']
        self.assertEqual((Fraction(*tc), Fraction(*rate), drop), (CLOCK.start, FRAME_RATE, True))
        self.assertEqual([t['name'] for t in actual['tracks']], ['Studio', 'Boom'])
        studio, boom = actual['tracks']
        at = 7200 * hz + 1
        self.assertEqual(Fraction(*studio['duration']) * hz, at + hz + 3)
        self.assertEqual(Fraction(*boom['duration']) * hz, 105)
        self.assertEqual(len(studio['cuts']), 2)
        self.assertEqual(len(boom['cuts']), 1)
        self.assertEqual(len(actual['sources']), 1 if handles is None else 3)
        cuts = studio['cuts'] + boom['cuts']
        expected = [(at, 1, hz + 1), (at + hz + 2, 3 * hz - 1, 1), (0, hz, 5)]
        for index, (cut, (start, offset, duration)) in enumerate(zip(cuts, expected, strict=True), 1):
            source = actual['sources'][cut['source']]
            left, right = offset, 3 * hz - offset - duration
            path = original
            if handles is not None:
                left, right = min(left, handles * hz), min(right, handles * hz)
                path = (media_dir or original.parent / 'delivery.media') / f'{index:04}.wav'
            self.assertEqual(Fraction(*cut['start']) * hz, start)
            self.assertEqual(Fraction(*cut['end']) * hz, start + duration)
            self.assertEqual(Fraction(*cut['offset']) * hz, left, 'source sample offset')
            self.assertEqual(source['frames'], left + duration + right)
            self.assertEqual(source['url'], path.as_uri())
            self.assertEqual((source['rate'], source['slot']), (hz, 1))
            if captured:
                channels, files = captured
                stride = 3 * channels
                # Compare the full byte window selected via Craft's locator and offset.
                # The locator indexes an in-memory fixture, never a filesystem lookup.
                media = files[source['url']]
                first = offset - int(Fraction(*cut['offset']) * hz)
                expected_bytes = ramp(hz, channels)[first * stride:(first + source['frames']) * stride]
                self.assertEqual(media, expected_bytes)
        return actual

    def test_python_to_craft(self):
        for (hz, channels), handles in product(CASES, (None, 0, 1)):
            with self.subTest(hz=hz, channels=channels, handles=handles), TemporaryDirectory() as tmp:
                folder = Path(tmp).absolute()
                otio, wav = fixture(folder, hz, channels)
                aaf = folder / 'delivery.aaf'
                convert(argparse.Namespace(action='export', input=otio, output=aaf,
                                           media=[wav], handles=handles))
                files = {}
                for path in [wav, *aaf.with_suffix('.media').glob('*.wav')]:
                    with wave.open(str(path), 'rb') as audio:
                        self.assertEqual((audio.getnchannels(), audio.getsampwidth(), audio.getframerate()),
                                         (channels, 3, hz))
                        files[path.as_uri()] = audio.readframes(audio.getnframes())
                    path.unlink()
                observed = self.check_composition(aaf, wav, hz, handles, (channels, files))
                # Pin the upstream limitation to force review when upgrading.
                for source in observed['sources']:
                    self.assertEqual((source['kind'], source['channels']), ('Wave', None))
                self.assertEqual(observed['generalReport']['entries'], [])
                self.assertTrue(observed['generalReader'])
                for source in observed['generalReader']:
                    self.assertEqual(source, {'bits': 16, 'channels': 1, 'startTC': None})

    def test_one_sample_slip_is_detected(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp).absolute()
            otio, wav = fixture(folder, 48000, 2)
            aaf = folder / 'slip.aaf'
            convert(argparse.Namespace(action='export', input=otio, output=aaf,
                                       media=[wav], handles=None))
            wav.unlink()
            self.check_composition(aaf, wav, 48000, None)
            with aaf2.open(str(aaf), 'r+') as f:
                comp, = f.content.compositionmobs()
                clip = comp.slots[1].segment.components[1]
                clip.start += 1
            with self.assertRaisesRegex(AssertionError, 'source sample offset'):
                self.check_composition(aaf, wav, 48000, None)

    def test_craft_to_python(self):
        for hz, channels in CASES:
            with self.subTest(hz=hz, channels=channels), TemporaryDirectory() as tmp:
                folder = Path(tmp).absolute()
                offline = folder / 'Mikro Ü%.wav'
                aaf = folder / 'external.aaf'
                run(self.probe, 'write', aaf, offline, str(hz), str(channels))
                src = Source(offline.as_uri(), 'Original', hz, channels, 24, hz * 3, None, '')
                expected = Edit('Rust', CLOCK, [Track('Rückweg', hz, [
                    gap(17), Cut('First', src, 1, hz + 1), gap(1), Cut('Last', src, hz * 3 - 1, 1),
                ])])
                self.assertEqual(read_aaf(aaf, set()), expected)
                if self.native:
                    actual = json.loads(run(self.native, 'read', aaf))
                    self.check_craft_edit(actual, src.url, hz, channels)

    def check_craft_edit(self, actual, url, hz, channels):
        self.assertEqual(actual['name'], 'Rust')
        tc = actual['clock']
        self.assertEqual((tc['num'], tc['den'], tc['frame'], tc['drop']),
                         (30000, 1001, 107892, True))
        source, = actual['sources']
        self.assertEqual((source['url'], source['channels'], source['rate'], source['frames']),
                         (url, channels, hz, hz * 3))
        track, = actual['tracks']
        self.assertEqual((track['name'], track['rate'], track['length']),
                         ('Rückweg', hz, hz + 20))
        self.assertEqual(track['clips'], [
            dict(source=0, name='First', start=17, offset=1, length=hz + 1),
            dict(source=0, name='Last', start=hz + 19, offset=3 * hz - 1, length=1),
        ])

    def test_craft_embedded_to_native(self):
        if not self.native:
            self.skipTest('Supply --native PATH to compare native extraction')
        for hz, channels in CASES:
            with self.subTest(hz=hz, channels=channels), TemporaryDirectory() as tmp:
                folder = Path(tmp).absolute()
                aaf = folder / 'craft.aaf'
                run(self.probe, 'embed', aaf, str(hz), str(channels))
                wav = folder / 'extracted' / '0001.wav'
                edit = json.loads(run(self.native, 'extract', aaf, wav.parent))
                self.check_craft_edit(edit, wav.as_uri(), hz, channels)
                with wave.open(str(wav), 'rb') as audio:
                    self.assertEqual(audio.getparams()[:4], (channels, 3, hz, 3 * hz))
                    self.assertEqual(audio.readframes(3 * hz), ramp(hz, channels))

    def check_embedded(self, aaf, hz, channels, handles, mode):
        pcm = aaf.parent / 'craft'
        result = json.loads(run(self.probe, 'preview', aaf, pcm))
        self.assertEqual((result['name'], result['startTC'], result['drop'], result['rate']),
                         ('Interview', 107892, True, hz))
        at = 7200 * hz + 1
        # These expectations use the input ramp, never the Rust plan or extracted WAVs.
        original = [('Studio', at + hz + 3, [(at, 1, hz + 1), (at + hz + 2, 3 * hz - 1, 1)]),
                    ('Boom', 105, [(0, hz, 5)])]
        lanes = {'keep': [''], 'split': [' L', ' R'], 'left': [' L'], 'right': [' R']}[mode]
        expected = [(name + lane, length, cuts, lane) for name, length, cuts in original for lane in lanes]
        seen = set()
        for i, (track, (name, length, cuts, lane)) in enumerate(zip(result['tracks'], expected, strict=True)):
            self.assertEqual((track['name'], track['length']), (name, length))
            count = 1 if lane else channels
            stride = count * 3
            data = ramp(hz, count, right=lane == ' R')
            for j, (cut, (start, offset, duration)) in enumerate(zip(track['cuts'], cuts, strict=True)):
                source = cut['source']
                self.assertNotIn(source, seen)
                seen.add(source)
                first = max(0, offset - handles * hz)
                stop = min(3 * hz, offset + duration + handles * hz)
                self.assertEqual((cut['start'], cut['length'], cut['offset']), (start, duration, offset - first))
                self.assertEqual(result['sources'][source], dict(rate=hz, channels=count, bits=24, stride=stride,
                                                                frames=stop - first, path=None))
                self.assertEqual((pcm / f'{source}.pcm').read_bytes(), data[first * stride:stop * stride])
                self.assertEqual((pcm / f'{i}-{j}.cut').read_bytes(), data[offset * stride:(offset + duration) * stride])
        self.assertEqual(len(result['sources']), len(seen))

    def test_native_embedded_to_craft(self):
        if not self.native:
            self.skipTest('Supply --native PATH to compare embedded PCM')
        for hz, channels in CASES:
            modes = ('keep', 'split', 'left', 'right') if channels == 2 else ('keep',)
            with TemporaryDirectory() as tmp:
                folder = Path(tmp).absolute()
                otio, wav = fixture(folder, hz, channels)
                linked = folder / 'original.aaf'
                convert(argparse.Namespace(action='export', input=otio, output=linked, media=[wav], handles=None))
                edit = run(self.native, 'read', linked)
                linked.unlink()
                samples = wav.read_bytes()
                for mode, handles in product(modes, HANDLES):
                    with self.subTest(hz=hz, channels=channels, mode=mode, handles=handles):
                        package = folder / f'{mode}-{handles}'
                        wav.write_bytes(samples)
                        run(self.native, 'embed', package, str(handles), mode, wav, data=edit)
                        wav.unlink()
                        self.check_embedded(package / 'edit.aaf', hz, channels, handles, mode)

    def test_native_packages_to_craft(self):
        if not self.native:
            self.skipTest('Supply --native PATH to compare native consolidation')
        for (hz, channels), handles in product(CASES, HANDLES):
            with self.subTest(hz=hz, channels=channels, handles=handles), TemporaryDirectory() as tmp:
                folder = Path(tmp).absolute()
                otio, wav = fixture(folder, hz, channels)
                linked = folder / 'original.aaf'
                convert(argparse.Namespace(action='export', input=otio, output=linked, media=[wav], handles=None))
                package = folder / 'native'
                edit = run(self.native, 'read', linked)
                result = json.loads(run(self.native, 'package', package, str(handles), wav, data=edit))
                wav.unlink()
                files = {}
                sizes = 0
                for path in (package / 'media').glob('*.wav'):
                    with wave.open(str(path), 'rb') as audio:
                        self.assertEqual((audio.getnchannels(), audio.getsampwidth(), audio.getframerate()),
                                         (channels, 3, hz))
                        files[path.as_uri()] = audio.readframes(audio.getnframes())
                    sizes += path.stat().st_size
                    path.unlink()
                self.assertEqual(len(files), 3)
                self.assertEqual(sizes, result['copiedWavBytes'])
                self.check_composition(package / 'edit.aaf', wav, hz, handles,
                                       (channels, files), package / 'media')

    def test_native_to_craft(self):
        if not self.native:
            self.skipTest('Supply --native PATH to compare the CrispAudio Rust writer')
        for (hz, channels), handles in product(CASES, (None, 0, 1)):
            with self.subTest(hz=hz, channels=channels, handles=handles), TemporaryDirectory() as tmp:
                folder = Path(tmp).absolute()
                otio, wav = fixture(folder, hz, channels)
                reference, output = folder / 'delivery.aaf', folder / 'native.aaf'
                convert(argparse.Namespace(action='export', input=otio, output=reference,
                                           media=[wav], handles=handles))
                edit = run(self.native, 'read', reference)
                # The Python reference performs consolidation. Rust links the selected files.
                copied = sorted(reference.with_suffix('.media').glob('*.wav'))
                run(self.native, 'write', output, *(copied or [wav]), data=edit)
                for path in [wav, *copied]:
                    path.unlink()
                self.check_composition(output, wav, hz, handles)
                self.assertEqual(read_aaf(output, set()), read_aaf(reference, set()))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native', type=Path)
    parser.add_argument('--probe', type=Path, help='Reuse a prebuilt crispaudio-craft-qualification binary')
    args = parser.parse_args()
    IndependentAaf.native = args.native
    IndependentAaf.probe = args.probe
    unittest.main(argv=['verify-craft-aaf'], verbosity=2)
