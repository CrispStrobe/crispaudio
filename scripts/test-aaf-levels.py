#!/usr/bin/env python3
"""Cross-check native AAF gain operations with pyaaf2==1.7.1 and synthetic PCM.

--otio adds a metadata translation check using opentimelineio==0.18.1 and
otio-aaf-adapter==2.0.0. That adapter shares pyaaf2 and does not render audio.
"""
import argparse
from fractions import Fraction
import json
import math
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory
import unittest
import wave

import aaf2
from aaf2.misc import ConstantInterp, ConstantValue, LinearInterp, VaryingValue

from aaf_exchange import Source, get_timecode, linked_master, sound_slot
from aaf_pcm import read_pcm

MONO = '9d2ea894-0968-11d3-8a38-0050040ef7d2'
STEREO = '9d2ea895-0968-11d3-8a38-0050040ef7d2'
AMPLITUDE = 'e4962321-2267-11d3-8a4c-0050040ef7d2'
LENGTH = 521
POINTS = [(9, .5), (215, 1.25), (326, .25), (LENGTH, 1)]
COMBINED = [(9, .4), (215, 1), (326, .2), (LENGTH, .8)]
CLIPS = [
    dict(name='Quiet', source=0, start=3, offset=63, length=257, gain=.5, fadeIn=17, fadeOut=32),
    dict(name='Boost', source=0, start=261, offset=8, length=97, gain=1.5),
    dict(name='Mute', source=0, start=358, offset=24, length=31, gain=0),
    dict(name='Muted ramp', source=0, start=390, offset=37, length=55, gain=0, fadeIn=1),
    dict(name='Triangle', source=0, start=451, offset=1, length=24, fadeIn=7, fadeOut=17),
    dict(name='Tail', source=0, start=478, offset=5, length=19, fadeOut=19),
]


def source_bytes(start, count, sides):
    # Distinct, nonzero source samples make a slip, a channel swap or baked gain observable.
    return b''.join(struct.pack('<h', (i + 1, -3000 - i)[side])
                    for i in range(start, start + count) for side in sides)


def fixture(path, hz, channels):
    with wave.open(str(path), 'wb') as w:
        w.setparams((channels, 2, hz, 0, 'NONE', ''))
        w.writeframes(source_bytes(0, 512, range(channels)))
    return dict(name='Pegel', clock=dict(num=30000, den=1001, frame=107892, drop=True, sub=None),
                sources=[dict(name=path.name, url=path.as_uri(), reel='A', rate=hz, channels=channels,
                              frames=512, clock=dict(num=25, den=1, frame=90000, drop=False, sub=[1, 2]))],
                tracks=[dict(name='Mix', rate=hz, length=LENGTH, volume=.8, clips=CLIPS,
                             gainPoints=[dict(sample=n, value=v) for n, v in POINTS])])


def external(path, wav):
    """Author a mono file from scratch with independent definition order and labels."""
    with aaf2.open(str(path), 'w') as f:
        src = Source(wav.as_uri(), 'Field', 44100, 1, 16, 512, None, 'A')
        master = linked_master(f, src, read_pcm(wav).summary)
        amp = f.create.ParameterDef(AMPLITUDE, 'Amplitude', typedef='Rational')
        linear = f.create.InterpolationDef(LinearInterp, 'Linear')
        op = f.create.OperationDef(MONO, 'Gain')
        op.media_kind = 'Sound'
        op.number_inputs = 1
        op['IsTimeWarp'].value = False
        op['Bypass'].value = 1
        for definition in (linear, amp, op):
            f.dictionary.register_def(definition)
        op.parameters.append(amp)

        def wrap(segment, param):
            group = f.create.OperationGroup(op, segment.length, 'Sound')
            group.segments.append(segment)
            group.parameters.append(param)
            return group

        comp = f.create.CompositionMob('External')
        comp.usage = 'Usage_TopLevel'
        f.content.mobs.append(comp)
        slot = comp.create_timeline_slot(44100)
        slot.name = 'Mono'
        seq = f.create.Sequence('Sound', 277)
        seq.components.append(f.create.Filler('Sound', 3))
        fade = f.create.VaryingValue(amp, linear)
        for n, v in [(0, 0), (1, .75), (249, .75), (257, 0)]:
            fade.add_keyframe(Fraction(n, 257), v)
        seq.components.append(wrap(master.create_source_clip(1, 13, 257), fade))
        seq.components.append(wrap(master.create_source_clip(1, 32, 17), f.create.ConstantValue(amp, 0)))
        automation = f.create.VaryingValue(amp, linear)
        for n, v in [(13, .125), (104, 1), (250, .625)]:
            automation.add_keyframe(Fraction(n, 277), v)
        slot.segment = wrap(seq, automation)


