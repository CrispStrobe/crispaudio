"""Exercise the standalone ALE editor in an open Delivery dialog."""
import opentimelineio as otio


def verify_ale(page, folder, lang):
    de = lang == 'de'
    original = page.viewport_size
    page.set_viewport_size({'width': 375, 'height': 740})
    heading = page.get_by_text('Avid ALE-Medienprotokoll' if de else 'Avid ALE media log', exact=True)
    heading.click()
    editor = heading.locator('..')
    source = folder / f'{lang}-source.ale'
    source.write_text('Heading\nFIELD_DELIM\tTABS\nFPS\t29.97\n\nColumn\n'
                      'Name\tRoll\tScene\tTake\tSource File\tStart\tOut\tSound\n\nData\n'
                      'Feld\tR1\t03\t01\tAußen.wav\t00:00:59;29\t00:01:00;02\t音\n'
                      'Haus\tR1\t03\t02\tSüd.wav\t00:09:59;29\t00:10:00;01\tTon\n', encoding='utf-8')
    with page.expect_file_chooser() as chooser:
        editor.get_by_role('button', name='ALE öffnen' if de else 'Open ALE').click()
    chooser.value.set_files(source)
    save = editor.get_by_role('button', name='ALE speichern' if de else 'Save ALE')
    save.wait_for()
    assert save.is_disabled()
    editor.get_by_text('Spalten zuordnen oder hinzufügen' if de else 'Map or add columns', exact=True).click()
    mapping = 'Spalte zuordnen' if de else 'Map column'
    for before, after in [('Roll', 'Tape'), ('Out', 'End'), ('Sound', 'Boom')]:
        editor.get_by_label(f'{mapping} · {before}', exact=True).fill(after)
    assert editor.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    editor.get_by_role('button', name='Nächster Eintrag' if de else 'Next entry').click()
    editor.get_by_role('textbox', name='Take', exact=True).fill('04')
    with page.expect_download() as download:
        save.click()
    path = folder / f'{lang}-return.ale'
    download.value.save_as(path)
    entries = otio.adapters.read_from_file(str(path))
    assert [entry.media_reference.target_url for entry in entries] == ['Außen.wav', 'Süd.wav']
    assert [entry.source_range.duration.value for entry in entries] == [1, 2]
    assert [entry.metadata['ALE']['Tape'] for entry in entries] == ['R1', 'R1']
    assert [entry.metadata['ALE']['Take'] for entry in entries] == ['01', '04']
    assert [entry.metadata['ALE']['Boom'] for entry in entries] == ['音', 'Ton']
    editor.get_by_role('button', name='Protokoll verwerfen' if de else 'Discard log').click()
    heading.click()
    page.set_viewport_size(original)
    print('PASS ALE', lang, '375px', len(entries), 'entries')
