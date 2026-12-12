#!/usr/bin/env python3
"""Check selective AAF delivery through Chromium, the Rust queue, pyaaf2 and Apply."""
import argparse
import base64
import json
import os
from pathlib import Path
import runpy
import struct
import subprocess
from tempfile import TemporaryDirectory
import wave

import aaf2
from playwright.sync_api import sync_playwright

from aaf_exchange import resolve_source

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def unwrap(part):
    count = 0
    while isinstance(part, aaf2.components.OperationGroup):
        count += 1
        part, = part.segments
    return part, count


def inspect(path, original, linked):
    # Resolve master -> file mob -> WAV independently. Check the editable
    # neighbour, the clip without its insert, both aliases and the dry handles.
    with aaf2.open(str(path)) as f:
        comp, = f.content.toplevel()
        assert not len(f.content.essencedata)
        clips = []
        for slot in comp.slots:
            if slot.media_kind != 'Sound':
                continue
            seq, envelopes = unwrap(slot.segment)
            pos = 0
            for item in seq.components:
                if not isinstance(item, aaf2.components.Filler):
                    cut, controls = unwrap(item)
                    source = resolve_source(cut.mob, cut.slot_id, int(slot.edit_rate))
                    clips.append((source, pos, cut.start, cut.length, envelopes, controls))
                pos += item.length
            assert pos == seq.length
        assert len(clips) == (5 if original else 4)
        aliases = {}
        for src, pos, offset, length, envelopes, controls in clips:
            if src.reel:
                aliases[src.reel] = src
                assert src.frames == 88200 and offset == 11025 and envelopes == (1 if linked else 2)
                assert controls == 1 and src.clock.start == 100 + int(src.reel[-1])
                assert (pos, length) == ((5292, 33075) if src.reel == 'Alias 0' else (38367, 16758))
            elif not original:
                assert offset == controls == 0 and length == src.frames
        assert sorted(aliases) == (['Alias 0', 'Alias 1'] if original else ['Alias 1'])
        if original:
            assert aliases['Alias 0'].url == aliases['Alias 1'].url
        return {s.url for s, *_ in clips}


def publish(folder, args, linked, manifest, blocks):
    request = folder / 'manifest.json'
    request.write_text(json.dumps(manifest), encoding='utf8')
    assert 'PrivateSession' not in request.read_text(encoding='utf8')
    assert len(blocks) == 5
    (folder / 'media').mkdir()
    for i, data in enumerate(blocks, 1):
        (folder / 'media' / f'{i:04}.wav').write_bytes(base64.b64decode(data, validate=True))
    out = folder / 'Take #Ä'
    subprocess.run([args.selective, request, out], check=True, timeout=60)
    assert sorted(p.name for p in out.iterdir()) == ['Originals.aaf', 'Timeline.aaf', 'media', 'processing.json']
    history = (out / 'processing.json').read_text(encoding='utf8')
    assert history == manifest['history']
    records = json.loads(history)['items']
    assert [(r['mode'], r['start'], r['length'], r['tailFrames']) for r in records] == [
        ('clip', 5760, 42000, 6000), ('track', 0, 42000, 0), ('group', 0, 66000, 6000)]
    assert records[0]['inputs'][0]['clips'][0]['fadeInCurve'] == 'scurve'
    prints = inspect(out / 'Timeline.aaf', False, linked)
    dry = inspect(out / 'Originals.aaf', True, linked)
    assert len(prints) == 4 and len(dry) == 2 and len(prints & dry) == 1
    files = []
    for path in sorted((out / 'media').iterdir()):
        assert path.read_bytes() == (folder / 'media' / path.name).read_bytes()
        assert path.as_uri() in (prints | dry)
        with wave.open(str(path)) as wav:
            assert wav.getsampwidth() == 4
            if path.as_uri() in dry:
                assert wav.getnframes() == wav.getframerate() * 2
                assert struct.unpack_from('<i', wav.readframes(1))[0] == 2147483647
                wav.setpos(wav.getnframes()-1)
                assert struct.unpack_from('<i', wav.readframes(1))[0] == -2147483648
        files.append([str(path), base64.b64encode(path.read_bytes()).decode()])
    for key, name in [('originals', 'Originals'), ('edit', 'Timeline')]:
        edit = json.loads(subprocess.check_output([args.exchange, 'read', out / (name + '.aaf')], timeout=30))
        assert edit['tracks'] == manifest[key]['tracks']
    return dict(edit=edit, files=files)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('selective', type=Path)
    parser.add_argument('exchange', type=Path)
    args = parser.parse_args()
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            for linked in (False, True):
                with TemporaryDirectory() as temp:
                    page = browser.new_page()
                    page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
                    page.expose_function('publishAaf', lambda manifest, blocks:
                                         publish(Path(temp), args, linked, manifest, blocks))
                    page.goto(url)
                    result = page.evaluate("""async linked => {
                      const {check} = await import('/scripts/render-selective-aaf.mjs');
                      return check(linked);
                    }""", linked)
                    print('PASS selective AAF', 'linked/combined' if linked else 'resident/separate', result)
                    page.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