def envelope(at, clip, local):
    # Independent half-open integer sample equations. The fader acts on the
    # entire track while the fade clock starts again at each source clip.
    if at < 9:
        level = .5
    elif at < 215:
        level = .5 + .75 * (at - 9) / 206
    elif at < 326:
        level = 1.25 - (at - 215) / 111
    else:
        level = .25 + .75 * (at - 326) / 195
    if local < clip.get('fadeIn', 0):
        level *= local / clip['fadeIn']
    if clip['length'] - local < clip.get('fadeOut', 0):
        level *= (clip['length'] - local) / clip['fadeOut']
    return .8 * clip.get('gain', 1) * level


class AafLevels(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).absolute()
        self.wav = self.folder / 'Über.wav'
        self.path = self.folder / 'mix.aaf'

    def invoke(self, *args, edit=None, reject=False):
        result = subprocess.run([self.binary, *args], capture_output=True, timeout=30,
                                input=json.dumps(edit).encode() if edit else None)
        self.assertEqual(result.returncode, 1 if reject else 0, result.stderr)
        if not reject and result.stdout:
            return json.loads(result.stdout)

    def unwrap(self, part, channels):
        params = []
        while isinstance(part, aaf2.components.OperationGroup):
            op = part.operation
            self.assertEqual(str(op.auid), MONO if channels == 1 else STEREO)
            self.assertEqual((op.media_kind, op.number_inputs, op['IsTimeWarp'].value), ('Sound', 1, False))
            self.assertEqual([str(p.auid) for p in op.parameters], [AMPLITUDE])
            param, = part.parameters
            self.assertEqual(str(param.parameterdef.auid), AMPLITUDE)
            self.assertEqual(param.typedef.type_name, 'Rational')
            if isinstance(param, VaryingValue):
                self.assertEqual(param.interpolationdef.auid, LinearInterp)
                times = [Fraction(pt['Time'].value) * part.length for pt in param.pointlist]
                self.assertTrue(all(n.denominator == 1 and 0 <= n <= part.length for n in times))
                self.assertEqual(times, sorted(set(times)))
            else:
                self.assertIsInstance(param, ConstantValue)
            params.append(param)
            child, = part.segments
            self.assertEqual((child.media_kind, child.length), ('Sound', part.length))
            part = child
        return part, params

    def check_lane(self, slot, sides, hz, embedded, trimmed, combined):
        self.assertEqual(slot.edit_rate, hz)
        seq, mix = self.unwrap(slot.segment, len(sides))
        self.assertEqual(seq.length, LENGTH)
        expected = [VaryingValue] if combined else [ConstantValue, VaryingValue]
        self.assertEqual([type(p) for p in mix], expected)
        self.assertEqual([(Fraction(p['Time'].value) * LENGTH, p.value) for p in mix[-1].pointlist],
                         COMBINED if combined else POINTS)
        at = index = 0
        for item in seq.components:
            if not isinstance(item, aaf2.components.Filler):
                clip = CLIPS[index]
                part, params = self.unwrap(item, len(sides))
                self.assertIsInstance(part, aaf2.components.SourceClip)
                first = clip['offset'] if trimmed else 0
                self.assertEqual((at, part.start, part.length), (clip['start'], clip['offset'] - first, clip['length']))
                source = sound_slot(part.mob, part.slot_id, hz).mob
                self.assertEqual(get_timecode(source).start, 3600 + Fraction(1, 50) + Fraction(first, hz))
                if embedded:
                    self.assertEqual(bytes(source.essence.open().read()), source_bytes(first, part.length, sides))
                if clip['name'] == 'Muted ramp':
                    self.assertEqual([type(p) for p in params], [ConstantValue, VaryingValue])
                    self.assertEqual([p.time for p in params[1].pointlist], [0, 1/55, 1])
                for i in range(part.length):
                    gain = math.prod(float(p.value_at(i / part.length)) for p in params)
                    gain *= math.prod(float(p.value_at((at + i) / LENGTH)) for p in mix)
                    self.assertAlmostEqual(gain, envelope(at + i, clip, i), places=12,
                                           msg=f"{clip['name']} sample {i}")
                index += 1
            at += item.length
        self.assertEqual((index, at), (len(CLIPS), LENGTH))

    def check_otio(self, path, hz, lanes, combined):
        import opentimelineio as otio

        def effects(item, sides):
            values = []
            for effect in item.effects:
                meta = effect.metadata['AAF']
                self.assertEqual(meta['Operation']['Identification'], MONO if len(sides) == 1 else STEREO)
                param, = meta['Parameters'].values()
                if isinstance(param, str):
                    values.append(float(Fraction(param)))
                else:
                    self.assertEqual(param['keyframe_interpolation'], 'Linear')
                    values.append([(t, v) for t, v in param['keyframe_values']])
            return values

        timeline = otio.adapters.read_from_file(str(path), adapter_name='AAF')
        self.assertEqual(timeline.global_start_time.value, 107892)
        self.assertEqual(timeline.duration(), otio.opentime.RationalTime(LENGTH, hz))
        for track, sides in zip(timeline.tracks, lanes, strict=True):
            curve = [(n / LENGTH, v) for n, v in (COMBINED if combined else POINTS)]
            self.assertEqual(effects(track, sides), [curve] if combined else [curve, .8])
            clips = list(track.find_clips())
            self.assertEqual([(c.range_in_parent().start_time.value, c.duration().value) for c in clips],
                             [(c['start'], c['length']) for c in CLIPS])
            self.assertEqual([effects(c, sides) for c in clips], [
                [[(0, 0), (17/257, .5), (225/257, .5), (1, 0)]], [1.5], [0],
                [[(0, 0), (1/55, 1), (1, 1)], 0],
                [[(0, 0), (7/24, 1), (1, 0)]], [[(0, 1), (1, 0)]],
            ])

    def test_read_native_operations(self):
        cases = [
            (44100, 1, 'write', False, False), (48000, 2, 'write', False, False),
            (48000, 2, 'split-package', True, False), (96000, 2, 'embed', False, False),
            (44100, 2, 'embed', True, False), (48000, 2, 'embed', True, True),
        ]
        for hz, channels, command, split, combined in cases:
            with self.subTest(hz=hz, channels=channels, command=command, split=split, combined=combined):
                edit = fixture(self.wav, hz, channels)
                if combined:
                    track = edit['tracks'][0]
                    del track['volume']
                    track['gainPoints'] = [dict(sample=n, value=v) for n, v in COMBINED]
                if command == 'write':
                    path = self.path
                    self.invoke('write', path, self.wav, edit=edit)
                else:
                    out = self.folder / f'{command}-{hz}'
                    self.invoke(command, out, '0', 'split' if split else 'keep', self.wav, edit=edit)
                    path = out / 'edit.aaf'
                self.wav.unlink()
                embedded = command == 'embed'
                with aaf2.open(str(path)) as f:
                    comp, = f.content.toplevel()
                    tc = get_timecode(comp)
                    self.assertEqual((tc.fps, tc.drop, tc.start * tc.fps), (Fraction(30000, 1001), True, 107892))
                    lanes = [[0], [1]] if split else [range(channels)]
                    for slot, sides in zip(list(comp.slots)[1:], lanes, strict=True):
                        self.check_lane(slot, sides, hz, embedded, command != 'write', combined)
                if self.otio:
                    self.check_otio(path, hz, lanes, combined)
                if embedded:
                    result = self.invoke('extract', path, self.folder / f'extracted-{hz}')
                else:
                    result = self.invoke('read', path)
                self.assertEqual(len(result['tracks']), len(lanes))
                for track in result['tracks']:
                    self.assertEqual(track['gainPoints'], edit['tracks'][0]['gainPoints'])
                    self.assertEqual(track.get('volume'), None if combined else .8)
                    for item, clip in zip(track['clips'], CLIPS, strict=True):
                        for key in ('start', 'length', 'gain', 'fadeIn', 'fadeOut'):
                            self.assertEqual(item.get(key), clip.get(key), key)
                if command == 'write':
                    self.assertEqual(result, edit)
                    path.unlink()

    def test_edit_return_after_two_hour_gap(self):
        # Modify the actual stored control points and gains with another
        # writer. A one-sample move late in a long session must survive.
        hz = 96000
        gap = 7200 * hz + 1
        edit = fixture(self.wav, hz, 1)
        track, = edit['tracks']
        track['length'] += gap
        track['clips'] = [dict(c, start=gap + c['start']) for c in CLIPS]
        for point in track['gainPoints']:
            point['sample'] += gap
        self.invoke('write', self.path, self.wav, edit=edit)
        with aaf2.open(str(self.path), 'r+') as f:
            comp, = f.content.toplevel()
            fader = comp.slots[1].segment
            volume, = fader.parameters
            volume.value = Fraction(5, 8)
            automation, = fader.segments
            lane, = automation.parameters
            lane.pointlist[1].time = Fraction(gap + 216, gap + LENGTH)
            seq, = automation.segments
            fade, = seq.components[1].parameters
            fade.pointlist[1].time = Fraction(18, 257)
            mute, = seq.components[4].parameters
            mute.value = Fraction(3, 4)
        track['volume'] = .625
        track['gainPoints'][1]['sample'] += 1
        track['clips'][0]['fadeIn'] = 18
        track['clips'][2]['gain'] = .75
        self.assertEqual(self.invoke('read', self.path), edit)

    def test_import_independent_operations_and_reject_unsupported_edits(self):
        fixture(self.wav, 44100, 1)
        external(self.path, self.wav)
        self.wav.unlink()
        track, = self.invoke('read', self.path)['tracks']
        self.assertEqual(track['gainPoints'], [dict(sample=n, value=v) for n, v in [(13, .125), (104, 1), (250, .625)]])
        self.assertEqual(track['clips'], [
            dict(source=0, start=3, name='Field', length=257, offset=13, gain=.75, fadeIn=1, fadeOut=8),
            dict(source=0, start=260, name='Field', length=17, offset=32, gain=0),
        ])
        copy = self.folder / 'changed.aaf'
        for issue in ('bypass', 'second input', 'length', 'off-grid', 'negative', 'interpolation', 'peak'):
            with self.subTest(issue=issue):
                copy.write_bytes(self.path.read_bytes())
                with aaf2.open(str(copy), 'r+') as f:
                    comp, = f.content.toplevel()
                    group = comp.slots[0].segment.segments[0].components[1]
                    fade, = group.parameters
                    if issue == 'bypass':
                        group['BypassOverride'].value = 1
                    elif issue == 'second input':
                        group.segments.append(f.create.Filler('Sound', group.length))
                    elif issue == 'length':
                        group.length += 1
                    elif issue == 'off-grid':
                        fade.pointlist[1].time = Fraction(1, 3)
                    elif issue == 'negative':
                        fade.pointlist[1].value = -1
                    elif issue == 'interpolation':
                        hold = f.create.InterpolationDef(ConstantInterp, 'Hold')
                        f.dictionary.register_def(hold)
                        fade.interpolationdef = hold
                    else:
                        fade.pointlist[2].value = .25  # A sloped middle cannot be expressed by two fades.
                self.invoke('read', copy, reject=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--otio', action='store_true')
    args = parser.parse_args()
    AafLevels.binary = args.binary.absolute()
    AafLevels.otio = args.otio
    unittest.main(argv=['test-aaf-levels'], verbosity=2)
