#!/usr/bin/env python3
"""Exercise selected FCPXML angles and sync clips with synthetic media labels.

Run after npm ci. Optional FCPXML_DTD_DIR and lxml validate source and export
documents using the local Apple DTDs described in verify-fcpxml.py. This
checks the adapters without opening recordings or running Final Cut Pro.
"""
from fractions import Fraction
import os
from pathlib import Path
import unittest
from xml.etree import ElementTree as ET

from exchange_bridge import crisp

VERSIONS = ('1.9', '1.10', '1.11')
DTD_DIR = os.getenv('FCPXML_DTD_DIR')
CASES = [(v, hz, redirect) for v in VERSIONS for hz in (44100, 48000) for redirect in (False, True)]


def fixture(version, hz, redirect):
    tick = Fraction(1, hz)
    origin = 120 + tick / 2
    # Redirect the microphone to a file whose timecode starts one sample
    # later. Neither the selected angle ID nor the edit clock changes.
    microphones = ''.join(f'''
      <asset id="{name}" start="{start}s" duration="30s" hasAudio="1" audioChannels="1" audioRate="{hz}">
        <media-rep kind="proxy-media" src="file:///proxy.wav"/>
        <media-rep kind="original-media" src="file:///{name}.wav"/>
      </asset>''' for name, start in [('sync', origin), ('field', origin), ('alt', origin + tick)])
    return f'''<fcpxml version="{version}"><resources>
      <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
      <asset id="wide" format="f" start="7200s" duration="30s" hasVideo="1">
        <media-rep src="file:///wide.mov"/>
      </asset>
      <asset id="close" format="f" start="9000s" duration="30s" hasVideo="1"
             hasAudio="1" audioChannels="2" audioRate="{hz}">
        <media-rep src="file:///close.mov"/>
      </asset>
      <asset id="hidden" format="f" start="0s" duration="12s" hasVideo="1">
        <media-rep src="file:///hidden.mov"/>
      </asset>{microphones}
      <media id="mix"><multicam format="f" tcStart="100s" duration="12s">
        <mc-angle angleID="Unused"><asset-clip ref="hidden" offset="100s" duration="12s"/></mc-angle>
        <mc-angle angleID="A"><asset-clip ref="wide" videoRole="Wide" offset="100s"
          start="7206s" duration="12s"/></mc-angle>
        <mc-angle angleID="B"><asset-clip ref="close" videoRole="Close" audioRole="Guide"
          offset="100s" start="9005s" duration="12s"/></mc-angle>
        <mc-angle angleID="Mic">
          <gap offset="100s" duration="{1+tick}s"/>
          <asset-clip ref="{'alt' if redirect else 'field'}" offset="{101+tick}s"
            start="{origin+17*tick}s" duration="{11-tick}s" audioRole="Field"/>
        </mc-angle>
      </multicam></media>
      <media id="nest"><sequence format="f" tcStart="900s" duration="4s"><spine>
        <mc-clip ref="mix" offset="900s" start="106s" duration="4s">
          <mc-source angleID="B" srcEnable="all"/>
        </mc-clip>
      </spine></sequence></media>
      </resources><project name="Interview"><sequence format="f" tcStart="3600s"
        duration="15s" audioRate="{'48k' if hz == 48000 else '44.1k'}"><spine>
        <gap offset="3600s" duration="1s"/>
        <sync-clip name="Sync" format="f" offset="3601s" start="10s" duration="4s">
          <adjust-volume amount="-3dB"/>
          <asset-clip ref="wide" offset="8s" start="7203s" duration="10s" videoRole="Wide">
            <audio lane="-1" ref="sync" offset="{7205+tick}s" start="{origin+17*tick}s"
              duration="6s" role="Boom"><adjust-volume amount="-3dB"/></audio>
          </asset-clip>
          <sync-source sourceID="connected"/>
        </sync-clip>
        <gap offset="3605s" duration="1s"/>
        <mc-clip ref="mix" offset="3606s" start="102s" duration="3s">
          <mc-source angleID="A" srcEnable="video"/>
          <mc-source angleID="Mic" srcEnable="audio"/>
          <mc-source angleID="Unused" srcEnable="none"/>
        </mc-clip>
        <mc-clip ref="mix" offset="3609s" start="105s" duration="2s">
          <mc-source angleID="Mic" srcEnable="audio"/>
          <mc-source angleID="B" srcEnable="video"/>
        </mc-clip>
        <gap offset="3611s" duration="1s"/>
        <ref-clip ref="nest" offset="3612s" start="901s" duration="2s"/>
        <gap offset="3614s" duration="1s"/>
      </spine></sequence></project></fcpxml>'''


