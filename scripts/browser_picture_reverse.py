"""Review ambiguous reverse picture ranges in the built English and German PWA.

No desktop bridge is simulated: picture rendering stays unavailable in this
browser check. The separate picture synchronization script exercises real
native renders. Run after npm run build with OpenTimelineIO and Playwright.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
from threading import Thread

import opentimelineio as otio
from playwright.sync_api import sync_playwright


def fixture(start, *, speed=-1, marked=False):
    rt, tr = otio.opentime.RationalTime, otio.opentime.TimeRange
    origin = 180000
    camera = otio.schema.ExternalReference(target_url='file:///unselected-camera.mov',
        available_range=tr(rt(origin, 25), rt(216100, 25)))
    clip = otio.schema.Clip(name='Reverse', media_reference=camera,
        source_range=tr(rt(origin + start, 25), rt(8, 25)),
        effects=[otio.schema.LinearTimeWarp(time_scalar=speed)])
    timeline = otio.schema.Timeline(name='Reverse review', global_start_time=rt(0, 25),
        tracks=[otio.schema.Track(kind='Video', children=[clip])])
    if marked:
        timeline.metadata['crispaudio'] = dict(picture_reverse_anchor='first-displayed-frame',
                                              picture_reverse_clips=1)
    return dict(name='reverse.otio', mimeType='application/json',
                buffer=otio.adapters.write_to_string(timeline, adapter_name='otio_json').encode())


def verify_picture_reverse(browser, url, folder, lang, width=375):
    de = lang == 'de'
    page = browser.new_page(viewport={'width': width, 'height': 790}, locale='de-DE' if de else 'en-US')
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
        page.goto(url)
        page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first.click()
        page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
        panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)
        select = panel.get_by_role('combobox', name='Quellstart für Rückwärtslauf' if de else 'Reverse source start', exact=True)
        review = panel.get_by_role('button', name='Rückwärtsbilder prüfen' if de else 'Review reverse frames', exact=True)
        apply = panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks', exact=True)
        report = panel.get_by_role('button', name='Prüfbericht speichern' if de else 'Save review report', exact=True)

        def load(start, *, speed=-1, marked=False):
            with page.expect_file_chooser() as picker:
                panel.get_by_role('button', name='OTIO-Schnitte importieren' if de else 'Import OTIO cuts').click()
            picker.value.set_files(fixture(start, speed=speed, marked=marked))

        def inspect(anchor):
            select.select_option(anchor)
            assert apply.count() == 0 and report.count() == 0
            review.click()

        def check(anchor, low, first, last, speed=-1):
            panel.get_by_text(f'{first} → {last}', exact=False).wait_for()
            magnitude = f'{abs(speed):g}'.replace('.', ',' if de else '.')
            panel.get_by_text(f'Rückwärts mit {magnitude}×' if de else f'Reverse at {magnitude}×', exact=False).wait_for()
            assert apply.is_disabled()  # Browser cannot render desktop picture.
            assert panel.evaluate('(el) => el.scrollWidth <= el.clientWidth + 1')
            with page.expect_download() as save:
                report.click()
            path = folder / f'{lang}-{width}-{anchor}-{low}-{speed}.json'
            save.value.save_as(path)
            details = json.loads(path.read_text(encoding='utf-8'))
            assert details['pictureReverseAnchor'] == anchor
            picture, = details['pictureSpeeds']
            assert (picture['offset'], picture['input'], picture['output'], picture['speed']) == (low, 8 * abs(speed), 8, speed)
            assert (picture['firstFrame'], picture['lastFrame']) == (first, last)

        for speed in (-1, -.25, -.75, -1.5, -4):
            consumed = int(8 * abs(speed))
            last_step = int(7 * abs(speed))
            load(100, speed=speed)
            select.wait_for()
            assert select.input_value() == '' and review.is_disabled() and apply.count() == 0
            inspect('first-displayed-frame')
            check('first-displayed-frame', 101 - consumed, 100, 100 - last_step, speed)
            inspect('range-start')
            check('range-start', 100, 99 + consumed, 99 + consumed - last_step, speed)

        # A wrong choice at the beginning remains correctable.
        load(0, speed=-1.5)
        select.wait_for()
        assert select.input_value() == ''
        inspect('first-displayed-frame')
        panel.get_by_role('alert').wait_for()
        assert select.count() == 1 and apply.count() == 0
        inspect('range-start')
        check('range-start', 0, 11, 1, -1.5)

        # The source continues beyond the strict scan cap. Correct the
        # convention after hitting that cap, not just ordinary EOF bounds.
        load(215999, speed=-4)
        select.wait_for()
        inspect('range-start')
        panel.get_by_role('alert').wait_for()
        assert select.count() == 1 and apply.count() == 0
        inspect('first-displayed-frame')
        check('first-displayed-frame', 215968, 215999, 215971, -4)
        panel.get_by_role('button', name='Abbrechen' if de else 'Cancel', exact=True).click()
        assert select.count() == 0 and report.count() == 0

        # A marked return has a complete interpretation, no fresh choice.
        load(100, speed=-1.5, marked=True)
        check('first-displayed-frame', 89, 100, 90, -1.5)
        assert select.count() == 0
        assert not errors, errors
        print(f'PASS reverse review {lang} {width}px: five speeds, actual displayed endpoints, explicit choices, bounds correction, '
              'late scan cap, report, Cancel, marked return, desktop guard')
    finally:
        page.context.close()


if __name__ == '__main__':
    dist = Path(__file__).resolve().parents[1] / 'dist'
    if not (dist / 'index.html').is_file():
        raise SystemExit('Build the PWA with npm run build first.')
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=str(dist))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
                try:
                    for width in (375, 1170):
                        for language in ('en', 'de'):
                            verify_picture_reverse(browser, f'http://127.0.0.1:{server.server_port}/',
                                                   Path(temp), language, width)
                finally:
                    browser.close()
        finally:
            server.shutdown()
