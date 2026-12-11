#!/usr/bin/env python3
"""Compare Chromium clip fades with an independent integer-frame reference.

Run with the same dependencies as verify-level-renders.py. Exercise full
mixes and direct mid-fade starts before and after both OTIOZ round trips.
"""
import base64
import math
import os
from pathlib import Path
import runpy
import struct

from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']
LIMIT = 1e-5


def amplitude(curve, elapsed, length):
    if elapsed >= length:
        return 1
    x = elapsed / length
    if curve == 'exponential':
        return math.expm1(6 * x) / math.expm1(6)
    if curve == 'scurve':
        return 3 * x**2 - 2 * x**3
    assert curve == 'linear'
    return x


def fixture(hz):
    # Clip length, fade-in and fade-out in ms. Convert to whole samples
    # before creating the edit, including at 44.1 kHz.
    clips, windows = [], []
    reference = [0.] * 31
    for name, duration, head, tail, left, right in [
            ('short exponential', 12, 1, 8, 'exponential', 'scurve'),
            ('short S', 12, 1, 8, 'scurve', 'exponential'),
            ('mixed overlap', 9, 7, 6, 'scurve', 'exponential'),
            ('linear overlap', 9, 7, 6, 'linear', 'linear'),
            ('long exponential', 240, 80, 120, 'exponential', 'exponential'),
            ('long S', 240, 120, 80, 'scurve', 'scurve'),
            ('long overlap', 144, 120, 80, 'exponential', 'scurve')]:
        count, a, b = [round(ms * hz / 1000) for ms in (duration, head, tail)]
        start = len(reference)
        windows.append((name, start, start + count))
        clips.append(dict(id=str(len(clips)), name=name, trackId='track', sourceId='src', sourceOffset=0,
                          gain=1, effects=[], startTime=start / hz, duration=count / hz,
                          fadeInCurve=left, fadeOutCurve=right, fadeInDuration=a / hz, fadeOutDuration=b / hz))
        reference.extend(amplitude(left, i, a) * amplitude(right, count - i, b) for i in range(count))
        reference.extend([0.] * 13)
    project = dict(id='p', name='Fades', sampleRate=hz, frameRate=25, duration=len(reference) / hz,
                   minimumDuration=len(reference) / hz, masterEffects=[],
                   tracks=[dict(id='track', name='Stereo', muted=False, solo=False,
                                pan=0, volume=1, segments=clips)])
    ranges = [(0, len(reference))]
    # Seek into a short rise, both sides of an overlap and a longer fall.
    for index, ms in [(0, .5), (2, 5), (4, 170), (6, 93)]:
        _, start, end = windows[index]
        ranges.append((start + round(ms * hz / 1000), end))
    return dict(project=project, ranges=ranges, frames=len(reference)), reference, windows


def check(page, hz):
    payload, reference, windows = fixture(hz)
    results = page.evaluate("async input => (await import('/scripts/render-fade-curves.mjs')).exchange(input)",
                            payload)
    assert set(results) == {'original', 'Clip.1', 'Clip.2'}
    peaks = {}
    maximum = 0.
    for mode, renders in results.items():
        worst = (0., 0, 0, 0)
        for (start, end), pcm in zip(payload['ranges'], renders, strict=True):
            for ch, (encoded, level) in enumerate(zip(pcm, [.25, -.5], strict=True)):
                data = struct.unpack(f'<{end-start}f', base64.b64decode(encoded, validate=True))
                assert all(map(math.isfinite, data))
                errors = [abs(sample - level * reference[i]) for i, sample in enumerate(data, start)]
                peak = max(errors)
                worst = max(worst, (peak, start, ch, start + errors.index(peak)))
                for name, first, last in windows:
                    if first < end and last > start:
                        key = name + (' resume' if start else '')
                        value = max(errors[max(first - start, 0):last - start])
                        peaks[key] = max(peaks.get(key, 0), value)
        maximum = max(maximum, worst[0])  # Include silence between cuts.
        print(f'{hz} Hz {mode}, peak {worst[0]:.4g} at frame {worst[3]}, channel {worst[2]}, start {worst[1]}')
    if maximum >= LIMIT:
        print(', '.join(f'{name} {value:.4g}' for name, value in peaks.items()), flush=True)
    frames = sum(end - start for start, end in payload['ranges'])
    return maximum, len(results) * len(payload['ranges']), len(results) * frames


def run():
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            checks = [check(page, hz) for hz in (44100, 48000, 96000)]
            peak = max(p for p, _, _ in checks)
            count = sum(n for _, n, _ in checks)
            frames = sum(n for _, _, n in checks)
            assert peak < LIMIT, (peak, LIMIT)
            print(f'PASS {count} renders, {frames} stereo frames, maximum absolute error {peak:.4g}')
        finally:
            browser.close()


if __name__ == '__main__':
    run()
