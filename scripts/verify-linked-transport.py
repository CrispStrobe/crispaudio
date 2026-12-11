"""Exercise the React transport with no display frames and real Web Audio.

Run after npm ci with Python Playwright and Chromium on a sparse filesystem.
Four synthetic four-hour RF64 files contain short impulses and sparse silence.
"""
import os
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('verify-pcm-regions.py')))
vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def run():
    rate = support['RATE']
    positions = [(i * 1877 % 14394) * rate + 37 * i for i in range(24)] + [(14400 - 3) * rate]
    deps = ('react', 'react-dom/client', 'react-i18next')
    with TemporaryDirectory() as temp, vite(include=deps) as url, sync_playwright() as pw:
        paths = []
        for k in range(4):
            path = Path(temp) / f'Microphone-{k}.wav'
            header = support['fixture'](path, 14400)
            with path.open('r+b') as out:
                for i, frame in enumerate(positions):
                    out.seek(header + frame * 8)
                    out.write(struct.pack('<ff', (i + 1) / 32, -(k + 1) / 8))
            paths.append(path)
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),
                                     args=['--autoplay-policy=no-user-gesture-required'])
        try:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route(url, lambda route: route.fulfill(content_type='text/html',
                       body='<!doctype html><input type="file" multiple><main></main>'))
            page.goto(url)
            page.set_input_files('input', paths)
            page.evaluate("""async () => {window.test = await import('/scripts/render-linked-transport.mjs')}""")
            print('PASS linked transport', page.evaluate('positions => test.run(positions)', positions), flush=True)
            # Unlink only after the queue is primed. A later cache miss must
            # stop the graph even though display callbacks are still disabled.
            paths[2].unlink()
            print('PASS removed recording', page.evaluate('() => test.afterRemoval()'), flush=True)
            assert not errors, errors
        finally:
            browser.close()


if __name__ == '__main__':
    run()
