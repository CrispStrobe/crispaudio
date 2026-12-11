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
import {json} from 'node:stream/consumers';
import {createServer} from 'vite';
const inputs = await json(process.stdin);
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
    def test_audio_metadata_and_one_sample_controls(self):
        """OTIO carries the settings as data. It does not evaluate the mix."""
        cases, inputs = [], []
        for schema in ('Clip.1', 'Clip.2'):
            for hz in (44100, 48000):
                item = exported(schema)
                track = item['project']['tracks'][0]
                clip = track['segments'][0]
                item['sources'][0][1].update(sampleRate=hz, duration=10)
                offset = 2 + 1 / hz
                audio = dict(gain=0.375, fadeInDuration=1 / hz, fadeOutDuration=71 / hz,
                             fadeInCurve='scurve', fadeOutCurve='exponential')
                clip.update(audio, duration=1, sourceOffset=offset,
                            sourceClock=dict(sourceId='s', sourceStart=3600 + 0.5 / hz))
                mix = dict(volume=0.625, automation=[
                    dict(time=3.125, value=0, shapeReview=dict(shape='ease-in', intervals=2)),
                    dict(time=3.25, value=0.25),
                    dict(time=3.375, value=1, curve='step'),
                    dict(time=3.5, value=0.5),
                ])
                track.update(mix)
                cases.append((schema, hz, offset, audio, mix))
                inputs.append(item)

        checks = []
        for (schema, hz, offset, audio, mix), doc in zip(cases, crisp(inputs), strict=True):
            self.assertEqual(doc['tracks']['children'][0]['children'][1]['OTIO_SCHEMA'], schema)
            timeline = otio.adapters.read_from_string(json.dumps(doc), adapter_name='otio_json')
            track = timeline.tracks[0]
            gap, clip = track[0], track[1]
            self.assertEqual((len(clip.effects), len(track.effects)), (0, 0))
            self.assertEqual(dict(clip.metadata['crispaudio']['audio']),
                             dict(audio, version=1, sourceOffset=offset, duration=1))
            levels = track.metadata['crispaudio']['mix']
            self.assertEqual((levels['version'], levels['volume']), (1, mix['volume']))
            self.assertEqual(list(levels['placements'][0]), [3.01, offset, 1])
            self.assertEqual(dict(levels['automation'][0]['shapeReview']), mix['automation'][0]['shapeReview'])
            self.assertEqual(levels['automation'][2]['curve'], 'step')
            self.assertEqual(clip.source_range.duration, RT(hz, hz))
            checks.append(dict(otio=otio.adapters.write_to_string(timeline, adapter_name='otio_json')))
            # Keep clip and track metadata intact while modifying the actual
            # OTIO ranges. Detect a slip even when the duration is identical.
            source = clip.source_range
            clip.source_range = TR(source.start_time + RT(1, hz), source.duration)
            checks.append(dict(otio=otio.adapters.write_to_string(timeline, adapter_name='otio_json')))
            clip.source_range = source
            gap.source_range = TR(gap.source_range.start_time, gap.duration() + RT(1, 48000))
            checks.append(dict(otio=otio.adapters.write_to_string(timeline, adapter_name='otio_json')))

        returns = crisp(checks)
        self.assertEqual(len(returns), 3 * len(cases))
        for i, (_, hz, offset, audio, mix) in enumerate(cases):
            normal, slipped, moved = returns[i * 3:i * 3 + 3]
            original = normal['tracks'][0]
            self.assertEqual(original['mix'], mix)
            self.assertEqual(original['clips'][0]['audio'], audio)
            self.assertEqual(original['clips'][0]['linkGroup'], 'pair')
            self.assertAlmostEqual(original['clips'][0]['sourceOffset'], offset, places=10)
            for edited in (slipped, moved):
                self.assertEqual(edited['tracks'][0]['mix'], dict(volume=mix['volume'], automation=[]))
                self.assertIn('stale gain automation', ' '.join(edited['warnings']))
            slip = slipped['tracks'][0]['clips'][0]
            self.assertAlmostEqual(slip['sourceOffset'], offset + 1 / hz, places=10)
            self.assertEqual(slip['audio']['gain'], audio['gain'])
            self.assertEqual((slip['audio']['fadeInDuration'], slip['audio']['fadeOutDuration']), (0, 0))
            self.assertIn('stale fades', ' '.join(slipped['warnings']))
            move = moved['tracks'][0]['clips'][0]
            self.assertAlmostEqual(move['startTime'], 3.01 + 1 / 48000, places=10)
            self.assertEqual(move['audio'], audio)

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
