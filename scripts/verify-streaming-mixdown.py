"""Compare file-backed export to Web Audio with the real codec worker and OPFS.

Run after npm ci with Playwright and Chromium. --four-hours also verifies a
generated RF64 mix with a checking sink, without a multi-GiB disk write.
"""
import argparse
import os
from pathlib import Path
import runpy

from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--four-hours', action='store_true')
    args = parser.parse_args()
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            page.evaluate("async () => {window.mix = await import('/scripts/render-streaming-mixdown.mjs')}")
            for rate in [44100, 48000, 96000]:
                result = page.evaluate('hz => mix.compare(hz)', rate)
                print('OPFS vs Web Audio', result, flush=True)
                assert result['peak'] < 1e-5, result
            if args.four_hours:
                print('RF64', page.evaluate('() => mix.stress()'), flush=True)
        finally:
            browser.close()


if __name__ == '__main__':
    run()
