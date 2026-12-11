"""Opt-in speed rendering, WAV download and original-backed return on a narrow PWA."""
import json
import struct
import zipfile

import opentimelineio as otio


def verify_speed(browser, url, folder, lang):
    de = lang == 'de'
    rt = otio.opentime.RationalTime
    tr = otio.opentime.TimeRange
    ref = otio.schema.ExternalReference(target_url='file:///Session/Sound.wav',
                                       available_range=tr(rt(0, 48000), rt(240000, 48000)))
    clip = otio.schema.Clip(name='Varispeed', source_range=tr(rt(96000, 48000), rt(24000, 48000)),
                            media_reference=ref, effects=[otio.schema.LinearTimeWarp(time_scalar=.5)])
    edit = otio.schema.Timeline(tracks=[otio.schema.Track(kind='Audio', children=[clip])])
    source = folder / 'speed.otio'
    otio.adapters.write_to_file(edit, str(source))
    page = browser.new_page(viewport={'width': 375, 'height': 780}, locale='de-DE' if de else 'en-US')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
    page.goto(url)
    page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first.click()
    page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)

    def pick(label, path):
        with page.expect_file_chooser() as picker:
            panel.get_by_role('button', name=label).click()
        picker.value.set_files(path)

    def download(label, name):
        with page.expect_download() as saved:
            panel.get_by_role('button', name=label, exact=True).click()
        path = folder / f'{lang}-speed-{name}'
        saved.value.save_as(path)
        return path

    pick('OTIO-Schnitte importieren' if de else 'Import OTIO cuts', source)
    consent = panel.get_by_role('checkbox', name='Tempoänderungen beim' if de else 'Render these speed')
    consent.wait_for()
    assert not consent.is_checked()
    pick('Datei wählen · Audio' if de else 'Choose file · Audio', folder / 'Sound.wav')
    apply = panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks')
    report = 'Prüfbericht speichern' if de else 'Save review report'
    data = json.loads(download(report, 'review.json').read_text(encoding='utf-8'))
    change, = data['audioSpeeds']['clips']
    assert (change['offset'], change['input'], change['output'], change['speed']) == (96000, 12000, 24000, .5)
    assert apply.is_disabled()
    consent.check()
    apply.click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    panel.get_by_role('combobox').select_option('Clip.2')
    rendered = json.loads(download(report, 'render.json').read_text(encoding='utf-8'))
    name, = rendered['renderedWavs']
    assert not rendered['originalSpeed']
    panel.get_by_text('Gerenderte WAV-Kopien speichern' if de else 'Save rendered WAV copies').click()
    wav = download(name, 'render.wav').read_bytes()
    assert wav[:4] == b'RIFF' and struct.unpack_from('<HHI', wav, wav.index(b'fmt ') + 8) == (3, 2, 48000)
    samples = wav[wav.index(b'data') + 8:]
    # Chromium can scale positive 16-bit samples by 1/32767 or 1/32768.
    assert len(samples) == 24000 * 8
    assert max(abs(a - b) for a, b in zip(struct.unpack_from('<ff', samples), (.25, .125))) < 1e-5
    save = 'OTIO-Schnitte speichern' if de else 'Save OTIO cuts'
    flat = download(save, 'plain.otio')
    plain, = otio.adapters.read_from_file(str(flat)).find_clips()
    assert not plain.effects and plain.source_range.start_time == rt(0, 48000)
    panel.get_by_role('checkbox', name='Originalton prüfen' if de else 'Verify and export original').check()
    original, = otio.adapters.read_from_file(str(download(save, 'original.otio'))).find_clips()
    assert original.effects[0].time_scalar == .5 and original.source_range == clip.source_range
    # Save the rendered derivative in a self-contained audio edit. Switching
    # schemas must discard the previous full-recording approval.
    for schema in ('otioz1', 'otioz2'):
        panel.get_by_role('combobox').select_option(schema)
        approve = panel.get_by_role('checkbox', name='Die aufgeführten Aufnahmen' if de else 'Include the complete')
        approve.wait_for()
        export = 'OTIOZ-Archiv speichern' if de else 'Save OTIOZ archive'
        assert not approve.is_checked() and panel.get_by_role('button', name=export).is_disabled()
        approval = json.loads(download(report, schema + '.json').read_text(encoding='utf-8'))['otioz']
        assert approval['fullRecordings'] and approval['sampleFormat'] == 'float32'
        assert approval['files'][0]['name'] == 'media/0001.wav' and len(approval['files']) == 1
        approve.check()
        packed = download(export, schema + '.otioz')
        assert approval['bytes'] == packed.stat().st_size
        with zipfile.ZipFile(packed) as z:
            assert z.testzip() is None and z.namelist() == ['version.txt', 'content.otio', 'media/0001.wav']
            assert z.read('media/0001.wav') == wav and b'file:///' not in z.read('content.otio')
        returned, = otio.adapters.read_from_file(str(packed)).find_clips()
        assert not returned.effects and returned.media_reference.target_url == 'media/0001.wav'
        assert returned.source_range == plain.source_range
    print('PASS OTIOZ', lang, '375px, two schemas, checked approval, exact WAV and official reopen')
    # In the 44.1 kHz default project the derivative still has its native
    # 48 kHz length. A second import must not resample it or apply speed twice.
    panel.get_by_role('button', name='Abbrechen' if de else 'Cancel', exact=True).click()
    pick('OTIO-Schnitte importieren' if de else 'Import OTIO cuts', flat)
    pick('Datei wählen · Audio' if de else 'Choose file · Audio', folder / f'{lang}-speed-render.wav')
    assert consent.count() == 0
    apply.click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    assert not errors, errors
    print('PASS speed', lang, '375px, opt-in, stereo WAV, plain and LinearTimeWarp returns')
    page.context.close()
