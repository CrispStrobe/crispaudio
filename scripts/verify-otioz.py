#!/usr/bin/env python3
"""Exchange relocated OTIOZ archives between Chromium and OpenTimelineIO.

Check every decoded sample including unused handles, stereo headroom, a muted
mono source and a rendered slow clip. Import the official writer's 24-bit
recording and Python ZIP64 variants at a different project rate.
--output NEW_DIRECTORY retains the original bundles, the app's re-exports
and independent reader extractions.
--near-limit adds a disk-backed browser round trip just under 64 MiB.
Measure explicit Blob reads, worker messages and sink transfers separately.
Add --native aaf/target/debug/examples/otioz to replay the verified writes
through the desktop queue and reopen the published archive in Chromium.
"""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import runpy
import struct
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch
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
    # Re-exported markers and gaps can have a fractional count at the new
    # project rate. Compare them in source samples, without rounding.
    assert edit.tracks[0].name == 'Studio Ä'
    assert abs(edit.tracks.markers[0].marked_range.start_time.value_rescaled_to(hz) - 1) < 1e-9
    mix = edit.tracks[0].metadata['crispaudio']['mix']
    assert mix['volume'] == .75 and len(mix['automation']) == 2
    first, second = mix['automation']
    assert first['time'] == 0 and first['value'] == .5 and first['curve'] == 'step'
    assert abs(second['time'] * hz - 129) < 1e-9 and second['value'] == 1
    clips = list(edit.find_clips())
    assert len(clips) == 5
    assert clips[0].metadata['crispaudio']['audio']['gain'] == .375
    assert abs(clips[0].metadata['crispaudio']['audio']['fadeInDuration'] * hz - 7) < 1e-9
    assert clips[1].metadata['crispaudio']['audio']['gain'] == 0
    for clip, index, start, trim, frames in zip(clips, [0, 0, 0, 1, 2], [0, 129, 257, 0, 0],
                                                [3, 33, 307, 17, 0], [128, 128, 128, 300, 512]):
        assert not clip.effects and clip.range_in_parent().duration == RT(frames, hz)
        assert abs(clip.range_in_parent().start_time.value_rescaled_to(hz) - start) < 1e-9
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
    print(f'PASS {bundle.name}, 5 cuts, 3 WAVs, {bundle.stat().st_size} bytes')


