"""Check production OTIOZ opt-in and both samples of a stereo echo independently."""
import base64
import json
import struct
import zipfile

import opentimelineio as otio


def verify_selective(browser, url, folder, lang):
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
    project = dict(id='p', name='Check', sampleRate=48000, duration=.65, tracks=[track], masterEffects=[])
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
    menu.click()
    page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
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
