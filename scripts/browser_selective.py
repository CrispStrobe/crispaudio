"""Check production selective exports against a stereo impulse and echo."""
import base64
import json
from pathlib import Path
import struct
import subprocess
import zipfile

import opentimelineio as otio


def echo_review(browser, url, folder, lang, desktop=False):
    de = lang == 'de'
    # Use an independently encoded Float32 WAV to avoid relying on
    # browser-specific 16-bit scaling. The only echo falls beyond the cut.
    pcm = bytearray(48000 * 5 * 8)
    struct.pack_into('<ff', pcm, 2 * 48000 * 8, .25, .125)
    header = struct.pack('<4sI8sIHHIIHH4sI', b'RIFF', len(pcm) + 36, b'WAVEfmt ', 16,
                         3, 2, 48000, 48000 * 8, 8, 32, b'data', len(pcm))
    source = dict(id='s', name='Slate', sampleRate=48000, channels=2, duration=5,
                  wav=base64.b64encode(header + pcm).decode('ascii'))
    delay = dict(type='delay', enabled=True, params=dict(time=.125, feedback=0, mix=.5))
    clip = dict(id='c', name='Test', trackId='t', sourceId='s', startTime=.25, sourceOffset=1.625,
                duration=.4, gain=1, effects=[delay], color='#416377',
                fadeInDuration=0, fadeOutDuration=0, fadeInCurve='linear', fadeOutCurve='linear')
    track = dict(id='t', name='Echo', muted=False, solo=False, effects=[], pan=0, volume=1, segments=[clip])
    if desktop:
        clip.update(startTime=.24, sourceOffset=1.64)  # 25 fps cuts, off-grid echo tail
    project = dict(id='p', name='Check', sampleRate=48000, duration=clip['startTime'] + clip['duration'],
                   tracks=[track], masterEffects=[])
    path = folder / 'echo.crispaudio.json'
    path.write_text(json.dumps(dict(format='crispaudio-project', version=3, project=project, sources=[source])))

    page = browser.new_page(viewport={'width': 375, 'height': 780}, locale='de-DE' if de else 'en-US')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
    page.goto(url)
    menu = page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first
    menu.click()
    with page.expect_file_chooser() as picker:
        page.get_by_text('Projekt öffnen…' if de else 'Open Project…', exact=True).first.click()
    picker.value.set_files(path)
    page.locator('[data-track-header][data-track-index="0"]').wait_for()
    if desktop:
        page.evaluate('''() => {
          window.__TAURI_INTERNALS__ = {async invoke(cmd, args, options) {
            if (cmd === 'write_selective_aaf') {
              if (!(args instanceof ArrayBuffer)) throw Error('Expected binary WAV block');
              const data = new Uint8Array(args);
              let raw = '';
              for (let i = 0; i < data.length; i += 8192)
                raw += String.fromCharCode(...data.subarray(i, i + 8192));
              return window.savePair(cmd, {headers: options.headers, data: btoa(raw)});
            }
            return window.savePair(cmd, args);
          }};
        }''')
    menu.click()
    page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    return page, panel, errors


def verify_selective(browser, url, folder, lang):
    de = lang == 'de'
    page, panel, errors = echo_review(browser, url, folder, lang)
    panel.get_by_role('combobox').select_option('otioz2' if de else 'otioz1')
    consent = panel.get_by_role('checkbox', name='Die aufgeführten Aufnahmen' if de else 'Include the complete')
    save = panel.get_by_role('button', name='OTIOZ-Archiv speichern' if de else 'Save OTIOZ archive')
    consent.check()
    assert save.is_enabled()
    panel.get_by_role('checkbox', name='Betroffene Clips' if de else 'Render affected clips').check()
    assert not consent.is_checked() and save.is_disabled()
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    with page.expect_download() as report:
        panel.get_by_role('button', name='Prüfbericht speichern' if de else 'Save review report').click()
    history = json.loads(report.value.path().read_text())['audioProcessing']['renders']
    item, = history['items']
    assert (item['mode'], item['start'], item['length'], item['tailFrames']) == ('clip', 12000, 25200, 6000)
    consent.check()
    with page.expect_download() as download:
        save.click()
    archive = download.value.path()
    edit = otio.adapters.read_from_file(str(archive), adapter_name='otioz')
    assert [t.enabled for t in edit.tracks] == [True, False]
    with zipfile.ZipFile(archive) as packed:
        assert packed.testzip() is None
        assert history == json.loads(packed.read('content.otio'))['metadata']['crispaudio']['renders']
        raw = packed.read(item['file'])
        assert struct.unpack_from('<HHI', raw, 20) == (3, 2, 48000)
        expected = bytearray(25200 * 8)
        for frame in (18000, 24000):
            struct.pack_into('<ff', expected, frame * 8, .125, .0625)
        assert raw[56:] == expected
    assert not errors, errors
    print('PASS selective OTIOZ', lang, '375px, fresh approval, report and 25200 exact stereo frames', flush=True)
    page.context.close()