def reopen(page, bundle, schema, hz, names, expected, output_prefix=''):
    # The browser gets no file path, no project state and no loose recordings.
    rate = 48000 if hz == 44100 else 44100
    result = page.evaluate("async input => (await import('/scripts/render-otioz.mjs')).reopen(input)",
                           dict(data=base64.b64encode(bundle.read_bytes()).decode(), schema=schema, rate=rate))
    files = {item['name']: item for item in result['archive']['files']}
    assert sorted(files) == sorted(names)
    edit = otio.adapters.read_from_file(str(bundle), adapter_name='otioz')
    placements = [clip.media_reference.target_url for clip in edit.find_clips()]
    with zipfile.ZipFile(bundle) as archive:
        for name, (channels, samples) in zip(names, expected, strict=True):
            f = files[name]
            assert (f['sampleRate'], f['channels'], f['frames']) == (hz, channels, len(samples) // channels)
            assert f['bytes'] == archive.getinfo(name).file_size
            assert f['clips'] == placements.count(name)
    outputs = {}
    for mode, data in result['results'].items():
        returned = bundle.with_name(output_prefix + mode + '-' + bundle.name.removeprefix('Editable-'))
        returned.write_bytes(base64.b64decode(data['data'], validate=True))
        assert data['review']['size'] == returned.stat().st_size
        outputs[mode] = returned, data['review']
    return outputs


def zip64_variant(bundle, wav, full):
    # Repack the small official fixture without changing any member bytes.
    # force_zip64 leaves the central sizes classic. A reduced writer limit
    # also promotes the WAV's directory offset and generates ZIP64 trailers.
    output = bundle.with_name(('Zip64Full-' if full else 'Zip64Local-') + bundle.name)
    with zipfile.ZipFile(bundle) as source:
        members = {name: source.read(name) for name in source.namelist()}
    with patch.object(zipfile, 'ZIP64_LIMIT', 256 if full else zipfile.ZIP64_LIMIT):
        with zipfile.ZipFile(output, 'x') as archive:
            for name in ('version.txt', 'content.otio'):
                archive.writestr(name, members[name], compress_type=zipfile.ZIP_DEFLATED)
            if full:
                archive.writestr(wav, members[wav])
            else:
                with archive.open(wav, 'w', force_zip64=True) as member:
                    member.write(members[wav])

    with zipfile.ZipFile(output) as archive:
        assert {name: archive.read(name) for name in archive.namelist()} == members
        info = archive.getinfo(wav)
    raw = output.read_bytes()
    at, size, length = info.header_offset, len(members[wav]), len(wav.encode())
    sentinel = 0xffffffff
    assert raw[at:at + 4] == b'PK\x03\x04' and raw[-22:-18] == b'PK\x05\x06'
    assert struct.unpack_from('<IIHH', raw, at + 18) == (sentinel, sentinel, length, 20)
    assert struct.unpack_from('<HHQQ', raw, at + 30 + length) == (1, 16, size, size)
    # The WAV is last. Locate its central entry independently from the trailer.
    end = len(raw) - 22
    if full:
        end -= 76
        assert struct.unpack_from('<4sQ', raw, end) == (b'PK\x06\x06', 44)
        assert struct.unpack_from('<4sIQI', raw, end + 56) == (b'PK\x06\x07', 0, end, 1)
        assert info.extra == struct.pack('<HHQQQ', 1, 24, size, size, at)
    else:
        assert not info.extra
    central = end - 46 - length - len(info.extra)
    assert raw[central:central + 4] == b'PK\x01\x02'
    assert struct.unpack_from('<II', raw, central + 20) == ((sentinel, sentinel) if full else (size, size))
    assert struct.unpack_from('<I', raw, central + 42)[0] == (sentinel if full else at)
    return output


def official_bundle(page, moved, hz):
    # Deliberately use all 24 bits, positive and negative extrema and an
    # adjacent pair of cuts ending at the last sample of a stereo recording.
    frames = 997
    samples = [(i * 104729) % (1 << 24) - (1 << 23) for i in range(2 * frames)]
    samples[-1] = (1 << 23) - 1
    # Reuse this exact 17-frame region at half speed on a separate lane.
    # The rendered derivative must not include either neighbouring sample.
    samples[2 * 13:2 * 30] = [1 << 21, -(1 << 22)] * 17
    expected = [n / (1 << 23) for n in samples]
    origin = 7200 * hz + .5
    bundle = moved / f'Official-{hz}.otioz'
    with TemporaryDirectory(prefix='PrivateSession ') as source:
        path = Path(source) / 'Studio Ä #1 50%.wav'
        with wave.open(str(path), 'wb') as out:
            out.setparams((2, 3, hz, 0, 'NONE', ''))
            out.writeframes(b''.join(n.to_bytes(3, 'little', signed=True) for n in samples))
        ref = otio.schema.ExternalReference(target_url=path.as_uri(),
            available_range=TR(RT(origin, hz), RT(frames, hz)))
        spans = [(1, 125), (126, frames - 126)]
        clips = [otio.schema.Clip(name=f'Take {trim}', media_reference=ref,
            source_range=TR(RT(origin + trim, hz), RT(count, hz))) for trim, count in spans]
        slow = otio.schema.Clip(name='Slow', media_reference=ref, effects=[otio.schema.LinearTimeWarp(time_scalar=.5)],
                                source_range=TR(RT(origin + 13, hz), RT(34, hz)))
        edit = otio.schema.Timeline(tracks=[otio.schema.Track(kind='Audio', children=clips),
                                            otio.schema.Track(kind='Audio', children=[slow])],
                                    global_start_time=RT(90001, 25))
        otio.adapters.write_to_file(edit, str(bundle), adapter_name='otioz')
    assert not path.exists()
    with zipfile.ZipFile(bundle) as archive:
        for name in ('content.otio', 'version.txt'):
            assert archive.getinfo(name).compress_type == zipfile.ZIP_DEFLATED
        assert archive.getinfo('media/' + path.name).compress_type == zipfile.ZIP_STORED
    schema = 'Clip.1' if hz == 48000 else 'Clip.2'
    outputs = reopen(page, bundle, schema, hz, ['media/' + path.name], [(2, expected)])
    assert set(outputs) == {'Return', 'Editable'}
    # Close the loop. Reapplying the retained speed effect must recreate
    # precisely the same derivative, without applying a second time warp.
    again = reopen(page, outputs['Editable'][0], schema, hz, FILES[:1], [(2, expected)], 'Second-')
    assert set(again) == set(outputs)
    results = [*outputs.items(), *again.items()]
    if hz in (44100, 48000):
        for full in (False, True):
            variant = zip64_variant(bundle, 'media/' + path.name, full)
            extra = reopen(page, variant, schema, hz, ['media/' + path.name], [(2, expected)])
            assert set(extra) == set(outputs)
            results.extend(extra.items())
    for mode, (returned, review) in results:
        editable = mode == 'Editable'
        names = FILES[:1] if editable else FILES[:2]
        assert [f['name'] for f in review['files']] == names
        edit = otio.adapters.read_from_file(str(returned), adapter_name='otioz')
        assert edit.global_start_time == RT(90001, 25)
        assert len(edit.tracks) == 2 and len(edit.tracks[1]) == 1
        for clip, (trim, count) in zip(edit.tracks[0], spans, strict=True):
            assert not clip.effects and clip.media_reference.target_url == FILES[0]
            assert clip.source_range.start_time.rate == clip.media_reference.available_range.start_time.rate == hz
            assert clip.media_reference.available_range == TR(RT(origin, hz), RT(frames, hz))
            assert clip.source_range == TR(RT(origin + trim, hz), RT(count, hz))
            assert clip.range_in_parent() == TR(RT(trim - 1, hz), RT(count, hz))
        slow = edit.tracks[1][0]
        if editable:
            assert len(slow.effects) == 1 and isinstance(slow.effects[0], otio.schema.LinearTimeWarp)
            assert slow.effects[0].time_scalar == .5 and slow.media_reference.target_url == FILES[0]
            assert slow.source_range == TR(RT(origin + 13, hz), RT(34, hz))
            assert slow.media_reference.available_range == TR(RT(origin, hz), RT(frames, hz))
        else:
            assert not slow.effects and slow.media_reference.target_url == FILES[1]
            assert slow.source_range == slow.media_reference.available_range == TR(RT(0, hz), RT(34, hz))
        with zipfile.ZipFile(returned) as archive:
            assert sorted(archive.namelist()) == sorted(['version.txt', 'content.otio', *names])
            assert archive.read('content.otio').count(schema.encode()) == 3
            check_wav(archive.read(FILES[0]), hz, 2, expected)
            if not editable:
                check_wav(archive.read(FILES[1]), hz, 2, [.25, -.5] * 34)
        print(f'PASS {returned.name}, {schema}, 24-bit stereo, fractional clock and half-speed return')


def publish(native, bundle, records):
    output = bundle.with_name('Native-' + bundle.name)
    request = json.dumps(dict(input=str(bundle.resolve()), output=str(output.resolve()), records=records))
    subprocess.run([native], input=request, text=True, check=True)
    before = output.stat()
    # Exit code 2 specifically reports AlreadyExists at queue admission.
    again = subprocess.run([native], input=request, text=True)
    assert again.returncode == 2 and output.stat() == before
    assert not list(output.parent.glob('.otioz-*'))
    with bundle.open('rb') as source, output.open('rb') as published:
        while block := source.read(1024 * 1024):
            assert published.read(len(block)) == block
        assert not published.read(1)
    print(f'PASS {output.name}, {len(records)} Rust queue writes, byte-identical, overwrite refused')
    return output


def check_near_limit(page, moved, native):
    # Reserve just over 32 KiB for headers and the edit. The odd count forces
    # a short last block. Keep three leading frames and one trailing handle.
    frames = (1 << 23) - 4099
    probe = "async args => (await import('/scripts/render-otioz.mjs')).nearLimit(args)"
    bundle = moved / 'Near-limit.otioz'
    with page.expect_download() as download:
        written = page.evaluate(probe, dict(phase='export', frames=frames))
    download.value.save_as(bundle)
    download.value.delete()
    page.reload()
    size = bundle.stat().st_size
    assert 63 * 1024 ** 2 < size <= 64 * 1024 ** 2
    edit = otio.adapters.read_from_file(str(bundle), adapter_name='otioz')
    clip, = edit.find_clips()
    assert clip.source_range == TR(RT(3, 48000), RT(frames - 4, 48000))
    assert clip.media_reference.available_range == TR(RT(0, 48000), RT(frames, 48000))
    assert clip.media_reference.target_url == FILES[0]
    with zipfile.ZipFile(bundle) as archive, archive.open(FILES[0]) as wav:
        assert archive.getinfo(FILES[0]).file_size == 56 + 8 * frames
        header = wav.read(56)
        assert struct.unpack_from('<HHIIHH', header, 20) == (3, 2, 48000, 384000, 8, 32)
        assert struct.unpack_from('<I4sI', header, 44) == (frames, b'data', 8 * frames)
        # Stream the whole member through zipfile's CRC check. Verify both
        # channels independently from the JS decoder, including every seam.
        i = 0
        while block := wav.read(1024 * 1024):
            for left, right in struct.iter_unpack('<ff', block):
                assert left * 2097152 == i - 4194304, i
                assert right * 2097152 == ((53 * i + 7) & 8388607) - 4194304, i
                i += 1
        assert i == frames
    sink = written['sink']
    records = sink['records']
    imported = publish(native, bundle, records) if native else bundle
    page.set_content('<input type="file">')
    page.set_input_files('input', imported)
    opened = page.evaluate(probe, dict(phase='import', frames=frames))
    assert written['size'] == size == opened['size']
    assert written['reads'] == 0 and opened['bytes'] >= frames * 8
    assert written['pcmBytes'] == 2 * frames * 8  # Browser and streamed outputs.
    assert sink['patches'] == 3
    assert all(0 < n <= 1024 * 1024 for n in [written['largestPCM'], sink['largest'], opened['largest']])
    print(f"PASS {bundle.name} export, {size} bytes, no Blob reads, largest worker PCM message "
          f"{written['largestPCM']} bytes, {len(records)} matching sink writes up to {sink['largest']} bytes")
    print(f"PASS {imported.name} import, {frames} stereo frames, "
          f"{opened['reads']} Blob reads, largest {opened['largest']} bytes")


def run(folder, near_limit=False, native=None):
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
                    bundle = moved / f'{schema}-{hz}.otioz'
                    outputs = reopen(page, bundle, schema, hz, FILES, expected)
                    assert set(outputs) == {'Return'}
                    returned, review = outputs['Return']
                    verify(bundle, result['review'], hz, schema, expected)
                    verify(returned, review, hz, schema, expected)
                official_bundle(page, moved, hz)
            if near_limit or native:
                check_near_limit(page, moved, native)
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--near-limit', action='store_true')
    parser.add_argument('--native', type=Path, help='Rust otioz example executable (implies --near-limit)')
    args = parser.parse_args()
    if args.output:
        args.output.mkdir()
        run(args.output, args.near_limit, args.native)
    else:
        with TemporaryDirectory() as temp:
            run(Path(temp), args.near_limit, args.native)
