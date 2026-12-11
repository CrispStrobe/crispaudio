#!/usr/bin/env python3
"""Offline AAF profile checks with original recordings and in-memory OTIO."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
import wave

import aaf2

from aaf_exchange import convert, read_aaf


def span(start, length):
    def time(n):
        return dict(OTIO_SCHEMA='RationalTime.1', rate=48000, value=n)
    return dict(OTIO_SCHEMA='TimeRange.1', start_time=time(start), duration=time(length))


def clip(source, channels=2, offset=4, length=48001):
    base = 7200 * 48000
    ref = dict(OTIO_SCHEMA='ExternalReference.1', target_url=source.as_uri(), name=source.name,
               available_range=span(base, 96000),
               metadata={'crispaudio': dict(reel='Mic 1', source_rate=25, channels=channels)})
    return dict(OTIO_SCHEMA='Clip.2', name='Äußerung 1', media_references={'DEFAULT_MEDIA': ref},
                active_media_reference_key='DEFAULT_MEDIA', source_range=span(base + offset, length))


def track(name, *parts, enabled=True):
    return dict(OTIO_SCHEMA='Track.1', name=name, kind='Audio', enabled=enabled, children=list(parts))


def gap(frames):
    return dict(OTIO_SCHEMA='Gap.1', source_range=span(0, frames))


def timeline(*tracks):
    return dict(OTIO_SCHEMA='Timeline.1', name='Interview',
                global_start_time=dict(OTIO_SCHEMA='RationalTime.1', value=107892, rate=30000 / 1001),
                metadata={'crispaudio': dict(drop_frame=True)},
                tracks=dict(OTIO_SCHEMA='Stack.1', children=list(tracks)))


class AafExchange(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.stereo = self.root / 'Mikro #1 Ü%.wav'
        self.mono = self.root / 'Microphone.wav'
        for channels, path in enumerate((self.mono, self.stereo), 1):
            with wave.open(str(path), 'wb') as wav:
                wav.setparams((channels, 2, 48000, 96000, 'NONE', ''))
                wav.writeframes(bytes(range(256)) * (750 * channels))
        self.otio = self.root / 'in.otio'
        self.aaf = self.root / 'out.aaf'
        self.package = self.aaf.with_suffix('.media')
        self.back = self.root / 'back.otio'
        self.doc = timeline(track('Studio', gap(1441), clip(self.stereo), gap(1),
                                  clip(self.stereo, offset=95999, length=1)),
                            track('Boom', clip(self.mono, 1), gap(17000)),
                            track('Muted', clip(self.root / 'do-not-open.wav'), enabled=False))

    def export(self, handles=None):
        self.otio.write_text(json.dumps(self.doc), encoding='utf-8')
        return convert(argparse.Namespace(action='export', input=self.otio, output=self.aaf,
                                          media=[self.stereo, self.mono], handles=handles))

    def reopen(self):
        convert(argparse.Namespace(action='import', input=self.aaf, output=self.back, handles=None))
        return json.loads(self.back.read_text(encoding='utf-8'))

    def test_explicit_dry_mix_losses(self):
        lane = self.doc['tracks']['children'][0]
        lane['metadata'] = dict(crispaudio=dict(mix=dict(volume=.5)))
        lane['children'][1]['metadata'] = dict(crispaudio=dict(audio=dict(gain=0)))
        warnings = self.export()['warnings']
        self.assertTrue(any('Zero-gain' in w for w in warnings))
        self.assertTrue(any('gain automation' in w for w in warnings))

    def test_round_trip_preserves_timecodes_trims_and_references(self):
        result = self.export()
        self.assertEqual((result['tracks'], result['clips']), (2, 3))
        self.assertTrue(any('Muted' in w for w in result['warnings']))
        self.assertFalse(self.package.exists())
        self.assertEqual([c['channels'] for c in result['media']], [2, 2, 1])
        with aaf2.open(str(self.aaf)) as f:
            self.assertEqual(len(f.content.essencedata), 0)
            self.assertEqual(len(list(f.content.sourcemobs())), 2)
            self.assertEqual(len(list(f.content.mastermobs())), 2)
            comp, = f.content.toplevel()
            tc, studio, boom = comp.slots
            self.assertTrue(tc.segment.drop)
            self.assertEqual(tc.segment.start, 107892)
            self.assertEqual(studio.segment.length, 49444)
            self.assertEqual(boom.segment.length, 65001)
        self.stereo.unlink()
        self.mono.unlink()
        back = self.reopen()  # Import must not need the original files.
        self.assertEqual(back['global_start_time'], self.doc['global_start_time'])
        self.assertTrue(back['metadata']['crispaudio']['drop_frame'])
        studio, boom = back['tracks']['children']
        self.assertEqual((studio['name'], boom['name']), ('Studio', 'Boom'))
        head, first, middle, last = studio['children']
        self.assertEqual(head['source_range'], span(0, 1441))
        self.assertEqual(middle['source_range'], span(0, 1))
        self.assertEqual(last['source_range'], span(7200 * 48000 + 95999, 1))
        self.assertEqual(first['name'], 'Äußerung 1')
        ref = first['media_references']['DEFAULT_MEDIA']
        self.assertEqual(ref['target_url'], self.stereo.as_uri())
        self.assertEqual(ref['available_range'], span(7200 * 48000, 96000))
        self.assertEqual(ref['metadata']['crispaudio']['reel'], 'Mic 1')

    def test_handle_limits_and_recording_slices(self):
        original = self.stereo.read_bytes()
        for handles in (0, 1, 2, 5, 10):
            with self.subTest(handles=handles):
                self.aaf = self.root / f'edit{handles}.aaf'
                media = self.export(handles)['media']
                self.assertEqual(media[0]['head'], 4 if handles else 0)
                self.assertEqual(media[0]['tail'], 47995 if handles else 0)
                self.assertEqual(media[1]['head'], min(handles * 48000, 95999))
                self.assertEqual(media[1]['tail'], 0)
                path = self.aaf.with_suffix('.media') / '0002.wav'
                self.assertEqual(media[1]['url'], path.as_uri())
                with wave.open(str(path), 'rb') as copy:
                    self.assertEqual(copy.getnframes(), media[1]['head'] + 1)
                    copy.setpos(media[1]['head'])
                    self.assertEqual(copy.readframes(1), original[-4:])
                back = self.reopen()
                last = back['tracks']['children'][0]['children'][-1]
                self.assertEqual(last['source_range'], span(7200 * 48000 + 95999, 1))
                self.back.unlink()
        self.assertEqual(self.stereo.read_bytes(), original)

    def test_rejects_unapproved_and_unsupported_without_publication(self):
        baseline = deepcopy(self.doc)
        for problem in ('offline', 'unapproved', 'fraction', 'duration', 'channels', 'transition', 'retime'):
            with self.subTest(problem=problem):
                self.doc = deepcopy(baseline)
                first = self.doc['tracks']['children'][0]['children'][1]
                ref = first['media_references']['DEFAULT_MEDIA']
                if problem == 'offline':
                    ref['OTIO_SCHEMA'] = 'MissingReference.1'
                if problem == 'unapproved':
                    ref['target_url'] = (self.root / 'another.wav').as_uri()
                if problem == 'fraction':
                    first['source_range']['start_time']['value'] += 0.5
                if problem == 'duration':
                    first['source_range']['duration']['value'] *= 3
                if problem == 'channels':
                    ref['metadata']['crispaudio']['channels'] = 1
                if problem == 'transition':
                    first['OTIO_SCHEMA'] = 'Transition.1'
                if problem == 'retime':
                    first['effects'] = [dict(OTIO_SCHEMA='LinearTimeWarp.1')]
                with self.assertRaises(ValueError):
                    self.export(2)
                self.assertFalse(self.aaf.exists())
                self.assertFalse(self.package.exists())

    def test_delivery_url_escaping(self):
        self.stereo = self.stereo.rename(self.root / "Müller's (room)! %2F.wav")
        audio = clip(self.stereo)
        ref = audio['media_references']['DEFAULT_MEDIA']
        for char in "!*'()":
            ref['target_url'] = ref['target_url'].replace(f'%{ord(char):02X}', char)
        self.doc = timeline(track('Studio', audio))
        self.assertEqual(self.export()['media'][0]['url'], self.stereo.as_uri())

    def test_dry_run_matches_published_media_without_writing(self):
        self.otio.write_text(json.dumps(self.doc), encoding='utf-8')
        args = argparse.Namespace(action='export', input=self.otio, output=self.aaf,
                                  media=[self.stereo, self.mono], handles=0, dry_run=True)
        before = set(self.root.iterdir())
        plan = convert(args)
        self.assertTrue(plan.pop('dryRun'))
        self.assertEqual(set(self.root.iterdir()), before)
        self.assertEqual(self.export(0), plan)
        self.assertEqual(plan['copiedWavBytes'], sum(p.stat().st_size for p in self.package.iterdir()))
        self.assertTrue(all(m['head'] == m['tail'] == 0 for m in plan['media']))

    def test_no_overwrite(self):
        self.package.mkdir()
        with self.assertRaises(ValueError):
            self.export(0)
        self.assertFalse(self.aaf.exists())
        self.aaf.write_bytes(b'unrelated')
        with self.assertRaises(ValueError):
            self.export()
        self.assertEqual(self.aaf.read_bytes(), b'unrelated')

    def test_import_independently_authored_pcm_descriptor_and_reject_bad_trim(self):
        # Direct pyaaf2 construction without the profile's writer or WAV reader.
        with aaf2.open(str(self.aaf), 'w') as f:
            source = f.create.SourceMob('Offline')
            master = f.create.MasterMob('A')
            comp = f.create.CompositionMob('External')
            for mob in (source, master, comp):
                f.content.mobs.append(mob)
            source.create_empty_slot(44100, 'Sound', 1).segment.length = 11025
            desc = source.descriptor = f.create.PCMDescriptor()
            for field, value in dict(SampleRate=44100, Length=11025, Channels=1,
                                     AudioSamplingRate=44100, QuantizationBits=24,
                                     AverageBPS=132300, BlockAlign=3).items():
                desc[field].value = value
            locator = f.create.NetworkLocator()
            locator['URLString'].value = (self.root / 'missing.wav').as_uri()
            desc['Locator'].append(locator)
            master.create_timeline_slot(44100, 7).segment = source.create_source_clip(1)
            seq = comp.create_sound_slot(44100).segment
            seq.components.append(master.create_source_clip(7, 11022, 3))
            seq.length = 3
        edit = read_aaf(self.aaf, set())
        cut = edit.tracks[0].items[0]
        self.assertEqual((cut.offset, cut.length, cut.source.bits, cut.source.rate), (11022, 3, 24, 44100))
        with aaf2.open(str(self.aaf), 'r+') as f:
            comp, = f.content.compositionmobs()
            comp.slots[0].segment.components[0].start = 11023
        with self.assertRaises(ValueError):
            read_aaf(self.aaf, set())


if __name__ == '__main__':
    unittest.main()
