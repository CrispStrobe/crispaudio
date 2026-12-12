import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {GraphicControls} from '../../../src/components/timeline/GraphicControls';
import {saveText} from '../../../src/lib/transcript';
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
vi.mock('../../../src/lib/transcript', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/lib/transcript')>(),
  saveText: vi.fn(),
}));

const lane = () => useProjectStore.getState().project.video!.captions!;
beforeEach(() => {
  vi.clearAllMocks();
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

it('protects the selected language when no transcript is available', () => {
  const previous = lane();
  for (const transcript of [undefined, []]) {
    act(() => useProjectStore.setState(s => ({project: {...s.project, transcript}})));
    const button = screen.getByRole('button', {name: 'graphics.fromTranscript'});
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(lane()).toBe(previous);
  }
});

it('reports an unrepresentable subtitle import and keeps the original track', async () => {
  const previous = lane();
  open.mockResolvedValueOnce('/replacement.srt');
  readTextFile.mockResolvedValueOnce('1\n00:00:00,000 --> 00:00:01,000\n' + 'x'.repeat(4001));
  fireEvent.click(screen.getByRole('button', {name: 'graphics.importCaptions'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('graphics.captionReplacementInvalid');
  expect(lane()).toBe(previous);
});

it('ignores a pending file after the caption editor closes', async () => {
  const previous = lane();
  const pending = Promise.withResolvers<string>();
  open.mockResolvedValueOnce('/late.srt');
  readTextFile.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole('button', {name: 'graphics.importCaptions'}));
  await waitFor(() => expect(readTextFile).toHaveBeenCalled());
  cleanup();
  await act(async () => pending.resolve('1\n00:00:00,000 --> 00:00:01,000\nToo late'));
  expect(lane()).toBe(previous);
});

it('keeps literal dialogue and the exact half-millisecond frame when saving from the caption editor', async () => {
  const frameRate = 24000 / 1001;
  act(() => useProjectStore.setState(s => ({project: {...s.project, frameRate, video: {...s.project.video!,
    captions: {...lane(), cues: [{id: 'first', start: 12 / frameRate, end: 13 / frameRate, text: '<i>A & B</i>'}]},
  }}})));
  fireEvent.click(screen.getByRole('button', {name: 'SRT'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('otio.captionSrtMarkup');
  expect(saveText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name: 'VTT'}));
  expect(saveText).toHaveBeenCalledWith(
    'WEBVTT\n\n1\n00:00:00.501 --> 00:00:00.542\n&lt;i&gt;A &amp; B&lt;/i&gt;\n', expect.any(String), 'vtt');
  expect(screen.queryByRole('alert')).toBeNull();
});
