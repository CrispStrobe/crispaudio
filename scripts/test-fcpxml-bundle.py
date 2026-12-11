#!/usr/bin/env python3
"""Offline bundle tests using generated mono PCM and a flat 1.10 edit."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import wave
from xml.etree import ElementTree as ET

import fcpxml_bundle as bundle


class Bundle(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve()
        self.source = self.folder / 'edit.fcpxml'
        self.target = self.folder / 'Neue Fassung.fcpxmld'
        self.audio = self.folder / "März (A)! '100%'.wav"
        with wave.open(str(self.audio), 'wb') as wav:
            wav.setparams((1, 2, 48000, 0, 'NONE', 'NONE'))
            wav.writeframes(b'\0\0' * 96000)
        self.url = self.audio.as_uri()
        for c in "!*'()":
            self.url = self.url.replace(f'%{ord(c):02X}', c)
        self.body = f'''<fcpxml version="1.10"><resources>
          <format id="f1" frameDuration="1/25s" width="1920" height="1080"/>
          <asset id="r1" name="Mic" start="0s" duration="2s" format="f1" hasAudio="1"
            audioSources="1" audioRate="48000" audioChannels="1">
            <media-rep kind="original-media" src="{self.url}"/>
          </asset></resources><project name="Interview"><sequence format="f1" duration="1s"
          tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine>
          <gap name="Gap" offset="0s" start="0s" duration="1s">
            <asset-clip ref="r1" name="Mic" lane="-1" enabled="1" srcEnable="audio"
              audioRole="Speech" offset="0s" start="1/48000s" duration="1s" tcFormat="NDF"/>
          </gap></spine></sequence></project></fcpxml>'''
        self.source.write_bytes(bundle.HEADER + self.body.encode())

    def cli(self, *args):
        return subprocess.run([sys.executable, bundle.__file__, self.source, self.target, *args],
                              capture_output=True, text=True, timeout=15)

    def test_linked_keeps_bytes_without_media_access(self):
        self.audio.unlink()
        self.assertNotEqual(self.cli().returncode, 0)
        self.assertNotEqual(self.cli('--linked', '--media', self.audio).returncode, 0)
        result = self.cli('--linked')
        self.assertEqual(result.returncode, 0, result.stderr)
        info = self.target / 'Info.fcpxml'
        self.assertEqual(list(self.target.iterdir()), [info])
        self.assertEqual(info.read_bytes(), self.source.read_bytes())
        info.write_bytes(b'protected')
        self.assertNotEqual(self.cli('--linked').returncode, 0)
        self.assertEqual(info.read_bytes(), b'protected')

    def test_whole_file_and_final_absolute_url(self):
        result = self.cli('--media', self.audio)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('full recordings', result.stderr)
        info = ET.parse(self.target / 'Info.fcpxml')
        copy = self.target / 'Media' / 'original-0001.wav'
        self.assertEqual(info.find('resources/asset/media-rep').get('src'), copy.as_uri())
        self.assertEqual(info.find('.//asset-clip').get('start'), '1/48000s')
        self.assertEqual(copy.read_bytes(), self.audio.read_bytes())
        self.assertFalse(copy.samefile(self.audio))

    def test_reject_mismatches_unsafe_paths_and_unexpected_xml(self):
        other = self.folder / 'elsewhere.wav'
        other.write_bytes(b'unrelated')
        for selected in ([other], [other, self.audio], [self.audio, self.audio]):
            with self.assertRaises(ValueError):
                bundle.package(self.source, self.target, selected)
        for bad in ('https://example.invalid/A.wav', 'file://server/media/A.wav', 'file:///a/../b.wav',
                    'file:///a/%2E%2E/b.wav', 'file:///a%2Fb.wav', 'file:///tmp/code.py'):
            self.source.write_bytes(bundle.HEADER + self.body.replace(self.url, bad).encode())
            with self.assertRaises(ValueError):
                bundle.package(self.source, self.target)
        for bad in ('<!DOCTYPE fcpxml SYSTEM "file:///private">' + self.body,
                    self.body.replace('1.10', '1.11'), self.body.replace('original-media', 'proxy-media'),
                    self.body.replace('<resources>', '<resources><locator url="file:///other.wav"/>')):
            self.source.write_bytes(bundle.HEADER + bad.encode())
            with self.assertRaises(ValueError):
                bundle.package(self.source, self.target)
        self.assertFalse(self.target.exists())

    def test_cleanup_if_manifest_cannot_be_published(self):
        self.source.write_bytes(bundle.HEADER + self.body.replace(self.url, self.audio.as_uri()).encode())
        original = Path.open

        def deny(path, *args, **kwargs):
            if path.name == 'Info.fcpxml':
                self.assertTrue((self.target / 'Media' / 'original-0001.wav').is_file())
                raise OSError('publish failed')
            return original(path, *args, **kwargs)

        with patch.object(Path, 'open', deny), self.assertRaisesRegex(OSError, 'publish failed'):
            bundle.package(self.source, self.target, [self.audio])
        self.assertFalse(self.target.exists())
        self.assertTrue(self.audio.is_file())


if __name__ == '__main__':
    unittest.main()
