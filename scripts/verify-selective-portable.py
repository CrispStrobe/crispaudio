#!/usr/bin/env python3
"""Replay the browser's selective export, check both edits independently, then Apply and mix.

Needs the selective Rust example, npm ci, Playwright Chromium, OpenTimelineIO
and otio-fcp-adapter. Optional FCPXML_DTD_DIR points at a local FCPXMLv1_10.dtd.
"""
import argparse
import base64
from collections import Counter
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


def time(node, attr):
    return Fraction(node.attrib[attr].removesuffix('s')) * 48000


def fcpxml(text):
    """Compute positions and handles directly from the connected lane clocks."""
    if dtd := os.getenv('FCPXML_DTD_DIR'):
        from lxml import etree
        etree.DTD(str(Path(dtd) / 'FCPXMLv1_10.dtd')).assertValid(etree.fromstring(text.encode()))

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


def check_keys(text, modern):
    """Decode native controls independently, without trusting app-side Apply.

    Compare every sample on the project grid with the original gain equations.
    Also measure the difference if a reader interpolates in dB instead.
    """
    def level(name, sample, before_jump):
        t = sample / 48000
        if name == 'Ride':
            return .6 * (.5 + 1.25 * t if t < .4 else 1 - .625 * (t - .4))
        if name == 'Step':
            # The xmeml clip print already includes the original .5 gain.
            return (.4 if modern else .8) * (.75 if t < .52 or before_jump else .375 + .5 * (t - .52) / .48)
        if name == 'Overlap':
            return .6 * (.4 + .6 * t)
        assert name == 'Subframe'
        return .5 + .3 * t / .13 if t < .13 else .8 - .4 * (t - .13) / .27

    tree = ET.fromstring(text)
    seen = Counter()
    db_error = 0.
    count = 0
    for clip in tree.iter('asset-clip' if modern else 'clipitem'):
        if clip.find('.//keyframe') is None:
            continue
        keys = []
        if modern:
            name = clip.attrib['name']
            start = time(clip, 'offset') - time(tree.find('project/sequence/spine/gap'), 'start')
            end = start + time(clip, 'duration')
            param = clip.find('adjust-volume/param')
            assert param.attrib['name'] == 'amount'
            if name == 'Step':
                assert [time(param.find(edge), 'duration') for edge in ('fadeIn', 'fadeOut')] == [7680, 3840]
            else:
                assert param.find('fadeIn') is None and param.find('fadeOut') is None
            for k in param.findall('keyframeAnimation/keyframe'):
                assert k.attrib['curve'] == k.attrib['interp'] == 'linear' and k.attrib['value'].endswith('dB')
                at = start + time(k, 'time') - time(clip, 'start')
                assert at.denominator == 1
                keys.append((int(at), 10 ** (float(k.attrib['value'][:-2]) / 20)))
        else:
            name = clip.findtext('name')
            start, end = (int(clip.findtext(field)) * 1920 for field in ('start', 'end'))
            fx = clip.find('filter/effect')
            assert fx.findtext('effectid') == 'audiolevels' and fx.findtext('parameter/parameterid') == 'level'
            assert fx.find('parameter/value') is None
            for k in fx.findall('parameter/keyframe'):
                at = start + (int(k.findtext('when')) - int(clip.findtext('in'))) * 1920
                keys.append((at, float(k.findtext('value'))))
        seen[name] += 1
        count += len(keys)
        assert len(keys) >= 2 and keys[0][0] == start and keys[-1][0] == end
        # The exclusive out key of the first xmeml cut still has the old
        # value. The adjacent cut begins at the new one on that same frame.
        before_jump = not modern and name == 'Step' and end == 24960
        for (a, lo), (b, hi) in zip(keys, keys[1:]):
            assert a < b
            for sample in range(a, b + 1):
                u = (sample - a) / (b - a)
                expected = level(name, sample, before_jump)
                assert abs(lo + (hi - lo) * u - expected) < 1e-10, (name, sample, expected)
                if modern:
                    db_error = max(db_error, abs(lo * (hi / lo) ** u - expected))
    expected = Counter(Ride=1, Step=1, Overlap=1, Subframe=1) if modern else Counter(Ride=2, Step=2, Overlap=1)
    assert seen == expected and len(tree.findall('.//keyframe')) == count
    assert db_error < 1e-5, db_error
    return dict(physicalKeys=count, **({'peakGainErrorIfLinearDB': db_error} if modern else {}))


