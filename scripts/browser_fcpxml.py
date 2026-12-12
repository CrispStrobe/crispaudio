"""FCPXML hierarchy, final sample, caption role and sidecar checks in the built editor."""
from fractions import Fraction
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
    def fresh(desktop=False):
        page = browser.new_page(viewport={'width': 375, 'height': 780}, locale='de-DE' if de else 'en-US')
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
        page.goto(url)
        menu = page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first
        if desktop:
            # Delivery only offers a new video binding on desktop. Simulate
            # that picker, the metadata probe and text saves, without a movie.
            menu.wait_for()
            page.evaluate('''() => {
              window.__TAURI_INTERNALS__ = {async invoke(cmd, args, options) {
                if (cmd === 'plugin:dialog|open' && args.options.filters[0].name === 'Video')
                  return '/Selected.mov';
                if (cmd === 'probe_media' && args.path === '/Selected.mov')
                  return {path: args.path, duration: 5, has_video: true, channels: 0, sample_rate: 48000};
                if (cmd === 'plugin:dialog|save') return 'review.' + args.options.filters[0].extensions[0];
                if (cmd === 'plugin:fs|write_text_file') {
                  window.saved = {path: options.headers.path, text: new TextDecoder().decode(args)};
                  return;
                }
                throw Error('No media available for ' + cmd);
              }};
            }''')
        menu.click()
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

    page, panel, errors = fresh(desktop=True)
    source = folder / 'Captions.fcpxml'
    source.write_text('''<fcpxml version="1.10"><resources>
      <format id="f" frameDuration="1/25s" width="1920" height="1080"/>
      <asset id="v" format="f" name="Camera" hasVideo="1" start="7200s" duration="5s">
        <media-rep src="file:///Original.mov"/>
      </asset>
    </resources><project name="Cues"><sequence format="f" tcStart="3600s" duration="2s"><spine>
      <gap offset="3600s" duration="2/5s">
        <caption lane="1" offset="1/5s" duration="2/5s"><text>März &amp; Mai</text></caption>
      </gap>
      <asset-clip ref="v" offset="18002/5s" start="7203s" duration="8/5s">
        <caption lane="1" offset="36019/5s" duration="4/5s"><text>A&#10;&lt;B&gt;</text></caption>
      </asset-clip>
    </spine></sequence></project></fcpxml>''', encoding='utf-8')

    def capture(label, ext):
        page.evaluate('() => { delete window.saved }')
        panel.get_by_role('button', name=label, exact=True).click()
        saved = page.wait_for_function('() => window.saved').json_value()
        assert saved['path'] == 'review.' + ext
        return saved['text']

    def check_report(included, *, selected=None):
        raw = capture(report, 'json')
        expected = dict(count=2, included=included)
        if selected is not None:
            expected.update(count=3, roles=2, selectedCount=selected)
        assert json.loads(raw)['captions'] == expected
        assert all(private not in raw for private in ('März', 'Private cue', 'Subtitles.de-DE', 'Subtitles.en-US'))

    pick(load, source)
    captions = panel.get_by_role('checkbox', name='Untertitel' if de else 'caption')
    captions.wait_for()
    assert captions.is_checked()
    captions.uncheck()
    check_report(False)
    captions.check()
    panel.get_by_role('button', name='Datei wählen · Bild' if de else 'Choose file · Picture').click()
    panel.get_by_text('/Selected.mov', exact=True).wait_for()
    check_report(True)
    apply = panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks')
    apply.click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    panel.get_by_role('combobox').select_option('fcpxml')
    captions.wait_for()
    assert not captions.is_checked()
    save = 'FCPXML speichern' if de else 'Save FCPXML'
    check_report(False)
    assert ET.fromstring(capture(save, 'fcpxml')).find('.//caption') is None
    captions.check()
    check_report(True)
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    text = capture(save, 'fcpxml')
    root = ET.fromstring(text)
    assert root.find('resources/asset/media-rep').get('src') == 'file:///Selected.mov'
    first, last = root.findall('.//caption')
    assert first.get('role') is None and last.get('role') is None
    assert (first.get('offset'), first.get('duration'), first.findtext('text')) == ('1/5s', '2/5s', 'März & Mai')
    assert (last.get('offset'), last.get('duration'), last.findtext('text')) == ('36019/5s', '4/5s', 'A\n<B>')
    # SRT could interpret the literal <B> as markup. No file should be
    # written. Let Chromium itself decode the WebVTT alternative.
    srt = 'SRT speichern' if de else 'Save SRT'
    vtt = 'WebVTT speichern' if de else 'Save WebVTT'
    page.evaluate('() => { delete window.saved }')
    panel.get_by_role('button', name=srt, exact=True).click()
    panel.get_by_role('alert').filter(has_text='SRT').wait_for()
    assert page.evaluate('() => !window.saved')
    decoded = page.evaluate('''async text => {
      const video = document.createElement('video'), track = document.createElement('track');
      const url = URL.createObjectURL(new Blob([text], {type: 'text/vtt'}));
      try {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error('Timed out loading WebVTT')), 5000);
          track.onload = () => { clearTimeout(timeout); resolve(); };
          track.onerror = () => { clearTimeout(timeout); reject(Error('Invalid WebVTT')); };
          track.src = url;
          video.append(track);
          track.track.mode = 'hidden';
        });
        return Array.from(track.track.cues, cue => [cue.startTime, cue.endTime, cue.getCueAsHTML().textContent]);
      } finally {
        URL.revokeObjectURL(url);
      }
    }''', capture(vtt, 'vtt'))
    # Second cue starts 0.8 s into a shot that follows a 0.4 s gap.
    assert decoded == [[.2, .6, 'März & Mai'], [1.2, 2, 'A\n<B>']], decoded
    # Reopening into this project must leave the existing caption lane alone.
    returned = folder / f'{lang}-captions.fcpxml'
    returned.write_text(text, encoding='utf-8')
    pick(load, returned)
    apply.wait_for()
    check_report(False)
    assert not errors, errors
    print('PASS FCPXML captions', lang, '375px, simulated camera, review, opt-in export and occupied lane')
    page.context.close()

    # Start on a DF timecode one hour into the show, with overlapping
    # translations. The sidecars must use project time, not either timecode.
    page, panel, errors = fresh(desktop=True)
    frame = Fraction(1001, 30000)
    clock = 107892 * frame
    cam = 2 * clock
    source.write_text(f'''<fcpxml version="1.10"><resources>
      <format id="f" frameDuration="{frame}s" width="1920" height="1080"/>
      <asset id="v" format="f" name="Camera" hasVideo="1" start="{cam}s" duration="{120*frame}s">
        <media-rep src="file:///Original.mov"/>
      </asset>
    </resources><project name="Bilingual"><sequence format="f" tcStart="{clock}s" tcFormat="DF" duration="{60*frame}s"><spine>
      <gap offset="{clock}s" duration="{12*frame}s">
        <caption lane="1" role="Subtitles.en-US" offset="{frame}s" duration="{frame}s"><text>Private cue</text></caption>
        <caption lane="2" role="Subtitles.de-DE" offset="{frame}s" duration="{16*frame}s"><text>März &amp; Mai</text></caption>
      </gap>
      <asset-clip ref="v" offset="{clock+12*frame}s" start="{cam+12*frame}s" duration="{48*frame}s">
        <caption lane="2" role="Subtitles.de-DE" offset="{cam+59*frame}s" duration="{frame}s"><text>A&#10;B</text></caption>
      </asset-clip>
    </spine></sequence></project></fcpxml>''', encoding='utf-8')
    pick(load, source)
    choice = panel.get_by_role('combobox', name='Untertitelrolle' if de else 'Caption role', exact=True)
    choice.wait_for()
    assert choice.input_value() == ''
    panel.get_by_role('button', name='Datei wählen · Bild' if de else 'Choose file · Picture').click()
    panel.get_by_text('/Selected.mov', exact=True).wait_for()
    apply = panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks')
    assert apply.is_disabled()
    for value, count in (('0', 1), ('skip', 0), ('1', 2)):
        choice.select_option(value)
        assert apply.is_enabled()
        check_report(count > 0, selected=count)
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    apply.click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    panel.get_by_role('combobox').select_option('fcpxml')
    captions = panel.get_by_role('checkbox', name='Untertitel' if de else 'caption')
    captions.wait_for()
    assert not captions.is_checked()
    for label in (srt, vtt):
        button = panel.get_by_role('button', name=label, exact=True)
        assert not button.is_visible() or button.is_disabled()
    plain = capture(save, 'fcpxml')
    assert '<caption' not in plain and 'Subtitles.' not in plain
    captions.check()
    check_report(True)
    text = capture(save, 'fcpxml')
    assert 'Private cue' not in text and 'Subtitles.en-US' not in text
    sequence = ET.fromstring(text).find('project/sequence')
    assert sequence.get('tcFormat') == 'DF' and Fraction(sequence.get('tcStart')[:-1]) == clock
    first, last = sequence.findall('.//caption')
    assert [cue.get('role') for cue in (first, last)] == ['Subtitles.de-DE'] * 2
    assert [cue.findtext('text') for cue in (first, last)] == ['März & Mai', 'A\nB']
    assert [Fraction(cue.get('offset')[:-1]) for cue in (first, last)] == [frame, cam + 59 * frame]
    assert [Fraction(cue.get('duration')[:-1]) for cue in (first, last)] == [16 * frame, frame]
    # Frames 1–17 and 59–60, each boundary rounded independently.
    expected = '1\n00:00:00,033 --> 00:00:00,567\nMärz & Mai\n\n2\n00:00:01,969 --> 00:00:02,002\nA\nB\n'
    assert capture(srt, 'srt') == expected
    assert capture(vtt, 'vtt') == 'WEBVTT\n\n' + expected.replace(',', '.').replace('&', '&amp;')
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    assert not errors, errors
    print('PASS FCPXML caption roles', lang, '375px, selection, private reports, DF XML, SRT and WebVTT')
    page.context.close()
