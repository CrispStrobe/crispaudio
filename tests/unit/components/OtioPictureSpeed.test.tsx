import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {ClipRetimeControls} from '../../../src/components/timeline/ClipRetimeControls';
import {CutExchangeControls} from '../../../src/components/timeline/CutExchangeControls';
import {useProjectStore} from '../../../src/stores/projectStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string, args?: {frames: string}) => key === 'otio.pictureScan' ? key + ' ' + args?.frames : key, i18n: {language: 'en'}}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));
const {open, invoke, saveText} = vi.hoisted(() => ({open: vi.fn(), invoke: vi.fn(), saveText: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({open}));
vi.mock('@tauri-apps/api/core', () => ({invoke}));
vi.mock('../../../src/lib/transcript', async original => ({
  ...await original<typeof import('../../../src/lib/transcript')>(), saveText,
}));

async function review(desktop: boolean, speed = 2, rate = 25, withSound = false, offset = 12) {
  const rt = (value: number) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
  const range = (start: number, duration: number) => ({
    OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start), duration: rt(duration),
  });
  render(<CutExchangeControls desktop={desktop}/>);
  const video = {OTIO_SCHEMA: 'Track.1', kind: 'Video', children: [{
    OTIO_SCHEMA: 'Clip.1', name: 'Shot', source_range: range(offset, 8),
    effects: [speed === 0
      ? {OTIO_SCHEMA: 'FreezeFrame.1', effect_name: 'FreezeFrame', enabled: true, time_scalar: 0}
      : {OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: speed}],
    media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///offline.avi', available_range: range(0, Math.max(100, offset + 1))},
  }]};
  const sound = {OTIO_SCHEMA: 'Track.1', kind: 'Audio', children: [{
    OTIO_SCHEMA: 'Clip.1', name: 'Mic', source_range: range(0, 8),
    media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///mic.wav'},
  }]};
  const text = JSON.stringify({OTIO_SCHEMA: 'Timeline.1', name: 'Slate', global_start_time: rt(0),
    tracks: {OTIO_SCHEMA: 'Stack.1', children: withSound ? [video, sound] : [video]}});
  fireEvent.change(document.querySelector('input[accept=".otio"]')!, {target: {files: [{size: text.length, text: async () => text}]}});
  await screen.findByText('otio.pictureSpeedFrames');
}
const button = (name: string) => screen.getByRole('button', {name});
beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.getState().loadProjectState({...useProjectStore.getInitialState().project, frameRate: 25}, new Map());
  useProjectStore.temporal.getState().clear();
  saveText.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows desktop requirements in the browser and never tries to render a camera file', async () => {
  await review(false);
  expect(screen.getByText('otio.pictureSpeedDesktop')).toBeVisible();
  expect(screen.getByLabelText('otio.allowSpeed')).toBeDisabled();
  expect(button('otio.apply')).toBeDisabled();
  expect(invoke).not.toHaveBeenCalled();
});

it('explains the full camera scan for a late hold and removes it in audio-only review', async () => {
  await review(true, 0, 25, true, 215999);
  expect(screen.getByText('otio.pictureScan 216,000')).toBeVisible();
  fireEvent.click(screen.getByLabelText('otio.audioOnly'));
  expect(screen.queryByText(/otio\.pictureScan/)).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it('flags a project rate conflict before rendering and still permits audio-only review', async () => {
  await review(true, 1.5, 30000/1001, true);
  expect(screen.getByText('otio.pictureSpeedProjectRate')).toBeVisible();
  expect(screen.queryByText('otio.clockConflict')).toBeNull();
  expect(screen.getByLabelText('otio.allowSpeed')).toBeDisabled();
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[0][0]);
  expect(report.warnings).toContain('otio.pictureSpeedProjectRate');
  expect(report.pictureSpeeds[0].frameRate).toBe(30000/1001);
  fireEvent.click(screen.getByLabelText('otio.audioOnly'));
  expect(screen.queryByText('otio.pictureSpeedProjectRate')).toBeNull();
  expect(screen.queryByLabelText('otio.allowSpeed')).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([0, .25, 1.5, 2])('reviews and returns picture rate %d after consent in one undo step', async speed => {
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  open.mockResolvedValue('/picked.avi');
  invoke.mockResolvedValueOnce({duration: 4, channels: 0, has_video: true, sample_rate: 0})
    .mockResolvedValueOnce(['/render.mp4']).mockResolvedValueOnce(['/render.mp4']);
  const initial = useProjectStore.getState();
  await review(true, speed);
  if (speed === 0) {
    expect(screen.getByText(/otio\.freezeFrame/)).toBeVisible();
    expect(screen.queryByText(/0×/)).toBeNull();
  }
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[0][0]);
  expect(report.pictureSpeeds).toMatchObject([{speed, input: speed === 0 ? 1 : 8 * speed, output: 8, offset: 12, frameRate: 25}]);
  expect(report.audioSpeeds).toBeUndefined();
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/picked.avi');
  expect(button('otio.apply')).toBeDisabled();
  fireEvent.click(screen.getByLabelText(speed === 0 ? 'otio.allowFreeze' : 'otio.allowSpeed'));
  fireEvent.click(button('otio.apply'));
  await screen.findByText('otio.done');
  expect(invoke.mock.calls.map(args => args[0])).toEqual(['probe_media', 'otio_picture_assets']);
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.click(button('delivery.saveCuts'));
  expect(saveText.mock.calls[1][0]).toContain('file:///render.mp4');
  fireEvent.click(screen.getByLabelText('otio.originalPictureSpeed'));
  fireEvent.click(await screen.findByRole('button', {name: 'delivery.saveCuts'}));
  expect(invoke.mock.calls[2][1].existing).toEqual(['/render.mp4']);
  const result = JSON.parse(saveText.mock.calls[2][0]).tracks.children[0].children[0];
  expect(result.effects[0]).toMatchObject({
    OTIO_SCHEMA: speed === 0 ? 'FreezeFrame.1' : 'LinearTimeWarp.1', time_scalar: speed,
  });
  expect(result.media_reference.target_url).toBe('file:///picked.avi');
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(initial.project);
});

it('opens the speed tool at normal speed and restores the single held frame without rendering again', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  open.mockResolvedValue('/picked.avi');
  invoke.mockResolvedValueOnce({duration: 4, channels: 0, has_video: true, sample_rate: 0})
    .mockResolvedValueOnce(['/render.mp4']);
  await review(true, 0);
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/picked.avi');
  fireEvent.click(screen.getByLabelText('otio.allowFreeze'));
  fireEvent.click(button('otio.apply'));
  await screen.findByText('otio.done');
  cleanup();
  const state = useProjectStore.getState();
  const clip = state.project.video!.clips![0];
  state.setSelection({segmentIds: [clip.id], startTime: 0, endTime: clip.duration});
  render(<ClipRetimeControls/>);
  fireEvent.click(button('retime.title'));
  expect(screen.getByLabelText('retime.rate')).toHaveValue(1);
  fireEvent.click(button('retime.restore'));
  fireEvent.click(await screen.findByRole('button', {name: 'retime.apply'}));
  expect(useProjectStore.getState().project.video!.clips![0]).toMatchObject({
    sourceOffset: 12/25, duration: 1/25, retime: undefined, sourceId: undefined,
  });
  expect(invoke.mock.calls.map(args => args[0])).toEqual(['probe_media', 'otio_picture_assets']);
});
