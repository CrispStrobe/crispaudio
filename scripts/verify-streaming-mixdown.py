"""Compare file-backed export to Web Audio with the real codec worker and OPFS.

Run after npm ci with Playwright and Chromium. --four-hours also verifies a
generated RF64 mix with a checking sink, without a multi-GiB disk write.
"""
import argparse
import base64
import json
import subprocess
from tempfile import TemporaryDirectory
import os
from pathlib import Path
import runpy

from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--four-hours', action='store_true')
    parser.add_argument('--native', type=Path, help='Replay the routed mix via the Rust publication example')
    args = parser.parse_args()

    def replay(data, records):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'mix.wav'
            out = path.with_name('published.wav')
            path.write_bytes(base64.b64decode(data, validate=True))
            trace = dict(input=str(path), output=str(out), records=records)
            assert len(records) == 3 and records[0] == ['wav', 0, 32768 * 8 + 56]
            subprocess.run([args.native], input=json.dumps(trace).encode(), check=True)
            assert path.read_bytes() == out.read_bytes()
            print('PASS native WAV replay', out.stat().st_size, 'bytes', flush=True)

    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            if args.native:
                page.expose_function('replayWav', replay)
            page.goto(url)
            page.evaluate("async () => {window.mix = await import('/scripts/render-streaming-mixdown.mjs')}")
            for profile in ['direct', 'routed']:
                for rate in [44100, 48000, 96000]:
                    result = page.evaluate('args => mix.compare(...args)', [rate, profile])
                    print('OPFS vs Web Audio', result, flush=True)
                    assert result['peak'] < 1e-5, result
            if args.four_hours:
                print('RF64', page.evaluate('() => mix.stress()'), flush=True)
        finally:
            browser.close()


if __name__ == '__main__':
    run()
