"""Local synthetic Premiere project checks for the built Delivery dialog."""
import gzip
import json


def verify_premiere(page, folder, lang):
    de = lang == 'de'
    original = page.viewport_size
    page.set_viewport_size({'width': 375, 'height': 740})
    source = folder / f'{lang}.prproj'
    source.write_bytes(gzip.compress('''<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3">
  <Project ObjectRef="1"/>
  <Project ObjectID="1" Version="45"/>
  <Sequence ObjectUID="a"><Name>Scene A</Name></Sequence>
  <Sequence ObjectUID="b"><Name>Scène B</Name>
    <TrackGroups><TrackGroup><Second ObjectRef="2"/></TrackGroup></TrackGroups>
  </Sequence>
  <AudioTrackGroup ObjectID="2"><TrackGroup><Tracks><Track ObjectURef="t"/></Tracks></TrackGroup></AudioTrackGroup>
  <AudioClipTrack ObjectUID="t"><ClipTrack><ClipItems><TrackItems>
    <TrackItem ObjectRef="3"/>
  </TrackItems></ClipItems></ClipTrack></AudioClipTrack>
  <AudioClipTrackItem ObjectID="3"><ClipTrackItem><SubClip ObjectRef="4"/></ClipTrackItem></AudioClipTrackItem>
  <SubClip ObjectID="4"><Clip ObjectRef="5"/></SubClip>
  <AudioClip ObjectID="5"><Clip><Source ObjectRef="6"/></Clip></AudioClip>
  <AudioMediaSource ObjectID="6"><MediaSource><Media ObjectURef="m"/></MediaSource></AudioMediaSource>
  <Media ObjectUID="m"><Title>Dub</Title><FilePath>../Ton/Öl.wav</FilePath><OfflineReason>5</OfflineReason></Media>
  <Media ObjectUID="n"><FilePath>https://example.invalid/Unused.aep</FilePath></Media>
</PremiereData>'''.encode()))
    summary = 'Premiere-Projekt prüfen (.prproj)' if de else 'Inspect a Premiere project (.prproj)'
    panel = page.locator('details').filter(has=page.get_by_text(summary, exact=True)).last
    panel.locator('summary').first.click()
    with page.expect_file_chooser() as picker:
        panel.get_by_role('button', name='.prproj auswählen' if de else 'Choose .prproj').click()
    picker.value.set_files(source)
    panel.get_by_role('status').filter(has_text='gzip').wait_for()
    panel.get_by_text('https://example.invalid/Unused.aep', exact=True).wait_for()
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    panel.get_by_role('combobox').select_option(label='2. Scène B')
    panel.get_by_role('checkbox').check()
    panel.get_by_text('../Ton/Öl.wav', exact=True).wait_for()
    assert not panel.get_by_text('https://example.invalid/Unused.aep', exact=True).count()
    assert not page.evaluate("performance.getEntriesByType('resource').some(e => e.name.includes('example.invalid'))")
    with page.expect_download() as download:
        panel.get_by_role('button', name='Premiere-Bericht speichern' if de else 'Save Premiere report').click()
    dest = folder / f'{lang}.premiere.json'
    download.value.save_as(dest)
    report = json.loads(dest.read_text(encoding='utf-8'))
    assert report['projectVersion'] == '45' and len(report['media']) == 2
    assert report['sequences'][1]['mediaKeys'] == ['uid:m']
    assert sorted(report['warnings']) == ['dynamicLink', 'offline']
    source.write_bytes(b'\x1f\x8btruncated')
    panel.locator('input[accept=".prproj"]').set_input_files(source)
    panel.get_by_role('alert').wait_for()
    assert not panel.get_by_role('combobox').count()
    panel.locator('summary').first.click()
    page.set_viewport_size(original)
    print('PASS Premiere', lang, '375px', len(report['sequences']), 'sequences')
