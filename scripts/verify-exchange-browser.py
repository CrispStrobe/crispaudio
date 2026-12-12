#!/usr/bin/env python3
"""Exercise a built PWA via the English and German Delivery dialogs.

Run npm run build first. Optional test environment: playwright==1.62.0,
opentimelineio==0.18.1, otio-ale-adapter==1.1.0 and Playwright Chromium (or set
CHROMIUM_EXECUTABLE). Uses ephemeral browser contexts and a loopback server.
Set AAF_EXCHANGE_NATIVE to the Rust exchange example for the simulated desktop
bridge check. Build the portable and selective examples alongside it and install pyaaf2==1.7.1.
"""
from fractions import Fraction
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
from threading import Thread
import wave
from xml.etree import ElementTree as ET

import opentimelineio as otio
from playwright.sync_api import sync_playwright
from browser_ale import verify_ale
from browser_fcpxml import verify_hierarchy
from browser_speed import verify_speed
from browser_picture_reverse import verify_picture_reverse
from browser_selective import verify_selective, verify_selective_folder
from browser_premiere import verify_premiere


DIST = Path(__file__).resolve().parents[1] / 'dist'


def fixtures(folder):
    """Independent v4 sequence and a stereo click exactly at the first edit."""
    with wave.open(str(folder / 'Sound.wav'), 'wb') as audio:
        audio.setparams((2, 2, 48000, 0, 'NONE', 'NONE'))
        pcm = bytearray(5 * 48000 * 4)
        offset = 2 * 48000 * 4
        pcm[offset:offset + 4] = b'\x00\x20\x00\x10'
        audio.writeframes(pcm)
    rate = '<rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate>'
    (folder / 'Two-sequences.xml').write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4"><project><children>
