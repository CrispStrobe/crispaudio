#!/usr/bin/env python3
"""Cross-read the Rust exchange driver and pyaaf2 1.7.1 using synthetic PCM only."""
import argparse
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
import wave

import aaf2

from aaf_exchange import get_timecode, read_aaf, sound_slot


RATE = 48000
FRAMES = 96009


def stereo(first, count, channels, endian='little'):
    # Distinct signed 24-bit ramps expose swaps, wrong endian and one-sample slips.
    return b''.join((i + 256 if c == 0 else -i - 2).to_bytes(3, endian, signed=True)
                    for i in range(first, first + count) for c in channels)


def write_wave(path, channels, width, samples):
    with wave.open(str(path), 'wb') as wav:
        wav.setparams((channels, width, RATE, 0, 'NONE', ''))
        wav.writeframes(samples)


class EmbeddedAaf(unittest.TestCase):
    max_stream = False

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).absolute()
        self.stereo = self.folder / 'private #Über.aiff'
        self.mono = self.folder / 'private mono.wav'
        self.output = self.folder / 'Session'
        self.aaf = self.output / 'edit.aaf'
        self.wavs = self.folder / 'Moved #2'
        comm = struct.pack('>4sIHIHHQ', b'COMM', 18, 2, FRAMES, 24, 16398, RATE << 48)
        sound = struct.pack('>4sIII', b'SSND', FRAMES * 6 + 8, 0, 0) + stereo(0, FRAMES, (0, 1), 'big')
        self.stereo.write_bytes(b'FORM' + struct.pack('>I', 4 + len(comm + sound)) + b'AIFF' + comm + sound)
        self.mono_pcm = struct.pack('<ii', 2147483647, -2147483648)
        write_wave(self.mono, 1, 4, self.mono_pcm)
        self.edit = dict(name='Scene', clock=None, sources=[
            dict(name=self.stereo.name, url=self.stereo.as_uri(), reel='A01', rate=RATE, channels=2,
                 frames=FRAMES, clock=dict(num=25, den=1, drop=False, frame=100, sub=[1, 1920])),
            dict(name=self.mono.name, url=self.mono.as_uri(), reel='', rate=RATE, channels=1,
                 frames=2, clock=None),
        ], tracks=[dict(name='Mix', rate=RATE, length=21, clips=[
            dict(name='Room', source=0, start=5, offset=48001, length=7),
            dict(name='End', source=1, start=17, offset=1, length=1),
        ])])

    def invoke(self, *args, edit=None, reject=False, bounded=False):
        options = {}
        if bounded and sys.platform == 'linux':
            # The address-space limit applies only to the native child process.
            import resource

            def cap_memory():
                resource.setrlimit(resource.RLIMIT_AS, (64 << 20, 64 << 20))

            options['preexec_fn'] = cap_memory
        run = subprocess.run([self.binary, *args], input=json.dumps(edit).encode() if edit else None,
                             capture_output=True, timeout=600 if bounded else 30, **options)
        self.assertEqual(run.returncode, 1 if reject else 0, run.stderr)
        if not reject:
            return json.loads(run.stdout)

    def check_wave(self, path, channels, width, pcm):
        with wave.open(str(path), 'rb') as wav:
            self.assertEqual(wav.getparams()[:4], (channels, width, RATE, len(pcm) // (channels * width)))
            self.assertEqual(wav.readframes(wav.getnframes()), pcm)
        # RIFF padding never belongs to the raw essence.
        self.assertEqual(path.stat().st_size, 44 + len(pcm) + len(pcm) % 2)

    def check_binary(self, path, tracks, expected):
        with aaf2.open(str(path)) as f:
            comp, = f.content.toplevel()
            self.assertEqual([s.name for s in comp.slots], tracks)
            self.assertEqual(len(f.content.essencedata), len(expected))
            seen = set()
            for slot in comp.slots:
                self.assertEqual((slot.edit_rate, slot.segment.length), (RATE, 21))
                at = 0
                for part in slot.segment.components:
                    if not isinstance(part, aaf2.components.Filler):
                        link = sound_slot(part.mob, part.slot_id, RATE)
                        mob = link.mob
                        self.assertNotIn(mob.mob_id, seen)
                        seen.add(mob.mob_id)
                        name, start, length, head, ch, width, data = expected[len(seen) - 1]
                        self.assertEqual((slot.name, at, part.length, part.start), (name, start, length, head))
                        self.assertEqual(mob.essence.mob_id, mob.mob_id)
                        desc = mob.descriptor
                        self.assertIsInstance(desc, aaf2.essence.PCMDescriptor)
                        self.assertEqual(desc['ContainerFormat'].value.name, 'ContainerDef_AAF')
                        self.assertEqual(len(desc['Locator']), 0)
                        for key, value in dict(Channels=ch, BlockAlign=ch * width, AverageBPS=RATE * ch * width,
                                               QuantizationBits=width * 8, SampleRate=RATE, AudioSamplingRate=RATE,
                                               Length=len(data) // (ch * width)).items():
                            self.assertEqual(desc[key].value, value, key)
                        if width == 3:
                            self.assertEqual(mob.comments['Tape'], 'A01')
                            self.assertEqual(get_timecode(mob).start, Fraction(100, 25) + Fraction(48002 - head, RATE))
                        self.assertEqual(bytes(mob.essence.open().read()), data, 'PCM sample mismatch')
                    at += part.length
                self.assertEqual(at, 21)
            self.assertEqual(len(seen), len(expected))

    def test_embedded_channels_handles_and_offline_extract(self):
        for mode in ('keep', 'split', 'left', 'right'):
            for handles in (0, 1):
                with self.subTest(mode=mode, handles=handles):
                    output = self.folder / f'{mode}-{handles}'
                    args = (output, str(handles), mode, self.mono, self.stereo)
                    plan = self.invoke('preview-embed', *args, edit=self.edit)
                    self.assertFalse(output.exists())
                    self.assertEqual(self.invoke('embed', *args, edit=self.edit), plan)
                    self.assertEqual(list(output.iterdir()), [output / 'edit.aaf'])
                    aaf = output.rename(self.folder / f'moved-{mode}-{handles}') / 'edit.aaf'
                    self.assertNotIn(self.stereo.name.encode('utf-16-le'), aaf.read_bytes())
                    tracks = {'keep': ['Mix'], 'split': ['Mix L', 'Mix R'],
                              'left': ['Mix L'], 'right': ['Mix R']}[mode]
                    head = handles * RATE
                    # Even with 1 s handles, one sample stays private at each end.
                    count = 7 + head * 2
                    lanes = {'keep': (0, 1), 'left': (0,), 'split': (0,), 'right': (1,)}[mode]
                    expected = [(tracks[0], 5, 7, head, len(lanes), 3, stereo(48001 - head, count, lanes)),
                                (tracks[0], 17, 1, handles, 1, 4, self.mono_pcm[4 - 4 * handles:])]
                    choices = [{(0, 1): None, (0,): 'left', (1,): 'right'}[lanes], None]
                    if mode == 'split':
                        expected.append(('Mix R', 5, 7, head, 1, 3, stereo(48001 - head, count, (1,))))
                        choices.append('right')
                    self.assertEqual((plan['embedded'], plan['channels']), (True, mode))
                    self.assertEqual(plan['pcmBytes'], sum(len(item[-1]) for item in expected))
                    self.assertEqual([w['channel'] for w in plan['media']], choices)
                    self.check_binary(aaf, tracks, expected)
                    self.invoke('read', aaf, reject=True)  # Linked import must never extract silently.
                    wavs = self.folder / f'Extract #Ü {mode}-{handles}'
                    hidden_pair = self.stereo.rename(self.stereo.with_suffix('.offline'))
                    hidden_mono = self.mono.rename(self.mono.with_suffix('.offline'))
                    try:
                        result = self.invoke('extract', aaf, wavs)
                    finally:
                        hidden_pair.rename(self.stereo)
                        hidden_mono.rename(self.mono)
                    self.assertEqual([t['name'] for t in result['tracks']], tracks)
                    self.assertEqual(len(list(wavs.iterdir())), len(expected))
                    clips = [c for t in result['tracks'] for c in t['clips']]
                    self.assertEqual(len(clips), len(expected))
                    for i, (_, start, length, offset, ch, width, data) in enumerate(expected):
                        self.assertEqual([clips[i][k] for k in ('start', 'length', 'offset')], [start, length, offset])
                        path = wavs / f'{i + 1:04}.wav'
                        self.assertEqual(result['sources'][clips[i]['source']]['url'], path.as_uri())
                        self.check_wave(path, ch, width, data)
                    self.invoke('extract', aaf, wavs, reject=True)
                    if mode == 'split' and handles == 0:
                        # A single changed right-channel sample must fail the independent
                        # comparison even when the descriptor and stream length are intact.
                        with aaf2.open(str(aaf), 'r+') as f:
                            comp, = f.content.toplevel()
                            part = comp.slots[1].segment.components[1]
                            mob = sound_slot(part.mob, part.slot_id, RATE).mob
                            stream = mob.essence.open('rw')
                            stream.seek(3)
                            stream.write(bytes(3))
                        with self.assertRaisesRegex(AssertionError, 'PCM sample mismatch'):
                            self.check_binary(aaf, tracks, expected)

    def test_linked_split_and_odd_wav_padding(self):
        self.invoke('split-package', self.output, '0', 'split', self.mono, self.stereo, edit=self.edit)
        left, right = read_aaf(self.aaf, set()).tracks
        self.assertEqual([left.name, right.name], ['Mix L', 'Mix R'])
        for track, number, channel in ((left, 1, 0), (right, 3, 1)):
            path = self.output / 'media' / f'{number:04}.wav'
            self.assertEqual(track.items[1].source.url, path.as_uri())
            self.check_wave(path, 1, 3, stereo(48001, 7, (channel,)))
        self.invoke('extract', self.aaf, self.wavs, reject=True)
        self.assertFalse(self.wavs.exists())

    def test_independent_writer_uses_mob_ids_for_reordered_and_reused_essence(self):
        # pyaaf2's own audio writer omits the optional ContainerFormat.
        wav = self.folder / 'reference.wav'
        first = bytes(range(256)) * 16
        second = bytes(reversed(range(256))) * 16
        path = self.folder / 'reference.aaf'
        with aaf2.open(str(path), 'w') as f:
            comp = f.create.CompositionMob('Return')
            comp.usage = 'Usage_TopLevel'
            f.content.mobs.append(comp)
            masters = []
            # Two identically named sources with equal-length streams. Order in
            # the essence set is the reverse of first use in the composition.
            for samples in (second, first):
                write_wave(wav, 2, 2, samples)
                master = f.create.MasterMob('Reference')
                f.content.mobs.append(master)
                source_slot = master.import_audio_essence(str(wav))
                source_slot.segment.mob.name = '../untrusted.wav'
                masters.append(master)
            timeline = comp.create_sound_slot(RATE)
            for index, start, length in [(1, 13, 30), (0, 0, 10), (1, 1023, 1)]:
                timeline.segment.components.append(masters[index].create_source_clip(1, start, length))
            timeline.segment.length = 41
        wav.unlink()
        edit = self.invoke('extract', path, self.wavs)
        self.assertEqual([(c['source'], c['offset']) for c in edit['tracks'][0]['clips']],
                         [(0, 13), (1, 0), (0, 1023)])
        self.assertEqual(len(list(self.wavs.iterdir())), 2)
        self.assertFalse((self.folder / 'untrusted.wav').exists())
        self.check_wave(self.wavs / '0001.wav', 2, 2, first)
        self.check_wave(self.wavs / '0002.wav', 2, 2, second)

    def test_reject_malformed_essence_without_publication(self):
        self.invoke('embed', self.output, '0', 'keep', self.mono, self.stereo, edit=self.edit)
        path = self.folder / 'altered.aaf'
        for issue in ('short', 'locator', 'rate', 'compressed', 'assignment', 'container', 'orphan'):
            with self.subTest(issue=issue):
                path.write_bytes(self.aaf.read_bytes())
                with aaf2.open(str(path), 'r+') as f:
                    mob = next(f.content.sourcemobs())
                    desc = mob.descriptor
                    if issue == 'short':
                        mob.essence.open('rw').truncate(1)
                    elif issue == 'locator':
                        locator = f.create.NetworkLocator()
                        locator['URLString'].value = self.mono.as_uri()
                        desc['Locator'].append(locator)
                    elif issue == 'rate':
                        desc['AverageBPS'].value += 1
                    elif issue in ('compressed', 'assignment'):
                        field = 'Compression' if issue == 'compressed' else 'ChannelAssignment'
                        desc[field].value = aaf2.auid.AUID(int=1)
                    elif issue == 'container':
                        desc['ContainerFormat'].value = f.dictionary.lookup_containerdef('RIFFWAVE')
                    else:
                        extra = f.create.EssenceData()
                        extra.mob_id = aaf2.mobid.MobID.new()
                        f.content.essencedata.append(extra)
                        extra.open('w').write(b'unused')
                before = set(self.folder.iterdir())
                self.invoke('extract', path, self.wavs, reject=True)
                self.assertEqual(set(self.folder.iterdir()), before)

    def test_large_streams_round_trip_under_smaller_memory_limit(self):
        # One non-periodic stream beyond both former in-memory limits. Keep
        # the former 1984 MiB boundary reproducible on demand. For larger
        # files use verify-large-aaf.py with both independent AAF readers.
        mib = 1984 if self.max_stream else 72
        expected = hashlib.sha256()
        with wave.open(str(self.mono), 'wb') as wav:
            wav.setparams((1, 4, RATE, 0, 'NONE', ''))
            for i in range(mib):
                block = hashlib.shake_128(struct.pack('<I', i)).digest(1 << 20)
                wav.writeframesraw(block)
                expected.update(block)
            if not self.max_stream:
                wav.writeframesraw(self.mono_pcm[:4])
                expected.update(self.mono_pcm[:4])
        frames = (mib << 20) // 4 + int(not self.max_stream)
        self.edit['sources'] = self.edit['sources'][1:]
        self.edit['sources'][0]['frames'] = frames
        self.edit['tracks'][0].update(length=frames, clips=[
            dict(name='Long', source=0, start=0, offset=0, length=frames)])
        report = self.invoke('embed', self.output, '0', 'keep', self.mono,
                             edit=self.edit, bounded=True)
        self.assertEqual(report['pcmBytes'], frames * 4)
        self.mono.unlink()
        moved = self.aaf.rename(self.folder / 'Relocated.aaf')
        self.assertGreater(moved.stat().st_size, 64 << 20)
        self.assertLessEqual(moved.stat().st_size, (2 << 30) - 4096)
        with aaf2.open(str(moved)) as f:
            item, = f.content.essencedata
            stream = item.open('r')
            actual = hashlib.sha256()
            while block := stream.read(256 << 10):
                actual.update(block)
            self.assertEqual(actual.digest(), expected.digest())
        edit = self.invoke('extract', moved, self.wavs, bounded=True)
        self.assertEqual(edit['tracks'], self.edit['tracks'])
        with wave.open(str(self.wavs / '0001.wav')) as wav:
            self.assertEqual(wav.getparams()[:4], (1, 4, RATE, frames))
            actual = hashlib.sha256()
            while block := wav.readframes(65536):
                actual.update(block)
            self.assertEqual(actual.digest(), expected.digest())

    def test_embedded_limit_applies_to_aggregate(self):
        # Repeated windows of one sparse WAV. The sum lands exactly at 8 GiB,
        # then exceeds the cap by one 32-bit sample. Preview reads headers only.
        frames = (32 << 20) // 4 + 1
        with self.mono.open('r+b') as f:
            f.seek(4)
            f.write(struct.pack('<I', 36 + frames * 4))
            f.seek(40)
            f.write(struct.pack('<I', frames * 4))
            f.truncate(44 + frames * 4)
        self.edit['sources'] = self.edit['sources'][1:]
        self.edit['sources'][0]['frames'] = frames
        self.edit['tracks'][0].update(length=256 * frames, clips=[
            dict(name='Long', source=0, start=i * frames, offset=0, length=frames - 1) for i in range(256)])
        args = ('preview-embed', self.output, '0', 'keep', self.mono)
        self.assertEqual(self.invoke(*args, edit=self.edit)['pcmBytes'], 8 << 30)
        self.edit['tracks'][0]['clips'][1]['length'] += 1
        self.invoke(*args, edit=self.edit, reject=True)
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--max-stream', action='store_true',
                        help='Exercise the former 1984 MiB maximum (allow 4 GiB temporary space).')
    args = parser.parse_args()
    EmbeddedAaf.binary = args.binary.absolute()
    EmbeddedAaf.max_stream = args.max_stream
    unittest.main(argv=['test-embedded-aaf'], verbosity=2)
