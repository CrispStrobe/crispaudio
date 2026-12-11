#!/usr/bin/env python3
"""Check WAV overview generation and durable peak reuse in Chromium.

Run after npm ci with Playwright and Chromium. Default duration is 10 minutes.
Pass --minutes 240 for a 5.15 GiB RF64 fixture. The temporary file is sparse
on supporting filesystems. Every pass still reads all audio bytes.
"""
import argparse
import json
import math
import os
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']
RATE = 48000
BLOCK = 131072

# Count real File reads and PCM copies. Each pass uses a new page, so only
# IndexedDB can supply saved peaks. Compare all 8,000 bins to known impulses.
PROBE = """async middle => {
  const {inspectPcmWav} = await import('/src/lib/pcmWav.ts');
  const {pcmPeaks} = await import('/src/lib/pcmPeaks.ts');
  const signal = new AbortController().signal;
  const file = document.querySelector('input').files[0];
  file.arrayBuffer = () => {throw Error('Whole-file read');};
  const source = await inspectPcmWav(file, signal);
  const slice = file.slice.bind(file);
  let bytes = 0, reads = 0, maxRead = 0, copies = 0, scratch;
  file.slice = (from, to) => {
    if (from !== 80 + bytes || to <= from || to - from > 1048576) throw Error('Invalid PCM read');
    bytes += to - from;
    maxRead = Math.max(maxRead, to - from);
    reads++;
    return slice(from, to);
  };
  const read = source.readBlock;
  source.readBlock = async (...args) => {
    const raw = await read(...args);
    return {...raw, copy(planes, offset) {
      scratch ??= planes;
      if (scratch !== planes) throw Error('New planar allocation');
      copies++;
      raw.copy(planes, offset);
    }};
  };
  const start = performance.now();
  let fraction = 0, previews = 0;
  const peaks = await pcmPeaks(source, signal, (preview, progress) => {
    if (progress <= fraction || progress > 1 || preview.max[0] !== .5) throw Error('Invalid preview');
    fraction = progress;
    previews++;
  }, true);
  const elapsedMs = Math.round(performance.now() - start);
  if (fraction !== 1 || previews < 2 || peaks.min.length !== 8000 || peaks.max.length !== 8000)
    throw Error('Incomplete overview');
  for (let i = 0; i < 8000; i++) {
    if (peaks.max[i] !== (i === 0 ? .5 : i === 7999 ? 1.5 : 0) ||
        peaks.min[i] !== (i === 4000 ? middle : 0)) throw Error('Wrong bin ' + i);
  }
  const wait = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const db = await wait(indexedDB.open('crispaudio-pcm-peaks'));
  const entries = await wait(db.transaction('peaks').objectStore('peaks').getAll());
  db.close();
  if (entries.length !== 1) throw Error('Unexpected peak cache size');
  return {bytes, reads, maxRead, copies, previews, elapsedMs, cacheBytes: entries[0].data.byteLength};
}"""


def fixture(path, frames):
    data = frames * 8
    with path.open('wb') as wav:
        wav.write(b'RF64' + b'\xff' * 4 + b'WAVEds64')
        wav.write(struct.pack('<IQQQI', 28, data + 72, data, frames, 0))
        wav.write(b'fmt ' + struct.pack('<IHHIIHH', 16, 3, 2, RATE, RATE * 8, 8, 32))
        wav.write(b'data' + b'\xff' * 4)
        assert wav.tell() == 80
        for frame, value in [(0, .5), (frames // 2, -2), (frames - 1, 1.5)]:
            wav.seek(80 + frame * 8)
            wav.write(struct.pack('<ff', value, 19))  # The overview must ignore channel one.


def verify(browser, url, path, minutes):
    frames = minutes * 60 * RATE
    blocks = math.ceil(frames / BLOCK)
    fixture(path, frames)
    context = browser.new_context()
    for phase, copies in [('cold', blocks), ('warm', 0), ('edited', 1)]:
        if phase == 'edited':
            stamp = path.stat()
            with path.open('r+b') as wav:
                wav.seek(80 + (frames // 2) * 8)
                wav.write(struct.pack('<f', -4))
            os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        page = context.new_page()
        page.route(url, lambda route: route.fulfill(content_type='text/html', body='<input type="file">'))
        page.goto(url)
        page.set_input_files('input', path)
        result = page.evaluate(PROBE, -4 if phase == 'edited' else -2)
        page.close()
        assert result['bytes'] == frames * 8 and result['reads'] == blocks and result['maxRead'] == 1 << 20
        assert result['copies'] == copies and 0 < result['cacheBytes'] <= 1 << 20, result
        print(json.dumps(dict(chromium=browser.version, phase=phase, minutes=minutes, **result)), flush=True)
    context.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--minutes', type=int, choices=[10, 30, 60, 120, 240], default=10)
    args = parser.parse_args()
    with vite() as url, sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            verify(browser, url, Path(tmp) / 'Overview.wav', args.minutes)
        finally:
            browser.close()
