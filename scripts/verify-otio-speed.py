#!/usr/bin/env python3
"""Generate independent OTIO constant-speed edits and check browser mix samples.

The ideal reference excludes 128 frames at each edge of a clip (finite
kernel and edge extension). Gaps and round-trip identity include the edges.
--output NEW_DIRECTORY retains sources, OTIO documents and rendered mixes.
"""
import argparse
import base64
import json
import math
import os
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory

import opentimelineio as otio
from playwright.sync_api import sync_playwright

shared = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))
RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
SPEEDS = (.25, .5, 1, 1.5, 5 / 3, 2, 4)
LENGTH = 6144
FRAMES = len(SPEEDS) * (LENGTH + 1)
SCALE = 1 << 23


def stereo(t, speed=1):
    # The second tone on R lies above the new Nyquist frequency at 1.5x and up.
    return (.2 * math.sin(math.tau * t / 80 + .2),
            .1 * math.sin(math.tau * t / 113 + .7) +
            (.125 * math.sin(math.tau * .375 * t) if speed <= 1 else 0))


def fixture(hz, url, origin):
    track = otio.schema.Track(name='Audio', kind='Audio')
    for i, speed in enumerate(SPEEDS):
        track.append(otio.schema.Gap(duration=RT(1, hz)))
        ref = otio.schema.ExternalReference(target_url=url, available_range=TR(RT(origin, hz), RT(hz, hz)))
        track.append(otio.schema.Clip(
            name=f'Take {i+1}', media_reference=ref, source_range=TR(RT(origin + 101 + i, hz), RT(LENGTH, hz)),
            effects=[otio.schema.LinearTimeWarp(time_scalar=speed)]))
    tl = otio.schema.Timeline(name='Speed', tracks=[track], global_start_time=RT(90000, 25))
    return otio.adapters.write_to_string(tl, adapter_name='otio_json')


def verify(document, hz, url, origin, schema):
    text = json.dumps(document, indent=2)
    assert text.count('"OTIO_SCHEMA": "' + schema + '"') == len(SPEEDS)
    timeline = otio.adapters.read_from_string(text, adapter_name='otio_json')
    clips = list(timeline.find_clips())
    assert len(clips) == len(SPEEDS)
    assert timeline.duration() == RT(FRAMES, hz)
    for i, clip in enumerate(clips):
        assert clip.media_reference.target_url == url
        assert clip.media_reference.available_range == TR(RT(origin, hz), RT(hz, hz))
        assert clip.source_range == TR(RT(origin + 101 + i, hz), RT(LENGTH, hz))
        assert clip.range_in_parent().start_time == RT(1 + i * (LENGTH + 1), hz)
        assert len(clip.effects) == 1 and isinstance(clip.effects[0], otio.schema.LinearTimeWarp)
        assert clip.effects[0].time_scalar == SPEEDS[i]
    return text


def check(folder, page, hz):
    path = folder / f'speed-{hz}.wav'
    url = 'file:///CrispAudio-Test/' + path.name
    origin = 3600 * hz + 1
    shared['put'](path, hz, (round(v * SCALE) for i in range(hz) for v in stereo(i)))
    text = fixture(hz, url, origin)
    result = page.evaluate("""async input => (await import('/scripts/render-speed.mjs')).exchange(input)""",
                           dict(text=text, name=path.name, hz=hz, frames=FRAMES,
                                wav=base64.b64encode(path.read_bytes()).decode()))
    assert set(result['results']) == {'Clip.1', 'Clip.2'}
    for schema, document in result['results'].items():
        target = folder / f'speed-{schema}-{hz}.otio'
        target.write_text(verify(document, hz, url, origin, schema), encoding='utf-8')
    pcm = [struct.unpack(f'<{FRAMES}f', base64.b64decode(s)) for s in result['pcm']]
    assert len(pcm) == 2 and all(math.isfinite(v) for channel in pcm for v in channel)
    peaks = []
    for i, speed in enumerate(SPEEDS):
        start = i * (LENGTH + 1) + 1
        assert all(channel[start - 1] == 0 for channel in pcm)
        peak = max(abs(channel[start + pos] - v) for pos in range(128, LENGTH - 128)
                   for channel, v in zip(pcm, stereo(101 + i + pos * speed, speed)))
        assert peak < 2e-5, (hz, speed, peak)
        peaks.append(peak)
    shared['put'](folder / f'speed-{hz}-mix.wav', hz, (round(v * SCALE) for pair in zip(*pcm) for v in pair))
    print(f'PASS {hz} Hz, {len(SPEEDS)} speeds, {FRAMES} stereo frames per return, peak {max(peaks):.3g}')


def run(folder):
    with shared['vite']() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            for hz in (44100, 48000, 96000):
                check(folder, page, hz)
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    destination = parser.parse_args().output
    if destination:
        destination.mkdir()
        run(destination)
    else:
        with TemporaryDirectory() as temp:
            run(Path(temp))