<sequence><name>Invalid cut</name>{rate}
<media><audio><track><transitionitem/></track></audio></media></sequence>
<bin><children><sequence><name>Ton &amp; Bild</name>{rate}
<timecode><string>01:00:00:00</string></timecode><duration>150</duration>
<media><audio><track><clipitem id="item"><name>Dialog</name>
<start>75</start><end>100</end><in>50</in><out>75</out>
<file id="f"><name>Sound.wav</name><duration>125</duration>
<timecode><string>02:00:00:00</string><reel><name>U1</name></reel></timecode>
<media><audio><channelcount>2</channelcount>
<samplecharacteristics><samplerate>48000</samplerate></samplecharacteristics>
</audio></media></file><filter><effect><effectid>audiolevels</effectid>
<parameter><parameterid>level</parameterid><value>0.5</value></parameter>
</effect></filter></clipitem></track></audio></media>
<marker><name>Cue</name><in>76</in><out>-1</out></marker>
</sequence></children></bin></children></project></xmeml>''', encoding='utf-8')


def run(browser, url, folder, lang):
    de = lang == 'de'
    page = browser.new_page(viewport={'width': 1170, 'height': 790}, locale='de-DE' if de else 'en-US')
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
    page.goto(url)
    page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first.click()
    page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
    panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)

    def pick(label, name):
        with page.expect_file_chooser() as picker:
            panel.get_by_role('button', name=label).click()
        picker.value.set_files(folder / name)

    def download(label, ext):
        with page.expect_download() as saved:
            panel.get_by_role('button', name=label, exact=True).click()
        path = folder / f'{lang}.{ext}'
        saved.value.save_as(path)
        return path

    pick('FCP-7-XML importieren' if de else 'Import FCP 7 XML', 'Two-sequences.xml')
    select = panel.get_by_role('combobox')
    select.select_option('0')
    panel.get_by_role('alert').filter(has_text='Invalid cut').wait_for()
    select.select_option('1')
    panel.locator('strong').filter(has_text='Ton & Bild').wait_for()
    levels = panel.get_by_role('checkbox', name='Importierte Pegel' if de else 'Apply imported gain')
    assert levels.is_checked()
    levels.uncheck()
    panel.get_by_text('hörbar werden' if de else 'may become audible').wait_for()
    levels.check()
    incoming = download('Prüfbericht speichern' if de else 'Save review report', 'import.json')
    report = json.loads(incoming.read_text(encoding='utf-8'))['audioLevels']
    assert report['enabled'] and report['gains'] == 1
    assert report['tracks'][0]['clips'][0]['audio']['gain'] == 0.5
    pick('Datei wählen · Audio' if de else 'Choose file · Audio', 'Sound.wav')
    panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    select.select_option('xmeml')
    report = download('Prüfbericht speichern' if de else 'Save review report', 'json')
    details = json.loads(report.read_text(encoding='utf-8'))
    assert details['format'] == 'xmeml v5' and details['clips'] == 1 and details['warnings']
    out = ET.parse(download('FCP-7-XML speichern' if de else 'Save FCP 7 XML', 'xml')).getroot()
    assert out.findtext('sequence/timecode/frame') == '90000'
    assert len(out.findall('.//clipitem')) == 2
    assert [float(p.text) for p in out.findall('.//clipitem/filter/effect/parameter/value')] == [0.5, 0.5]
    assert out.findtext('.//file/timecode/frame') == '180000'
    assert out.findtext('.//file/timecode/reel/name') == 'U1'
    assert out.findtext('.//file/media/audio/samplecharacteristics/samplerate') == '48000'
    assert out.findtext('.//clipitem/start') == '75' and out.findtext('.//clipitem/in') == '50'
    assert out.findtext('.//marker/in') == '76'
    select.select_option('Clip.2')
    path = download('OTIO-Schnitte speichern' if de else 'Save OTIO cuts', 'otio')
    timeline = otio.adapters.read_from_file(str(path))
    clip, = timeline.find_clips()
    assert clip.metadata['crispaudio']['audio']['gain'] == 0.5
    assert clip.source_range.start_time.to_seconds() == 7202
    assert clip.media_reference.available_range.start_time.to_seconds() == 7200
    assert clip.range_in_parent().start_time.to_seconds() == 3
    assert len(timeline.tracks.markers) == 1 and timeline.global_start_time.to_seconds() == 3600
    select.select_option('fcpxml')
    modern = download('FCPXML speichern' if de else 'Save FCPXML', 'fcpxml')
    doc = ET.parse(modern).getroot()
    assert doc.attrib == {'version': '1.10'}
    assert doc.find('project/sequence').get('tcStart') == '3600s'
    anchor = doc.find('project/sequence/spine/gap')
    boom = anchor.find('asset-clip')
    assert abs(float(boom.find('adjust-volume').get('amount')[:-2]) + 6.02059991328) < 1e-9
    assert boom.get('lane') == '-1' and boom.get('offset') == '3s' and boom.get('start') == '7202s'
    assert anchor.find('marker').get('start') == '76/25s'
    original = doc.find('resources/asset')
    assert original.get('audioChannels') == '2' and original.get('start') == '7200s'
    assert original.find('media-rep').get('src').startswith('file:///__CrispAudio_Offline__/')
    assert original.find('metadata/md').get('value') == 'U1'
    # Reopen the actual download, then check the bundle picker with
    # deliberately invalid nested content and a one-sample source slip.
    pick('FCPXML importieren' if de else 'Import FCPXML', modern.name)
    panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').wait_for()
    panel.get_by_role('button', name='Abbrechen' if de else 'Cancel', exact=True).click()
    bundle = folder / f'{lang}.fcpxmld'
    (bundle / 'ignore').mkdir(parents=True)
    (bundle / 'ignore' / 'Info.fcpxml').write_text('invalid', encoding='utf-8')
    doc.find('project').set('name', 'Bundle ' + lang)
    boom.set('start', '345696001/48000s')
    volume = ET.SubElement(boom.find('adjust-volume'), 'param', name='amount')
    ET.SubElement(volume, 'fadeIn', type='linear', duration='1/48000s')
    ET.SubElement(volume, 'fadeOut', type='linear', duration='1/5s')
    ET.ElementTree(doc).write(bundle / 'Info.fcpxml', encoding='utf-8', xml_declaration=True)
    pick('.fcpxmld-Ordner öffnen' if de else 'Open .fcpxmld folder', bundle.name)
    panel.locator('strong').filter(has_text='Bundle ' + lang).wait_for()
    panel.get_by_role('combobox').select_option(index=1)
    panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    panel.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    returned = download('FCPXML speichern' if de else 'Save FCPXML', 'returned.fcpxml')
    trims = sorted(Fraction(c.get('start')[:-1]) for c in ET.parse(returned).iter('asset-clip'))
    assert trims == [7202, 7202 + Fraction(1, 48000)], trims
    fade, = ET.parse(returned).findall('.//asset-clip/adjust-volume/param')
    assert Fraction(fade.find('fadeIn').get('duration')[:-1]) == Fraction(1, 48000)
    assert Fraction(fade.find('fadeOut').get('duration')[:-1]) == Fraction(1, 5)
    select.select_option('xmeml')
    loss = download('Prüfbericht speichern' if de else 'Save review report', 'loss.json')
    notices = json.loads(loss.read_text(encoding='utf-8'))['warnings']
    assert any(('separate Clip-Blenden × 2' if de else 'independent clip fades × 2') in w for w in notices), notices
    # The camera can stay offline for an audio-only import. Keep the original
    # selections in the report and limit its leaf cuts to the requested edit.
    choices = folder / 'Choices.fcpxml'
    choices.write_text('''<fcpxml version="1.10"><resources>
    <format id="f" frameDuration="1/25s"/>
    <asset id="vid" name="Camera" format="f" hasVideo="1" duration="2s"/>
    <asset id="snd" name="Recorder" hasAudio="1" audioRate="48000" audioChannels="2" duration="5s"/>
    <media id="mc"><multicam format="f" duration="2s">
      <mc-angle angleID="wide"><asset-clip ref="vid" duration="2s"/></mc-angle>
      <mc-angle angleID="boom"><asset-clip ref="snd" duration="2s" start="1/48000s"/></mc-angle>
    </multicam></media></resources>
    <project name="Source selection"><sequence format="f" duration="2s"><spine>
      <sync-clip name="Slate" offset="0s" duration="1s">
        <asset-clip ref="vid" duration="1s"><asset-clip ref="snd" lane="-1" duration="1s"/></asset-clip>
      </sync-clip>
      <mc-clip name="Shot" ref="mc" offset="1s" start="1s" duration="1s">
        <mc-source angleID="wide" srcEnable="video"/><mc-source angleID="boom" srcEnable="audio"/>
      </mc-clip>
    </spine></sequence></project></fcpxml>''', encoding='utf-8')
    pick('FCPXML importieren' if de else 'Import FCPXML', choices.name)
    panel.locator('strong').filter(has_text='Source selection').wait_for()
    page.set_viewport_size({'width': 375, 'height': 780})
    summary = panel.locator('summary').filter(has_text='Final-Cut-Quellclips' if de else 'Final Cut source clips')
    summary.click()
    panel.get_by_text('Bildwinkel wide' if de else 'Picture angle wide').wait_for()
    panel.get_by_text('Tonwinkel boom' if de else 'Audio angle boom').wait_for()
    panel.get_by_role('checkbox', name='Nur Audio und Marker' if de else 'Import audio and markers').check()
    panel.get_by_role('combobox').select_option(index=1)
    report = download('Prüfbericht speichern' if de else 'Save review report', 'choices.json')
    details = json.loads(report.read_text(encoding='utf-8'))
    assert details['missing'] == 0 and details['audioOnly'] and details['clips'] == 2, details
    sync, shot = details['fcpxml']['containers']
    assert sync['kind'] == 'sync-clip' and shot['kind'] == 'mc-clip'
    assert shot['videoAngle'] == 'wide' and shot['audioAngle'] == 'boom'
    sound, = details['fcpxml']['media']
    assert sound['name'] == 'Recorder' and sound['kind'] == 'Audio'
    cuts = sorted(details['fcpxml']['clips'], key=lambda x: x['startTime'])
    assert [c['containerId'] for c in cuts] == [sync['id'], shot['id']]
    assert abs(cuts[1]['sourceOffset'] - 1 - 1 / 48000) < 1e-9
    panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').click()
    panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    page.set_viewport_size({'width': 1170, 'height': 790})
    # EDL files have no universal frame-rate field. The browser shows
    # the reel and allows source clock correction without opening video.
    edl = folder / 'Review.edl'
    edl.write_text('TITLE: Slate 1\nFCM: DROP FRAME\n'
                   '001 R1 V C 02:00:00;00 02:00:01;00 00:00:59;29 00:01:01;01\n'
                   '* FROM CLIP NAME: Camera\n', encoding='utf-8')
    pick('CMX-3600-EDL importieren' if de else 'Import CMX 3600 EDL', edl.name)
    rate = panel.get_by_role('combobox')
    assert rate.input_value() == ''
    rate.select_option('25')
    panel.get_by_role('alert').wait_for()
    rate.select_option(label='29.97 fps')
    panel.locator('strong').filter(has_text='Slate 1').wait_for()
    start = panel.get_by_role('textbox')
    start.fill('02:00:01;00')
    assert start.get_attribute('aria-invalid') == 'true'
    start.fill('02:00:00;00')
    assert start.get_attribute('aria-invalid') == 'false'
    assert panel.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks').is_disabled()
    report = download('Prüfbericht speichern' if de else 'Save review report', 'edl.json')
    details = json.loads(report.read_text(encoding='utf-8'))
    assert details['format'] == 'CMX 3600' and details['dropFrame'] and details['missing'] == 1
    assert details['reels'][0]['reel'] == 'R1' and details['fps'] == 30000 / 1001
    assert abs(details['reels'][0]['sourceStart'] * details['fps'] - 215784) < 1e-6
    verify_ale(page, folder, lang)
    verify_premiere(page, folder, lang)
    assert not errors, errors
    print('PASS', lang, browser.version, clip.name, clip.range_in_parent(), clip.source_range)
    page.context.close()


if __name__ == '__main__':
    if not (DIST / 'index.html').is_file():
        raise SystemExit('Build the PWA with npm run build first.')
    handler = partial(SimpleHTTPRequestHandler, directory=str(DIST))
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        fixtures(folder)
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),
                                             args=['--disable-gpu', '--disable-dev-shm-usage'])
                url = f'http://127.0.0.1:{server.server_port}/'
                native = os.getenv('AAF_EXCHANGE_NATIVE')
                for language in ('en', 'de'):
                    run(browser, url, folder, language)
                    verify_hierarchy(browser, url, folder, language)
                    verify_speed(browser, url, folder, language)
                    verify_picture_reverse(browser, url, folder, language)
                    verify_selective(browser, url, folder, language)
                    if native:
                        from browser_aaf import verify_aaf
                        verify_selective_folder(browser, url, folder, language, native)
                        verify_selective_folder(browser, url, folder, language, native, editable=True)
                        verify_aaf(browser, url, folder, language, native)
                browser.close()
        finally:
            server.shutdown()
