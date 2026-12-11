#!/usr/bin/env python3
"""Run against the Rust exchange example. Only pyaaf2==1.7.1 is required."""
import argparse
from copy import deepcopy
from fractions import Fraction
import json
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory
import unittest
import wave

import aaf2

from aaf_exchange import (
    HANDLES, Clock, Cut, Edit, Source, Track, audio_cuts, describe, plan_copies, read_aaf, write_aaf,
)
from aaf_pcm import read_pcm, trim_pcm


class NativeAaf(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).absolute()
        self.wav = self.folder / "Müller's %2F.wav"
        self.aiff = self.folder / 'Raum #2.aiff'
        self.reference = self.folder / 'reference.aaf'
        self.output = self.folder / 'native.aaf'
        with wave.open(str(self.wav), 'wb') as f:
            f.setparams((1, 2, 44100, 0, 'NONE', ''))
            f.writeframes(bytes(range(256)) * 32)
        comm = struct.pack('>4sIHIHHQ', b'COMM', 18, 2, 4096, 24, 16398, 48000 << 48)
        sound = struct.pack('>4sIII', b'SSND', 4096 * 6 + 8, 0, 0) + bytes(range(256)) * 96
        self.aiff.write_bytes(b'FORM' + struct.pack('>I', 4 + len(comm + sound)) + b'AIFF' + comm + sound)

        origin = Clock(3600 + Fraction(1, 44100), Fraction(25), False)
        mono = Source(self.wav.as_uri(), self.wav.name, 44100, 1, 16, 4096, origin, 'Tape Ü')
        pair = Source(self.aiff.as_uri(), self.aiff.name, 48000, 2, 24, 4096, None, '')
        fps = Fraction(30000, 1001)
        self.edit = Edit('Scene', Clock(107892 / fps, fps, True), [
            Track('Dialog', 44100, [Cut('', None, 0, 13), Cut('Äußerung', mono, 1, 257),
                                    Cut('', None, 0, 1), Cut('End', mono, 4095, 1)]),
            Track('Room', 48000, [Cut('Stereo', pair, 23, 101), Cut('', None, 0, 19)]),
        ])
        self.expected = dict(
            name='Scene', clock=dict(num=30000, den=1001, frame=107892, drop=True, sub=None),
            sources=[
                dict(name=mono.name, url=mono.url, reel='Tape Ü', rate=44100, channels=1, frames=4096,
                     clock=dict(num=25, den=1, frame=90000, drop=False, sub=[1, 1764])),
                dict(name=pair.name, url=pair.url, reel='', rate=48000, channels=2, frames=4096, clock=None),
            ],
            tracks=[
                dict(name='Dialog', rate=44100, length=272, clips=[
                    dict(source=0, name='Äußerung', start=13, offset=1, length=257),
                    dict(source=0, name='End', start=271, offset=4095, length=1)]),
                dict(name='Room', rate=48000, length=120, clips=[
                    dict(source=1, name='Stereo', start=0, offset=23, length=101)]),
            ])

    def invoke(self, *args, edit=None, reject=False):
        result = subprocess.run([self.binary, *args], input=json.dumps(edit).encode() if edit else None,
                                capture_output=True, timeout=20)
        # Crashes, panics and timeouts must fail even on deliberately unsupported inputs.
        self.assertEqual(result.returncode, 1 if reject else 0, result.stderr)
        return result.stdout

    def test_wave_aiff_both_directions_offline(self):
        originals = {p: p.read_bytes() for p in (self.wav, self.aiff)}
        write_aaf(self.reference, self.edit, {p.as_uri(): read_pcm(p).summary for p in originals})
        self.invoke('write', self.output, self.aiff, self.wav, edit=self.expected)
        for path, data in originals.items():
            self.assertEqual(path.read_bytes(), data)
            path.unlink()
        for path in (self.reference, self.output):
            with self.subTest(path=path.name):
                self.assertEqual(json.loads(self.invoke('read', path)), self.expected)
                self.assertEqual(read_aaf(path, set()), self.edit)
                with aaf2.open(str(path)) as f:
                    self.assertEqual(len(list(f.content.toplevel())), 1)
                    self.assertEqual(len(f.content.essencedata), 0)
                    containers = {m.name: m.descriptor['ContainerFormat'].value.name
                                  for m in f.content.sourcemobs()}
                    self.assertEqual(containers, {self.wav.name: 'ContainerDef_RIFFWAVE',
                                                  self.aiff.name: 'ContainerDef_AIFFAIFC'})
        missing = self.folder / 'missing.aaf'
        self.invoke('write', missing, self.wav, self.aiff, edit=self.expected, reject=True)
        self.assertFalse(missing.exists())

    def test_consolidation_matches_python_at_every_handle_length(self):
        # The same source is used twice. The EOF clip is one sample long.
        # A second track exercises 24-bit AIFF channel order and a different rate.
        original = {p: p.read_bytes() for p in (self.wav, self.aiff)}
        approved = {p.as_uri(): read_pcm(p) for p in original}
        for handles in HANDLES:
            with self.subTest(handles=handles):
                directory = self.folder / f'Abgabe #ü {handles}'
                target = directory / 'edit.aaf'
                edit = deepcopy(self.edit)
                copies = plan_copies(edit, approved, directory / 'media', handles, set())
                args = (directory, str(handles), self.aiff, self.wav)
                before = set(self.folder.iterdir())
                plan = json.loads(self.invoke('preview', *args, edit=self.expected))
                self.assertEqual(before, set(self.folder.iterdir()))
                self.assertEqual(plan['output'], str(target))
                self.assertEqual(plan['handles'], handles)
                self.assertEqual(plan['copiedWavBytes'], sum(c[-1] for c in copies))
                self.assertEqual(len(plan['media']), 3)
                for item, cut in zip(plan['media'], audio_cuts(edit), strict=True):
                    self.assertEqual(item['name'], cut.source.name)
                    for key, value in describe(cut).items():
                        if key not in ('url', 'start'):
                            self.assertEqual(item[key], value, key)
                self.assertEqual(json.loads(self.invoke('package', *args, edit=self.expected)), plan)
                self.assertEqual(set(directory.iterdir()), {target, directory / 'media'})
                self.assertEqual(len(list((directory / 'media').iterdir())), len(copies))
                for pcm, offset, length, name, url, size in copies:
                    wav = directory / 'media' / name
                    reference = self.folder / f'ref-{handles}-{name}'
                    trim_pcm(pcm, reference, offset, length, handles)
                    self.assertEqual(wav.as_uri(), url)
                    self.assertEqual(wav.stat().st_size, size)
                    self.assertEqual(wav.read_bytes(), reference.read_bytes())
                self.assertEqual(read_aaf(target, set()), edit)
                self.assertEqual(set(self.folder.iterdir()) - before,
                                 {directory} | {self.folder / f'ref-{handles}-{c[3]}' for c in copies})
                # Existing packages must stay intact even if the same export is requested.
                binary = target.read_bytes()
                self.invoke('package', *args, edit=self.expected, reject=True)
                self.assertEqual(target.read_bytes(), binary)
                for path, data in original.items():
                    self.assertEqual(path.read_bytes(), data)
                # A moved AAF still parses without looking up its old absolute links.
                moved = directory.rename(self.folder / f'relocated-{handles}')
                self.assertEqual(read_aaf(moved / 'edit.aaf', set()), edit)
                self.assertEqual(len(json.loads(self.invoke('read', moved / 'edit.aaf'))['sources']), 3)

    def test_disallow_invalid_package_inputs_without_leaving_media(self):
        before = set(self.folder.iterdir())
        for args in [('3', self.wav, self.aiff), ('2', self.wav), ('1', self.wav, self.wav)]:
            with self.subTest(args=args):
                for command in ('preview', 'package'):
                    self.invoke(command, self.folder / 'New', *args, edit=self.expected, reject=True)
                    self.assertEqual(set(self.folder.iterdir()), before)

    def test_refuse_invalid_edits_or_media_without_publication(self):
        for issue in ('fractional', 'overlap', 'past end', 'wrong file', 'channels', 'length'):
            with self.subTest(issue=issue):
                edit = deepcopy(self.expected)
                first, last = edit['tracks'][0]['clips']
                if issue == 'fractional':
                    first['offset'] = 1.5
                elif issue == 'overlap':
                    last['start'] = 269
                elif issue == 'past end':
                    last['offset'] += 1
                elif issue == 'wrong file':
                    edit['sources'][0]['url'] = (self.folder / 'other.wav').as_uri()
                elif issue == 'channels':
                    edit['sources'][0]['channels'] = 2
                else:
                    edit['sources'][0]['frames'] += 1
                self.invoke('write', self.output, self.wav, self.aiff, edit=edit, reject=True)
                self.assertFalse(self.output.exists())

    def test_no_overwrite(self):
        self.output.write_bytes(b'keep')
        before = set(self.folder.iterdir())
        self.invoke('write', self.output, self.wav, self.aiff, edit=self.expected, reject=True)
        self.assertEqual(self.output.read_bytes(), b'keep')
        self.assertEqual(set(self.folder.iterdir()), before)

    def test_refuse_broken_and_unsupported_graphs(self):
        self.invoke('write', self.output, self.wav, self.aiff, edit=self.expected)
        for issue in ('slot', 'length', 'fade', 'origin', 'trim', 'truncated'):
            with self.subTest(issue=issue):
                data = self.output.read_bytes()
                self.reference.write_bytes(data[:100] if issue == 'truncated' else data)
                if issue != 'truncated':
                    with aaf2.open(str(self.reference), 'r+') as f:
                        comp, = f.content.compositionmobs()
                        slot = comp.slots[1]
                        clip = slot.segment.components[1]
                        if issue == 'slot':
                            clip.slot_id = 99
                        elif issue == 'length':
                            slot.segment.length += 1
                        elif issue == 'fade':
                            clip['FadeInLength'].value = 1
                        elif issue == 'origin':
                            slot.origin = 1
                        else:
                            clip.start = 4095
                self.invoke('read', self.reference, reject=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    NativeAaf.binary = parser.parse_args().binary.absolute()
    unittest.main(argv=['test-native-aaf'], verbosity=2)
