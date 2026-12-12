#!/usr/bin/env python3
"""Check caption roles, clocks and text without media or Final Cut Pro.

Run after npm ci. Optional FCPXML_DTD_DIR and lxml check the local DTDs
described in verify-fcpxml.py. No schemas are downloaded.
"""
from fractions import Fraction
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET
from xml.sax.saxutils import quoteattr

from exchange_bridge import crisp
from fcpxml_bundle import package

DTD_DIR = os.getenv('FCPXML_DTD_DIR')
ROLE = 'Untertitel & "Dialog".de-DE'
CASES = [(version, frame) for version in ('1.9', '1.10', '1.11')
         for frame in (Fraction(1, 25), Fraction(1001, 30000))]
# Record frames, exclusive ends. A cue may outlast its gap or camera clip.
CUES = [
    (1, 22, 'März & יש\n<cut> 🎬'),
    (47, 86, 'A → B'),
    (86, 87, '"one frame"'),
    (119, 120, 'Ende'),
]


def origin(frame):
    # One hour of timecode labels, including the DF skips at 29.97.
    return (90000 if frame == Fraction(1, 25) else 107892) * frame


def fixture(version, frame, bilingual=False):
    clock = origin(frame)
    source = 2 * clock
    mode = 'DF' if frame == Fraction(1001, 30000) else 'NDF'
    role = quoteattr(ROLE)
    # The alternate language overlaps a cue on a different lane.
    other = f'''<caption lane="3" role="Subtitles.en" offset="{6*frame}s" duration="{frame}s">
        <text>March</text></caption>''' if bilingual else ''
    return f'''<fcpxml version="{version}"><resources>
      <format id="f" frameDuration="{frame}s" width="1920" height="1080"/>
      <asset id="v" name="Camera" format="f" start="{source}s" duration="{300*frame}s" hasVideo="1">
        <media-rep src="file:///Camera.mov"/>
      </asset>
      </resources><project name="Captions"><sequence format="f" tcStart="{clock}s"
        tcFormat="{mode}" duration="{120*frame}s" audioRate="48k"><spine>
        <gap offset="{clock}s" start="{5*frame}s" duration="{20*frame}s">
          <caption lane="2" role={role} offset="{6*frame}s" duration="{21*frame}s">
            <text>März &amp; <text-style italic="1">יש</text-style>&#10;&lt;cut&gt; 🎬</text>
          </caption>
          {other}
        </gap>
        <asset-clip ref="v" offset="{clock+20*frame}s" start="{source+73*frame}s" duration="{60*frame}s">
          <caption lane="2" role={role} offset="{source+100*frame}s" duration="{39*frame}s"><text>A → B</text></caption>
          <marker start="{source+103*frame}s" value="Middle"/>
        </asset-clip>
        <asset-clip ref="v" offset="{clock+80*frame}s" start="{source+185*frame}s" duration="{40*frame}s">
          <caption lane="2" role={role} offset="{source+191*frame}s" duration="{frame}s"><text>"one frame"</text></caption>
          <caption lane="2" role={role} offset="{source+224*frame}s" duration="{frame}s"><text>Ende</text></caption>
        </asset-clip>
      </spine></sequence></project></fcpxml>'''


def seconds(node, attr):
    return Fraction(node.attrib[attr].removesuffix('s'))


