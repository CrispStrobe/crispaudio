import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {GraphicControls} from '../../../src/components/timeline/GraphicControls';
import {TITLE_PRESETS} from '../../../src/lib/graphics';
import {useProjectStore} from '../../../src/stores/projectStore';
import {useUIStore} from '../../../src/stores/uiStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key, i18n: {language: 'en'}}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));
const {open, readTextFile} = vi.hoisted(() => ({open: vi.fn(), readTextFile: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({open}));
vi.mock('@tauri-apps/plugin-fs', () => ({readTextFile}));

const lane = () => useProjectStore.getState().project.video!.captions!;
beforeEach(() => {
  useUIStore.setState({timelineRecording: false});
  useProjectStore.getState().loadProjectState({
    ...useProjectStore.getInitialState().project, duration: 3,
    transcript: [{id: 'speech', start: 0, end: 2, text: 'Transcript', speaker: 'Private'}],
    video: {
      path: '/picture.mov', duration: 3, session: {} as never,
      captions: {
        id: 'cc', name: 'Captions', visible: true, locked: false, rippleEnabled: true, burnIn: false,
        style: TITLE_PRESETS.caption, fcpxRole: 'Subtitles.de',
        cues: [{id: 'original', start: 0, end: 1, text: 'Guten Morgen'}],
      },
    },
  }, new Map());
  useProjectStore.temporal.getState().clear();
  render(<GraphicControls/>);
  act(() => { window.dispatchEvent(new CustomEvent('crispaudio-graphic-edit', {detail: {caption: true, id: 'original'}})); });
});
afterEach(cleanup);

it('retains the role on an ordinary edit and clears it on wholesale replacement from a transcript', () => {
  fireEvent.blur(screen.getByLabelText('graphics.captionText'), {target: {value: 'Guten Abend'}});
  expect(lane()).toMatchObject({fcpxRole: 'Subtitles.de', cues: [{text: 'Guten Abend'}]});
  fireEvent.click(screen.getByRole('button', {name: 'graphics.fromTranscript'}));
  expect(lane().fcpxRole).toBeUndefined();
  expect(lane().cues).toEqual([{id: expect.any(String), start: 0, end: 2, text: 'Transcript'}]);
  act(() => useProjectStore.temporal.getState().undo());
  expect(lane()).toMatchObject({fcpxRole: 'Subtitles.de', cues: [{text: 'Guten Abend'}]});
});

it('clears the inherited language on replacement from a subtitle file', async () => {
  open.mockResolvedValueOnce('/replacement.vtt');
  readTextFile.mockResolvedValueOnce('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n  A &amp; B  \n');
  fireEvent.click(screen.getByRole('button', {name: 'graphics.importCaptions'}));
  await waitFor(() => expect(lane().fcpxRole).toBeUndefined());
  expect(lane().cues).toEqual([{id: expect.any(String), start: 0, end: 2, text: '  A & B  '}]);
});
