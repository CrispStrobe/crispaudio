#!/usr/bin/env python3
"""Replay the browser's selective export, check both edits independently, then Apply and mix.

Needs the selective Rust example, npm ci, Playwright Chromium, OpenTimelineIO
and otio-fcp-adapter. Optional FCPXML_DTD_DIR points at a local FCPXMLv1_10.dtd.
"""
import argparse
import base64
from fractions import Fraction
import json
import os
from pathlib import Path
import runpy
import struct
import subprocess
from tempfile import TemporaryDirectory
import wave
from xml.etree import ElementTree as ET

import opentimelineio as otio
from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def fcpxml(text):
    """Compute positions and handles directly from the connected lane clocks."""
    if dtd := os.getenv('FCPXML_DTD_DIR'):
        from lxml import etree
        etree.DTD(str(Path(dtd) / 'FCPXMLv1_10.dtd')).assertValid(etree.fromstring(text.encode()))

    def time(node, attr):
        return Fraction(node.attrib[attr].removesuffix('s')) * 48000

    root = ET.fromstring(text)
    assert root.attrib['version'] == '1.10'
    seq = root.find('project/sequence')
    gap, = seq.findall('spine/gap')
    assert time(gap, 'offset') == time(seq, 'tcStart') == 3600 * 48000
    assets = {asset.attrib['id']: asset for asset in root.findall('resources/asset')}
    for clip in gap.findall('asset-clip'):
        source = assets[clip.attrib['ref']]
        assert clip.attrib['enabled'] == '1' and clip.attrib['srcEnable'] == 'audio'
        origin = time(source, 'start')
        yield (source.find('media-rep').attrib['src'], time(clip, 'offset') - time(gap, 'start'),
               time(clip, 'start') - origin, time(clip, 'duration'), time(source, 'duration'), origin)


def adapter(text, profile):
    """Read legacy XML and both loose OTIO schemas without the application."""
    if profile == 'xmeml':
        edit = otio.adapters.read_from_string(text, adapter_name='fcp_xml')
    else:
        assert profile in text
        edit = otio.adapters.read_from_string(text, adapter_name='otio_json')
    assert edit.global_start_time.to_seconds() == 3600

    def samples(time):
        frames = time.value_rescaled_to(48000)
        assert abs(frames - round(frames)) < 1e-6
        return round(frames)

    for track in edit.tracks:
        assert track.kind == 'Audio' and track.enabled
        for clip in track.find_clips():
            media = clip.media_reference
            origin = samples(media.available_range.start_time)
            yield (media.target_url, samples(clip.range_in_parent().start_time),
                   samples(clip.source_range.start_time) - origin, samples(clip.source_range.duration),
                   samples(media.available_range.duration), origin)


