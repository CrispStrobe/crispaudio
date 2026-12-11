#!/usr/bin/env python3
"""Independent offline FCPXML checks with synthetic, unlinked edits.

Install OpenTimelineIO 0.18.1 and otio-fcpx-xml-adapter 1.1.0 for
the adapter check. Optional DTD validation uses lxml and FCPXML_DTD_DIR
containing the original FCPXMLv1_9.dtd, FCPXMLv1_10.dtd and FCPXMLv1_11.dtd.
Neither external media nor DTDs are fetched here or by the application.
"""
import copy
import tempfile
import wave
from fractions import Fraction
import os
from pathlib import Path
import unittest
from xml.etree import ElementTree as ET

import opentimelineio as otio

from exchange_bridge import crisp
from fcpxml_bundle import package

DTD_DIR = os.getenv('FCPXML_DTD_DIR')
VERSIONS = ('1.9', '1.10', '1.11')


def independent(version):
    """One sample after the picture cut, with nonzero origin on each clock."""
    return f'''<fcpxml version="{version}"><resources>
      <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
      <asset id="v" name="Wide" start="7200s" duration="45s" hasVideo="1" format="f">
        <media-rep src="file:///media/camera.mov"/>
      </asset>
      <asset id="a" name="Boom" start="120s" duration="40s" hasAudio="1" audioChannels="2" audioRate="48000">
        <media-rep src="file:///media/boom.wav"/>
      </asset></resources>
      <library><event name="Studio"><project name="Interview">
        <sequence format="f" tcStart="3600s" duration="9s" audioRate="48k">
        <spine>
          <gap offset="3600s" duration="1s"/>
          <asset-clip ref="v" offset="3601s" start="7203s" duration="4s" videoRole="Base">
            <asset-clip ref="a" lane="-1" offset="345744001/48000s" start="5760001/48000s"
              duration="5s" audioRole="dialogue.interview"/>
            <asset-clip ref="v" lane="1" offset="7204s" start="7210s" duration="1s" videoRole="Insert"/>
            <marker start="7205s" value="Cut"/>
          </asset-clip>
          <gap offset="3605s" duration="4s"/>
        </spine></sequence>
      </project></event></library></fcpxml>'''


def containers(version):
    """Two trims of a compound with three time origins and a secondary spine."""
    return f'''<fcpxml version="{version}"><resources>
      <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
      <asset id="v" name="Wide" start="7200s" duration="45s" hasVideo="1" format="f">
        <media-rep src="file:///media/camera.mov"/>
      </asset>
      <asset id="a" name="Mic" start="120s" duration="40s" hasAudio="1" audioChannels="1" audioRate="48000">
        <media-rep src="file:///media/mic.wav"/>
      </asset>
      <media id="group" name="Group"><sequence format="f" tcStart="100s" duration="10s"><spine>
        <clip name="Long take" offset="100s" start="3s" duration="10s">
          <video ref="v" offset="1s" start="7204s" duration="20s" role="Camera"/>
          <spine lane="-1" offset="4s">
            <gap offset="0s" duration="1s"/>
            <audio ref="a" offset="1s" start="5760001/48000s" duration="7s" role="Sound"/>
          </spine>
        </clip>
      </spine></sequence></media>
      </resources><project name="Interview">
        <sequence format="f" tcStart="3600s" duration="11s" audioRate="48k"><spine>
          <ref-clip ref="group" offset="3600s" start="103s" duration="4s"/>
          <gap offset="3604s" duration="2s"/>
          <ref-clip ref="group" offset="3606s" start="101s" duration="5s"/>
        </spine></sequence>
      </project></fcpxml>'''


def time(element, attr):
    value = element.get(attr)
    if not value.endswith('s'):
        raise ValueError(value)
    return Fraction(value[:-1])


