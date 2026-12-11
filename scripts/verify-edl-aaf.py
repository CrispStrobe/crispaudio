"""Optional cross-reader checks. See docs/TIMELINE_INTERCHANGE.md.

OTIO AAF has a separate translation layer but shares the pyaaf2 binary
reader with the converter. These are not DAW or native editor checks.
"""
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
import wave

import opentimelineio as otio

from exchange_bridge import crisp

RT = otio.opentime.RationalTime
TR = otio.opentime.TimeRange


class IndependentReads(unittest.TestCase):
    def test_cmx_dissolve(self):
        # CMX describes the outgoing clip up to the start of the transition,
        # while the editable native overlap includes the extra 11 frames.
        media = [dict(key=k, name=k, kind='Video', sourceRate=25, sourceStart=7200,
                      url=f'file:///volume/{k}.mov', duration=10, reel='CAMERA01' + k)
                 for k in ('Wide', 'Detail')]
        clips = [
            dict(name='Wide', mediaKey='Wide', startTime=0, sourceOffset=1, duration=61/25),
            dict(name='Detail', mediaKey='Detail', startTime=2, sourceOffset=3, duration=2,
                 dissolve=dict(alignment='center', duration=11/25)),
        ]
        cuts = dict(name='Scene', globalStart=3600, frameRate=25, duration=4, media=media,
                    markers=[], warnings=[], tracks=[dict(kind='Video', name='Camera', enabled=True, clips=clips)])
        encoded, = crisp([dict(cuts=cuts)], 'Edl')
        sequence = otio.adapters.read_from_string(encoded['document'], adapter_name='cmx_3600', rate=25)
        track, = sequence.tracks
        self.assertEqual(track.source_range.start_time, RT(-90000, 25))
        a, dissolve, b = track
        self.assertEqual((a.name, b.name), ('Wide', 'Detail'))
        self.assertEqual(a.source_range, TR(RT(180025, 25), RT(50, 25)))
        self.assertEqual(b.source_range, TR(RT(180075, 25), RT(50, 25)))
        self.assertEqual((dissolve.in_offset, dissolve.out_offset), (RT(0, 25), RT(11, 25)))
        self.assertEqual([c.metadata['cmx_3600']['reel'] for c in [a, b]], ['CAMERA01', 'CAMER001'])
        self.assertEqual(a.media_reference.target_url, media[0]['url'])

    def test_cmx_independent_writer(self):
        ref = otio.schema.ExternalReference(target_url='file:///camera.mov')
        clip = otio.schema.Clip(name='Roll', media_reference=ref, source_range=TR(RT(50, 25), RT(27, 25)))
        track = otio.schema.Track(kind='Video', children=[clip])
        seq = otio.schema.Timeline(name='Shot', tracks=[track])
        edl = otio.adapters.write_to_string(seq, adapter_name='cmx_3600', rate=25)
        cuts, = crisp([dict(edl=edl, rate=25)], 'Edl')
        item, = cuts['tracks'][0]['clips']
        self.assertEqual((item['startTime'], item['duration'], item['sourceOffset']), (0, 27/25, 2))
        self.assertEqual(cuts['media'][0]['url'], ref.target_url)

    def test_cmx_df_addresses(self):
        for fps in (30000/1001, 60000/1001):
            nominal = round(fps)
            for minute in (1, 10, 60):
                frame = nominal * minute * 60 - (nominal // 15) * (minute - minute // 10)
                if minute == 1:
                    frame += nominal // 15
                expected = RT(frame, fps).to_timecode(rate=fps, drop_frame=True)
                end = RT(frame + 1, fps).to_timecode(rate=fps, drop_frame=True)
                edl = f'FCM: DROP FRAME\n001  RR V C {expected} {end} {expected} {end}\n'
                cuts, = crisp([dict(edl=edl, rate=fps)], 'Edl')
                self.assertAlmostEqual(cuts['globalStart'] * fps, frame, places=7)
                self.assertAlmostEqual(cuts['tracks'][0]['clips'][0]['sourceOffset'] * fps, frame, places=7)

    def test_linked_aaf_to_otio_and_delivery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mono = root / 'Mic.wav'
            stereo = root / 'Room.aiff'
            with wave.open(str(mono), 'wb') as f:
                f.setparams((1, 2, 48000, 0, 'NONE', 'NONE'))
                f.writeframes(bytes(96000))
            comm = struct.pack('>4sIHIHHQ', b'COMM', 18, 2, 48000, 24, 16398, 48000 << 48)
            ssnd = struct.pack('>4sIII', b'SSND', 288008, 0, 0) + b'\x00\x01\x02\xff\xfe\xfd' * 48000
            stereo.write_bytes(b'FORM' + struct.pack('>I', 4 + len(comm) + len(ssnd)) + b'AIFF' + comm + ssnd)
            seq = otio.schema.Timeline(name='Two clocks', global_start_time=RT(90000, 25))
            for source, head, trim in ((mono, 17, 43), (stereo, 19, 47)):
                ref = otio.schema.ExternalReference(target_url=source.as_uri())
                track = otio.schema.Track(name=source.stem, kind='Audio')
                track.append(otio.schema.Gap(duration=RT(head, 48000)))
                track.append(otio.schema.Clip(name='Excerpt', media_reference=ref,
                                              source_range=TR(RT(trim, 48000), RT(12001, 48000))))
                seq.tracks.append(track)
            original, output, back = [root / name for name in ('input.otio', 'linked.aaf', 'return.otio')]
            otio.adapters.write_to_file(seq, str(original))
            tool = [sys.executable, str(Path(__file__).with_name('aaf_exchange.py'))]

            def convert(*args):
                result = subprocess.run([*tool, *args], check=True, timeout=40, text=True, stdout=subprocess.PIPE)
                return json.loads(result.stdout)

            report = convert('export', original, output, '--media', mono, '--media', stereo)
            self.assertEqual([m['bits'] for m in report['media']], [16, 24])
            # Remove originals before either reader opens the composition.
            mono.unlink()
            stereo.unlink()
            independently = otio.adapters.read_from_file(str(output), adapter_name='AAF')
            self.assertEqual(independently.global_start_time, RT(90000, 25))
            clips = list(independently.find_clips())
            self.assertEqual(len(clips), 2)
            for item, source, head, trim in zip(clips, [mono, stereo], [17, 19], [43, 47]):
                self.assertEqual(item.media_reference.target_url, source.as_uri())
                self.assertEqual(item.source_range, TR(RT(trim, 48000), RT(12001, 48000)))
                self.assertEqual(item.range_in_parent().start_time, RT(head, 48000))
            convert('import', output, back)
            returned, = crisp([dict(otio=back.read_text(encoding='utf-8'))], 'Otio')
            self.assertEqual(returned['globalStart'], 3600)
            self.assertEqual([m['channels'] for m in returned['media']], [1, 2])
            for track, head, trim in zip(returned['tracks'], [17, 19], [43, 47]):
                part, = track['clips']
                self.assertEqual(part['duration'], 12001/48000)
                self.assertEqual((part['startTime'], part['sourceOffset']), (head/48000, trim/48000))


if __name__ == '__main__':
    unittest.main(verbosity=2)
