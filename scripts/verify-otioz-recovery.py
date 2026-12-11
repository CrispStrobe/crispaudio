"""Check the built PWA's near-limit OTIOZ import, autosave, reload and return.

Pass Native-Near-limit.otioz from verify-otioz.py --native ... --output ...
or its matching Near-limit.otioz. For linked recovery pass an audio-only
OTIOZ above 64 MiB with two or more original members and no speed clips.
The 30-second autosave timer runs normally.
"""
import argparse
from functools import partial
import hashlib
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread
import zipfile

import opentimelineio as otio
from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[1] / 'dist'
FRAMES = (1 << 23) - 4099

# Observe only byte counts. Keep transfers, scheduling and IndexedDB unchanged.
OBSERVE = """localStorage.setItem('i18nextLng', 'en');
window.wavTransfers = [];
const send = Worker.prototype.postMessage;
Worker.prototype.postMessage = function(job, ...args) {
  if (job?.type === 'wav') {
    wavTransfers.push(job.channelData.reduce((n, c) => n + c.byteLength, 0));
  } else if (job?.type === 'float-block') {
    wavTransfers.push(job.pcm.byteLength);
  }
  return send.call(this, job, ...args);
};"""

# Read the durable snapshot after publication. Only this independent hash
# check materializes the entire stored WAV in the page.
RECOVERY_HASH = """async () => {
  const wait = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const db = await wait(indexedDB.open('crispaudio-recovery'));
  try {
    const get = (store, key) => wait(db.transaction(store).objectStore(store).get(key));
    const snap = await get('snapshot', 'latest');
    if (snap.sources.length !== 1) throw Error('Unexpected number of recovered sources');
    const wav = await get('audio', snap.sources[0].mediaId ?? snap.sources[0].id);
    const hash = await crypto.subtle.digest('SHA-256', await wav.arrayBuffer());
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  } finally {
    db.close();
  }
}"""


def inspect(path):
    edit = otio.adapters.read_from_file(str(path), adapter_name='otioz')
    clip, = edit.find_clips()
    with zipfile.ZipFile(path) as archive, archive.open('media/0001.wav') as wav:
        digest = hashlib.file_digest(wav, 'sha256').hexdigest()
    return digest, clip.source_range, clip.media_reference.available_range


def verify(browser, url, path):
    expected = inspect(path)
    page = browser.new_page(locale='en-US', viewport={'width': 1320, 'height': 920})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(OBSERVE)
    page.goto(url)
    page.get_by_role('button', name='File', exact=True).first.click()
    page.get_by_text('Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Timeline exchange', exact=True)

    def button(name):
        return panel.get_by_role('button', name=name, exact=True)

    def save_and_compare():
        button('Review cut exchange').click()
        panel.get_by_role('combobox').select_option('otioz2')
        approve = panel.get_by_role('checkbox', name='Include the complete')
        approve.wait_for()
        assert not approve.is_checked() and button('Save OTIOZ archive').is_disabled()
        approve.check()
        with page.expect_download() as saved:
            button('Save OTIOZ archive').click()
        assert inspect(saved.value.path()) == expected

    with page.expect_file_chooser() as picker:
        button('Import OTIOZ audio').click()
    picker.value.set_files(path)
    panel.get_by_text('media/0001.wav', exact=True).wait_for()
    button('Add as new tracks').click()
    panel.get_by_text('Tracks added.').wait_for()
    save_and_compare()
    page.wait_for_function("localStorage.getItem('crispaudio-recovery-ready') === '1'", timeout=70000)
    sizes = page.evaluate('window.wavTransfers')
    assert sum(sizes) == 2 * FRAMES * 8, sizes  # One download and one recovery WAV.
    assert min(sizes) > 0 and max(sizes) <= 1024 * 1024, max(sizes)
    assert page.evaluate(RECOVERY_HASH) == expected[0]
    # Drop the original File, project state and decoded channels. Exercise
    # actual recovery from the workspace, then verify the new export.
    page.reload()
    page.get_by_role('button', name='View', exact=True).first.click()
    page.get_by_text('Show / Hide Workspace', exact=True).first.click()
    page.evaluate("""() => {
      window.recoveryReads = [];
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function() {
        recoveryReads.push(this.size);
        return read.call(this);
      };
    }""")
    page.get_by_role('button', name='Recover last arrangement', exact=True).click()
    page.locator('[data-track-header][data-track-index="0"]').wait_for()
    reads = page.evaluate('window.recoveryReads')
    assert sum(reads) >= FRAMES * 8 and 0 < max(reads) <= 1024 * 1024, reads
    page.get_by_role('button', name='File', exact=True).first.click()
    page.get_by_text('Delivery…', exact=True).first.click()
    save_and_compare()
    second = page.evaluate('window.wavTransfers')
    assert sum(second) == FRAMES * 8 and max(second) <= 1024 * 1024, second
    assert not errors, errors
    print('PASS IndexedDB reload and repeat export,', len(reads), 'Blob reads, largest', max(reads), 'bytes')
    print('PASS production OTIOZ import, Apply, download and IndexedDB recovery',
          browser.version, len(sizes), 'blocks, largest', max(sizes), 'bytes, SHA-256', expected[0])


