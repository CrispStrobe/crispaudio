#!/usr/bin/env python3
"""Offline FCP 7 XML adapter checks, with generated timelines and no media.

Run npm ci and install opentimelineio==0.18.1 and otio-fcp-adapter==1.0.0
in a Python 3.10+ virtual environment. Then run python scripts/verify-xmeml.py.
The adapter is a test dependency only. This does not exercise a vendor NLE.

For the separate upstream fixture check, point OTIO_FCP_TEST_DATA at the
tests/sample_data directory of https://github.com/OpenTimelineIO/otio-fcp-adapter
v1.0.0 (aa7baedc157cf1edf5b08f3795f26075440a1224). No files are downloaded.
"""
import json
import os
from pathlib import Path
import subprocess
import unittest
from xml.etree import ElementTree as ET

import opentimelineio as otio


ROOT = Path(__file__).resolve().parents[1]
RT = otio.opentime.RationalTime
TR = otio.opentime.TimeRange
FPS = 30000 / 1001
TEST_DATA = os.getenv('OTIO_FCP_TEST_DATA')

# Use the actual TypeScript readers and writers. No web server or file picker.
BRIDGE = """
import {json} from 'node:stream/consumers';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';
const inputs = await json(process.stdin);
const {window} = new JSDOM();
globalThis.DOMParser = window.DOMParser;
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
try {
  const [{openXmeml}, {writeXmeml}] = await Promise.all([
    server.ssrLoadModule('/src/lib/interchange/readXmeml.ts'),
    server.ssrLoadModule('/src/lib/interchange/writeXmeml.ts'),
  ]);
  const results = inputs.map(input => {
    if (input.cuts) return writeXmeml(input.cuts);
    const doc = openXmeml(input.xml);
    return {names: doc.names, cuts: doc.read(input.index)};
  });
  process.stdout.write(JSON.stringify(results));
} finally {
  await server.close();
  window.close();
}
"""


def crisp(inputs):
    result = subprocess.run(
        ['node', '--input-type=module', '-e', BRIDGE], cwd=ROOT,
        input=json.dumps(inputs), stdout=subprocess.PIPE, encoding='utf-8',
        timeout=60, check=True,
    )
    return json.loads(result.stdout)


def source_sequence(name, start):
    """Independently originate an NTSC sequence with a nonzero camera clock."""
    camera = otio.schema.ExternalReference(
        target_url='file:///media/camera.mov',
        available_range=TR(RT(108000, FPS), RT(900, FPS)),
    )
    mic = otio.schema.ExternalReference(
        target_url='file:///media/mic.wav',
        available_range=TR(RT(0, FPS), RT(900, FPS)),
    )
    video = otio.schema.Track(kind='Video', children=[
        otio.schema.Gap(duration=RT(15, FPS)),
        otio.schema.Clip(name=name + ' Wide', media_reference=camera,
                         source_range=TR(RT(108004, FPS), RT(45, FPS))),
        otio.schema.Clip(name=name + ' Return', media_reference=camera,
                         source_range=TR(RT(108211, FPS), RT(30, FPS))),
    ])
    audio = otio.schema.Track(kind='Audio', children=[
        otio.schema.Clip(name=name + ' Mic', media_reference=mic,
                         source_range=TR(RT(27, FPS), RT(60, FPS))),
    ])
    seq = otio.schema.Timeline(
        name=name, tracks=[video, audio], global_start_time=RT(start, FPS),
        metadata={'fcp_xml': {'timecode': {'displayformat': 'DF'}}},
    )
    seq.tracks.markers.append(otio.schema.Marker(
        name='Übergang & cue', marked_range=TR(RT(50, FPS), RT(5, FPS)),
    ))
    return seq


def assembly():
    """25 fps linked J cut, two picture layers, one repeated source and two markers."""
    return dict(
        name='Rough & ready', duration=5, globalStart=3600, frameRate=25,
        width=1920, height=1080, sampleRate=48000, warnings=[],
        media=[
            dict(kind='Video', key='cam', name='Rushes', url='file:///media/camera.mov',
                 duration=120, sourceStart=1800, sourceRate=25, reel='A001'),
            dict(kind='Audio', key='mic', name='Bühne', url='file:///media/%C3%9C%20%23.wav',
                 duration=60, channels=1, sampleRate=48000),
        ],
        tracks=[
            dict(kind='Video', name='Base', enabled=True, clips=[
                dict(name='Take <1>', mediaKey='cam', startTime=1, sourceOffset=2,
                     duration=4, linkGroup='pair'),
            ]),
            dict(kind='Video', name='Top', enabled=True, clips=[
                dict(name='Insert', mediaKey='cam', startTime=3, sourceOffset=10, duration=1),
            ]),
            dict(kind='Audio', name='Voice', enabled=True, clips=[
                dict(name='Lead', mediaKey='mic', startTime=0.8, sourceOffset=1.8,
                     duration=4.2, linkGroup='pair'),
            ]),
        ],
        markers=[dict(name='Cue', start=1, duration=0), dict(name='Region', start=2, duration=1)],
    )


