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

async function review(desktop: boolean, speed = 2, rate = 25, withSound = false, offset = 12,
  length = 8, metadata?: Record<string, unknown>) {
  const rt = (value: number) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
  const range = (start: number, duration: number) => ({
    OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start), duration: rt(duration),
  });
  render(<CutExchangeControls desktop={desktop}/>);
  const video = {OTIO_SCHEMA: 'Track.1', kind: 'Video', children: [{
    OTIO_SCHEMA: 'Clip.1', name: 'Shot', source_range: range(offset, length),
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
    ...(metadata && {metadata: {crispaudio: metadata}}),
    tracks: {OTIO_SCHEMA: 'Stack.1', children: withSound ? [video, sound] : [video]}});
  fireEvent.change(document.querySelector('input[accept=".otio"]')!, {target: {files: [{size: text.length, text: async () => text}]}});
  await screen.findByText(speed < 0
    ? metadata ? 'otio.pictureReverseFrames' : 'otio.pictureReverseChoose' : 'otio.pictureSpeedFrames');
  return text;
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

it.each([-4, -3, -2, -1.5, -1, -.75, -.5, -.25, 0, .25, 1.5, 2])('reviews and returns picture rate %d after consent in one undo step', async speed => {
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  open.mockResolvedValue('/picked.avi');
  invoke.mockResolvedValueOnce({duration: 4, channels: 0, has_video: true, sample_rate: 0})
    .mockResolvedValueOnce(['/render.mp4']).mockResolvedValueOnce(['/render.mp4']);
  const initial = useProjectStore.getState();
  await review(true, speed, 25, false, 48);
  if (speed < 0) {
    fireEvent.change(screen.getByLabelText('otio.pictureReverseAnchor'), {target: {value: 'first-displayed-frame'}});
    fireEvent.click(button('otio.pictureReverseReview'));
    expect(await screen.findByText('otio.pictureReverseFrames')).toBeVisible();
    expect(screen.getByText('otio.pictureReverseHelp')).toBeVisible();
  }
  if (speed === 0) {
    expect(screen.getByText(/otio\.freezeFrame/)).toBeVisible();
    expect(screen.queryByText(/0×/)).toBeNull();
  }
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[0][0]);
  expect(report.pictureSpeeds).toMatchObject([{speed, input: speed === 0 ? 1 : 8 * Math.abs(speed),
    output: 8, offset: speed < 0 ? 49 - 8 * Math.abs(speed) : 48, frameRate: 25}]);
  if (speed < 0) {
    expect(report.pictureReverseAnchor).toBe('first-displayed-frame');
    expect(report.pictureSpeeds[0]).toMatchObject({firstFrame: 48, lastFrame: 48 - Math.floor(7 * Math.abs(speed))});
  }
  expect(report.audioSpeeds).toBeUndefined();
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/picked.avi');
  expect(button('otio.apply')).toBeDisabled();
  fireEvent.click(screen.getByLabelText(speed === 0 ? 'otio.allowFreeze' : 'otio.allowSpeed'));
  fireEvent.click(button('otio.apply'));
  await screen.findByText('otio.done');
  expect(invoke.mock.calls.map(args => args[0])).toEqual(['probe_media', 'otio_picture_assets']);
  expect(invoke.mock.calls[1][1].requests[0].settings).toMatchObject({rate: Math.abs(speed), reverse: speed < 0});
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
  expect(result.source_range.start_time.value).toBe(48);
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(initial.project);
});