def verify_linked(browser, url, path):
    with zipfile.ZipFile(path) as archive:
        names = sorted(n for n in archive.namelist() if n.startswith('media/'))
    assert len(names) >= 2
    page = browser.new_page(locale='en-US', viewport={'width': 1320, 'height': 920})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(OBSERVE + """
      window.largestSlice = 0;
      const slice = File.prototype.slice;
      File.prototype.slice = function(first, end, ...args) {
        largestSlice = Math.max(largestSlice, end - first);
        return slice.call(this, first, end, ...args);
      };""")
    page.goto(url)

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    def check():
        page.locator('[data-track-header][data-track-index="0"]').wait_for(timeout=240000)
        with page.expect_download() as download:
            button('Save project').click()
        raw = download.value.path().read_text()
        doc = json.loads(raw)
        assert doc['version'] == 6 and path.name not in raw
        assert sorted(s['pcmLink']['otiozMember'] for s in doc['sources']) == names
        assert not any('path' in s or 'wav' in s for s in doc['sources'])
        largest = page.evaluate('largestSlice')
        assert 0 < largest <= 1048576 and not page.evaluate('wavTransfers')
        print('PASS saved archive links', len(names), 'members, largest slice', largest, flush=True)
        return doc['sources']

    button('File').click()
    page.get_by_text('Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Timeline exchange', exact=True)
    with page.expect_file_chooser() as picker:
        panel.get_by_role('button', name='Import OTIOZ audio', exact=True).click()
    picker.value.set_files(path)
    panel.get_by_text('The project will link to the recordings', exact=False).wait_for(timeout=240000)
    panel.get_by_role('button', name='Add as new tracks', exact=True).click()
    panel.get_by_text('Tracks added.').wait_for()
    page.keyboard.press('Escape')
    sources = check()
    page.wait_for_function("localStorage.getItem('crispaudio-recovery-ready') === '1'", timeout=70000)
    assert not page.evaluate('wavTransfers')
    page.reload()
    button('View').click()
    page.get_by_text('Show / Hide Workspace', exact=True).first.click()
    button('Recover last arrangement').click()
    page.get_by_label('Select the original OTIOZ archive').set_input_files(path)
    assert check() == sources
    assert not errors, errors
    print('PASS production linked import, save, autosave, reload and single-selection recovery', browser.version)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    if not (DIST / 'index.html').is_file():
        parser.error('Build the PWA first')
    handler = partial(SimpleHTTPRequestHandler, directory=str(DIST))
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),
                                     args=['--disable-gpu', '--disable-dev-shm-usage'])
        try:
            check = verify_linked if args.archive.stat().st_size > 64 * 1024**2 else verify
            check(browser, f'http://127.0.0.1:{server.server_port}/', args.archive.resolve())
        finally:
            browser.close()
            server.shutdown()
