import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {createInstance} from 'i18next';
import {I18nextProvider} from 'react-i18next';
import en from '../../../src/i18n/locales/en/translation.json';
import de from '../../../src/i18n/locales/de/translation.json';
import {AleLogControls} from '../../../src/components/timeline/AleLogControls';
import {aleLimits} from '../../../src/lib/interchange/ale';
import {readAle} from '../../../src/lib/interchange/readAle';
import {useProjectStore} from '../../../src/stores/projectStore';

const saveText = vi.hoisted(() => vi.fn());
vi.mock('../../../src/lib/transcript', () => ({saveText}));
afterEach(() => {cleanup(); saveText.mockReset();});

const data = [
  'Heading', 'FIELD_DELIM\tTABS', 'FPS\t25', '', 'Column',
  'Name\tReel\tClip path\tStart\tOut\tNotes', '', 'Data',
  'Door\tA001\tfile:///Tür.wav\t00:00:00:00\t00:00:00:05\tBühne',
  'Room\tA001\thttps://example.invalid/Room.wav\t00:00:10:01\t00:00:11:00\t柚',
].join('\n');

async function view(lang: 'en' | 'de') {
  const translation = lang === 'de' ? de : en;
  const i18n = createInstance();
  await i18n.init({lng: lang, resources: {[lang]: {translation}}, interpolation: {escapeValue: false}});
  render(<I18nextProvider i18n={i18n}><AleLogControls/></I18nextProvider>);
  fireEvent.click(screen.getByText(translation.ale.title));
  return translation.ale;
}

const button = (name: string) => screen.getByRole('button', {name});
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), {target: {value}});
function choose(file: object) {
  fireEvent.change(document.querySelector('input[accept=".ale"]')!, {target: {files: [file]}});
}

it.each(['en', 'de'] as const)('edits a separate log in %s and maps custom source columns without importing clips', async lang => {
  const before = useProjectStore.getState();
  const history = useProjectStore.temporal.getState();
  const ui = await view(lang);
  choose({size: data.length, arrayBuffer: async () => new TextEncoder().encode(data).buffer});
  await screen.findByDisplayValue('Door');
  expect(button(ui.save)).toBeDisabled();
  fireEvent.click(screen.getByText(ui.mapping));
  change(ui.map + ' · Reel', 'Tape');
  change(ui.map + ' · Clip path', 'Source File');
  change(ui.map + ' · Out', 'End');
  change(ui.map + ' · Notes', 'Scene');
  change(ui.column, 'Take');
  fireEvent.click(button(ui.addColumn));
  change('Take', '001');
  fireEvent.click(button(ui.next));
  change('Take', '002');
  change(ui.map + ' · Notes', 'Tape');
  expect(button(ui.save)).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(ui.invalidColumn);
  change(ui.map + ' · Notes', 'Scene');
  fireEvent.click(button(ui.save));
  await waitFor(() => expect(button(ui.save)).toBeEnabled());
  expect(saveText).toHaveBeenCalledWith(expect.any(String), 'media-log', 'ale');
  const log = readAle(saveText.mock.calls[0][0]);
  expect(log.columns).toEqual(['Name', 'Tape', 'Source File', 'Start', 'End', 'Scene', 'Take']);
  expect(log.rows.map(row => row.slice(-2))).toEqual([['Bühne', '001'], ['柚', '002']]);
  expect(log.rows.map(row => row[1])).toEqual(['A001', 'A001']);
  expect(useProjectStore.getState()).toBe(before);
  expect(useProjectStore.temporal.getState()).toBe(history);
});

it('selects a draft with an invalid source range on a different page and validates again before export', async () => {
  const ui = await view('en');
  const document = data.replace('Out', 'End').replace('00:00:11:00', '00:00:10:00');
  choose({size: document.length, arrayBuffer: async () => new TextEncoder().encode(document).buffer});
  await screen.findByDisplayValue('Door');
  fireEvent.click(button(ui.save));
  expect(screen.getByDisplayValue('Room')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(ui.clock);
  expect(saveText).not.toHaveBeenCalled();
  change('End', '00:00:11:00');
  saveText.mockRejectedValueOnce(new Error('local path'));
  fireEvent.click(button(ui.save));
  expect(await screen.findByRole('alert')).toHaveTextContent(en.otio.saveError);
  expect(screen.getByDisplayValue('Room')).toBeInTheDocument();
});

it('creates a new NTSC log with a one-frame range and can remove a blank entry', async () => {
  const ui = await view('en');
  fireEvent.change(screen.getByRole('combobox'), {target: {value: '29.97'}});
  fireEvent.click(button(ui.new));
  change('Name', 'Set');
  change('Scene', '01');
  change('Start', '00:00:59;29');
  change('Duration', '00:00:00;01');
  expect(screen.getByText(/00:01:00;02/)).toBeInTheDocument();
  fireEvent.click(button(ui.add));
  fireEvent.click(button(ui.remove));
  fireEvent.click(button(ui.save));
  await waitFor(() => expect(button(ui.save)).toBeEnabled());
  const log = readAle(saveText.mock.calls[0][0]);
  expect(log.heading).toContainEqual(['FPS', '29.97']);
  expect(log.rows).toHaveLength(1);
  expect(log.rows[0].slice(0, 2)).toEqual(['Set', '01']);
  fireEvent.click(button(ui.close));
  expect(button(ui.open)).toBeEnabled();
});

it('refuses oversized files before reading them and rejects corrupt UTF-8', async () => {
  const ui = await view('de');
  const arrayBuffer = vi.fn();
  choose({size: aleLimits.bytes + 1, arrayBuffer});
  expect(arrayBuffer).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(ui.limit);
  choose({size: 2, arrayBuffer: async () => Uint8Array.of(0xc3, 0x28).buffer});
  expect(await screen.findByRole('alert')).toHaveTextContent(ui.encoding);
});
