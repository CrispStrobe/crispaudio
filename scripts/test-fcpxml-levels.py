#!/usr/bin/env python3
"""Verify FCPXML gain, edge fades and silence independently of the importer.

Requires npm ci. Set FCPXML_DTD_DIR as in verify-fcpxml.py for optional lxml
validation. No Final Cut installation, media files or network access are used.
"""
from fractions import Fraction
import os
from pathlib import Path
import unittest
from xml.etree import ElementTree as ET

from exchange_bridge import crisp

VERSIONS = ('1.9', '1.10', '1.11')
DTD_DIR = os.getenv('FCPXML_DTD_DIR')


def fixture(gain, hz, channels):
    camera = dict(name='Camera', url='file:///Camera.mov', sourceStart=7200, duration=23)
    audio = dict(kind='Audio', sampleRate=hz, channels=channels)
    media = [
        dict(kind='Video', key='v', **camera),
        dict(key='a', **audio, **camera),
        dict(key='m', name='Mic', url='file:///Mic.wav', sourceStart=73, duration=4, **audio),
    ]
    levels = dict(gain=gain, fadeInDuration=1/hz, fadeOutDuration=123/hz,
                  fadeInCurve='linear', fadeOutCurve='linear')
    picture = dict(name='Take', mediaKey='v', startTime=1, sourceOffset=4, duration=3, linkGroup='x')
    # One sample before picture, ending together. Independent sound starts
    # on a different source clock and connects to the same picture.
    sound = dict(name='Take', mediaKey='a', startTime=1-1/hz, sourceOffset=4-1/hz,
                 duration=3+1/hz, linkGroup='x', audio=levels)
    boom = dict(name='Boom', mediaKey='m', startTime=1.25, sourceOffset=1/hz, duration=1, audio=levels)
    tracks = [
        dict(kind='Video', name='Shot', enabled=True, clips=[picture]),
        dict(kind='Audio', name='Speech', enabled=True, clips=[sound]),
        dict(kind='Audio', name='Boom', enabled=True, clips=[boom]),
    ]
    return dict(name='Levels', width=1920, height=1080, sampleRate=hz, frameRate=25, globalStart=3600,
                duration=5, tracks=tracks, media=media, markers=[dict(name='Slate', start=2, duration=0)], warnings=[])


def seconds(item, attr):
    value = item.attrib[attr]
    if not value.endswith('s'):
        raise ValueError(value)
    return Fraction(value[:-1])


class Levels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        inputs = [fixture(g, hz, c) for g in (0, .001, .5, 1, 1.25, 2, 4)
                  for hz in (44100, 48000) for c in (1, 2)]
        output = crisp([dict(cuts=cuts) for cuts in inputs], 'Fcpxml')
        cls.edits = []
        for original, document in zip(inputs, output, strict=True):
            for version in VERSIONS:
                # Writer emits 1.10. Exercise the common subset under all
                # three labels and verify the shape against each local DTD.
                xml = document['text'].replace('fcpxml version="1.10"', f'fcpxml version="{version}"')
                cls.edits.append((original, version, xml))

    @unittest.skipUnless(DTD_DIR, 'set FCPXML_DTD_DIR to validate with local Apple DTDs')
    def test_dtd(self):
        from lxml import etree
        dtd = {v: etree.DTD(str(Path(DTD_DIR) / ('FCPXMLv' + v.replace('.', '_') + '.dtd')))
               for v in VERSIONS}
        for _, version, xml in self.edits:
            dtd[version].assertValid(etree.fromstring(xml.encode()))

    def test_emitted_durations_and_amplitude(self):
        for cuts, version, xml in self.edits:
            root = ET.fromstring(xml)
            self.assertEqual(root.attrib['version'], version)
            self.assertEqual(len(root.findall('.//asset-clip')), 2)
            hz = cuts['sampleRate']
            parent = root.find('./project/sequence/spine/asset-clip')
            self.assertEqual(parent.attrib['srcEnable'], 'all')
            for index, item in enumerate((parent, parent.find('asset-clip')), 1):
                self.assertEqual(item.attrib['enabled'], '1')
                source = cuts['media'][index]
                clip = cuts['tracks'][index]['clips'][0]
                gain = clip['audio']['gain']
                volume = item.find('adjust-volume')
                self.assertRegex(volume.attrib['amount'], r'^-?\d+(?:\.\d+)?dB$')
                amplitude = 10 ** (float(volume.attrib['amount'][:-2])/20)
                param = volume.find('param')
                self.assertEqual(param.attrib['name'], 'amount')
                self.assertEqual([child.tag for child in param], ['fadeIn', 'fadeOut'])
                for fade, samples in zip(param, (1, 123), strict=True):
                    self.assertEqual(fade.attrib['type'], 'linear')
                    self.assertEqual(seconds(fade, 'duration') * hz, samples)
                start = seconds(item, 'audioStart' if index == 1 else 'start')
                duration = seconds(item, 'audioDuration' if index == 1 else 'duration')
                self.assertEqual((start-source['sourceStart']) * hz, 4*hz-1 if index == 1 else 1)
                self.assertEqual(duration * hz, 3*hz+1 if index == 1 else hz)
                component = item.find('audio-channel-source')
                if gain == 0:
                    self.assertEqual(component.attrib['srcCh'], '1' if source['channels'] == 1 else '1,2')
                    mute, = component
                    self.assertEqual(mute.tag, 'mute')
                    self.assertEqual(seconds(mute, 'start'), start)
                    self.assertEqual(seconds(mute, 'duration'), duration)
                else:
                    self.assertIsNone(component)
                    self.assertAlmostEqual(amplitude, gain, delta=1e-14)

    def test_reopened_placements(self):
        results = crisp([dict(xml=xml, index=0) for _, _, xml in self.edits], 'Fcpxml')
        for (original, _, _), result in zip(self.edits, results, strict=True):
            tracks = result['cuts']['tracks']
            self.assertEqual(len(tracks), 3)
            self.assertNotIn('audio', tracks[0]['clips'][0])
            for index in (1, 2):
                expected = original['tracks'][index]['clips'][0]
                actual, = tracks[index]['clips']
                for key in ('startTime', 'sourceOffset', 'duration'):
                    self.assertAlmostEqual(actual[key], expected[key], delta=1e-10)
                for key in ('gain', 'fadeInDuration', 'fadeOutDuration'):
                    self.assertAlmostEqual(actual['audio'][key], expected['audio'][key], delta=1e-14)
                if not expected['audio']['gain']:
                    self.assertEqual(actual['audio']['gain'], 0)


if __name__ == '__main__':
    unittest.main()
