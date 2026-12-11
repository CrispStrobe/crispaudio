#!/usr/bin/env python3
"""Exercise a built PWA via the English and German Delivery dialogs.

Run npm run build first. Optional test environment: playwright==1.62.0,
opentimelineio==0.18.1, otio-ale-adapter==1.1.0 and Playwright Chromium (or set
CHROMIUM_EXECUTABLE). Uses ephemeral browser contexts and a loopback server.
Set AAF_EXCHANGE_NATIVE to the Rust exchange example for the simulated desktop
bridge check. Build the portable example alongside it and install pyaaf2==1.7.1.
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
</audio></media></file></clipitem></track></audio></media>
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
    assert out.findtext('.//file/timecode/frame') == '180000'
    assert out.findtext('.//file/timecode/reel/name') == 'U1'
    assert out.findtext('.//file/media/audio/samplecharacteristics/samplerate') == '48000'
    assert out.findtext('.//clipitem/start') == '75' and out.findtext('.//clipitem/in') == '50'
    assert out.findtext('.//marker/in') == '76'
    select.select_option('Clip.2')
    path = download('OTIO-Schnitte speichern' if de else 'Save OTIO cuts', 'otio')
    timeline = otio.adapters.read_from_file(str(path))
    clip, = timeline.find_clips()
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
                    if native:
                        from browser_aaf import verify_aaf
                        verify_aaf(browser, url, folder, language, native)
                browser.close()
        finally:
            server.shutdown()
