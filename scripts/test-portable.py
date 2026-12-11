#!/usr/bin/env python3
"""Collect and move the production writers' output, then cross-read without originals.

Requires npm ci, opentimelineio==0.18.1, pyaaf2==1.7.1 and the Rust portable example.
Only synthetic inputs are used. The opaque MOV payload exercises byte transport only.
"""
import argparse
from fractions import Fraction
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
import wave
from xml.etree import ElementTree as ET

import aaf2
import opentimelineio as otio

from aaf_exchange import get_timecode, resolve_source
from exchange_bridge import ROOT


BRIDGE = """
import {json} from 'node:stream/consumers';
import {createServer} from 'vite';
const input = await json(process.stdin);
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
try {
  const {portableDocuments} = await server.ssrLoadModule('/src/lib/interchange/portable.ts');
  const snapshot = {project: input.project, sources: new Map(input.sources)};
  process.stdout.write(JSON.stringify(['Clip.1','Clip.2'].map(schema =>
    portableDocuments(snapshot, {otio: true, schema, fcpxml: true, aaf: true}, 'en').documents)));
} finally {
  await server.close();
}
"""

HZ = 48000
# File index, record sample, source sample, length. The last edit is the last sample.
CUTS = [(0, 13, 1, 2049), (1, 2063, 12001, 479), (2, 5000, 85, 101), (0, 7001, HZ - 1, 1)]
TITLE = 'Hörspiel <A> & "B"'
FORMATS = ('otio', 'fcpxml', 'aaf')


def origin(index):
    # The two byte-identical files have distinct clocks and tape IDs.
    return (index + 1) * HZ + index + 1


def documents(paths):
    sources = [(str(i), dict(name=p.name, filePath=str(p), channels=1, sampleRate=HZ, duration=1))
               for i, p in enumerate(paths[:-1])]
    segments = [dict(id=str(j), name=f'Satz {j}', sourceId=str(i), startTime=start / HZ,
                     sourceOffset=offset / HZ, duration=length / HZ,
                     sourceClock=dict(sourceId=str(i), sourceRate=25, sourceStart=origin(i) / HZ, reel=f'R{i}'))
                for j, (i, start, offset, length) in enumerate(CUTS)]
    segments[0].update(gain=0.5, fadeInDuration=1/HZ, fadeOutDuration=97/HZ)
    segments[1].update(gain=0)
    project = dict(name=TITLE, sampleRate=HZ, frameRate=25, sequenceStartSeconds=3600,
                   tracks=[dict(name='Ton', muted=False, segments=segments, volume=0.75,
                                automation=[dict(time=0, value=0.3, curve='step'), dict(time=83/HZ, value=1)])],
                   video=dict(path=str(paths[-1]), duration=2, width=640, height=480,
                              clips=[dict(id='v', name='Bild', startTime=0, sourceOffset=3 / 25, duration=1)]))
    return json.loads(subprocess.check_output(
        ['node', '--input-type=module', '-e', BRIDGE], cwd=ROOT, timeout=60,
        input=json.dumps(dict(project=project, sources=sources)).encode()))


def seconds(node, name):
    return Fraction(node.attrib[name].removesuffix('s'))


