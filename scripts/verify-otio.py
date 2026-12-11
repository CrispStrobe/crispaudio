#!/usr/bin/env python3
"""Optional, offline OTIO interoperability checks using synthetic cuts and no media.

Run npm ci in the repository and install opentimelineio==0.18.1 in a Python
virtual environment. Then run python scripts/verify-otio.py. This uses the
official library for validation only. Vendor editor acceptance is separate.
"""
import json
from pathlib import Path
import subprocess
import unittest

import opentimelineio as otio


ROOT = Path(__file__).resolve().parents[1]
RT = otio.opentime.RationalTime
TR = otio.opentime.TimeRange

# Load the production functions without a browser or listening HTTP server.
BRIDGE = """
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
const inputs = JSON.parse(readFileSync(0, 'utf8'));
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
try {
  const [{cutInterchange}, {readOtio}] = await Promise.all([
    server.ssrLoadModule('/src/lib/cutInterchange.ts'),
    server.ssrLoadModule('/src/lib/interchange/readOtio.ts'),
  ]);
  const results = inputs.map(input => input.otio
    ? readOtio(input.otio)
    : cutInterchange(input.project, new Map(input.sources), input.schema).document);
  process.stdout.write(JSON.stringify(results));
} finally {
  await server.close();
}
"""


def crisp(inputs):
    result = subprocess.run(
        ['node', '--input-type=module', '-e', BRIDGE], cwd=ROOT,
        input=json.dumps(inputs), stdout=subprocess.PIPE, encoding='utf-8',
        timeout=60, check=True,
    )
    return json.loads(result.stdout)


def exported(schema):
    shot = dict(id='main', startTime=0, sourceOffset=1, duration=4)
    return {
        'schema': schema,
        'sources': [['s', dict(name='Mic', sampleRate=48000, filePath='/test/Über #1%.wav')]],
        'project': dict(
            name='Cut', frameRate=25, sampleRate=48000, sequenceStartSeconds=3600,
            minimumDuration=5,
            tracks=[dict(name='Dialogue', muted=True, segments=[
                dict(id='a', name='Speech', startTime=3.010, sourceOffset=2.010,
                     duration=1 / 48000, sourceId='s', linkGroup='pair'),
            ])],
            video=dict(
                path='/test/main.mov', duration=6,
                sources=[dict(id='b', name='Cutaway', path='/test/b.mov', duration=6)],
                tracks=[dict(id='fg', name='Front', visible=True),
                        dict(id='picture', name='Back', visible=True)],
                clips=[shot, dict(shot, id='overlay', videoTrackId='fg', sourceId='b',
                                  linkGroup='pair', duration=2)],
            ),
            markers=[dict(name='Cue', time=3.010)],
            sections=[dict(name='Region', start=1.25, end=2.5)],
        ),
    }


def camera_timeline():
    """Author a separate official fixture with a nonzero source clock and a proxy."""
    fps = 30000 / 1001
    camera = otio.schema.ExternalReference(
        target_url='file:///test/camera.mov',
        available_range=TR(RT(108000, fps), RT(600, fps)),
    )
    clip = otio.schema.Clip(name='Camera', source_range=TR(RT(108003, fps), RT(30, fps)))
    clip.set_media_references({
        'DEFAULT_MEDIA': otio.schema.ExternalReference(target_url='file:///test/proxy.mov'),
        'camera': camera,
    }, 'camera')
    track = otio.schema.Track(kind='Video', children=[otio.schema.Gap(duration=RT(2, fps)), clip])
    return otio.schema.Timeline(tracks=[track], global_start_time=RT(27000, fps))


class Interchange(unittest.TestCase):
    def test_exports_and_official_round_trip(self):
        schemas = ['Clip.1', 'Clip.2']
        docs = crisp([exported(schema) for schema in schemas])
        self.assertEqual(len(docs), len(schemas))
        canonical = []
        for schema, doc in zip(schemas, docs):
            self.assertEqual(doc['tracks']['children'][0]['children'][1]['OTIO_SCHEMA'], schema)
            timeline = otio.adapters.read_from_string(json.dumps(doc), adapter_name='otio_json')
            self.assertIsInstance(timeline, otio.schema.Timeline)
            self.assertEqual(timeline.global_start_time, RT(90000, 25))
            self.assertEqual(timeline.duration().to_seconds(), 5)
            audio, back, front = timeline.tracks
            self.assertEqual([t.name for t in (audio, back, front)], ['Dialogue', 'Back', 'Front'])
            self.assertEqual([t.kind for t in timeline.tracks], ['Audio', 'Video', 'Video'])
            self.assertFalse(audio.enabled)
            self.assertIsInstance(audio[0], otio.schema.Gap)
            self.assertEqual(audio[1].range_in_parent().start_time.value, 144480)
            trim = audio[1].source_range
            self.assertEqual((trim.start_time.value, trim.start_time.rate), (96480, 48000))
            self.assertEqual((trim.duration.value, trim.duration.rate), (1, 48000))
            self.assertEqual(audio[1].media_reference.target_url, 'file:///test/%C3%9Cber%20%231%25.wav')
            self.assertEqual(back[0].media_reference.target_url, 'file:///test/main.mov')
            self.assertEqual(front[0].media_reference.target_url, 'file:///test/b.mov')
            for clip in (audio[1], front[0]):
                self.assertEqual(clip.metadata['crispaudio']['link_group'], 'pair')
            cue, region = timeline.tracks.markers
            self.assertEqual(cue.marked_range, TR(RT(144480, 48000), RT(0, 48000)))
            self.assertEqual(region.marked_range, TR(RT(60000, 48000), RT(60000, 48000)))
            canonical.append({'otio': otio.adapters.write_to_string(timeline, adapter_name='otio_json')})

        returned = crisp(canonical)
        self.assertEqual(len(returned), len(schemas))
        for cuts in returned:
            self.assertEqual((cuts['globalStart'], cuts['frameRate'], cuts['duration']), (3600, 25, 5))
            audio, back, front = cuts['tracks']
            self.assertFalse(audio['enabled'])
            self.assertEqual((back['name'], front['name']), ('Back', 'Front'))
            voice = audio['clips'][0]
            self.assertEqual((voice['startTime'], voice['sourceOffset'], voice['duration']),
                             (3.010, 2.010, 1 / 48000))
            self.assertEqual(voice['linkGroup'], front['clips'][0]['linkGroup'])
            self.assertEqual(cuts['markers'], [
                dict(name='Cue', start=3.010, duration=0),
                dict(name='Region', start=1.25, duration=1.25),
            ])

    def test_independently_authored_timeline(self):
        text = otio.adapters.write_to_string(camera_timeline(), adapter_name='otio_json')
        cuts, = crisp([{'otio': text}])
        fps = 30000 / 1001
        self.assertAlmostEqual(cuts['globalStart'], 27000 / fps, places=9)
        self.assertEqual([m['url'] for m in cuts['media']], ['file:///test/camera.mov'])
        shot, = cuts['tracks'][0]['clips']
        self.assertAlmostEqual(shot['startTime'], 2 / fps, places=9)
        self.assertAlmostEqual(shot['sourceOffset'], 3 / fps, places=9)
        self.assertAlmostEqual(shot['duration'], 30 / fps, places=9)


if __name__ == '__main__':
    print('OpenTimelineIO', otio.__version__, flush=True)
    unittest.main(verbosity=2)