def expected(hz, redirect):
    """Kind, role, record, duration, source offset, source clock, file."""
    tick = Fraction(1, hz)
    origin = 120 + tick / 2
    mic = 'alt.wav' if redirect else 'field.wav'
    slip = tick if redirect else 0
    # The synchronized boom begins one sample after the camera, ends on
    # the parent out-point and has 17 samples of source trim. The edited
    # field recording starts at 101s + 1 sample on the multicam clock.
    return sorted([
        ('Video', 'Wide', 1, 4, 5, 7200, 'wide.mov'),
        ('Audio', 'Boom', 1+tick, 4-tick, 17*tick, origin, 'sync.wav'),
        ('Video', 'Wide', 6, 3, 8, 7200, 'wide.mov'),
        ('Audio', 'Field', 6, 3, 1+16*tick-slip, origin+slip, mic),
        ('Video', 'Close', 9, 2, 10, 9000, 'close.mov'),
        ('Audio', 'Field', 9, 2, 4+16*tick-slip, origin+slip, mic),
        # The compound shows [901,903) of [900,904), hence 107s in angle B.
        ('Video', 'Close', 12, 2, 12, 9000, 'close.mov'),
        ('Audio', 'Guide', 12, 2, 12, 9000, 'close.mov'),
    ])


def seconds(node, key):
    return Fraction(node.attrib[key].removesuffix('s'))


