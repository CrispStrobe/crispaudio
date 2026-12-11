"""A full sound-only hierarchy with a dormant camera and no linked browser paths."""
import json
import struct
import wave
import zipfile
from xml.etree import ElementTree as ET


def verify_hierarchy(browser, url, folder, lang):
    de = lang == 'de'
    source = folder / 'Hierarchy.fcpxml'
    source.write_text('''<fcpxml version="1.11"><resources>
      <format id="f" frameDuration="1/25s"/>
      <asset id="vid" name="Cam" format="f" hasVideo="1" duration="2s">
        <media-rep src="file:///Private/Camera.mov"/>
      </asset>
      <asset id="snd" name="Recorder" hasAudio="1" audioRate="48000" audioChannels="2" duration="5s">
        <media-rep src="file:///Private/Sound.wav"/>
      </asset>
      <media id="mc"><multicam format="f" duration="2s">
        <mc-angle angleID="wide"><asset-clip ref="vid" duration="2s"/></mc-angle>
        <mc-angle angleID="boom"><asset-clip ref="snd" duration="2s" start="1/48000s"/></mc-angle>
      </multicam></media>
      <media id="take"><sequence format="f" duration="2s"><spine>
        <mc-clip name="Take" ref="mc" duration="2s">
          <mc-source angleID="boom" srcEnable="audio"/>
        </mc-clip>
      </spine></sequence></media>
    </resources><project name="Nested"><sequence format="f" duration="2s"><spine>
      <sync-clip name="Slate" duration="1s">
        <asset-clip ref="snd" duration="1s"><adjust-volume amount="-3dB"/></asset-clip>
      </sync-clip>
      <ref-clip offset="1s" ref="take" start="1s" duration="1s"/>
    </spine></sequence></project></fcpxml>''', encoding='utf-8')
    def fresh():
        page = browser.new_page(viewport={'width': 375, 'height': 780}, locale='de-DE' if de else 'en-US')
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
        page.goto(url)
        page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first.click()
        page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
        panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)
        return page, panel, errors

    page, panel, errors = fresh()

    def pick(label, path):
        with page.expect_file_chooser() as picker:
            panel.get_by_role('button', name=label).click()
        picker.value.set_files(path)

    def download(label, ext):
        with page.expect_download() as saved:
            panel.get_by_role('button', name=label, exact=True).click()
        path = folder / f'{lang}-hierarchy.{ext}'
        saved.value.save_as(path)
        return path

    load = 'FCPXML importieren' if de else 'Import FCPXML'
    report = 'Prüfbericht speichern' if de else 'Save review report'
    pick(load, source)
    keep = panel.get_by_role('checkbox', name='Final-Cut-Struktur' if de else 'Keep the Final Cut hierarchy')
    keep.wait_for()
    assert keep.is_checked()
    keep.uncheck()
    assert not json.loads(download(report, 'skip.json').read_text(encoding='utf-8'))['retainHierarchy']
    keep.check()
    assert json.loads(download(report, 'keep.json').read_text(encoding='utf-8'))['retainHierarchy']
    pick('Datei wählen · Audio' if de else 'Choose file · Audio', folder / 'Sound.wav')
    panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    panel.get_by_role('combobox').select_option('hierarchy')
    panel.get_by_text('2 Kamerawinkel' if de else '2 camera angles').wait_for()
    panel.locator('summary').filter(has_text='Final-Cut-Quellclips' if de else 'Final Cut source clips').click()
    panel.get_by_text('Tonwinkel boom' if de else 'Audio angle boom').wait_for()
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    info = json.loads(download(report, 'json').read_text(encoding='utf-8'))
    assert info['format'] == 'FCPXML hierarchy' and info['clips'] == 2
    assert sorted(info['fcpxml']['offlineAssets']) == ['snd', 'vid']
    returned = download('FCPXML speichern' if de else 'Save FCPXML', 'fcpxml')
    assert 'Private' not in returned.read_text(encoding='utf-8')
    root = ET.parse(returned).getroot()
    assert len(root.findall('.//mc-angle')) == 2
    assert all(r.get('src').startswith('file:///__CrispAudio_Offline__/') for r in root.findall('.//media-rep'))
    assert root.find('.//mc-angle[@angleID="boom"]/asset-clip').get('start') == '1/48000s'
    assert root.find('.//sync-clip/asset-clip/adjust-volume').get('amount') == '-3dB'
    pick(load, returned)
    review = json.loads(download(report, 'review.json').read_text(encoding='utf-8'))
    assert review['fcpxml']['containers'] == info['fcpxml']['containers']
    assert review['missing'] == 1 and review['clips'] == 2
    assert not errors, errors
    page.context.close()
    page, panel, errors = fresh()
    # A two-second 48 kHz WAV can decode one frame short when forced
    # through Chromium's default 44.1 kHz project clock. A real one-sample
    # shortage must still fail. Exercise the two files on the same boundary.
    source.write_text('''<fcpxml version="1.10"><resources>
      <format id="f" frameDuration="1/25s"/>
      <asset id="r" name="Field" duration="2s" hasAudio="1" audioRate="48000" audioChannels="2">
        <media-rep src="file:///recorder.wav"/>
      </asset>
    </resources><project name="Last sample"><sequence format="f" duration="2s"><spine>
      <asset-clip ref="r" name="First" duration="1s"/>
      <asset-clip ref="r" name="Last" start="1s" offset="1s" duration="1s"/>
    </spine></sequence></project></fcpxml>''', encoding='utf-8')
    pick(load, source)
    for frames in (95999, 96000):
        path = folder / f'recorder-{frames}.wav'
        with wave.open(str(path), 'wb') as out:
            out.setparams((2, 3, 48000, 0, 'NONE', ''))
            out.writeframes(bytes((frames - 1) * 6) + bytes([0, 0, 32, 0, 0, 16]))
        pick('Datei wählen · Audio' if de else 'Choose file · Audio', path)
        panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').click()
        if frames == 95999:
            panel.get_by_text('Ein Schnitt reicht' if de else 'A cut extends beyond').wait_for()
            panel.get_by_role('button', name='Quelle ändern' if de else 'Change source').click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    panel.get_by_role('combobox').select_option('otioz2')
    panel.get_by_role('checkbox', name='Die aufgeführten Aufnahmen' if de else 'Include the complete').check()
    archive = download('OTIOZ-Archiv speichern' if de else 'Save OTIOZ archive', 'otioz')
    with zipfile.ZipFile(archive) as z:
        assert z.namelist() == ['version.txt', 'content.otio', 'media/0001.wav']
        data = z.read('media/0001.wav')
        assert struct.unpack_from('<HHI', data, data.index(b'fmt ') + 8) == (3, 2, 48000)
        pcm = data[data.index(b'data') + 8:]
        assert len(pcm) == 96000 * 8 and not any(pcm[:-8])
        assert max(abs(v - w) for v, w in zip(struct.unpack('<ff', pcm[-8:]), (.25, .125))) < 1e-6
    print('PASS FCPXML', lang, '95999 rejected, 96000 accepted, final stereo sample retained in OTIOZ')
    assert not errors, errors
    print('PASS', lang, browser.version, 'FCPXML hierarchy export, offline media and reopen at 375px')
    page.context.close()