def publish(root, program, profile, manifest, blocks, out, editable):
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
    subprocess.run([program, request, out], check=True, timeout=60)
    assert sorted(p.name for p in out.iterdir()) == [f'Originals.{ext}', f'Timeline.{ext}', 'media', 'processing.json']
    history = (out / 'processing.json').read_text(encoding='utf8')
    assert history == manifest['history']
    processing = json.loads(history)
    records = processing['items']
    pad = 1680 if profile == 'xmeml' else 0
    expected = [('clip', 5760, 42480, 6000, pad), ('track', 0, 42240, 0, 0),
                ('group', 0, 65520, 6000, pad), ('clip', 5760, 15360, 0, 0)]
    if editable:
        if profile == 'xmeml':
            expected.append(('clip', 21120, 23040, 0, 0))
        expected.append(('clip', 13440, 23040, 0, 0))
        expected.extend([('track', 0, 17280, 0, 0)] * (2 if profile == 'xmeml' else 1))
    else:
        expected.append(('track', 0, 40320, 0, 0))
    if loose:
        expected.append(('track', 0, 23040, 0, 0))
    assert [(r['mode'], r['start'], r['length'], r['tailFrames'], r.get('paddingFrames', 0))
            for r in records] == expected
    assert records[2]['inputs'][0]['ducking']['source'] == 5
    assert records[3]['inputs'][0]['clips'][0]['fadeInCurve'] == 'scurve'
    if editable:
        keyed = processing['gainAutomation']
        assert [t['track'] for t in keyed] == ([7, 8, 9, 11] if profile == 'fcpxml' else [7, 8, 9])
        assert processing['gainFallback'] == ([10] if profile == 'fcpxml' else [10, 11])
        assert keyed[1]['points'][0]['curve'] == 'step' and keyed[1]['points'][1]['time'] == .52
        assert keyed[1]['splits'] == (0 if profile == 'fcpxml' else 1)
        assert [r['inputs'][0]['automation'][1]['time'] for r in records[4:] if r['mode'] == 'track'] == (
            [.1234567, .13] if profile == 'xmeml' else [.1234567])
    else:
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

    # Independently account for all original cuts, their available
    # media ranges, two timecodes for the same recording and the live prints.
    def original(channels, start, duration, origin=0):
        return dry[channels], start * 1920, 11520, duration * 1920, 96000, origin * 48000

    neighbour = original(1, 22, 9, 101)
    fader = original(2, 1, 11)
    originals = [original(1, 3, 19, 100), neighbour, original(2, 9, 13), original(2, 0, 31),
                 original(1, 6, 13), original(1, 3, 8), fader]
    live = [neighbour] if loose else [neighbour, fader]
    if editable:
        ride, step, subframe = original(2, 5, 16, 315), original(1, 11, 12), original(1, 1, 8)
        originals.extend([ride, step, original(1, 7, 12), subframe, subframe])
        live.append(ride)
        if profile == 'fcpxml':
            live.extend([step, subframe])
    else:
        originals.append(original(1, 5, 16))
    for name, item in renders.items():
        length = item['length'] + item.get('paddingFrames', 0)
        if editable and profile == 'xmeml' and item['start'] == 21120:
            live.extend([(refs[name], 21120, 0, 3840, length, 0), (refs[name], 24960, 3840, 19200, length, 0)])
        else:
            live.append((refs[name], item['start'], 0, length, length, 0))
    result = dict(files=files)
    for stem, cuts in [('Timeline', live), ('Originals', originals)]:
        text = (out / f'{stem}.{ext}').read_text(encoding='utf8')
        assert '__CrispAudio_Package__' not in text and 'PrivateSession' not in text
        found = sorted(fcpxml(text) if profile == 'fcpxml' else adapter(text, profile))
        assert found == sorted(cuts), (stem, found, sorted(cuts))
        result[stem.lower()] = text
    if editable:
        assert '<keyframe' not in result['originals']
        result['controls'] = check_keys(result['timeline'], profile == 'fcpxml')
        result['controls']['logicalKeys'] = sum(t['keyframes'] for t in keyed)
        assert result['controls']['physicalKeys'] == sum(t['physicalKeys'] for t in keyed)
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
            for case in ('fcpxml', 'xmeml', 'Clip.1', 'Clip.2', 'fcpxml-editable', 'xmeml-editable'):
                with TemporaryDirectory() as temp:
                    profile, _, mode = case.partition('-')
                    editable = mode == 'editable'
                    out = (args.examples / case) if args.examples else Path(temp) / 'Übung & 100% #1'
                    page = browser.new_page()
                    page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
                    page.expose_function('publishPortable', lambda manifest, blocks:
                                         publish(Path(temp), args.selective, profile, manifest, blocks, out, editable))
                    page.goto(url)
                    result = page.evaluate("""async ([profile, keep, editable]) => {
                        const {check} = await import('/scripts/render-selective-portable.mjs');
                        return check(profile, keep, editable);
                    }""", [profile, bool(args.examples), editable])
                    if editable:
                        assert result['logicalKeys'] == result['appliedPoints']
                    if args.examples:
                        data = base64.b64decode(result.pop('reference'), validate=True)
                        assert len(data) == result['frames'] * 8
                        with (out / 'Reference.wav').open('xb') as stream:
                            with wave.open(stream, 'wb') as wav:
                                wav.setparams((2, 4, 48000, result['frames'], 'NONE', ''))
                                wav.writeframes(data)
                    print('PASS selective portable', case, result, flush=True)
                    page.close()
        finally:
            browser.close()


if __name__ == '__main__':
    main()