class Portable(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).absolute()
        self.inputs = [self.root / 'Originals' / folder / "Müller's # %2F.wav"
                       for folder in ['Mix A', 'Mix B', 'Copy']]
        for path, bit in zip(self.inputs, [0, 1, 0], strict=True):
            path.parent.mkdir(parents=True)
            # Same length, same basename, differ by a single bit outside all cuts.
            with wave.open(str(path), 'wb') as f:
                f.setparams((1, 2, HZ, 0, 'NONE', ''))
                f.writeframes(bytes([bit]) + bytes(HZ * 2 - 1))
        video = self.root / 'Originals' / 'Bild & Ton.mov'
        video.write_bytes(b'\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ')
        self.inputs.append(video)
        self.data = [p.read_bytes() for p in self.inputs]
        self.writers = documents(self.inputs)

    def invoke(self, output, *, reject=False, **args):
        result = subprocess.run([self.binary], input=json.dumps(dict(args, output=str(output))).encode(),
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 1 if reject else 0, result.stderr)
        if not reject:
            return json.loads(result.stdout)

    def check_otio(self, directory, urls):
        timeline = otio.adapters.read_from_file(str(directory / 'edit.otio'))
        self.assertEqual((timeline.name, timeline.global_start_time.to_seconds()), (TITLE, 3600))
        track, video = timeline.tracks
        self.assertEqual(video[0].media_reference.target_url, urls[-1])
        self.assertEqual(video[0].source_range.start_time.value, 3)
        clips = [item for item in track if isinstance(item, otio.schema.Clip)]
        mix = track.metadata['crispaudio']['mix']
        self.assertEqual(mix['volume'], 0.75)
        self.assertEqual(mix['automation'][0]['curve'], 'step')
        self.assertEqual(mix['automation'][1]['time'], 83 / HZ)
        level = clips[0].metadata['crispaudio']['audio']
        self.assertEqual((level['gain'], level['fadeInDuration'], level['fadeOutDuration']), (0.5, 1/HZ, 97/HZ))
        self.assertEqual(clips[1].metadata['crispaudio']['audio']['gain'], 0)
        for clip, (i, start, offset, length) in zip(clips, CUTS, strict=True):
            ref = clip.media_reference
            self.assertEqual(ref.target_url, urls[i])
            self.assertEqual(ref.available_range.start_time.value, origin(i))
            self.assertEqual(clip.range_in_parent().start_time.value, start)
            self.assertEqual(clip.source_range.start_time.value, origin(i) + offset)
            self.assertEqual(clip.source_range.duration.value, length)

    def check_fcpxml(self, directory, urls):
        xml = ET.parse(directory / 'edit.fcpxml')
        assets = {a.get('id'): a for a in xml.findall('resources/asset')}
        project = xml.find('project')
        self.assertEqual(project.get('name'), TITLE)
        self.assertEqual(seconds(project.find('sequence'), 'tcStart'), 3600)
        picture = project.find('sequence/spine/asset-clip')
        self.assertEqual(assets[picture.get('ref')].find('media-rep').get('src'), urls[-1])
        self.assertEqual(seconds(picture, 'start'), Fraction(3, 25))
        volume = picture.find('asset-clip/adjust-volume')
        self.assertAlmostEqual(float(volume.get('amount').removesuffix('dB')), -6.020599913279624, places=10)
        for edge, count in [('fadeIn', 1), ('fadeOut', 97)]:
            fade = volume.find(f'param/{edge}')
            self.assertEqual(fade.get('type'), 'linear')
            self.assertEqual(seconds(fade, 'duration') * HZ, count)
        mute = picture.findall('asset-clip')[1].find('audio-channel-source/mute')
        self.assertEqual(seconds(mute, 'start') * HZ, origin(1) + CUTS[1][2])
        self.assertEqual(seconds(mute, 'duration') * HZ, CUTS[1][3])
        for clip, (i, start, offset, length) in zip(picture.findall('asset-clip'), CUTS, strict=True):
            asset = assets[clip.get('ref')]
            self.assertEqual(asset.find('media-rep').get('src'), urls[i])
            self.assertEqual(seconds(asset, 'start') * HZ, origin(i))
            self.assertEqual((seconds(clip, 'offset') - seconds(picture, 'start')) * HZ, start)
            self.assertEqual(seconds(clip, 'start') * HZ, origin(i) + offset)
            self.assertEqual(seconds(clip, 'duration') * HZ, length)

    def check_aaf(self, directory, urls):
        # Independent pyaaf2 inspection of the actual operation hierarchy
        # before and after relocation. The optional dry converter rejects it.
        def operation(group):
            self.assertIsInstance(group, aaf2.components.OperationGroup)
            param, = group.parameters
            child, = group.segments
            self.assertEqual(child.length, group.length)
            return child, param

        def points(parameter, length):
            return [(Fraction(pt['Time'].value) * length, pt.value) for pt in parameter.pointlist]

        with aaf2.open(str(directory / 'edit.aaf'), 'r') as f:
            comp, = f.content.compositionmobs()
            self.assertEqual((comp.name, get_timecode(comp).start), (TITLE, 3600))
            audio, = [slot for slot in comp.slots if slot.media_kind == 'Sound']
            self.assertEqual(audio.edit_rate, HZ)
            envelope, fader = operation(audio.segment)
            self.assertEqual(fader.value, .75)
            seq, lane = operation(envelope)
            self.assertEqual(points(lane, seq.length), [(0, .3), (82, .3), (83, 1)])
            at = 0
            placements = []
            for item in seq.components:
                if not isinstance(item, aaf2.components.Filler):
                    if len(placements) == 0:
                        item, fade = operation(item)
                        self.assertEqual(points(fade, item.length), [(0, 0), (1, .5), (1952, .5), (2049, 0)])
                    elif len(placements) == 1:
                        item, mute = operation(item)
                        self.assertEqual(mute.value, 0)
                    src = resolve_source(item.mob, item.slot_id, HZ)
                    placements.append((src.url, src.reel, src.clock.start * HZ, at, item.start, item.length))
                at += item.length
            self.assertEqual(at, HZ)
            self.assertEqual(placements, [(urls[i], f'R{i}', origin(i), start, offset, length)
                                          for i, start, offset, length in CUTS])

    def check_package(self, root, output, preview, formats):
        expected = {f'edit.{key}' for key in formats}
        self.assertEqual(set(preview['documents']), expected)
        if root == output:
            self.assertEqual({p.name for p in output.iterdir()}, expected | {'media', 'manifest.json'})
            manifest = json.loads((output / 'manifest.json').read_bytes())
            self.assertEqual(manifest['profile'], 'crispaudio-portable-1')
            self.assertEqual(manifest['media'], preview['media'])
            self.assertEqual({item['path'] for item in manifest['documents']}, expected)
            for item in manifest['documents']:
                data = (output / item['path']).read_bytes()
                self.assertEqual((item['bytes'], item['sha256']), (len(data), sha256(data).hexdigest()))
            self.assertNotIn('file:', json.dumps(manifest))
            self.assertNotIn(str(self.root), json.dumps(manifest))
        else:
            self.assertEqual({p.name for p in output.iterdir()}, expected)

        originals = self.data[:-1] if formats == ('aaf',) else self.data
        self.assertEqual(preview['bytes'], sum(map(len, set(originals))))
        self.assertEqual(len(preview['media']), len(set(originals)))
        files = {p.relative_to(root).as_posix(): p for p in (root / 'media').iterdir()}
        self.assertEqual(set(files), {m['path'] for m in preview['media']})
        copies = {}
        for item in preview['media']:
            path = files[item['path']]
            self.assertFalse(path.is_symlink())
            data = path.read_bytes()
            self.assertEqual((item['bytes'], item['sha256']), (len(data), sha256(data).hexdigest()))
            copies[data] = path.as_uri()
        self.assertEqual(set(copies), set(originals))
        urls = [copies[data] for data in originals]
        for key in formats:
            getattr(self, 'check_' + key)(output, urls)

    def test_all_format_combinations_without_originals(self):
        packages = []
        for count in range(1, len(FORMATS) + 1):
            for formats in combinations(FORMATS, count):
                writers = self.writers if 'otio' in formats else self.writers[:1]
                selected = self.inputs[:-1] if formats == ('aaf',) else self.inputs
                for i, docs in enumerate(writers, 1):
                    with self.subTest(schema=i, formats=formats):
                        output = self.root / f'Übergabe %2F #{i} {"-".join(formats)}'
                        preview = self.invoke(output, documents={k: docs[k] for k in formats},
                                              selected=list(map(str, reversed(selected))))
                        self.check_package(output, output, preview, formats)
                        packages.append((output, formats))
        for path, expected in zip(self.inputs, self.data, strict=True):
            self.assertEqual(path.read_bytes(), expected)
            path.unlink()
        for i, (package, formats) in enumerate(packages):
            with self.subTest(package=package.name, formats=formats):
                moved = package.rename(self.root / f'Neu %2F # 東京 {i}')
                output = moved / 'Relinked'
                originals = {p: p.read_bytes() for p in moved.rglob('*') if p.is_file()}
                preview = self.invoke(output, root=str(moved))
                self.check_package(moved, output, preview, formats)
                self.invoke(output, root=str(moved), reject=True)
                self.assertEqual({p: p.read_bytes() for p in originals}, originals)

    def test_bad_selection_and_changed_files(self):
        package = self.root / 'Package'
        selected = list(map(str, self.inputs))
        self.invoke(package, documents=self.writers[1], selected=selected[:-1], reject=True)
        self.assertFalse(package.exists())
        self.invoke(package, documents=self.writers[1], selected=selected)
        output = package / 'Relinked'
        for path in [next((package / 'media').glob('*.wav')), *(package / f'edit.{key}' for key in FORMATS)]:
            with self.subTest(file=path.name):
                original = path.read_bytes()
                path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
                self.invoke(output, root=str(package), reject=True)
                self.assertFalse(output.exists())
                path.write_bytes(original)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    Portable.binary = parser.parse_args().binary.absolute()
    unittest.main(argv=['test-portable'], verbosity=2)
