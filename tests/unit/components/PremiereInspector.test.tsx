import {Blob as NodeBlob} from 'node:buffer';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {PremiereInspector} from '../../../src/components/timeline/PremiereInspector';
import {useProjectStore} from '../../../src/stores/projectStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));
const {saveText} = vi.hoisted(() => ({saveText: vi.fn()}));
vi.mock('../../../src/lib/transcript', () => ({saveText}));

const project = `<PremiereData Version="3"><Project ObjectID="1" Version="45"/>
  <Sequence ObjectUID="S"><Name>Bild</Name></Sequence><Sequence ObjectUID="T"><Name>Text</Name></Sequence>
  ${Array.from({length: 7}, (_, i) => `<Media ObjectUID="m${i}"><FilePath>../${i}.mov</FilePath></Media>`).join('')}
  <VideoFilterComponent ObjectID="2"><MatchName>AE.ADBE Text</MatchName></VideoFilterComponent></PremiereData>`;
const button = (key: string) => screen.getByRole('button', {name: 'premiereInspector.' + key});
function choose(xml: string) {
  const file = Object.assign(new NodeBlob([xml]), {name: 'Blick.prproj'});
  fireEvent.change(document.querySelector('input[accept=".prproj"]')!, {target: {files: [file]}});
}

afterEach(() => {cleanup(); saveText.mockReset();});

it('pages project media, filters the chosen sequence and exports the full report without touching the edit', async () => {
  const initial = useProjectStore.getState();
  render(<PremiereInspector/>);
  fireEvent.click(screen.getByText('premiereInspector.title'));
  choose(project);
  await screen.findByText('../0.mov');
  expect(screen.queryByText('../6.mov')).toBeNull();
  expect(screen.getByText('premiereInspector.warnings.graphics')).toBeInTheDocument();
  fireEvent.click(button('next'));
  expect(screen.getByText('../6.mov')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox'), {target: {value: '1'}});
  expect(screen.getByText('../0.mov')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.queryByText('../0.mov')).toBeNull();
  saveText.mockRejectedValueOnce(new Error('private path'));
  fireEvent.click(button('save'));
  expect(await screen.findByRole('alert')).toHaveTextContent('premiereInspector.saveFailed');
  fireEvent.click(button('save'));
  await waitFor(() => expect(button('save')).toBeEnabled());
  const [text, name, extension] = saveText.mock.calls[1];
  expect(JSON.parse(text).media).toHaveLength(7);
  expect([name, extension]).toEqual(['Premiere-inspection', 'json']);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(useProjectStore.getState()).toBe(initial);
});

it('clears a previous report before presenting a broken replacement', async () => {
  render(<PremiereInspector/>);
  fireEvent.click(screen.getByText('premiereInspector.title'));
  choose(project);
  await screen.findByRole('combobox');
  choose('<bad/>');
  expect(await screen.findByRole('alert')).toHaveTextContent('premiereInspector.invalid');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('button', {name: 'premiereInspector.save'})).toBeNull();
});