it('requires a convention, then clears staged media and approval before reviewing a different reverse range', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  open.mockResolvedValue('/picked.avi');
  invoke.mockResolvedValueOnce({duration: 4, channels: 0, has_video: true, sample_rate: 0});
  await review(true, -1);
  expect(screen.getByLabelText('otio.pictureReverseAnchor')).toHaveValue('');
  expect(button('otio.pictureReverseReview')).toBeDisabled();
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('otio.pictureReverseAnchor'), {target: {value: 'range-start'}});
  fireEvent.click(button('otio.pictureReverseReview'));
  await screen.findByText('otio.pictureReverseFrames');
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({pictureReverseAnchor: 'range-start',
    pictureSpeeds: [{offset: 12, firstFrame: 19, lastFrame: 12}]});
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/picked.avi');
  fireEvent.click(screen.getByLabelText('otio.allowSpeed'));
  expect(button('otio.apply')).toBeEnabled();
  fireEvent.change(screen.getByLabelText('otio.pictureReverseAnchor'), {target: {value: 'first-displayed-frame'}});
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
  expect(screen.queryByText('/picked.avi')).toBeNull();
  fireEvent.click(button('otio.pictureReverseReview'));
  await screen.findByText('otio.pictureReverseFrames');
  expect(screen.getByLabelText('otio.allowSpeed')).not.toBeChecked();
  expect(button('otio.apply')).toBeDisabled();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[1][0])).toMatchObject({pictureReverseAnchor: 'first-displayed-frame',
    pictureSpeeds: [{offset: 5, firstFrame: 12, lastFrame: 5}]});
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('allows correcting an out-of-range interpretation before any tracks can be added', async () => {
  await review(true, -1, 25, false, 0);
  fireEvent.change(screen.getByLabelText('otio.pictureReverseAnchor'), {target: {value: 'first-displayed-frame'}});
  fireEvent.click(button('otio.pictureReverseReview'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/outside the source media/);
  expect(screen.getByLabelText('otio.pictureReverseAnchor')).toHaveValue('first-displayed-frame');
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
  fireEvent.change(screen.getByLabelText('otio.pictureReverseAnchor'), {target: {value: 'range-start'}});
  fireEvent.click(button('otio.pictureReverseReview'));
  expect(await screen.findByText('otio.pictureReverseFrames')).toBeVisible();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({pictureSpeeds: [{offset: 0, firstFrame: 7, lastFrame: 0}]});
  expect(screen.queryByRole('alert')).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it('uses a marked convention directly and never turns invalid metadata into a selectable interpretation', async () => {
  const text = await review(true, -1, 25, false, 12, 8,
    {picture_reverse_anchor: 'first-displayed-frame', picture_reverse_clips: 1});
  expect(screen.queryByLabelText('otio.pictureReverseAnchor')).toBeNull();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({pictureReverseAnchor: 'first-displayed-frame',
    pictureSpeeds: [{offset: 5, firstFrame: 12, lastFrame: 5}]});
  const malformed = text.replace('first-displayed-frame', 'guessed');
  fireEvent.change(document.querySelector('input[accept=".otio"]')!, {target: {files: [{size: malformed.length, text: async () => malformed}]}});
  expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid or conflicting/);
  expect(screen.queryByLabelText('otio.pictureReverseAnchor')).toBeNull();
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
});

it('discards the raw document if the selected reverse edit has malformed frame boundaries', async () => {
  await review(true, -1, 25, false, 12, 8.5);
  fireEvent.change(screen.getByLabelText('otio.pictureReverseAnchor'), {target: {value: 'range-start'}});
  fireEvent.click(button('otio.pictureReverseReview'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/whole frames/);
  expect(screen.queryByLabelText('otio.pictureReverseAnchor')).toBeNull();
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
});

it('does not reopen an unresolved reverse choice when a file read finishes after Cancel', async () => {
  const text = await review(true, -1);
  fireEvent.click(button('common.cancel'));
  let finish!: (value: string) => void;
  const waiting = new Promise<string>(resolve => { finish = resolve; });
  fireEvent.change(document.querySelector('input[accept=".otio"]')!, {target: {files: [{size: text.length, text: () => waiting}]}});
  fireEvent.click(button('common.cancel'));
  await act(async () => { finish(text); await waiting; });
  expect(screen.queryByLabelText('otio.pictureReverseAnchor')).toBeNull();
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it.each(['cancel', 'replace', 'project', 'playback'] as const)('invalidates a pending reverse choice on %s', async reason => {
  await review(true, -1);
  const selector = screen.getByLabelText('otio.pictureReverseAnchor');
  if (reason === 'cancel') fireEvent.click(button('common.cancel'));
  if (reason === 'replace') {
    const invalid = '{}';
    fireEvent.change(document.querySelector('input[accept=".otio"]')!, {target: {files: [{size: invalid.length, text: async () => invalid}]}});
    await screen.findByRole('alert');
  }
  if (reason === 'project') {
    const before = useProjectStore.getState().project;
    act(() => {
      useProjectStore.setState({project: {...before, name: 'changed'}});
      useProjectStore.setState({project: before});
    });
  }
  if (reason === 'playback') act(() => {
    useProjectStore.setState({isPlaying: true});
    useProjectStore.setState({isPlaying: false});
  });
  expect(screen.queryByLabelText('otio.pictureReverseAnchor')).toBeNull();
  fireEvent.change(selector, {target: {value: 'range-start'}});
  expect(screen.queryByRole('button', {name: 'otio.apply'})).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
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