class FcpXml(unittest.TestCase):
    def check_timing(self, cuts, timeline):
        """Compare physical file offsets, independent of each source timecode."""
        self.assertAlmostEqual(cuts['globalStart'], timeline.global_start_time.to_seconds(), delta=1e-8)
        self.assertEqual(len(cuts['tracks']), len(timeline.tracks))
        for track, expected in zip(cuts['tracks'], timeline.tracks, strict=True):
            self.assertEqual(track['kind'], expected.kind)
            for item, clip in zip(track['clips'], expected.find_clips(), strict=True):
                origin = clip.media_reference.available_range.start_time
                offset = clip.source_range.start_time - origin
                self.assertAlmostEqual(item['sourceOffset'], offset.to_seconds(), delta=1e-8)
                self.assertAlmostEqual(item['duration'], clip.source_range.duration.to_seconds(), delta=1e-8)
                self.assertAlmostEqual(item['startTime'], clip.range_in_parent().start_time.to_seconds(), delta=1e-8)

    def test_adapter_v4_to_crisp(self):
        collection = otio.schema.SerializableCollection(name='Assembly', children=[
            source_sequence('First', 1800), source_sequence('Second', 107892),
        ])
        xml = otio.adapters.write_to_string(collection, adapter_name='fcp_xml')
        self.assertEqual(ET.fromstring(xml).get('version'), '4')
        # Both media definitions are in the unselected sequence.
        result, = crisp([dict(xml=xml, index=1)])
        self.assertEqual(result['names'], ['First', 'Second'])
        cuts = result['cuts']
        self.assertEqual((cuts['name'], cuts['dropFrame']), ('Second', True))
        self.assertAlmostEqual(cuts['frameRate'], FPS)
        self.assertAlmostEqual(cuts['globalStart'] * FPS, 107892)
        self.assertAlmostEqual(cuts['duration'] * FPS, 90)
        media = {m['key']: m for m in cuts['media']}
        self.assertEqual(len(media), 2)
        tracks = {t['kind']: t['clips'] for t in cuts['tracks']}
        wide, back = tracks['Video']
        mic, = tracks['Audio']
        self.assertEqual(wide['mediaKey'], back['mediaKey'])
        camera = media[wide['mediaKey']]
        self.assertEqual(camera['url'], 'file:///media/camera.mov')
        self.assertAlmostEqual(camera['sourceStart'] * FPS, 108000)
        self.assertEqual(media[mic['mediaKey']]['url'], 'file:///media/mic.wav')
        for item, start, offset, length in ((wide, 15, 4, 45), (back, 60, 211, 30), (mic, 0, 27, 60)):
            self.assertAlmostEqual(item['startTime'] * FPS, start)
            self.assertAlmostEqual(item['sourceOffset'] * FPS, offset)
            self.assertAlmostEqual(item['duration'] * FPS, length)
        marker, = cuts['markers']
        self.assertEqual(marker['name'], 'Übergang & cue')
        self.assertAlmostEqual(marker['start'] * FPS, 50)
        self.assertAlmostEqual(marker['duration'] * FPS, 5)

    def test_crisp_v5_to_adapter(self):
        result, = crisp([dict(cuts=assembly())])
        xml = result['text']
        root = ET.fromstring(xml)
        self.assertEqual(root.get('version'), '5')
        # Inspect fields the adapter does not model as edit relationships.
        base, top, audio = root.findall('.//clipitem')
        self.assertEqual(base.find('file').get('id'), top.find('file').get('id'))
        self.assertEqual(base.findtext('file/timecode/reel/name'), 'A001')
        for item, peer in ((base, audio), (audio, base)):
            self.assertIn(peer.get('id'), [ref.text for ref in item.findall('link/linkclipref')])

        timeline = otio.adapters.read_from_string(xml, adapter_name='fcp_xml')
        self.assertEqual(timeline.name, 'Rough & ready')
        self.assertEqual(timeline.global_start_time, RT(90000, 25))
        self.assertEqual(timeline.duration(), RT(125, 25))
        self.assertEqual([t.kind for t in timeline.tracks], ['Video', 'Video', 'Audio'])
        for track, name, start, offset, length in zip(
            timeline.tracks, ['Take <1>', 'Insert', 'Lead'], [25, 75, 20],
            [45050, 45250, 45], [100, 25, 105], strict=True,
        ):
            gap, clip = track
            self.assertIsInstance(gap, otio.schema.Gap)
            self.assertEqual(clip.name, name)
            self.assertEqual(clip.range_in_parent(), TR(RT(start, 25), RT(length, 25)))
            self.assertEqual(clip.source_range, TR(RT(offset, 25), RT(length, 25)))
        self.assertEqual(timeline.tracks[2][1].media_reference.target_url, 'file:///media/%C3%9C%20%23.wav')
        cue, region = timeline.tracks.markers
        self.assertEqual(cue.marked_range, TR(RT(25, 25), RT(0, 25)))
        self.assertEqual(region.marked_range, TR(RT(50, 25), RT(25, 25)))

        # Adapter 1.0.0 drops link elements on re-export. Compare the fields
        # it does return, including media-relative offsets and marker ranges.
        back = otio.adapters.write_to_string(timeline, adapter_name='fcp_xml')
        imported, = crisp([dict(xml=back, index=0)])
        self.check_timing(imported['cuts'], timeline)
        self.assertEqual(imported['cuts']['markers'], assembly()['markers'])
        self.assertEqual(imported['cuts']['media'][0]['reel'], 'A001')

    def test_one_stereo_clip_per_pair(self):
        cuts = assembly()
        cuts['media'][1]['channels'] = 2
        exported, = crisp([dict(cuts=cuts)])
        xml = exported['text']
        channels = ET.fromstring(xml).findall('./sequence/media/audio/track/clipitem')
        self.assertEqual([el.findtext('sourcetrack/trackindex') for el in channels], ['1', '2'])
        timeline = otio.adapters.read_from_string(xml, adapter_name='fcp_xml')
        self.assertEqual([t.kind for t in timeline.tracks], ['Video', 'Video', 'Audio'])
        imported, = crisp([dict(xml=xml, index=0)])
        self.check_timing(imported['cuts'], timeline)
        picture, _, sound = imported['cuts']['tracks']
        lead, = sound['clips']
        self.assertEqual(picture['clips'][0]['linkGroup'], lead['linkGroup'])
        self.assertEqual(imported['cuts']['media'][1]['channels'], 2)

    def test_ntsc_drop_frame_boundaries(self):
        inputs = []
        cases = [(n * speed, FPS * speed) for speed in (1, 2) for n in (1800, 17982, 107892, 215784)]
        for frame, fps in cases:
            cuts = dict(
                name='Slate', frameRate=fps, globalStart=frame / fps, dropFrame=True,
                duration=90 / fps, markers=[], warnings=[],
                tracks=[dict(kind='Video', name='Slate', enabled=True, clips=[
                    dict(name='Clap', mediaKey='cam', startTime=0, sourceOffset=0, duration=90 / fps),
                ])],
                media=[dict(kind='Video', key='cam', name='Cam', duration=900 / fps,
                            url='file:///media/camera.mov', sourceRate=fps)],
            )
            inputs.append(dict(cuts=cuts))
        for (frame, fps), result in zip(cases, crisp(inputs), strict=True):
            xml = result['text']
            expected = RT(frame, fps)
            clock = ET.fromstring(xml).find('.//sequence/timecode')
            self.assertEqual(clock.findtext('displayformat'), 'DF')
            self.assertEqual(clock.findtext('string'), otio.opentime.to_timecode(expected, fps, True))
            timeline = otio.adapters.read_from_string(xml, adapter_name='fcp_xml')
            self.assertEqual(timeline.global_start_time, expected)
            self.assertEqual(timeline.duration(), RT(90, fps))

    @unittest.skipUnless(TEST_DATA, 'set OTIO_FCP_TEST_DATA for pinned upstream samples')
    def test_upstream_cut_subsets(self):
        # Isolate flat cuts in memory. Keep all timing, source and link fields
        # of retained clips and the original sequence clock. The complete
        # upstream samples include generators, nested edits or retiming.
        cases = [
            ('premiere_example.xml', {1, 2, 3, 13, 14, 15, 16}, 5, 2),
            ('empty_name_tags.xml', set(range(458, 491)) | set(range(619, 685)), 66, 33),
            ('premiere_generators.xml', {1, 4, 7, 8, 9}, 4, 2),
            ('hiero_xml_export.xml', {1}, 1, 0),
        ]
        for name, keep, expected_count, pairs in cases:
            with self.subTest(name=name):
                root = ET.parse(Path(TEST_DATA) / name).getroot()
                for group in root.findall('./sequence/media/*'):
                    for track in group.findall('track'):
                        # Hiero omits clip IDs. Use the position in its one track.
                        for i, node in enumerate(track.findall('clipitem'), 1):
                            number = i if name == 'hiero_xml_export.xml' else int(
                                node.attrib['id'].removeprefix('clipitem-')
                            )
                            if number not in keep:
                                track.remove(node)
                        for node in list(track):
                            if node.tag in ('generatoritem', 'transitionitem'):
                                track.remove(node)
                        if not track.findall('clipitem'):
                            group.remove(track)
                self.assertEqual(len(root.findall('./sequence/media/*/track/clipitem')), len(keep))
                xml = ET.tostring(root, encoding='unicode')
                timeline = otio.adapters.read_from_string(xml, adapter_name='fcp_xml')
                self.assertEqual(len(list(timeline.find_clips())), expected_count)
                imported, = crisp([dict(xml=xml, index=0)])
                cuts = imported['cuts']
                self.check_timing(cuts, timeline)
                groups = [c['linkGroup'] for t in cuts['tracks'] for c in t['clips'] if c.get('linkGroup')]
                self.assertEqual(len(set(groups)), pairs)
                self.assertEqual(len(groups), pairs * 2)


if __name__ == '__main__':
    print('OpenTimelineIO', otio.__version__, flush=True)
    unittest.main(verbosity=2)
