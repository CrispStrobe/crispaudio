import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {TimelineWorkspace} from '../../../src/components/timeline/TimelineWorkspace';
import {saveText} from '../../../src/lib/transcript';
import {useProjectStore} from '../../../src/stores/projectStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key, i18n: {language: 'en'}}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));
vi.mock('../../../src/lib/transcript', async original => ({
  ...await original<typeof import('../../../src/lib/transcript')>(), saveText: vi.fn(),
}));
afterEach(cleanup);

it('offers a WebVTT transcript when literal dialogue would become SRT markup', async () => {
  const frameRate = 24000 / 1001;
  const transcript = [{id: 'source', start: 12 / frameRate, end: 13 / frameRate,
    text: '<b>Stay & listen</b>', speaker: 'Private'}];
  useProjectStore.getState().loadProjectState({
    ...useProjectStore.getInitialState().project, name: 'Scene', duration: 3, frameRate, transcript,
  }, new Map());
  render(<TimelineWorkspace tab="text" onTab={vi.fn()} onClose={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button', {name: 'workspace.exportText'}));
  expect(await screen.findByText('otio.captionSrtMarkup')).toBeVisible();
  expect(saveText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name: 'otio.saveVtt'}));
  expect(saveText).toHaveBeenCalledWith(
    'WEBVTT\n\n1\n00:00:00.501 --> 00:00:00.542\n&lt;b&gt;Stay &amp; listen&lt;/b&gt;\n', 'Scene', 'vtt');
  expect(screen.queryByText('otio.captionSrtMarkup')).toBeNull();
});