def publish(root, program, profile, manifest, blocks, examples):
    loose = profile.startswith('Clip.')
    assert manifest['format'] == ('otio' if loose else profile)
    ext = 'otio' if loose else 'xml' if profile == 'xmeml' else 'fcpxml'
    request = root / 'review.json'
    request.write_text(json.dumps(manifest), encoding='utf8')
    assert 'PrivateSession' not in request.read_text(encoding='utf8')
    media = root / 'media'
    media.mkdir()
    for i, data in enumerate(blocks, 1):
        (media / f'{i:04}.wav').write_bytes(base64.b64decode(data, validate=True))
    out = (examples / profile) if examples else root / 'Übung & 100% #1'
    subprocess.run([program, request, out], check=True, timeout=60)
    assert sorted(p.name for p in out.iterdir()) == [f'Originals.{ext}', f'Timeline.{ext}', 'media', 'processing.json']
    history = (out / 'processing.json').read_text(encoding='utf8')
    assert history == manifest['history']
    records = json.loads(history)['items']
    pad = 1680 if profile == 'xmeml' else 0
    expected = [('clip', 5760, 42480, 6000, pad), ('track', 0, 42240, 0, 0),
                ('group', 0, 65520, 6000, pad), ('clip', 5760, 15360, 0, 0),
                ('track', 0, 40320, 0, 0)]
    if loose:
        expected.append(('track', 0, 23040, 0, 0))
    assert [(r['mode'], r['start'], r['length'], r['tailFrames'], r.get('paddingFrames', 0))
            for r in records] == expected
    assert records[2]['inputs'][0]['ducking']['source'] == 5
    assert records[3]['inputs'][0]['clips'][0]['fadeInCurve'] == 'scurve'
    assert len(records[4]['inputs'][0]['automation']) == 2
    renders = {r['file']: r for r in records}
    assert len(renders) == len(expected) == len(blocks) - 2
    files, refs, dry = [], {}, {}
    for path in sorted((out / 'media').iterdir()):
        name = 'media/' + path.name
        data = path.read_bytes()
        assert data == (media / path.name).read_bytes()
        refs[name] = name if loose else path.as_uri()
        with wave.open(str(path)) as wav:
            assert wav.getsampwidth() == 4
            hz, channels, frames = wav.getframerate(), wav.getnchannels(), wav.getnframes()
            if name in renders:
                r = renders[name]
                padding = r.get('paddingFrames', 0)
                assert (hz, channels, frames) == (48000, 1 if r['mode'] == 'clip' else 2, r['length'] + padding)
                if padding:
                    wav.setpos(r['length'])
                    assert wav.readframes(padding) == bytes(padding * channels * 4)
            else:
                assert frames == hz * 2 and hz == (44100 if channels == 1 else 48000)
                assert struct.unpack_from('<i', wav.readframes(1))[0] == 2147483647
                wav.setpos(frames - 1)
                assert struct.unpack_from('<i', wav.readframes(1))[0] == -2147483648
                dry[channels] = refs[name]
        files.append([str(path), name, base64.b64encode(data).decode()])
    assert len(files) == len(blocks) and len(dry) == 2
    assert {refs[c['file']] for r in records for t in r['inputs'] for c in t['clips']} == set(dry.values())

    # Independently account for all eight original cuts, their available
    # media ranges, two timecodes for the same recording and the live prints.
    def original(channels, start, duration, origin=0):
        return dry[channels], start * 1920, 11520, duration * 1920, 96000, origin * 48000

    neighbour = original(1, 22, 9, 101)
    fader = original(2, 1, 11)
    originals = [original(1, 3, 19, 100), neighbour, original(2, 9, 13), original(2, 0, 31),
                 original(1, 6, 13), original(1, 3, 8), original(1, 5, 16), fader]
    live = [neighbour] if loose else [neighbour, fader]
    for name, item in renders.items():
        length = item['length'] + item.get('paddingFrames', 0)
        live.append((refs[name], item['start'], 0, length, length, 0))
    result = dict(files=files)
    for stem, cuts in [('Timeline', live), ('Originals', originals)]:
        text = (out / f'{stem}.{ext}').read_text(encoding='utf8')
        assert '__CrispAudio_Package__' not in text and 'PrivateSession' not in text
        found = sorted(fcpxml(text) if profile == 'fcpxml' else adapter(text, profile))
        assert found == sorted(cuts), (stem, found, sorted(cuts))
        result[stem.lower()] = text
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('selective', type=Path)
    parser.add_argument('--examples', type=Path, help='Keep both edits, shared WAVs and reference mixes in a new folder')
    args = parser.parse_args()
    if args.examples:
        args.examples = args.examples.resolve()
        args.examples.mkdir()
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            for profile in ('fcpxml', 'xmeml', 'Clip.1', 'Clip.2'):
                with TemporaryDirectory() as temp:
                    page = browser.new_page()
                    page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
                    page.expose_function('publishPortable', lambda manifest, blocks:
                                         publish(Path(temp), args.selective, profile, manifest, blocks, args.examples))
                    page.goto(url)
                    result = page.evaluate("""async ([profile, keep]) => {
                        const {check} = await import('/scripts/render-selective-portable.mjs');
                        return check(profile, keep);
                    }""", [profile, bool(args.examples)])
                    if args.examples:
                        data = base64.b64decode(result.pop('reference'), validate=True)
                        assert len(data) == result['frames'] * 8
                        with (args.examples / profile / 'Reference.wav').open('xb') as stream:
                            with wave.open(stream, 'wb') as wav:
                                wav.setparams((2, 4, 48000, result['frames'], 'NONE', ''))
                                wav.writeframes(data)
                    print('PASS selective portable', profile, result, flush=True)
                    page.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
