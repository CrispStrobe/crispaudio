#!/usr/bin/env python3
"""Build OTIOZ in Chromium, delete the originals and reopen with OpenTimelineIO.

Check every decoded sample including unused handles, stereo headroom, a muted
mono source and a rendered slow clip. --output NEW_DIRECTORY retains bundles
and the independent reader's relocated extractions.
"""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory
import wave
import zipfile
import zlib

import opentimelineio as otio
from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']
RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
FILES = ['media/0001.wav', 'media/0002.wav', 'media/0003.wav']


def fixture(directory, hz):
    recordings = []
    refs = {}

    def source(key, channels, samples):
        path = directory / (key + '.wav')
        with wave.open(str(path), 'wb') as output:
            output.setparams((channels, 3, hz, 0, 'NONE', ''))
            output.writeframes(b''.join((n << 8).to_bytes(3, 'little', signed=True) for n in samples))
        recordings.append(dict(id=key, path=str(path), url=path.as_uri(),
                               data=base64.b64encode(path.read_bytes()).decode()))
        refs[key] = otio.schema.ExternalReference(target_url=path.as_uri(),
            available_range=TR(RT(0, hz), RT(len(samples) // channels, hz)))
        return [n / 32768 for n in samples]

    stereo = source('main', 2, [((i * 317) % 65536) - 32768 for i in range(2 * 997)])
    mono = source('mono', 1, [16384 - i * 41 for i in range(511)])
    # A constant selected window gives an exact independent reference for
    # the entire slow clip. The different handles must never bleed into it.
    source('raw', 2, [2048, -2048] * 7 + [12288, -8192] * 256 + [4096, -4096] * 300)
    source('unused', 1, [1024] * 997)
    stereo[0], stereo[-1] = 1.25, -1.125
    expected = [(2, stereo), (1, mono), (2, [.375, -.25] * 512)]

    def clip(key, offset, frames, speed=False):
        return otio.schema.Clip(name=str(directory) if key == 'mono' else key,
            media_reference=refs[key], source_range=TR(RT(offset, hz), RT(frames, hz)),
            effects=[otio.schema.LinearTimeWarp(time_scalar=.5)] if speed else [])

    main = otio.schema.Track(name='Studio Ä', kind='Audio', children=[
        clip('main', 3, 128), otio.schema.Gap(duration=RT(1, hz)),
        clip('main', 33, 128), clip('main', 307, 128)])
    muted = otio.schema.Track(name=str(directory), kind='Audio', children=[clip('mono', 17, 300)])
    muted.enabled = False
    slow = otio.schema.Track(name='Speed', kind='Audio', children=[clip('raw', 7, 512, True)])
    edit = otio.schema.Timeline(tracks=[main, muted, slow], global_start_time=RT(90000, 25))
    text = otio.adapters.write_to_string(edit, adapter_name='otio_json')
    return dict(text=text, hz=hz, recordings=recordings), expected


def check_wav(raw, hz, channels, samples):
    assert raw[:4] == b'RIFF' and raw[8:12] == b'WAVE'
    assert struct.unpack_from('<I', raw, 4)[0] == len(raw) - 8
    pos, chunks = 12, {}
    while pos < len(raw):
        key, size = struct.unpack_from('<4sI', raw, pos)
        assert key not in chunks and pos + 8 + size <= len(raw)
        chunks[key] = raw[pos + 8:pos + 8 + size]
        pos += 8 + size + (size % 2)
    assert struct.unpack('<HHIIHH', chunks[b'fmt ']) == (3, channels, hz, hz * channels * 4, channels * 4, 32)
    assert struct.unpack('<I', chunks[b'fact'])[0] == len(samples) // channels
    assert chunks[b'data'] == struct.pack(f'<{len(samples)}f', *samples)


def verify(bundle, review, hz, schema, expected):
    assert review['size'] == bundle.stat().st_size
    assert (review['tracks'], review['clips'], review['markers']) == (3, 5, 1)
    assert [f['name'] for f in review['files']] == FILES
    assert 'PrivateSession' not in json.dumps(review)
    raw = bundle.read_bytes()
    assert b'PrivateSession' not in raw
    with zipfile.ZipFile(bundle) as archive:
        assert sorted(archive.namelist()) == sorted(['version.txt', 'content.otio', *FILES])
        assert archive.testzip() is None
        for member in archive.infolist():
            assert member.compress_type == zipfile.ZIP_STORED
            local_crc, = struct.unpack_from('<I', raw, member.header_offset + 14)
            assert local_crc == member.CRC == zlib.crc32(archive.read(member))
        # Corrupt a sample while leaving the headers and directory intact.
        member = archive.getinfo(FILES[-1])
        damaged = bytearray(raw)
        damaged[member.header_offset + 30 + len(member.filename) + 56] ^= 1
        with zipfile.ZipFile(io.BytesIO(damaged)) as broken:
            assert broken.testzip() == FILES[-1]
        assert archive.read('version.txt') == b'1.0.0'
        content = archive.read('content.otio')
        assert all(tag not in content for tag in (b'PrivateSession', b'file:', b'LinearTimeWarp', b'raw.wav', b'unused.wav'))
        tracks = json.loads(content)['tracks']['children']
        clips = [c for t in tracks for c in t['children'] if c['OTIO_SCHEMA'] != 'Gap.1']
        assert [c['OTIO_SCHEMA'] for c in clips] == [schema] * 5
    # Exercise the official adapter's extraction path, also resolving each URL
    # relative to the relocated content.otio, with no original files present.
    dest = bundle.with_suffix('')
    dest.mkdir()
    edit = otio.adapters.read_from_file(str(bundle), adapter_name='otioz', extract_to_directory=str(dest))
    assert edit.global_start_time == RT(90000, 25) and edit.duration() == RT(512, hz)
    assert [track.enabled for track in edit.tracks] == [True, False, True]
    assert edit.tracks[0].name == 'Studio Ä' and edit.tracks.markers[0].marked_range.start_time == RT(1, hz)
    clips = list(edit.find_clips())
    assert len(clips) == 5
    assert clips[0].metadata['crispaudio']['audio']['gain'] == .375
    assert abs(clips[0].metadata['crispaudio']['audio']['fadeInDuration'] * hz - 7) < 1e-9
    assert clips[1].metadata['crispaudio']['audio']['gain'] == 0
    for clip, index, start, trim, frames in zip(clips, [0, 0, 0, 1, 2], [0, 129, 257, 0, 0],
                                                [3, 33, 307, 17, 0], [128, 128, 128, 300, 512]):
        assert not clip.effects and clip.range_in_parent() == TR(RT(start, hz), RT(frames, hz))
        ref = clip.media_reference
        assert isinstance(ref, otio.schema.ExternalReference) and ref.target_url == FILES[index]
        origin = 10 * hz if trim == 307 else 0
        channels, samples = expected[index]
        assert ref.available_range == TR(RT(origin, hz), RT(len(samples) // channels, hz))
        assert clip.source_range == TR(RT(origin + trim, hz), RT(frames, hz))
        wav = (dest / ref.target_url).read_bytes()
        assert len(wav) == review['files'][index]['size']
        assert review['files'][index]['seconds'] == len(samples) / channels / hz
        check_wav(wav, hz, channels, samples)
    print(f'PASS {schema} {hz} Hz, 5 cuts, 3 WAVs, {bundle.stat().st_size} bytes')


def run(folder):
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            moved = folder / 'Relocated Ä #100%'
            moved.mkdir()
            for hz in (44100, 48000, 96000):
                with TemporaryDirectory(prefix='PrivateSession ') as source:
                    payload, expected = fixture(Path(source), hz)
                    results = page.evaluate("async input => (await import('/scripts/render-otioz.mjs')).exchange(input)",
                                            payload)
                    assert set(results) == {'Clip.1', 'Clip.2'}
                    for schema, result in results.items():
                        bundle = Path(source) / f'{schema}-{hz}.otioz'
                        bundle.write_bytes(base64.b64decode(result['data'], validate=True))
                        (moved / bundle.name).write_bytes(bundle.read_bytes())
                assert not Path(source).exists()
                for schema, result in results.items():
                    verify(moved / f'{schema}-{hz}.otioz', result['review'], hz, schema, expected)
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    output = parser.parse_args().output
    if output:
        output.mkdir()
        run(output)
    else:
        with TemporaryDirectory() as temp:
            run(Path(temp))
