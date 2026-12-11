"""Exercise file-backed audition, insertion, Undo and OTIOZ delivery in the built PWA.

Run after npm run build. Requires Playwright, Chromium and sparse-file support.
The files have real PCM at the selection and sparse silence elsewhere. No file
is sent over HTTP. Linux /proc memory samples include browser and renderers.
"""
import argparse
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import struct
import wave
from tempfile import TemporaryDirectory
from threading import Event, Thread
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[1] / 'dist'
RATE = 48000
SECONDS = 4
STRIDE = 8
PCM = b''.join(struct.pack('<ff', (i % 251 - 125) / 256, (i % 127 - 63) / 128)
               for i in range(SECONDS * RATE))

OBSERVE = """localStorage.setItem('i18nextLng', 'en');
window.reads = [];
window.voices = [];
const slice = File.prototype.slice;
File.prototype.slice = function(a, b, ...args) {
  reads.push([a,b]);
  return slice.call(this, a, b, ...args);
};
const start = AudioBufferSourceNode.prototype.start;
AudioBufferSourceNode.prototype.start = function(at, ...args) {
  const b = this.buffer;
  if (b) voices.push([b.length, b.sampleRate, at, b.getChannelData(0)[0], b.getChannelData(1)[b.length-1]]);
  return start.call(this, at, ...args);
};"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def fixture(path, seconds):
    frames = RATE * seconds
    size = frames * STRIDE
    fmt = struct.pack('<4sIHHIIHH', b'fmt ', 16, 3, 2, RATE, RATE * STRIDE, STRIDE, 32)
    if size + 48 > 0xffffffff:
        head = struct.pack('<4sI4s4sIQQQI', b'RF64', 0xffffffff, b'WAVE', b'ds64', 28, size + 84, size, frames, 0)
        data = 0xffffffff
    else:
        head = struct.pack('<4sI4s', b'RIFF', size + 48, b'WAVE')
        data = size
    header = head + fmt + struct.pack('<4sII4sI', b'fact', 4, frames, b'data', data)
    with path.open('wb') as output:
        output.write(header)
        output.seek(len(header) + size - len(PCM))
        output.write(PCM)
    return len(header)


def pss(pids):
    total = 0
    for pid in pids:
        lines = Path(f'/proc/{pid}/smaps_rollup').read_text().splitlines()
        total += next(int(row.split()[1]) for row in lines if row.startswith('Pss:'))
    return total


def export(page):
    page.get_by_role('button', name='File', exact=True).first.click()
    page.get_by_text('Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Timeline exchange', exact=True)
    panel.get_by_role('button', name='Review cut exchange').click()
    panel.get_by_role('combobox').select_option('otioz2')
    panel.get_by_role('checkbox', name='Include the complete').check()
    with page.expect_download() as download:
        panel.get_by_role('button', name='Save OTIOZ archive').click()
    with ZipFile(download.value.path()) as archive:
        assert archive.namelist() == ['version.txt', 'content.otio', 'media/0001.wav']
        wav = archive.read('media/0001.wav')
        assert wav[:4] == b'RIFF' and wav[56:] == PCM
        assert struct.unpack_from('<I', wav, 24)[0] == RATE


def visible_selection(panel):
    assert panel.locator('[data-pcm-selection]').evaluate("""marker => {
        const rect = marker.getBoundingClientRect(), parent = marker.parentNode.getBoundingClientRect();
        return Math.min(rect.right, parent.right) - Math.max(rect.left, parent.left) >= 1.95;
    }""")


def german_mono(browser, url, path):
    # Write every frame at 16 kHz, varying the level over the four hours.
    # The final three seconds use a distinct signal to expose timing errors.
    rate = 16000
    pattern = b''.join(struct.pack('<h', (i % 79 - 39) * 128) for i in range(rate))
    quiet = b''.join(struct.pack('<h', (i % 79 - 39) * 32) for i in range(rate))
    final = b''.join(struct.pack('<h', (i % 131 - 65) * 256) for i in range(3 * rate))
    with wave.open(str(path), 'wb') as wav:
        wav.setparams((1, 2, rate, 14400 * rate, 'NONE', ''))
        for i in range(14400 - 3):
            wav.writeframesraw(quiet if (i // 600) % 2 else pattern)
        wav.writeframesraw(final)
    page = browser.new_page(locale='de-DE', viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script("""localStorage.setItem('i18nextLng', 'de');
      window.samples = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function(...args) {
        if (this.buffer) samples.push(...this.buffer.getChannelData(0));
        return start.apply(this, args);
      };""")
    page.goto(url)

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    button('Audio importieren').tap()
    with page.expect_file_chooser() as picker:
        button('WAV oder RF64 durchsuchen').tap()
    picker.value.set_files(path)
    panel = page.get_by_role('region', name='WAV oder RF64 durchsuchen')
    panel.get_by_label('Ende (exklusiv)').fill('04:00:00')
    panel.get_by_label('Anfang').fill('03:59:57')
    button('Wellenform berechnen und zwischenspeichern').tap()
    panel.get_by_role('progressbar').wait_for(state='hidden', timeout=90000)
    assert not panel.get_by_role('alert').count()
    assert panel.evaluate('e => e.scrollWidth <= e.clientWidth')
    visible_selection(panel)
    button('Auswahl vorhören').tap()
    page.wait_for_function('samples.length === 48000')
    assert page.evaluate('samples') == [v / 32768 for v, in struct.iter_unpack('<h', final)]
    button('Auswahl einfügen').tap()
    page.locator('[data-track-header][data-track-index="0"]').wait_for()
    assert not errors, errors
    print('PASS German 390 px selection, 4 h of dense PCM16, full scan and 48000 preview samples')


def verify(browser, url, path, minutes, measure, recover):
    seconds = 60 * minutes
    header = fixture(path, seconds)
    page = browser.new_page(locale='en-US', viewport={'width': 1320, 'height': 920})
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(OBSERVE)
    page.goto(url)

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    button('Import Audio').click()
    cdp = browser.new_browser_cdp_session()

    # Refresh after playback starts to include Chromium's audio process.
    def processes():
        info = cdp.send('SystemInfo.getProcessInfo')['processInfo']
        assert {'browser', 'renderer'} <= {proc['type'] for proc in info}
        return {proc['id'] for proc in info}

    pids = processes()
    samples = []
    missed = 0
    stopped = Event()

    def sample():
        nonlocal missed
        try:
            while not stopped.is_set():
                try:
                    samples.append(pss(pids))
                except (FileNotFoundError, ProcessLookupError):
                    # Never count a partial set if a utility process exited.
                    missed += 1
                stopped.wait(.025)
        except Exception as error:
            errors.append(str(error))

    worker = Thread(target=sample)
    if measure:
        worker.start()
    try:
        # Exercise both the explicit browser and default large single-WAV path.
        with page.expect_file_chooser() as picker:
            button('Continue / choose files' if minutes == 240 else 'Browse WAV or RF64').click()
        picker.value.set_files(path)
        panel = page.get_by_role('region', name='Browse WAV or RF64')
        panel.get_by_text('48000 Hz', exact=False).wait_for()
        assert all(b <= header for _, b in page.evaluate('reads'))
        panel.get_by_label('End (exclusive)').fill(str(seconds))
        assert button('Insert selection').is_disabled() and button('Preview selection').is_enabled()
        panel.get_by_role('textbox', name='Start', exact=True).fill(str(seconds - SECONDS))
        visible_selection(panel)
        button('Preview selection').click()
        page.wait_for_function('voices.length >= 1')
        for _ in range(120):
            pids = processes()
            if button('Insert selection').is_visible():
                break
            page.wait_for_timeout(100)
        button('Insert selection').wait_for()
        pids = processes()
        voices = page.evaluate('voices')
        assert len(voices) == SECONDS, voices
        for i, (length, rate, at, left, right) in enumerate(voices):
            assert length == rate == RATE and abs(at - voices[0][2] - i) < 1e-8
            assert left == struct.unpack_from('<f', PCM, i * RATE * STRIDE)[0]
            assert right == struct.unpack_from('<f', PCM, (i + 1) * RATE * STRIDE - 4)[0]
        reads = page.evaluate('reads')
        assert max(b - a for a, b in reads) <= 1048576
        assert sum(b - a for a, b in reads) <= len(PCM) + 1048576 + header
        assert reads[-1][1] == path.stat().st_size
        button('Insert selection').click()
        panel.wait_for(state='hidden')
        assert reads == page.evaluate('reads'), 'Preview pages were read again'
        button('Undo').click()
        page.get_by_text('No tracks', exact=True).wait_for()
        button('Redo').click()
        page.get_by_text('No tracks', exact=True).wait_for(state='hidden')
    finally:
        stopped.set()
        if worker.ident is not None:
            worker.join()
    if worker.ident is not None:
        assert len(samples) >= 10, (len(samples), missed, errors, pids)
        pids = processes()
        samples.append(pss(pids))
    # Release the source before export. An inserted excerpt must be portable.
    size = path.stat().st_size
    path.unlink()
    export(page)
    if recover:
        page.wait_for_function("localStorage.getItem('crispaudio-recovery-ready') === '1'", timeout=70000)
        page.reload()
        button('View').click()
        page.get_by_text('Show / Hide Workspace', exact=True).first.click()
        button('Recover last arrangement').click()
        page.locator('[data-track-header][data-track-index="0"]').wait_for()
        assert not page.evaluate('reads')
        export(page)
    assert not errors, errors
    print(json.dumps(dict(minutes=minutes, chromium=browser.version, bytes=size,
                          readBytes=sum(b - a for a, b in reads), maxRead=max(b - a for a, b in reads),
                          sha256=sha256(PCM).hexdigest(), recovered=recover, samples=len(samples), missed=missed,
                          initialPssKiB=samples[0] if samples else None, peakPssKiB=max(samples, default=None))),
          flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--minutes', nargs='+', type=int, choices=[10, 30, 60, 120, 240],
                        default=[10, 30, 60, 120, 240])
    parser.add_argument('--pss', action='store_true', help='Sample Chromium memory on Linux')
    parser.add_argument('--recover', action='store_true', help='Wait for autosave and re-export after reload')
    parser.add_argument('--german-mono', action='store_true', help='Also test a dense 440 MiB WAV on a narrow screen')
    args = parser.parse_args()
    if not (DIST / 'index.html').is_file():
        parser.error('Build the PWA first')
    with TemporaryDirectory() as tmp, sync_playwright() as pw, ThreadingHTTPServer(
        ('127.0.0.1', 0), partial(Quiet, directory=str(DIST))
    ) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            for minutes in args.minutes:
                browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),
                                             args=['--disable-gpu', '--disable-dev-shm-usage'])
                try:
                    url = f'http://127.0.0.1:{server.server_port}/'
                    verify(browser, url, Path(tmp) / 'Recording.wav', minutes, args.pss, args.recover)
                    if args.german_mono and minutes == args.minutes[-1]:
                        german_mono(browser, url, Path(tmp) / 'Aufnahme.wav')
                finally:
                    browser.close()
        finally:
            server.shutdown()
