#!/usr/bin/env python3
"""Check real offline Web Audio renders against independent integer-frame equations.

Run after npm ci with Playwright and Chromium. No physical audio device or
vendor editor is needed. --output NEW_DIRECTORY retains synthetic WAVs,
writer outputs and expected mixes for a separate editor acceptance pass.
"""
import argparse
import base64
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
import struct
import shutil
import subprocess
from tempfile import TemporaryDirectory
import wave

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SCALE = 1 << 23
SERVER = """
import {createServer} from 'vite';
const server = await createServer({configFile:false, logLevel:'error',
  server:{host:'127.0.0.1',port:0,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true,include:JSON.parse(process.argv[1] ?? '[]')}});
await server.listen();
console.log(server.resolvedUrls.local[0]);
process.stdin.resume();
process.stdin.on('end', async () => {await server.close();process.exit(0)});
"""


@contextmanager
def vite(*, include=()):
    with subprocess.Popen(['node', '--input-type=module', '-e', SERVER, json.dumps(include)], cwd=ROOT,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        try:
            url = process.stdout.readline().strip()
            assert url.startswith('http://127.0.0.1:'), url
            yield url
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()


def put(path, hz, samples):
    with wave.open(str(path), 'wb') as out:
        out.setparams((2, 3, hz, 0, 'NONE', ''))
        out.writeframes(b''.join(n.to_bytes(3, 'little', signed=True) for n in samples))


def fixture(hz):
    # All record cuts fit the 25 fps grid. The first two ramps end between
    # picture frames and exercise a one-sample deviation from a common duration.
    clips = []
    for i, (start, offset, gain) in enumerate([(0, 10, .5), (12, 25, 1.5), (25, 0, 0), (38, 5, .75)]):
        clips.append(dict(id=str(i), name=['Quiet', 'Boost', 'Mute', 'Return'][i],
                          sourceId='src', trackId='track', gain=gain, effects=[], startTime=start/25,
                          sourceOffset=offset/25, duration=10/25, fadeInCurve='linear', fadeOutCurve='linear',
                          fadeInDuration=(hz//25 + 1)/hz if i == 0 else .08 if i == 3 else 0,
                          fadeOutDuration=(hz//10 - 1)/hz if i == 0 else .12 if i == 3 else 0))
    # The second step lands halfway through the last trimmed clip's
    # 80 ms fade-in. AAF must place its one-sample guard before the jump.
    lane = [dict(time=0, value=.5), dict(time=.2, value=1, curve='step'),
            dict(time=.6, value=.5), dict(time=1.4, value=1, curve='step'),
            dict(time=1.56, value=.375), dict(time=1.72, value=1)]
    return dict(id='p', name=f'Levels {hz}', frameRate=25, sampleRate=hz, duration=2,
                minimumDuration=2, masterEffects=[], tracks=[dict(id='track', name='Dialogue', muted=False,
                solo=False, volume=.8, automation=lane, pan=0, segments=clips)])


def reference(hz, source, profile):
    """Use half-open integer frames, linear amplitude and separate track controls."""
    data = [0.] * (4 * hz)
    for record, trim, multiplier, head, tail in [
            (0, 10, .5, hz//25 + 1, hz//10 - 1), (12, 25, 1.5, 0, 0),
            (25, 0, 0, 0, 0), (38, 5, .75, 2*hz//25, 3*hz//25)]:
        count = 10 * hz // 25
        for frame in range(count):
            at = record * hz // 25 + frame
            pos = trim * hz // 25 + frame
            gain = multiplier
            if profile != 'xmeml':
                if frame < head:
                    gain *= frame / head
                if count - frame < tail:
                    gain *= (count - frame) / tail
            if profile in ('otio', 'aaf', 'fcpxml-editable', 'xmeml-editable'):
                if at < hz//5:
                    envelope = .5 + .5 * at / (hz//5)
                elif 3*hz//5 <= at < 7*hz//5:
                    envelope = .5 + .5 * (at - 3*hz//5) / (4*hz//5)
                elif 39*hz//25 <= at < 43*hz//25:
                    envelope = .375 + .625 * (at - 39*hz//25) / (4*hz//25)
                else:
                    envelope = 1
                gain *= .8 * envelope
            for side in (0, 1):
                data[2 * at + side] = source[2 * pos + side] * gain / SCALE
    return data


def exchange_aaf(native, folder, edit, profile):
    # The bridge fixes all paths to synthetic inputs. Do not open locators
    # selected by JS. Require exact native readback before rendering.
    hz = edit['tracks'][0]['rate']
    assert hz in (44100, 48000, 96000)
    wav = folder / f'stereo-{hz}.wav'
    assert profile in ('aaf', 'combined')
    split = profile == 'combined'
    assert ('volume' in edit['tracks'][0]) != split
    linked = folder / f'{profile}-{hz}.aaf'
    data = json.dumps(edit).encode()
    subprocess.run([native, 'write', linked, wav], input=data, check=True, timeout=30)
    restored = json.loads(subprocess.check_output([native, 'read', linked], timeout=30))
    assert restored == edit
    # Supply a self-contained variant for external workstation checks.
    with TemporaryDirectory(dir=folder) as temp:
        package = Path(temp) / 'embedded'
        subprocess.run([native, 'embed', package, '0', 'split' if split else 'keep', wav], input=data,
                       stdout=subprocess.PIPE, check=True, timeout=30)
        variant = 'split' if split else 'embedded'
        shutil.move(str(package / 'edit.aaf'), folder / f'{variant}-{hz}.aaf')
    return restored


def publish_xml(folder, fmt, hz, timeline, originals, history, files):
    """Bind the synthetic plan to a fresh local folder, never to a supplied locator."""
    assert fmt in ('fcpxml', 'xmeml') and hz in (44100, 48000, 96000)
    root = folder / f'{fmt}-editable-{hz}'
    root.mkdir()
    (root / 'media').mkdir()
    assert len(files) == (1 if fmt == 'fcpxml' else 3)
    paths = []
    for i, encoded in enumerate(files, 1):
        path = root / 'media' / f'{i:04}.wav'
        data = base64.b64decode(encoded, validate=True)
        with path.open('xb') as out:
            out.write(data)
        assert path.read_bytes() == data
        with wave.open(str(path)) as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (hz, 2, 4)
            assert wav.getnframes() == (2 * hz if i == 1 else 10 * hz // 25)
        paths.append(str(path))
    suffix = 'xml' if fmt == 'xmeml' else 'fcpxml'
    for stem, document in [('Timeline', timeline), ('Originals', originals)]:
        assert 'file:///__CrispAudio_Package__/' in document
        text = document.replace('file:///__CrispAudio_Package__/', root.as_uri() + '/')
        (root / f'{stem}.{suffix}').write_text(text, encoding='utf-8')
    (root / 'processing.json').write_text(history, encoding='utf-8')
    return dict(text=(root / f'Timeline.{suffix}').read_text(encoding='utf-8'), paths=paths)


def check(folder, page, hz, native, xml):
    project = fixture(hz)
    # Unequal channels with a phase offset make a swapped side or one-sample
    # move observable. Use integer source values for the independent renderer.
    source = [round(SCALE * level * math.sin(math.tau * freq * n/hz + phase))
              for n in range(2 * hz) for freq, level, phase in [(440, .25, .2), (659, .18, 1.2)]]
    path = folder / f'stereo-{hz}.wav'
    if not xml:
        put(path, hz, source)
    results = page.evaluate("""async input => (await import('/scripts/render-levels.mjs')).exchange(input)""",
                            dict(project=project, name=path.name, linkedPath=str(path) if native else None, xml=xml,
                                 wav=base64.b64encode(path.read_bytes()).decode()))
    if xml:
        assert set(results) == {f'{xml}-editable'}
    else:
        assert len(results) == (8 if native else 6)
    evidence = []
    references = {}
    for key, result in results.items():
        packed = key.startswith('OTIOZ-')
        profile = 'otio' if packed or key.startswith('Clip.') else key
        if key == 'combined':
            profile = 'aaf'
        suffix = 'otioz' if packed else 'xml' if key == 'xmeml' else profile
        edit = folder / f'{key}-{hz}.{suffix}'
        recording = path
        if key.endswith('-editable'):
            package = folder / f'{key}-{hz}'
            recording = package / 'media/0001.wav'
            edit = package / ('Timeline.fcpxml' if key == 'fcpxml-editable' else 'Timeline.xml')
            assert edit.read_text(encoding='utf-8') == result['text']
        elif packed:
            edit.write_bytes(base64.b64decode(result['archive'], validate=True))
            assert result['pcm'] == results[key.removeprefix('OTIOZ-')]['pcm'], (key, hz)
        elif profile != 'aaf':
            edit.write_text(result['text'], encoding='utf-8')
        baseline = folder / f'{profile}-{hz}-reference.wav'
        if profile not in references:
            references[profile] = reference(hz, source, profile)
            put(baseline, hz, (round(v * SCALE) for v in references[profile]))
        expected = references[profile]
        errors = []
        for ch, data in enumerate(result['pcm']):
            samples = struct.unpack(f'<{2*hz}f', base64.b64decode(data))
            assert all(map(math.isfinite, samples))
            peak, frame = max((abs(v - expected[2*i + ch]), i) for i, v in enumerate(samples))
            errors.append(peak)
            assert peak < 1e-5, (key, hz, ch, peak, frame, samples[frame], expected[2*frame + ch])
        assert len(errors) == 2
        evidence.append(dict(edit=edit.relative_to(folder).as_posix(), reference=baseline.name, frames=2*hz,
                             source=recording.relative_to(folder).as_posix(),
                             peakAbsoluteError=errors, warnings=result['warnings']))
        print(f'PASS {key} {hz} Hz, {2*hz} stereo frames, peak error {max(errors):.3g}', flush=True)
    return evidence


def run(folder, native):
    folder = folder.resolve()
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            renders = []
            for hz in (44100, 48000, 96000):
                # Keep each selective folder's buffers separate from earlier
                # renders and OTIOZ archives, including the Playwright copies.
                for xml in (None, 'fcpxml', 'xmeml'):
                    page = browser.new_page()
                    if xml:
                        page.expose_function('publishXml', lambda *args: publish_xml(folder, *args))
                    elif native:
                        page.expose_function('exchangeAaf', lambda text, profile:
                                             exchange_aaf(native, folder, json.loads(text), profile))
                    page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
                    page.goto(url)
                    renders.extend(check(folder, page, hz, native, xml))
                    page.context.close()
            (folder / 'verification.json').write_text(json.dumps(dict(
                renderer='CrispAudio TimelineEngine, Chromium ' + browser.version, renders=renders),
                ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--native', type=Path, help='Also test the Rust AAF exchange executable')
    args = parser.parse_args()
    destination = args.output
    if destination:
        destination.mkdir()
        run(destination, args.native)
    else:
        with TemporaryDirectory() as temp:
            run(Path(temp), args.native)
