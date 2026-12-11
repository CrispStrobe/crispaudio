#!/usr/bin/env python3
"""Cross-check clip gain with OpenTimelineIO 0.18.1 and otio-fcp-adapter 1.0.0.

Run after npm ci with the Python test dependencies from verify-xmeml.py.
This checks the adapter's edit metadata and physical XML channels. It does
not exercise a vendor NLE or depend on the availability of any recordings.
"""
import unittest
from xml.etree import ElementTree as ET

import opentimelineio as otio

from exchange_bridge import crisp

GAINS = (0, 0.000125, 0.5, 1, 1.5, 3.98109)
RT = otio.opentime.RationalTime
TR = otio.opentime.TimeRange


def independent():
    """Have the adapter write Premiere-style v4 filters from its XML metadata."""
    track = otio.schema.Track(kind='Audio')
    for i, gain in enumerate(GAINS):
        effect = {
            'effectid': 'audiolevels', 'name': 'Audio Levels', 'effecttype': 'audiolevels',
            'effectcategory': 'audiolevels', 'mediatype': 'audio', 'pproBypass': 'false',
            'parameter': {'@authoringApp': 'PremierePro', 'name': 'Level', 'parameterid': 'level',
                          'valuemin': '0', 'valuemax': '3.98109', 'value': str(gain)},
        }
        track.append(otio.schema.Clip(
            name=f'Interview {i}',
            media_reference=otio.schema.ExternalReference(
                target_url='file:///media/mic.wav', available_range=TR(RT(0, 25), RT(500, 25))),
            source_range=TR(RT(25 * i, 25), RT(25, 25)),
            metadata={'fcp_xml': {'filter': {'effect': effect}}},
        ))
    timeline = otio.schema.Timeline(name='Levels', tracks=[track], global_start_time=RT(0, 25))
    return otio.adapters.write_to_string(timeline, adapter_name='fcp_xml')


def assembly(hz, channels):
    clips = [
        dict(name=f'Clip {i}', mediaKey='mic', startTime=i, sourceOffset=i+1, duration=1,
             audio=dict(gain=gain, fadeInDuration=0, fadeOutDuration=0,
                        fadeInCurve='linear', fadeOutCurve='linear'))
        for i, gain in enumerate(GAINS)
    ]
    return dict(
        name='Interview', globalStart=3600, frameRate=25, sampleRate=hz,
        duration=len(GAINS), markers=[], warnings=[],
        tracks=[dict(kind='Audio', name='Recorder', clips=clips, enabled=True)],
        media=[dict(kind='Audio', key='mic', name='Mic', url='file:///media/mic.wav',
                    sampleRate=hz, channels=channels, duration=20)],
    )


class XmlLevels(unittest.TestCase):
    def check_gains(self, cuts):
        track, = cuts['tracks']
        self.assertEqual([clip.get('audio', {}).get('gain', 1) for clip in track['clips']], list(GAINS))
        self.assertEqual([clip['startTime'] for clip in track['clips']], list(range(len(GAINS))))

    def test_independent_v4(self):
        xml = independent()
        self.assertEqual(ET.fromstring(xml).get('version'), '4')
        self.assertEqual(len(ET.fromstring(xml).findall('.//clipitem/filter')), len(GAINS))
        imported, = crisp([dict(xml=xml, index=0)])
        self.check_gains(imported['cuts'])

    def test_mono_and_stereo_v5(self):
        cases = [(hz, channels) for hz in (44100, 48000) for channels in (1, 2)]
        edits = crisp([dict(cuts=assembly(*case)) for case in cases])
        returns = []
        for (hz, channels), edit in zip(cases, edits, strict=True):
            xml = edit['text']
            root = ET.fromstring(xml)
            self.assertEqual(root.get('version'), '5')
            lanes = root.findall('./sequence/media/audio/track')
            self.assertEqual(len(lanes), channels)
            for side, lane in enumerate(lanes, 1):
                for clip, gain in zip(lane.findall('clipitem'), GAINS, strict=True):
                    self.assertEqual(int(clip.findtext('sourcetrack/trackindex')), side)
                    params = clip.findall('filter/effect[effectid="audiolevels"]/parameter[parameterid="level"]')
                    self.assertEqual([float(p.findtext('value')) for p in params], [] if gain == 1 else [gain])

            # Adapter 1.0.0 collapses stereo at read time. Verify its one
            # retained level per cut independently of the physical XML checks.
            timeline = otio.adapters.read_from_string(xml, adapter_name='fcp_xml')
            for i, (clip, gain) in enumerate(zip(timeline.find_clips(), GAINS, strict=True)):
                self.assertEqual(clip.range_in_parent(), TR(RT(i * 25, 25), RT(25, 25)))
                self.assertEqual(clip.source_range, TR(RT((i + 1) * 25, 25), RT(25, 25)))
                if gain == 1:
                    self.assertEqual(len(clip.effects), 0)
                else:
                    effect, = clip.effects
                    data = effect.metadata['fcp_xml']
                    self.assertEqual(data['effectid'], 'audiolevels')
                    self.assertEqual(data['parameter']['parameterid'], 'level')
                    self.assertEqual(float(data['parameter']['value']), gain)
            back = otio.adapters.write_to_string(timeline, adapter_name='fcp_xml')
            if channels == 1:
                returns.append(dict(xml=back, index=0))
            else:
                # The adapter drops the reciprocal pair on re-export. Do not
                # present that incomplete XML as a successful stereo return.
                self.assertEqual(len(ET.fromstring(back).findall('.//sequence/media/audio/track')), 1)
                self.assertIsNone(ET.fromstring(back).find('.//clipitem/link'))
            returns.append(dict(xml=xml, index=0))
        for result in crisp(returns):
            self.check_gains(result['cuts'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