class Angles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = [fixture(*case) for case in CASES]
        cls.initial = [item['cuts'] for item in crisp([dict(xml=x, index=0) for x in cls.inputs], 'Fcpxml')]
        cls.outputs = [item['text'] for item in crisp([dict(cuts=c) for c in cls.initial], 'Fcpxml')]
        cls.reopened = [item['cuts'] for item in crisp([dict(xml=x, index=0) for x in cls.outputs], 'Fcpxml')]

        cls.returns = crisp([dict(xml=x, index=0, hierarchy=True) for x in cls.inputs], 'Fcpxml')
        cls.nested = [item['cuts'] for item in crisp([dict(xml=x['text'], index=0) for x in cls.returns], 'Fcpxml')]

    @unittest.skipUnless(DTD_DIR, 'set FCPXML_DTD_DIR to validate with local Apple DTDs')
    def test_dtd(self):
        from lxml import etree
        dtd = {v: etree.DTD(str(Path(DTD_DIR) / ('FCPXMLv' + v.replace('.', '_') + '.dtd')))
               for v in VERSIONS}
        for xml in self.inputs + self.outputs + [item['text'] for item in self.returns]:
            root = etree.fromstring(xml.encode())
            dtd[root.attrib['version']].assertValid(root)

    def test_selected_media_and_roles(self):
        for (_, hz, redirect), initial, reopened in zip(CASES, self.initial, self.reopened, strict=True):
            rows = expected(hz, redirect)
            for cuts in [initial, reopened]:
                self.assertEqual((cuts['globalStart'], cuts['duration'], cuts['sampleRate']), (3600, 15, hz))
                sources = {m['key']: m for m in cuts['media']}
                self.assertEqual({m['url'] for m in sources.values()}, {'file:///' + row[-1] for row in rows})
                actual = sorted((t['kind'], t['name'], c['startTime'], c['duration'], c['sourceOffset'],
                                 sources[c['mediaKey']]['sourceStart'], sources[c['mediaKey']]['url'])
                                for t in cuts['tracks'] for c in t['clips'])
                for got, want in zip(actual, rows, strict=True):
                    self.assertEqual(got[:2], want[:2])
                    self.assertEqual(got[-1], 'file:///' + want[-1])
                    for x, y in zip(got[2:6], want[2:6], strict=True):
                        self.assertAlmostEqual(x, float(y), delta=1e-9)
                boom, = [c for t in cuts['tracks'] if t['name'] == 'Boom' for c in t['clips']]
                self.assertAlmostEqual(boom['audio']['gain'], 10**(-6/20), delta=1e-12)
                # Only the last selection takes both components of one asset.
                linked = [(t['name'], c['linkGroup']) for t in cuts['tracks']
                          for c in t['clips'] if 'linkGroup' in c]
                self.assertEqual(sorted(role for role, _ in linked), ['Close', 'Guide'])
                self.assertEqual(len({group for _, group in linked}), 1)

    def test_source_hierarchy_and_visible_trims(self):
        for cuts, flat in zip(self.initial, self.reopened, strict=True):
            self.assertFalse(flat.get('containers'))
            tree = cuts['containers']
            self.assertEqual(len({n['id'] for n in tree}), 5)
            self.assertEqual([(n['kind'], n['startTime'], n['duration'], n['sourceStart'],
                               n.get('videoAngle'), n.get('audioAngle')) for n in tree], [
                ('sync-clip', 1, 4, 10, None, None),
                ('mc-clip', 6, 3, 102, 'A', 'Mic'),
                ('mc-clip', 9, 2, 105, 'B', 'Mic'),
                ('ref-clip', 12, 2, 901, None, None),
                ('mc-clip', 12, 2, 107, 'B', 'B'),
            ])
            self.assertEqual(tree[-1]['parent'], tree[-2]['id'])
            for node, roles in zip(tree, [['Boom', 'Wide'], ['Field', 'Wide'], ['Close', 'Field'],
                                          [], ['Close', 'Guide']], strict=True):
                self.assertEqual(sorted(t['name'] for t in cuts['tracks'] for c in t['clips']
                                        if c['containerId'] == node['id']), roles)

    def test_hierarchy_return(self):
        for (version, hz, redirect), original, result, before, after in zip(
                CASES, self.inputs, self.returns, self.initial, self.nested, strict=True):
            root = ET.fromstring(result['text'])
            self.assertEqual(root.attrib, {'version': version})
            self.assertEqual(root.find('project').attrib, {'name': 'Return & Review'})
            self.assertEqual(result['hierarchy'], dict(version=version, angles=4,
                                                       offlineAssets=['hidden'], containers=before['containers']))
            # Compare every authored story attribute, including odd sample
            # clocks and unselected angles, independently of the flattener.
            def story(node):
                return node.tag, dict(node.attrib), [story(child) for child in node]

            given = ET.fromstring(original)
            for part in ['project/sequence', 'resources/media[@id="mix"]', 'resources/media[@id="nest"]']:
                self.assertEqual(story(root.find(part)), story(given.find(part)))
            self.assertEqual(before['containers'], after['containers'])
            self.assertEqual(before['tracks'], after['tracks'])
            self.assertEqual(before['markers'], after['markers'])
            self.assertEqual([(m['kind'], m['sourceStart']) for m in before['media']],
                             [(m['kind'], m['sourceStart']) for m in after['media']])
            files = {a.get('id'): a.find('media-rep').get('src') for a in root.findall('resources/asset')}
            self.assertEqual(files.pop('hidden'), 'file:///__CrispAudio_Offline__/hidden/hidden.mov')
            self.assertEqual(sorted(files.values()), sorted({'file:///New%20Set/' + row[-1]
                                                             for row in expected(hz, redirect)}))
            self.assertEqual(len(root.findall('.//media-rep')), 5)
            self.assertNotIn('proxy', result['text'])

    def test_flat_export_rational_clocks(self):
        for (_, hz, redirect), xml in zip(CASES, self.outputs, strict=True):
            root = ET.fromstring(xml)
            self.assertEqual(root.attrib['version'], '1.10')
            self.assertFalse(set(n.tag for n in root.iter()) & {'media', 'mc-clip', 'sync-clip', 'ref-clip'})
            sources = {a.attrib['id']: a for a in root.findall('resources/asset')}
            rows = []
            seq = root.find('project/sequence')
            for anchor in seq.find('spine'):
                base = seconds(anchor, 'offset') - seconds(seq, 'tcStart')
                for clip in anchor.iter('asset-clip'):
                    record = base if clip is anchor else base + seconds(clip, 'offset') - seconds(anchor, 'start')
                    asset = sources[clip.attrib['ref']]
                    origin = seconds(asset, 'start')
                    name = asset.find('media-rep').attrib['src'].removeprefix('file:///')
                    for kind in ('Video', 'Audio'):
                        key = kind.lower() + 'Role'
                        if key in clip.attrib:
                            rows.append((kind, clip.attrib[key], record, seconds(clip, 'duration'),
                                         seconds(clip, 'start') - origin, origin, name))
            self.assertEqual(sorted(rows), expected(hz, redirect))


if __name__ == '__main__':
    unittest.main(verbosity=2)
