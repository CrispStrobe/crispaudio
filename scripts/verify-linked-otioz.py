"""Verify publication and reopen the selected archive in a fresh browser.

--large generates a ZIP64 archive with a 4 GiB RF64 member. Use a sparse
filesystem for temporary files. --native aaf/target/release/examples/otioz
also replays each write through the Rust queue. The combination needs at
least 4 GiB of real disk space beyond the sparse temporary input.
"""
import argparse
import base64
import json
import os
from pathlib import Path
import runpy
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile

import opentimelineio as otio
from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def verify(path, large):
    frames = (2**29 if large else 2**17) + 1
    length = frames * 8 + (92 if large else 56)
    edit = otio.adapters.read_from_file(str(path), adapter_name='otioz')
    clips = list(edit.find_clips())
    assert len(clips) == 2
    assert edit.duration().value_rescaled_to(48000) == 3
    with zipfile.ZipFile(path) as archive:
        assert archive.namelist() == ['version.txt', 'content.otio', 'media/0001.wav', 'media/0002.wav']
        assert archive.testzip() is None
        assert archive.read('version.txt') == b'1.0.0'
        first, second = archive.infolist()[2:]
        assert first.compress_size == first.file_size == length
        assert second.compress_size == second.file_size == 64
        assert first.extract_version == second.extract_version == (45 if large else 10)
        assert second.header_offset == first.header_offset + 30 + len(first.filename) + (20 if large else 0) + length
        for clip, entry, offset in zip(clips, [first, second], [frames - 1, 0]):
            assert clip.media_reference.target_url == entry.filename
            assert abs(clip.source_range.start_time.value_rescaled_to(48000) - offset) < 1e-6
        with archive.open(first) as source:
            raw = source.read(100 if large else 64)
            assert raw[0:4] == (b'RF64' if large else b'RIFF')
            if large:
                assert raw[12:16] == b'ds64'
                assert struct.unpack_from('<QQQ', raw, 20) == (length - 8, 8 * frames, frames)
            assert struct.unpack_from('<HHI', raw, 56 if large else 20) == (3, 2, 48000)
            assert struct.unpack('<ff', raw[-8:]) == (.5, -.5)
        with path.open('rb') as raw:
            raw.seek(second.header_offset - 8)
            assert struct.unpack('<ff', raw.read(8)) == (.25, -1.)
        assert struct.unpack('<ff', archive.read(second)[-8:]) == (1.25, -1.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native', type=Path)
    parser.add_argument('--large', action='store_true')
    parser.add_argument('--editor', action='store_true',
                        help='Check production PWA save, autosave and reload (requires --large and a build)')
    args = parser.parse_args()
    if args.editor and not args.large:
        parser.error('--editor requires --large')
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            result = page.evaluate("""async large => {
              const {linkedArchive} = await import('/scripts/render-linked-otioz.mjs');
              return linkedArchive(large);
            }""", args.large)
        finally:
            browser.close()
    with TemporaryDirectory() as temp:
        path = Path(temp) / 'transfer.otioz'
        with path.open('xb') as out:
            for offset, data in result['parts']:
                out.seek(offset)
                out.write(base64.b64decode(data))
            out.truncate(result['size'])
        if args.native:
            if shutil.disk_usage(temp).free < result['size'] + 16 * 1024**2:
                raise OSError('Insufficient free space for native OTIOZ replay')
            published = path.with_name('published.otioz')
            replay = dict(input=str(path), output=str(published), records=result['records'])
            subprocess.run([args.native], check=True, input=json.dumps(replay).encode())
            path = published
        assert path.stat().st_size == result['size']
        verify(path, args.large)
        with vite() as url, sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            try:
                page = browser.new_page()
                page.route(url, lambda route: route.fulfill(content_type='text/html',
                           body='<!doctype html><input type="file">'))
                page.goto(url)
                page.set_input_files('input', path)
                reopened = page.evaluate("""async large => {
                  const {reopenArchive} = await import('/scripts/render-linked-otioz.mjs');
                  return reopenArchive(large);
                }""", args.large)
                print('PASS reopened archive', reopened, flush=True)
            finally:
                browser.close()
        if args.editor:
            recovery = Path(__file__).with_name('verify-otioz-recovery.py')
            subprocess.run([sys.executable, str(recovery), str(path)], check=True)
        print('PASS linked OTIOZ', 'ZIP64/RF64' if args.large else 'ZIP32/RIFF',
              result['size'], 'bytes,', len(result['records']), 'writes, peak input/output blocks',
              result['maxRead'], result['maxWrite'], 'OpenTimelineIO + Python CRC/PCM', '+ Rust' if args.native else '')


if __name__ == '__main__':
    main()
