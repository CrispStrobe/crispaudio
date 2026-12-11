"""Local synthetic Premiere project checks for the built Delivery dialog."""
import gzip
import json

import opentimelineio as otio


def verify_premiere(page, folder, lang):
    de = lang == 'de'
    original = page.viewport_size
    page.set_viewport_size({'width': 375, 'height': 740})
    source = folder / f'{lang}.prproj'
    source.write_bytes(gzip.compress('''<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3">
  <Project ObjectRef="1"/>
  <Project ObjectID="1" Version="45"/>
  <Sequence ObjectUID="a"><Name>Scene A</Name>
    <TrackGroups><TrackGroup><Second ObjectRef="7"/></TrackGroup></TrackGroups>
  </Sequence>
  <AudioTrackGroup ObjectID="7"><TrackGroup><FrameRate>5292000</FrameRate><Tracks><Track ObjectURef="outer"/></Tracks></TrackGroup></AudioTrackGroup>
  <AudioClipTrack ObjectUID="outer"><ClipTrack><ClipItems><TrackItems>
    <TrackItem ObjectRef="8"/>
  </TrackItems></ClipItems></ClipTrack></AudioClipTrack>
  <AudioClipTrackItem ObjectID="8"><ClipTrackItem>
    <TrackItem><Start>127008000000</Start><End>254016000000</End></TrackItem>
    <SubClip ObjectRef="9"/></ClipTrackItem></AudioClipTrackItem>
  <SubClip ObjectID="9"><Name>Nested dub</Name><Clip ObjectRef="10"/></SubClip>
  <AudioClip ObjectID="10"><Clip><Source ObjectRef="11"/>
    <InPoint>317520000000</InPoint><OutPoint>444528000000</OutPoint></Clip></AudioClip>
  <AudioSequenceSource ObjectID="11"><SequenceSource><Sequence ObjectURef="b"/></SequenceSource></AudioSequenceSource>
  <Sequence ObjectUID="b"><Name>Scène B</Name>
    <TrackGroups><TrackGroup><Second ObjectRef="2"/></TrackGroup></TrackGroups>
  </Sequence>
  <AudioTrackGroup ObjectID="2"><TrackGroup><FrameRate>5292000</FrameRate><Tracks><Track ObjectURef="t"/></Tracks></TrackGroup></AudioTrackGroup>
  <AudioClipTrack ObjectUID="t"><ClipTrack><ClipItems><TrackItems>
    <TrackItem ObjectRef="3"/>
  </TrackItems></ClipItems></ClipTrack></AudioClipTrack>
  <AudioClipTrackItem ObjectID="3"><ClipTrackItem>
    <TrackItem><Start>254016000000</Start><End>508032000000</End></TrackItem>
    <SubClip ObjectRef="4"/></ClipTrackItem></AudioClipTrackItem>
  <SubClip ObjectID="4"><Name>Native dub</Name><Clip ObjectRef="5"/></SubClip>
  <AudioClip ObjectID="5"><Clip><Source ObjectRef="6"/>
    <InPoint>5292000</InPoint><OutPoint>254021292000</OutPoint></Clip></AudioClip>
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
    assert sorted(report['warnings']) == ['dynamicLink', 'nested', 'offline']
    exchange = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)
    panel.get_by_role('button', name='Premiere-Schnitte prüfen' if de else 'Review Premiere cuts').click()
    exchange.locator('strong').filter(has_text='Scène B').wait_for()
    apply = exchange.get_by_role('button', name='Als neue Spuren hinzufügen' if de else 'Add as new tracks')
    assert apply.is_disabled()  # The offline path must not cause an automatic binding.
    assert exchange.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    with page.expect_file_chooser() as picker:
        exchange.get_by_role('button', name='Datei wählen · Audio' if de else 'Choose file · Audio').click()
    picker.value.set_files(folder / 'Sound.wav')
    with page.expect_download() as download:
        exchange.get_by_role('button', name='Prüfbericht speichern' if de else 'Save review report').click()
    review_path = folder / f'{lang}.prproj-review.json'
    download.value.save_as(review_path)
    details = json.loads(review_path.read_text(encoding='utf-8'))
    assert details['format'] == 'PremiereData' and details['missing'] == 0
    assert details['premiere']['key'] == 'uid:b'
    assert details['premiere']['tracks'][0]['clips'][0]['sourceOffset'] == 1 / 48000
    apply.click()
    exchange.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    exchange.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    exchange.get_by_role('combobox').select_option('Clip.2')
    with page.expect_download() as download:
        exchange.get_by_role('button', name='OTIO-Schnitte speichern' if de else 'Save OTIO cuts').click()
    exported = folder / f'{lang}.prproj.otio'
    download.value.save_as(exported)
    timeline = otio.adapters.read_from_file(str(exported))
    cut, = (clip for clip in timeline.find_clips() if clip.name == 'Native dub')
    assert cut.range_in_parent().start_time.to_seconds() == 1
    assert cut.source_range.start_time.to_seconds() == 1 / 48000
    assert cut.source_range.duration.to_seconds() == 1
    assert not page.evaluate("performance.getEntriesByType('resource').some(e => e.name.includes('example.invalid'))")
    panel.locator('summary').first.click()
    # The parent cuts half a second out of the child, retaining its sample slip.
    panel.get_by_role('combobox').select_option(label='1. Scene A')
    expand = panel.get_by_role('checkbox', name='Verschachtelte Sequenzen' if de else 'Expand nested sequences')
    assert not expand.is_checked()
    expand.check()
    assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    panel.get_by_role('button', name='Premiere-Schnitte prüfen' if de else 'Review Premiere cuts').click()
    exchange.locator('strong').filter(has_text='Scene A').wait_for()
    exchange.get_by_role('combobox').select_option(index=1)
    with page.expect_download() as download:
        exchange.get_by_role('button', name='Prüfbericht speichern' if de else 'Save review report').click()
    download.value.save_as(review_path)
    nested = json.loads(review_path.read_text(encoding='utf-8'))['premiere']
    assert nested['nests'] == 'expand' and nested['nestedSequenceKeys'] == ['uid:b']
    track, = nested['tracks']
    item, = track['clips']
    assert item['name'] == 'Native dub' and item['mediaKey'] == 'media:Audio:uid:m'
    assert item['duration'] == item['startTime'] == 0.5
    assert item['sourceOffset'] == 12001 / 48000
    apply.click()
    exchange.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
    exchange.get_by_role('button', name='Schnittaustausch prüfen' if de else 'Review cut exchange').click()
    exchange.get_by_role('combobox').select_option('Clip.2')
    with page.expect_download() as download:
        exchange.get_by_role('button', name='OTIO-Schnitte speichern' if de else 'Save OTIO cuts').click()
    download.value.save_as(exported)
    timeline = otio.adapters.read_from_file(str(exported))
    uses = sorted((clip.range_in_parent().start_time.to_seconds(), clip.source_range.start_time.to_seconds(),
                   clip.source_range.duration.to_seconds()) for clip in timeline.find_clips() if clip.name == 'Native dub')
    assert uses == [(0.5, 12001 / 48000, 0.5), (1, 1 / 48000, 1)], uses
    panel.locator('summary').first.click()
    source.write_bytes(b'\x1f\x8btruncated')
    panel.locator('input[accept=".prproj"]').set_input_files(source)
    panel.get_by_role('alert').wait_for()
    assert not panel.get_by_role('combobox').count()
    panel.locator('summary').first.click()
    page.set_viewport_size(original)
    print('PASS Premiere', lang, '375px', len(report['sequences']), 'sequences')