class ModernXml(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cuts = [r['cuts'] for r in crisp([dict(xml=independent(v), index=0) for v in VERSIONS], 'Fcpxml')]
        # Adapter 1.1.0 expects integer frame positions and the older asset
        # src attribute. Check only timing on its own supported grid.
        whole = copy.deepcopy(cls.cuts[0])
        whole['globalStart'] = 0
        whole['tracks'][2]['clips'][0].update(startTime=2.4, sourceOffset=1)
        cls.xml, cls.whole = [r['text'] for r in crisp(
            [dict(cuts=cls.cuts[0]), dict(cuts=whole)], 'Fcpxml')]

    @unittest.skipUnless(DTD_DIR, 'set FCPXML_DTD_DIR to check against the three local DTDs')
    def test_dtd(self):
        from lxml import etree
        for version in VERSIONS:
            path = Path(DTD_DIR) / ('FCPXMLv' + version.replace('.', '_') + '.dtd')
            dtd = etree.DTD(str(path))
            dtd.assertValid(etree.fromstring(independent(version).encode()))
            dtd.assertValid(etree.fromstring(containers(version).encode()))
            if version == '1.10':
                for xml in (self.xml, self.whole):
                    dtd.assertValid(etree.fromstring(xml.encode()))

    def test_independent_import(self):
        for cuts in self.cuts:
            self.assertEqual((cuts['duration'], cuts['globalStart']), (9, 3600))
            self.assertEqual([t['name'] for t in cuts['tracks']], ['Base', 'Insert', 'dialogue.interview'])
            self.assertEqual(cuts['tracks'][1]['clips'][0]['startTime'], 2)
            self.assertEqual(cuts['markers'][0]['start'], 3)
            audio, = cuts['tracks'][2]['clips']
            self.assertEqual(round(audio['startTime'] * 48000), 48001)
            self.assertEqual(round(audio['sourceOffset'] * 48000), 1)
            self.assertEqual(audio['duration'], 5)

    def test_bundle_reopen(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            mic = root / 'Room (A).wav'
            with wave.open(str(mic), 'wb') as audio:
                audio.setparams((1, 2, 48000, 0, 'NONE', 'NONE'))
                audio.writeframes(bytes(96000))
            cuts = dict(name='Room', frameRate=25, globalStart=3600, sampleRate=48000, duration=1,
                        warnings=[], markers=[dict(name='Cue', start=0.25, duration=0)],
                        media=[dict(kind='Audio', key='mic', name='Mic', url=mic.as_uri(), duration=1,
                                    sourceStart=7200, reel='R1', sampleRate=48000, channels=1)],
                        tracks=[dict(kind='Audio', name='Speech', enabled=True, clips=[
                            dict(name='Sentence', mediaKey='mic', startTime=0.25, duration=0.5, sourceOffset=1/48000)])])
            out, = crisp([dict(cuts=cuts)], 'Fcpxml')
            source = root / 'cut.fcpxml'
            source.write_bytes(out['text'].encode('utf-8'))
            bundle = root / 'Copy.fcpxmld'
            linked = package(source, root / 'Linked.fcpxmld')
            copied = package(source, bundle, [mic])
            results = crisp([dict(xml=p.read_text(encoding='utf-8'), index=0) for p in (linked, copied)], 'Fcpxml')
            for result, path in zip(results, (mic, bundle / 'Media' / 'original-0001.wav'), strict=True):
                edit = result['cuts']
                media, = edit['media']
                self.assertEqual((media['url'], media['sourceStart'], media['reel']), (path.as_uri(), 7200, 'R1'))
                clip, = edit['tracks'][0]['clips']
                self.assertEqual((clip['startTime'], clip['duration']), (0.25, 0.5))
                self.assertAlmostEqual(clip['sourceOffset'], 1/48000, delta=1e-9)
                self.assertEqual(edit['markers'], cuts['markers'])
                self.assertEqual(path.read_bytes(), mic.read_bytes())

    def test_compound_trims(self):
        inputs = [containers(v) for v in VERSIONS]
        results = crisp([dict(xml=source, index=0) for source in inputs], 'Fcpxml')
        for source, result in zip(inputs, results, strict=True):
            root = ET.fromstring(source)
            take = root.find('resources/media/sequence/spine/clip')
            video, sound = take.find('video'), take.find('spine/audio')
            project = root.find('project/sequence')
            cuts = result['cuts']
            picture, mic = cuts['tracks']
            self.assertEqual([picture['name'], mic['name']], ['Camera', 'Sound'])
            self.assertEqual([cuts['globalStart'], cuts['duration']], [3600, 11])
            # Accumulate the path to each untrimmed leaf with exact fractions,
            # then slice each occurrence in the referenced sequence clock.
            for i, ref in enumerate(project.findall('spine/ref-clip')):
                start = time(ref, 'start')
                offset = time(ref, 'offset') - time(project, 'tcStart')
                for track, item in ((picture, video), (mic, sound)):
                    origin = time(root.find("resources/asset[@id='%s']" % item.get('ref')), 'start')
                    at = time(take, 'offset') - time(take, 'start') + time(item, 'offset')
                    if item is sound:
                        at += time(take.find('spine'), 'offset')
                    first = max(start, at)
                    last = min(start + time(ref, 'duration'), at + time(item, 'duration'))
                    clip = track['clips'][i]
                    self.assertAlmostEqual(clip['startTime'], float(offset + first - start), delta=1e-9)
                    self.assertAlmostEqual(clip['duration'], float(last - first), delta=1e-9)
                    self.assertAlmostEqual(clip['sourceOffset'], float(time(item, 'start') - origin + first - at),
                                           delta=1e-9)

    def test_exact_export(self):
        root = ET.fromstring(self.xml)
        seq = root.find('project/sequence')
        parent = seq.find('spine/asset-clip')
        mic = parent.find('asset-clip[@lane="-1"]')
        source = root.find("resources/asset[@id='%s']" % mic.get('ref'))
        self.assertEqual(source.find('media-rep').get('src'), 'file:///media/boom.wav')
        self.assertEqual(time(mic, 'start') - time(source, 'start'), Fraction(1, 48000))
        record = time(parent, 'offset') - time(seq, 'tcStart') + time(mic, 'offset') - time(parent, 'start')
        self.assertEqual(record, Fraction(48001, 48000))
        self.assertEqual(time(mic, 'duration'), 5)
        self.assertEqual(time(seq, 'duration'), 9)

    def test_two_hour_connected_audio(self):
        frame, sample = Fraction(1001, 30000), Fraction(1, 48000)
        origin, count = 107892 * frame, 1800
        tracks = []
        for kind, key in [('Video', 'Cam'), ('Audio', 'Mic')]:
            audio = kind == 'Audio'
            clips = [dict(name=str(i), mediaKey=key,
                          startTime=float(i * 120 * frame + (sample if audio else 0)),
                          sourceOffset=float((i + 1) * sample if audio else (i % 117) * frame),
                          duration=3 if audio else float(120 * frame)) for i in range(count)]
            tracks.append(dict(kind=kind, name=key, enabled=True, clips=clips))
        media = [
            dict(kind='Video', name='Cam', key='Cam', url='file:///Cam.mov', duration=10,
                 sourceStart=float(2 * origin), sourceRate=float(1 / frame), sourceDropFrame=True),
            dict(kind='Audio', name='Mic', key='Mic', url='file:///Mic.wav', duration=10,
                 sampleRate=48000, channels=2),
        ]
        cuts = dict(name='Long edit', tracks=tracks, media=media, warnings=[], markers=[],
                    frameRate=float(1 / frame), width=1920, height=1080, sampleRate=48000,
                    dropFrame=True, globalStart=float(origin), duration=float(120 * count * frame))
        export, = crisp([dict(cuts=cuts)], 'Fcpxml')
        self.assertEqual(export['warnings'], [])
        seq = ET.fromstring(export['text']).find('project/sequence')
        self.assertEqual(time(seq, 'duration'), count * 120 * frame)
        self.assertEqual(time(seq, 'tcStart'), origin)
        parents = seq.findall('spine/asset-clip')
        self.assertEqual(len(parents), count)
        for i, base in enumerate(parents):
            self.assertEqual(time(base, 'offset'), origin + i * 120 * frame)
            child = base.find('asset-clip')
            self.assertEqual(time(child, 'offset'), 2 * origin + (i % 117) * frame + sample)
            self.assertEqual(time(child, 'start'), (i + 1) * sample)
        returned, = crisp([dict(xml=export['text'], index=0)], 'Fcpxml')
        for before, after in zip(tracks, returned['cuts']['tracks'], strict=True):
            for a, b in zip(before['clips'], after['clips'], strict=True):
                for key in ('startTime', 'sourceOffset', 'duration'):
                    self.assertAlmostEqual(a[key], b[key], delta=1e-9)


    def test_otio_integer_frame_subset(self):
        timeline = otio.adapters.read_from_string(self.whole, adapter_name='fcpx_xml')
        clips = {c.name: c for c in timeline.find_clips()}
        self.assertEqual(len(list(timeline.find_clips())), 3)
        self.assertEqual(len(timeline.tracks), 3)
        # Distinguish the two uses of the same camera by their source trims.
        self.assertEqual(set(clips), {'Wide', 'Boom'})
        self.assertEqual(sorted((c.range_in_parent().start_time.to_seconds(),
                                 c.source_range.start_time.to_seconds(), c.duration().to_seconds())
                                for c in timeline.find_clips()),
                         [(1, 7203, 4), (2, 7210, 1), (2.4, 121, 5)])
        self.assertEqual(len(timeline.audio_tracks()), 1)


if __name__ == '__main__':
    unittest.main()
