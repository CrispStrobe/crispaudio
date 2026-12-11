"""Check selective processing with the browser WAV worker, OpenTimelineIO and Python."""
import base64
import json
import os
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory
import zipfile

import opentimelineio as otio
from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def verify(path, schema):
    edit = otio.adapters.read_from_file(str(path), adapter_name='otioz')
    assert abs(edit.duration().value_rescaled_to(48000) - 66000) < 1e-6
    live = [clip for track in edit.tracks if track.enabled for clip in track.find_clips()]
    muted = [clip for track in edit.tracks if not track.enabled for clip in track.find_clips()]
    assert len(live) == len(muted) == 4
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        doc = archive.read('content.otio')
        assert b'PrivateSession' not in doc and schema.encode() in doc
        history = json.loads(doc)['metadata']['crispaudio']['renders']
        assert history['version'] == 1 and history['sampleRate'] == 48000
        renders = history['items']
        assert [r['mode'] for r in renders] == ['clip', 'track', 'group']
        assert [r['tailFrames'] for r in renders] == [6000, 0, 6000]
        assert [r['length'] for r in renders] == [42000, 42000, 66000]
        assert [r['start'] for r in renders] == [6000, 0, 0]
        files = {clip.media_reference.target_url for clip in muted}
        assert len(files) == 2 and {r['file'] for r in renders}.isdisjoint(files)
        assert {c['file'] for r in renders for t in r['inputs'] for c in t['clips']} == files
        assert all(clip.media_reference.target_url in archive.namelist() for clip in live + muted)
        for name in files:
            raw = archive.read(name)
            hz = struct.unpack_from('<I', raw, 24)[0]
            channels = struct.unpack_from('<H', raw, 22)[0]
            assert len(raw) == 56 + hz * 2 * channels * 4
            assert struct.unpack_from('<f', raw, 56)[0] == 1.25
            assert struct.unpack_from('<f', raw, len(raw) - 4)[0] == -1.375
        for item, channels in zip(renders, [1, 2, 2]):
            raw = archive.read(item['file'])
            assert struct.unpack_from('<HHI', raw, 20) == (3, channels, 48000)
            assert len(raw) == 56 + item['length'] * channels * 4


def main():
    with TemporaryDirectory() as temp, vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            for schema in ('Clip.1', 'Clip.2'):
                result = page.evaluate("""async schema => {
                  const {render} = await import('/scripts/render-selective-otioz.mjs');
                  return render(schema);
                }""", schema)
                path = Path(temp) / (schema + '.otioz')
                path.write_bytes(base64.b64decode(result.pop('data'), validate=True))
                verify(path, schema)
                print('PASS selective OTIOZ', schema, '66000 stereo frames', result, flush=True)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
