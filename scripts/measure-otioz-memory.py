"""Sample Linux Chromium process memory in isolated OTIOZ phases.

Use the same dependencies as verify-otioz.py. Run from the repository root.
Each JSON line describes a fresh browser. This is an observation, not a cap.
"""
import argparse
import json
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic

from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']

# Measure the real download and the desktop stream producer separately. A
# discard sink deliberately excludes Tauri IPC, file I/O and the browser Blob.
DOWNLOAD = """async () => {
  const blob = await plan.build(new AbortController().signal);
  if (plan.size !== blob.size) throw Error('Wrong archive size');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'Memory.otioz';
  a.click();
  return {size: blob.size};
}"""
STREAM = """async () => {
  let end = 0, writes = 0, patches = 0, maxBlock = 0;
  await plan.stream(new AbortController().signal, async (kind, offset, bytes) => {
    if (!bytes.length || bytes.length > 1048576) throw Error('Invalid block size');
    maxBlock = Math.max(maxBlock, bytes.length);
    writes++;
    if (kind === 'crc') {
      if (bytes.length !== 4 || offset + 4 > end) throw Error('Invalid CRC patch');
      patches++;
    } else {
      if (offset !== end) throw Error('Unexpected offset');
      end += bytes.length;
    }
  });
  if (end !== plan.size || patches !== 3) throw Error('Incomplete output');
  return {size: end, writes, maxBlock};
}"""


def process_ids(cdp):
    info = cdp.send('SystemInfo.getProcessInfo')['processInfo']
    if not {'browser', 'renderer'} <= {proc['type'] for proc in info}:
        raise RuntimeError('Chromium process list is incomplete')
    return {proc['id'] for proc in info}


def pss(pids):
    # Count shared mappings proportionally instead of summing RSS.
    total = 0
    for pid in pids:
        with Path(f'/proc/{pid}/smaps_rollup').open() as rollup:
            total += next(int(row.split()[1]) for row in rollup if row.startswith('Pss:'))
    return total


def measure(browser, url, phase, frames, path):
    page = browser.new_page()
    page.route(url, lambda route: route.fulfill(content_type='text/html', body='<input type="file">'))
    page.goto(url)
    page.evaluate("async () => { window.probe = await import('/scripts/render-otioz.mjs'); }")
    cdp = browser.new_browser_cdp_session()
    pids = process_ids(cdp)
    idle = pss(pids)
    if phase == 'import':
        page.set_input_files('input', path)
    else:
        page.evaluate('n => { window.plan = probe.nearLimitPlan(n); }', frames)
    ready = pss(pids)
    samples = [ready]
    stopped = Event()
    errors = []

    def sample():
        try:
            while not stopped.wait(.01):
                samples.append(pss(pids))
        except Exception as error:
            errors.append(error)

    thread = Thread(target=sample)
    start = monotonic()
    thread.start()
    try:
        if phase == 'download':
            with page.expect_download() as pending:
                result = page.evaluate(DOWNLOAD)
            pending.value.save_as(path)
        elif phase == 'stream':
            result = page.evaluate(STREAM)
        else:
            result = page.evaluate("n => probe.nearLimit({phase:'import', frames:n})", frames)
    finally:
        stopped.set()
        thread.join()
    elapsed = monotonic() - start
    samples.append(pss(pids))
    if errors:
        raise errors[0]
    if process_ids(cdp) != pids or len(samples) < 3:
        raise RuntimeError('Unstable process list or no sample during transfer')
    if result['size'] != path.stat().st_size or not frames * 8 < result['size'] <= 64 << 20:
        raise RuntimeError('Archive size differs from the downloaded file')
    return dict(chromium=browser.version, phase=phase, frames=frames, processes=len(pids),
                idleKiB=idle, readyKiB=ready, peakKiB=max(samples), deltaKiB=max(samples) - ready,
                elapsedMs=round(elapsed * 1000), samples=len(samples), **result)


def run(repeats):
    with vite() as url, sync_playwright() as pw, TemporaryDirectory() as tmp:
        for trial in range(1, repeats + 1):
            for mib in (8, 32, 64):
                frames = (mib << 17) - 4099
                archive = Path(tmp) / 'Memory.otioz'
                for phase in ('download', 'stream', 'import'):
                    browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
                    try:
                        row = measure(browser, url, phase, frames, archive)
                        print(json.dumps(dict(trial=trial, **row)), flush=True)
                    finally:
                        browser.close()
                archive.unlink()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repeats', type=int, default=1)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('--repeats must be positive')
    run(args.repeats)