class Captions(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = [fixture(*case) for case in CASES]
        cls.bilingual = [fixture(*case, bilingual=True) for case in CASES]
        imports = [r['cuts'] for r in crisp([dict(xml=x, index=0) for x in cls.inputs + cls.bilingual], 'Fcpxml')]
        cls.initial, cls.choices = imports[:len(CASES)], imports[len(CASES):]
        cls.outputs = [r['text'] for r in crisp([dict(cuts=c) for c in cls.initial], 'Fcpxml')]
        cls.returned = [r['cuts'] for r in crisp([dict(xml=x, index=0) for x in cls.outputs], 'Fcpxml')]

    def test_import_and_return(self):
        for case, before, after in zip(CASES, self.initial, self.returned, strict=True):
            with self.subTest(case=case):
                _, frame = case
                for cuts in (before, after):
                    self.assertEqual(cuts['captionRole'], ROLE)
                    self.assertNotIn('captionTracks', cuts)
                    self.assertEqual(cuts['dropFrame'], frame == Fraction(1001, 30000))
                    self.assertAlmostEqual(cuts['globalStart'], float(origin(frame)), delta=1e-9)
                    self.assertAlmostEqual(cuts['duration'], float(120 * frame), delta=1e-9)
                    marker, = cuts['markers']
                    self.assertAlmostEqual(marker['start'], float(50 * frame), delta=1e-9)
                    for cue, (first, last, text) in zip(cuts['captions'], CUES, strict=True):
                        self.assertEqual(cue['text'], text)
                        self.assertAlmostEqual(cue['start'], float(first * frame), delta=1e-9)
                        self.assertAlmostEqual(cue['end'], float(last * frame), delta=1e-9)

    def test_bilingual_review(self):
        for case, single, review in zip(CASES, self.initial, self.choices, strict=True):
            with self.subTest(case=case):
                _, frame = case
                self.assertNotIn('captionRole', review)
                self.assertNotIn('captions', review)
                first, second = review['captionTracks']
                self.assertEqual(first, dict(role=ROLE, cues=single['captions']))
                self.assertEqual(second['role'], 'Subtitles.en')
                cue, = second['cues']
                self.assertEqual(cue['text'], 'March')
                self.assertAlmostEqual(cue['start'], float(frame), delta=1e-9)
                self.assertAlmostEqual(cue['end'], float(2 * frame), delta=1e-9)

    def test_exact_export(self):
        for case, xml in zip(CASES, self.outputs, strict=True):
            with self.subTest(case=case):
                _, frame = case
                root = ET.fromstring(xml)
                self.assertEqual(root.get('version'), '1.10')
                seq = root.find('project/sequence')
                self.assertEqual(seconds(seq, 'tcStart'), origin(frame))
                self.assertEqual(seconds(seq, 'duration'), 120 * frame)
                self.assertEqual(len(root.findall('.//caption')), len(CUES))
                marker, = seq.findall('spine/asset-clip/marker')
                mid = seq.find('spine/asset-clip')
                self.assertLess(list(mid).index(mid.find('caption')), list(mid).index(marker))
                actual = []
                for anchor in seq.find('spine'):
                    record = seconds(anchor, 'offset') - origin(frame)
                    local = seconds(anchor, 'start')
                    for cue in anchor.findall('caption'):
                        self.assertEqual(cue.get('role'), ROLE)
                        self.assertGreater(int(cue.attrib['lane']), 0)
                        offset = seconds(cue, 'offset') - local
                        self.assertGreaterEqual(offset, 0)
                        self.assertLess(offset, seconds(anchor, 'duration'))
                        start = (record + offset) / frame
                        end = start + seconds(cue, 'duration') / frame
                        text, = cue.findall('text')
                        self.assertEqual(len(text), 0)
                        actual.append((start, end, text.text))
                self.assertEqual(actual, CUES)

    def test_bundle_captions(self):
        with TemporaryDirectory() as temp:
            base = Path(temp).resolve()
            cam = base / 'Camera.mov'
            cam.write_bytes(b'original')
            source = base / 'edit.fcpxml'
            xml = self.outputs[1].replace('file:///Camera.mov', cam.as_uri()).replace('März', 'März&#13;')
            source.write_text(xml, encoding='utf-8')
            linked = package(source, base / 'linked.fcpxmld')
            self.assertEqual(linked.read_bytes(), source.read_bytes())
            copied = package(source, base / 'copy.fcpxmld', [cam])
            real, = crisp([dict(xml=copied.read_text(encoding='utf-8'), index=0)], 'Fcpxml')
            expected = [dict(cue) for cue in self.initial[1]['captions']]
            expected[0]['text'] = expected[0]['text'].replace('März', 'März\r')
            self.assertEqual(real['cuts']['captions'], expected)
            self.assertEqual(real['cuts']['captionRole'], ROLE)
            self.assertEqual(real['cuts']['media'][0]['url'], (copied.parent / 'Media/original-0001.mov').as_uri())
            for bad in ('<text src="other">', '<text><asset-clip/>', '<text>extra</text><text>', '<text>' + '🎬' * 2001):
                source.write_text(xml.replace('<text>', bad, 1), encoding='utf-8')
                with self.assertRaises(ValueError):
                    package(source, base / 'bad.fcpxmld')
                self.assertFalse((base / 'bad.fcpxmld').exists())

    def test_bundle_role_boundaries(self):
        with TemporaryDirectory() as temp:
            base = Path(temp)
            path = base / 'edit.fcpxml'
            head = self.outputs[0].partition('<fcpxml ')[0].encode()
            root = ET.fromstring(self.outputs[0])
            cues = root.findall('.//caption')

            def write(first, rest):
                for index, cue in enumerate(cues):
                    role = first if index == 0 else rest
                    if role is None:
                        cue.attrib.pop('role', None)
                    else:
                        cue.set('role', role)
                path.write_bytes(head + ET.tostring(root, encoding='utf-8'))

            for bad in (None, 'Other.en', '', ' ', 'X\nY', '\x7f', '🎬' * 256 + 'a'):
                write(bad, ROLE if bad in (None, 'Other.en') else bad)
                with self.assertRaisesRegex(ValueError, 'role'):
                    package(path, base / 'bad.fcpxmld')
                self.assertFalse((base / 'bad.fcpxmld').exists())
            for name, role in [('full', '🎬' * 256), ('unlabelled', None)]:
                write(role, role)
                linked = package(path, base / (name + '.fcpxmld'))
                self.assertEqual(linked.read_bytes(), path.read_bytes())

    @unittest.skipUnless(DTD_DIR, 'set FCPXML_DTD_DIR to validate with local Apple DTDs')
    def test_dtd(self):
        from lxml import etree
        dtd = {v: etree.DTD(str(Path(DTD_DIR) / ('FCPXMLv' + v.replace('.', '_') + '.dtd')))
               for v in ('1.9', '1.10', '1.11')}
        for xml in self.inputs + self.bilingual + self.outputs:
            root = etree.fromstring(xml.encode())
            dtd[root.attrib['version']].assertValid(root)


if __name__ == '__main__':
    unittest.main(verbosity=2)