def verify_selective_folder(browser, url, folder, lang, native):
    """Simulate the picker and raw IPC. Replay each transfer via the real Rust queue."""
    de = lang == 'de'
    selective = Path(native).with_name('selective' + Path(native).suffix)
    page, panel, errors = echo_review(browser, url, folder, lang, desktop=True)
    consent = panel.get_by_role('checkbox', name='Die aufgeführten Aufnahmen' if de else 'Include the complete')
    render = panel.get_by_role('checkbox', name='Betroffene Clips' if de else 'Render affected clips')
    save = panel.get_by_role('button', name='Beide Schnittlisten' if de else 'Save both edits')
    active = {}

    def invoke(cmd, args):
        if cmd == 'plugin:dialog|open' and args['options']['directory'] and not active:
            return str(root)
        if cmd == 'begin_selective_portable' and not active:
            assert args.pop('output') == str(output) and args['format'] == fmt
            active.update(args)
            return schema
        if cmd == 'write_selective_aaf' and active:
            headers = args['headers']
            assert headers['x-token'] == schema and headers['x-file'] in ('1', '2')
            recording = media / ('000' + headers['x-file'] + '.wav')
            with recording.open('ab') as f:
                assert f.tell() == int(headers['x-offset'])
                f.write(base64.b64decode(args['data'], validate=True))
            return
        if cmd == 'finish_selective_aaf' and active and args['token'] == schema:
            manifest = root / 'manifest.json'
            manifest.write_text(json.dumps(active), encoding='utf-8')
            subprocess.run([selective, manifest, output], check=True, timeout=30)
            active.clear()
            return
        errors.append(cmd)
        raise ValueError(cmd)

    page.expose_function('savePair', invoke)
    for schema, fmt, extension in [('Clip.1', 'otio', 'otio'), ('Clip.2', 'otio', 'otio'),
                                   ('fcpxml', 'fcpxml', 'fcpxml'), ('xmeml', 'xmeml', 'xml')]:
        root = folder / f'{lang}-Übernahme #{schema}'
        media = root / 'media'
        media.mkdir(parents=True)
        output = root / ('Check-' + fmt.upper())
        panel.get_by_role('combobox').select_option(schema)
        assert not render.is_checked()
        render.check()
        assert save.is_disabled() and not consent.is_checked()
        assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        consent.check()
        save.click()
        panel.get_by_role('status').filter(has_text=str(output)).wait_for()
        assert not active and not errors, errors
        for edit, n in [('Timeline', 2), ('Originals', 1)]:
            text = (output / f'{edit}.{extension}').read_text(encoding='utf-8')
            assert f'media/{n:04}.wav' in text and '__CrispAudio_Package__' not in text
        item, = json.loads((output / 'processing.json').read_text(encoding='utf-8'))['items']
        assert (item['start'], item['length'], item['tailFrames']) == (11520, 25200, 6000)
        padding = 1680 if fmt == 'xmeml' else 0
        assert item.get('paddingFrames', 0) == padding
        expected = bytearray((25200 + padding) * 8)
        for frame in (17280, 23280):
            struct.pack_into('<ii', expected, frame * 8, 1 << 28, 1 << 27)
        assert (output / 'media/0002.wav').read_bytes()[44:] == expected
    print('PASS selective folders', lang, '375px, fresh consent, 4 transfers and exact PCM32 echoes', flush=True)
    page.context.close()
