"""Opt-in speed rendering, WAV download and original-backed return on a narrow PWA."""
from collections import deque
import json
import struct
import time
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

    # Chromium can silently drop the eleventh download in a one-second
    # burst. Pace fast runners while still checking every real click once.
    recent_saves = deque(maxlen=10)

    def download(label, name):
        if len(recent_saves) == recent_saves.maxlen:
            remaining = recent_saves[0] + 1.05 - time.monotonic()
            if remaining > 0:
                time.sleep(remaining)
        with page.expect_download() as saved:
            panel.get_by_role('button', name=label, exact=True).click()
        path = folder / f'{lang}-speed-{name}'
        saved.value.save_as(path)
        recent_saves.append(time.monotonic())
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
    # Switching from the rendered excerpt to the full original needs new
    # approval, even if the archive still contains just one file.
    panel.get_by_role('checkbox', name='Originalton prüfen' if de else 'Verify and export original').check()
    approve.wait_for()
    assert not approve.is_checked()
    original_review = json.loads(download(report, 'original-packed.json').read_text(encoding='utf-8'))
    assert original_review['originalSpeed'] and original_review['otioz']['files'][0]['seconds'] == 5
    approve.check()
    editable = download(export, 'editable.otioz')
    original, = otio.adapters.read_from_file(str(editable)).find_clips()
    assert original.effects[0].time_scalar == .5 and original.source_range == clip.source_range
    assert original.media_reference.target_url == 'media/0001.wav'

    load_archive = 'OTIOZ-Audio importieren' if de else 'Import OTIOZ audio'
    # A broken member must leave no Apply or Save button in the review.
    damaged = folder / 'damaged.otioz'
    data = bytearray(packed.read_bytes())
    data[data.index(b'RIFF') + 56] ^= 1
    damaged.write_bytes(data)
    pick(load_archive, damaged)
    panel.get_by_role('alert').filter(has_text='OTIOZ').wait_for()
    assert apply.count() == 0 and panel.get_by_role('button', name=export).count() == 0
    for path, frames in [(packed, 24000), (editable, 240000)]:
        pick(load_archive, path)
        panel.get_by_text('media/0001.wav', exact=True).wait_for()
        assert panel.evaluate('(el) => el.scrollWidth <= el.clientWidth + 1')
        result = json.loads(download(report, f'import-{frames}.json').read_text(encoding='utf-8'))
        assert result['format'] == 'OTIOZ' and result['missing'] == 0 and result['clips'] == 1
        recording, = result['otioz']['files']
        assert (recording['sampleRate'], recording['frames'], recording['channels']) == (48000, frames, 2)
        assert result['otioz']['bytes'] == path.stat().st_size
        if path == editable:
            assert apply.is_disabled() and not consent.is_checked()
            assert result['audioSpeeds']['clips'][0]['speed'] == .5
            consent.check()
        else:
            assert consent.count() == 0 and 'audioSpeeds' not in result
        apply.click()
        panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    print('PASS OTIOZ', lang, '375px, two schemas, damaged file, rendered and editable returns')
    # In the 44.1 kHz default project the derivative still has its native
    # 48 kHz length. A second import must not resample it or apply speed twice.
    pick('OTIO-Schnitte importieren' if de else 'Import OTIO cuts', flat)
    pick('Datei wählen · Audio' if de else 'Choose file · Audio', folder / f'{lang}-speed-render.wav')
    assert consent.count() == 0
    apply.click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    assert not errors, errors
    print('PASS speed', lang, '375px, opt-in, stereo WAV, plain and LinearTimeWarp returns')
    page.context.close()
