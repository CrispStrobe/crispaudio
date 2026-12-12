"""Exercise Delivery against the real Rust AAF and portable examples with simulated Tauri IPC.

Only the synthetic fixture paths below are available to the browser. This does
not exercise an OS picker, Tauri permissions or an actual desktop webview.
"""
from fractions import Fraction
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import wave
from xml.etree import ElementTree as ET

import opentimelineio as otio

from aaf_exchange import Clock, Cut, Edit, Source, Track, read_aaf, write_aaf
from aaf_pcm import read_pcm


def verify_aaf(browser, url, folder, lang, native):
    de = lang == 'de'
    root = folder / f'aaf-{lang}'
    (root / 'moved').mkdir(parents=True)
    source = root / 'Tür #1.wav'
    moved = root / 'moved' / source.name
    original = root / 'source.aaf'
    processed = root / 'processed.aaf'
    output = root / 'export.aaf'
    portable = Path(native).with_name('portable' + Path(native).suffix)
    collected = root / 'Übergabe #3'
    relocated = root / 'Moved %2F'
    relinked = relocated / 'Relinked'
    package = root / 'Native #1'
    embedded = root / 'Embedded #2'
    returned_aaf = embedded / 'edit.aaf'
    extracted = root / 'edit-PCM'
    extracted_files = [extracted / f'{i:04}.wav' for i in range(1, 5)]
    verified_output = root / 'Verified'
    renamed = [root / 'First channel.wave', root / 'Second channel.bwf']
    pending = {}
    with wave.open(str(source), 'wb') as file:
        file.setparams((2, 2, 48000, 0, 'NONE', ''))
        file.writeframes(bytes(range(256)) * 64)
    samples = source.read_bytes()
    audio = Source(source.as_uri(), source.name, 48000, 2, 16, 4096, None, 'A001')
    cuts = [Cut('', None, 0, 13), Cut('Start', audio, 1, 2049),
            Cut('', None, 0, 1), Cut('End', audio, 4095, 1)]
    expected = Edit('AAF review', Clock(Fraction(3600), Fraction(25), False), [Track('Boom', 48000, cuts)])
    write_aaf(original, expected, {audio.url: read_pcm(source).summary})
    # Exercise the actual writer and reader on both sides of the Delivery
    # workflow. Check a dry compatibility export and an editable split return.
    wet = json.loads(subprocess.check_output([native, 'read', original], timeout=20))
    lane, = wet['tracks']
    lane.update(volume=.5, gainPoints=[dict(sample=0, value=.5), dict(sample=83, value=1)])
    lane['clips'][0].update(gain=.75, fadeIn=1, fadeOut=97)
    lane['clips'][1].update(gain=0)
    subprocess.run([native, 'write', processed, source], input=json.dumps(wet).encode(), check=True, timeout=20)
    source.rename(moved)
    calls = []
    errors = []

    def invoke(cmd, args):
        calls.append(cmd)
        if cmd == 'plugin:dialog|open':
            options = args['options']
            if options.get('directory') and not options['multiple']:
                return str(relocated if relocated.exists() and not relinked.exists() else root)
            if options['multiple'] and not options.get('filters'):
                return [str(moved)]
            name = options['filters'][0]['name']
            if name == 'AAF' and not options['multiple']:
                return str(returned_aaf if returned_aaf.exists() else processed)
            if name == 'Audio' and not options['multiple']:
                return str(moved)
            if name == 'WAV' and options['multiple']:
                assert options['defaultPath'] == str(extracted)
                return [str(path) for path in reversed(extracted_files)]
            if name == 'PCM' and not options['multiple']:
                index, = (i for i, p in enumerate(extracted_files) if p.name in options['title'])
                path = renamed[index // 2]
                assert path.suffix[1:] in options['filters'][0]['extensions']
                return str(path)
            if name == 'PCM' and options['multiple']:
                return [str(moved)]
        if cmd == 'plugin:dialog|save' and args['options']['filters'][0]['extensions'] == ['aaf']:
            return str(output)
        if cmd == 'plugin:fs|read_file':
            for path in [moved, *extracted_files]:
                if args['path'] == str(path):
                    return list(path.read_bytes())
        if cmd in ('preview_portable', 'preview_relink'):
            token = args.pop('requestId')
            if cmd == 'preview_portable':
                assert args['output'] == str(collected) and args['selected'] == [str(moved)]
                assert set(args['documents']) == {'otio', 'fcpxml', 'aaf'}
            else:
                assert args == {'output': str(relinked), 'root': str(relocated)}
            # Simulate token handoff between short-lived test drivers. Rust
            # queue tests exercise the actual in-process review reservation.
            assert token and not pending
            request = json.dumps(args).encode()
            preview = json.loads(subprocess.check_output([portable, '--preview'], input=request, timeout=20))
            pending[preview['token']] = request
            return preview
        if cmd == 'export_portable':
            subprocess.check_output([portable], input=pending.pop(args['token']), timeout=20)
            return None
        if cmd == 'import_linked_aaf' and args['path'] == str(processed):
            return json.loads(subprocess.check_output([native, 'read', processed], timeout=20))
        if cmd == 'export_linked_aaf' and args['output'] == str(output) and args['selected'] == [str(moved)]:
            assert [s['url'] for s in args['edit']['sources']] == [moved.as_uri()]
            subprocess.run([native, 'write', output, moved], input=json.dumps(args['edit']).encode(),
                           check=True, timeout=20)
            return None
        if cmd == 'preview_aaf_package' and args['output'] == str(package) and args['selected'] == [str(moved)]:
            assert args['handles'] == 0
            pending['once'] = json.dumps(args['edit']).encode()
            preview = subprocess.check_output([native, 'preview', package, '0', moved],
                                              input=pending['once'], timeout=20)
            return dict(token='once', **json.loads(preview))
        if cmd == 'export_aaf_package' and args == {'token': 'once'}:
            subprocess.check_output([native, 'package', package, '0', moved],
                                    input=pending.pop('once'), timeout=20)
            return None
        if cmd == 'preview_aaf_package' and args['output'] == str(embedded) and args['selected'] == [str(moved)]:
            assert args['embedded'] and args['channels'] == 'split' and args['handles'] == 1
            pending['split'] = json.dumps(args['edit']).encode()
            preview = subprocess.check_output([native, 'preview-embed', embedded, '1', 'split', moved],
                                              input=pending['split'], timeout=20)
            summary = json.loads(preview)
            assert [item['channel'] for item in summary['media']] == ['left', 'left', 'right', 'right']
            return dict(token='split', **summary)
        if cmd == 'export_aaf_package' and args == {'token': 'split'}:
            subprocess.check_output([native, 'embed', embedded, '1', 'split', moved],
                                    input=pending.pop('split'), timeout=20)
            return None
        if cmd == 'preview_aaf_package' and args['output'] == str(verified_output):
            assert not pending and args['embedded'] and args['handles'] == 0
            assert args['selected'] == list(map(str, renamed))
            assert [s['url'] for s in args['edit']['sources']] == [p.as_uri() for p in renamed for _ in range(2)]
            assert args['identities'] == [
                dict(bits=16, sha256=sha256(sha256(p.read_bytes()[44:]).digest()).hexdigest())
                for p in renamed for _ in range(2)]
            request = json.dumps(args).encode()
            summary = subprocess.check_output([native, 'preview-verified', verified_output], input=request, timeout=20)
            pending['verified'] = request
            return dict(token='verified', **json.loads(summary))
        if cmd == 'export_aaf_package' and args == {'token': 'verified'}:
            subprocess.check_output([native, 'embed-verified', verified_output],
                                    input=pending.pop('verified'), timeout=20)
            return None
        if cmd == 'extract_aaf':
            assert args.pop('requestId') and args == {'path': str(returned_aaf), 'output': str(extracted)}
            edit = json.loads(subprocess.check_output([native, 'extract-linked', returned_aaf, extracted], timeout=20))
            assert len(edit['tracks']) == 2
            for track in edit['tracks']:
                assert 'volume' not in track
                assert track['gainPoints'] == [dict(sample=0, value=.25), dict(sample=83, value=.5)]
                a, b = track['clips']
                assert (a['gain'], a['fadeIn'], a['fadeOut'], b['gain']) == (.75, 1, 97, 0)
            assert [s['url'] for s in edit['sources']] == [p.as_uri() for p in extracted_files]
            # The fixture fits one PCM identity page. Hash only the payload.
            assert edit['pcmLinks'] == [
                dict(frames=4096, bits=16, codec=1, sha256=sha256(sha256(p.read_bytes()[44:]).digest()).hexdigest())
                for p in extracted_files]
            return edit
        errors.append(cmd)
        raise ValueError(f'Unexpected simulated IPC command: {cmd}')

    def session():
        page = browser.new_page(viewport={'width': 1170, 'height': 790}, locale='de-DE' if de else 'en-US')
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.add_init_script(f"localStorage.setItem('i18nextLng', '{lang}')")
        page.goto(url)
        menu = page.get_by_role('button', name='Ablage' if de else 'File', exact=True).first
        menu.wait_for()
        page.expose_function('fixtureInvoke', invoke)
        page.evaluate('() => {window.__TAURI_INTERNALS__ = {invoke: (cmd, args) => window.fixtureInvoke(cmd, args)}}')
        menu.click()
        page.get_by_text('Ausgabe…' if de else 'Delivery…', exact=True).first.click()
        panel = page.get_by_role('region', name='Schnittaustausch' if de else 'Timeline exchange', exact=True)
        return page, panel

    page, panel = session()

    def button(en, german):
        return panel.get_by_role('button', name=german if de else en, exact=True)

    try:
        button('Import linked AAF', 'Verknüpftes AAF importieren').click()
        panel.get_by_text('AAF review', exact=True).wait_for()
        apply = button('Add as new tracks', 'Als neue Spuren hinzufügen')
        assert panel.get_by_role('checkbox', name='Importierte Pegel' if de else 'Apply imported gain').is_checked()
        assert apply.is_disabled() and calls == ['plugin:dialog|open', 'import_linked_aaf']
        panel.get_by_role('button', name='Datei wählen · Audio' if de else 'Choose file · Audio').click()
        apply.click()
        panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
        button('Review cut exchange', 'Schnittaustausch prüfen').click()
        panel.get_by_role('combobox').select_option('aaf')
        def mode(en, german):
            return panel.get_by_role('radio', name=german if de else en, exact=True)
        assert mode('Keep track faders and automation separate', 'Spurregler und Automation getrennt übernehmen').is_checked()
        dry = mode('Cuts and gaps only', 'Nur Schnitte und Pausen')
        dry.check()
        panel.get_by_text('Stumme Abschnitte' if de else 'Silent passages').wait_for()
        save = button('Save linked AAF', 'Verknüpftes AAF speichern')
        assert save.is_disabled() and not output.exists()
        button('Select original recordings', 'Originalaufnahmen auswählen').click()
        save.click()
        panel.get_by_role('status').filter(has_text=str(output)).wait_for()
        assert not errors, errors
        assert calls.count('plugin:fs|read_file') == calls.count('export_linked_aaf') == 1
        assert moved.read_bytes() == samples
        page.set_viewport_size({'width': 375, 'height': 740})
        panel.get_by_role('radio', name='Gekürzte WAVs mit Schnittreserven kopieren' if de
                          else 'Copy trimmed WAVs with handles').check()
        panel.get_by_role('textbox', name='Neuer Ordnername' if de else 'New folder name').fill(package.name)
        button('Choose destination and preview', 'Ziel wählen und Vorschau prüfen').click()
        panel.get_by_text(str(package / 'edit.aaf'), exact=True).wait_for()
        assert not package.exists()
        assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        button('Save AAF and WAVs', 'AAF und WAVs speichern').click()
        panel.get_by_role('status').filter(has_text=str(package / 'edit.aaf')).wait_for()
        assert calls.count('preview_aaf_package') == calls.count('export_aaf_package') == 1
        assert not pending and not errors, (calls, errors)
        assert moved.read_bytes() == samples
        for i, (offset, frames) in enumerate([(1, 2049), (4095, 1)], 1):
            with wave.open(str(package / 'media' / f'{i:04}.wav'), 'rb') as copied:
                assert copied.getnframes() == frames
                assert copied.readframes(frames) == samples[44 + 4 * offset:44 + 4 * (offset + frames)]
        trimmed, = read_aaf(package / 'edit.aaf', set()).tracks
        assert [(item.offset, item.source.frames) for item in trimmed.items if item.source] == [(0, 2049), (0, 1)]
        mode('Combine each track fader with its automation', 'Spurregler in die Automation einrechnen').check()
        assert save.is_disabled()
        button('Select original recordings', 'Originalaufnahmen auswählen').click()
        panel.get_by_role('radio', name='Gekürzten PCM-Ton mit Schnittreserven einbetten' if de
                          else 'Embed trimmed PCM with handles').check()
        panel.get_by_role('combobox', name='Stereoaufnahmen' if de else 'Stereo recordings').select_option('split')
        panel.get_by_role('combobox', name='Reserve je Seite' if de else 'Handles per side').select_option('1')
        panel.get_by_role('textbox', name='Neuer Ordnername' if de else 'New folder name').fill(embedded.name)
        button('Choose destination and preview', 'Ziel wählen und Vorschau prüfen').click()
        panel.get_by_text(str(returned_aaf), exact=True).wait_for()
        assert not embedded.exists()
        assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        button('Save embedded AAF', 'Eingebettetes AAF speichern').click()
        panel.get_by_role('status').filter(has_text=str(returned_aaf)).wait_for()
        assert list(embedded.iterdir()) == [returned_aaf]
        assert moved.read_bytes() == samples
        # Collect the same two edits and one complete source in all formats.
        button('Collect originals', 'Originaldateien sammeln').click()
        panel.get_by_role('checkbox', name='FCPXML 1.10').check()
        panel.get_by_role('checkbox', name='AAF · PCM').check()
        dry.check()
        panel.get_by_role('textbox', name='Neuer Ordnername' if de else 'New folder name').fill(collected.name)
        check = button('Choose destination and check files', 'Ziel wählen und Dateien prüfen')
        assert check.is_disabled()
        button('Select media files', 'Mediendateien auswählen').click()
        check.click()
        digest = panel.get_by_text('SHA-256 ' + sha256(samples).hexdigest(), exact=True)
        digest.wait_for()
        assert not collected.exists() and panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        button('Save portable package', 'Medienpaket speichern').click()
        panel.get_by_role('status').filter(has_text=str(collected)).wait_for()
        assert moved.read_bytes() == samples
        moved.unlink()
        collected.rename(relocated)
        button('Relink moved package', 'Verschobenes Paket neu verknüpfen').click()
        button('Choose package and verify', 'Paket wählen und prüfen').click()
        digest.wait_for()
        assert not relinked.exists()
        button('Save relinked edits', 'Neu verknüpfte Schnittlisten speichern').click()
        panel.get_by_role('status').filter(has_text=str(relinked)).wait_for()
        assert calls.count('preview_portable') == calls.count('preview_relink') == 1
        assert calls.count('export_portable') == 2 and not pending and not errors
        copy, = (relocated / 'media').iterdir()
        assert copy.read_bytes() == samples
        timeline = otio.adapters.read_from_file(str(relinked / 'edit.otio'))
        assert timeline.tracks[0].metadata['crispaudio']['mix']['volume'] == .5
        assert list(timeline.find_clips())[1].metadata['crispaudio']['audio']['gain'] == 0
        assert [c.media_reference.target_url for c in timeline.find_clips()] == [copy.as_uri()] * 2
        xml = ET.parse(relinked / 'edit.fcpxml')
        assert [r.get('src') for r in xml.iter('media-rep')] == [copy.as_uri()]
        sound, = read_aaf(relinked / 'edit.aaf', set()).tracks
        assert [(c.source.url, c.offset) for c in sound.items if c.source] == [
            (copy.as_uri(), 1), (copy.as_uri(), 4095)]
        print('PASS portable', lang, 'simulated IPC, whole WAV, moved OTIO, FCPXML and linked AAF')
        # Reopen the emitted binary through pyaaf2 without the moved file present.
        returned = read_aaf(output, set())
        assert returned.clock == expected.clock
        track, = returned.tracks
        assert (track.name, track.rate) == ('Boom', 48000)
        assert [item.name for item in track.items if item.source] == ['Start', 'End']
        assert [(item.source is not None, item.offset, item.length) for item in track.items] == [
            (False, 0, 13), (True, 1, 2049), (False, 0, 1), (True, 4095, 1)]
        for item in track.items:
            if item.source:
                assert item.source.url == moved.as_uri() and item.source.reel == 'A001'
                assert (item.source.rate, item.source.channels, item.source.frames) == (48000, 2, 4096)
        button('Import embedded AAF', 'Eingebettetes AAF importieren').click()
        extract = button('Choose destination and extract WAVs', 'Ziel wählen und WAVs entpacken')
        extract.wait_for()
        assert not extracted.exists()
        extract.click()
        apply.wait_for()
        assert apply.is_disabled() and calls.count('plugin:fs|read_file') == 1
        assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        # The linked option uses an actual FileList, independent of path
        # matching and the simulated whole-file Tauri read command.
        def select_links(paths):
            with page.expect_file_chooser() as picker:
                button('Verify and link extracted WAVs', 'Extrahierte WAV-Dateien prüfen und verknüpfen').click()
            assert picker.value.is_multiple()
            picker.value.set_files(paths)

        verified = panel.get_by_role('status').filter(
            has_text='Alle Aufnahmen geprüft.' if de else 'All recordings verified.')
        resident = button('Select all extracted WAVs', 'Alle entpackten WAVs auswählen')
        select_links(extracted_files[::-1])
        verified.wait_for()
        assert apply.is_enabled() and resident.is_hidden()
        assert panel.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        # A same-name, same-size replacement with a changed final sample
        # must invalidate all assignments, including the last good batch.
        altered = root / extracted_files[-1].name
        changed = bytearray(extracted_files[-1].read_bytes())
        changed[-1] ^= 1
        altered.write_bytes(changed)
        select_links([*extracted_files[:-1], altered])
        panel.get_by_role('alert').filter(
            has_text='Die WAV-Dateien konnten nicht bestätigt werden' if de else 'The WAVs could not be verified').wait_for()
        assert apply.is_disabled() and verified.is_hidden()
        select_links(extracted_files)
        verified.wait_for()
        assert apply.is_enabled() and calls.count('plugin:fs|read_file') == 1
        button('Change source', 'Quelle ändern').click()
        assert apply.is_disabled() and verified.is_hidden()
        print('PASS verified AAF links', lang, 'reverse order, changed sample refusal, retry, no whole-file IPC')
        # Preserve the resident batch and Apply coverage on the same edit.
        resident.click()
        for i, path in enumerate(extracted_files):
            with wave.open(str(path), 'rb') as wav:
                assert wav.getnchannels() == 1 and wav.getnframes() == 4096
                expected_pcm = b''.join(samples[n:n+2] for n in range(44 + (i // 2) * 2, len(samples), 4))
                assert wav.readframes(4096) == expected_pcm
            panel.get_by_text(str(path), exact=True).wait_for()
        assert [p for p in panel.locator('p').all_text_contents() if p.startswith(str(extracted))] == [
            str(path) for path in extracted_files]
        apply.click()
        panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
        assert calls.count('extract_aaf') == 1 and calls.count('plugin:fs|read_file') == 5
        assert not pending and not errors, (calls, errors)
        print('PASS AAF', lang, 'simulated IPC, linked + embedded split PCM, WAV extraction and Apply')

        # Reopen in a fresh session with no path-bearing resident sources.
        # Four extracted cuts use two distinct recordings. Authorize each once.
        page.context.close()
        extracted = root / 'Verified-PCM'
        extracted_files = [extracted / f'{i:04}.wav' for i in range(1, 5)]
        page, panel = session()
        button('Import embedded AAF', 'Eingebettetes AAF importieren').click()
        panel.get_by_role('textbox', name='Neuer Ordnername' if de else 'New folder name').fill(extracted.name)
        button('Choose destination and extract WAVs', 'Ziel wählen und WAVs entpacken').click()
        select_links(extracted_files)
        panel.get_by_role('status').filter(
            has_text='Alle Aufnahmen geprüft.' if de else 'All recordings verified.').wait_for()
        button('Add as new tracks', 'Als neue Spuren hinzufügen').click()
        panel.get_by_text('Spuren hinzugefügt.' if de else 'Tracks added.').wait_for()
        button('Review cut exchange', 'Schnittaustausch prüfen').click()
        panel.get_by_role('combobox').select_option('aaf')
        panel.get_by_role('textbox', name='Neuer Ordnername' if de else 'New folder name').fill(verified_output.name)
        assert mode('Embed trimmed PCM with handles', 'Gekürzten PCM-Ton mit Schnittreserven einbetten').is_checked()
        choose = panel.get_by_role('button', name='Original für' if de else 'Select original for')
        preview = button('Choose destination and preview', 'Ziel wählen und Vorschau prüfen')
        assert choose.count() == 2 and preview.is_disabled()
        for i, path in enumerate(renamed):
            path.write_bytes(extracted_files[2*i].read_bytes())
            choose.nth(i).click()
        preview.click()
        result = verified_output / 'edit.aaf'
        panel.get_by_text(str(result), exact=True).wait_for()
        assert not verified_output.exists()
        button('Save embedded AAF', 'Eingebettetes AAF speichern').click()
        panel.get_by_role('status').filter(has_text=str(result)).wait_for()
        checked = root / 'Checked'
        subprocess.check_output([native, 'extract', result, checked], timeout=20)
        for i, path in enumerate(sorted(checked.glob('*.wav'))):
            offset, count = [(1, 2049), (4095, 1)][i % 2]
            data = renamed[i // 2].read_bytes()
            assert path.read_bytes()[44:] == data[44 + offset*2:44 + (offset + count)*2]
        assert len(list(checked.glob('*.wav'))) == 4 and not pending and not errors
        assert calls.count('plugin:fs|read_file') == 5
        print('PASS verified AAF re-export', lang, 'two renamed recordings, four exact cut windows')
    except Exception:
        print('AAF bridge failure', lang, calls, errors, panel.get_by_role('alert').all_text_contents())
        raise
    finally:
        page.context.close()
