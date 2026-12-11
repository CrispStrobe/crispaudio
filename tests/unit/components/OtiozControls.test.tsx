import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {OtiozControls, type OtiozReview} from '../../../src/components/timeline/OtiozControls';
import type {OtiozSink} from '../../../src/lib/interchange/otiozZip';

const {saveNative, invoke} = vi.hoisted(() => ({saveNative: vi.fn(), invoke: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({saveNative}));
vi.mock('@tauri-apps/api/core', () => ({invoke}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key, i18n: {language: 'en'}}),
}));

function session(desktop = true) {
  const controller = new AbortController();
  const build = vi.fn(async () => new Blob([Uint8Array.of(80, 75, 3)]));
  const stream = vi.fn(async (_signal: AbortSignal, write: OtiozSink) => {
    await write('data', 0, Uint8Array.of(55, 80, 75, 3, 66).subarray(1, 4));
  });
  const review: OtiozReview = {signal: controller.signal, files: [{source:'Sound', name:'media/0001.wav', seconds: 2, size: 1}],
    size: 3, zip64: false, build, stream, id: 'id', name: 'Edit', clips: 1, tracks: 1, markers: 0, warnings: []};
  const setBusy = vi.fn(), setPublishing = vi.fn();
  render(<OtiozControls review={review} desktop={desktop} busy={false} name="Edit"
    setBusy={setBusy} setPublishing={setPublishing}/>);
  const button = screen.getByRole('button', {name:'otio.otiozSave'});
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', {name:'otio.otiozConfirm'}));
  fireEvent.click(button);
  return {build, stream, setBusy, setPublishing, controller};
}

beforeEach(() => {
  vi.resetAllMocks();
  saveNative.mockResolvedValue('/out.otioz');
  invoke.mockResolvedValue('ticket');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('requires approval, streams just the view and disables cancellation only for publication', async () => {
  const {build, setBusy, setPublishing} = session();
  expect(await screen.findByText('otio.otiozSaved')).toBeVisible();
  expect(saveNative).toHaveBeenCalledWith(expect.objectContaining({defaultPath: 'Edit.otioz'}));
  expect(build).not.toHaveBeenCalled();
  expect(invoke.mock.calls).toEqual([
    ['otioz_begin', {output: '/out.otioz', size: 3}],
    ['otioz_write', Uint8Array.of(80, 75, 3).buffer, {headers: {
      'x-otioz-token': 'ticket', 'x-otioz-kind': 'data', 'x-otioz-offset': '0',
    }}],
    ['otioz_publish', {token: 'ticket'}],
  ]);
  expect(setPublishing.mock.invocationCallOrder[0]).toBeGreaterThan(invoke.mock.invocationCallOrder[1]);
  expect(setPublishing.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[2]);
  expect(setPublishing.mock.calls).toEqual([[true], [false]]);
  expect(setBusy.mock.calls).toEqual([[true], [false]]);
});

it('does no encoding when the save picker closes without selecting an output', async () => {
  saveNative.mockResolvedValue(null);
  const {build, stream, setBusy} = session();
  await waitFor(() => expect(setBusy).toHaveBeenLastCalledWith(false));
  expect(build).not.toHaveBeenCalled();
  expect(stream).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('cannot publish a stale snapshot after the native dialog opens', async () => {
  const {controller} = session();
  await act(async () => controller.abort());
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

it.each(['otioz_begin', 'otioz_write'])('cancels a pending %s and releases the stage once', async phase => {
  const gate = Promise.withResolvers<string>();
  invoke.mockImplementation(async cmd => cmd === phase ? gate.promise : 'ticket');
  const {controller, setPublishing} = session();
  await waitFor(() => expect(invoke.mock.calls.at(-1)?.[0]).toBe(phase));
  await act(async () => {
    controller.abort();
    if (phase === 'otioz_write') expect(invoke).toHaveBeenLastCalledWith('otioz_cancel', {token: 'ticket'});
    gate.resolve('ticket');
  });
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'otioz_cancel')).toEqual([['otioz_cancel', {token: 'ticket'}]]);
  expect(setPublishing).not.toHaveBeenCalledWith(true);
  expect(invoke).not.toHaveBeenCalledWith('otioz_publish', expect.anything());
  expect(screen.queryByRole('status')).toBeNull();
});

it.each([
  ['otioz_begin', 'otio.otiozSpace'], ['otioz_write', 'otio.otiozSaveError'], ['otioz_publish', 'otio.aafExists'],
])('reports a failed %s without claiming success', async (phase, message) => {
  invoke.mockImplementation(async cmd => {
    if (cmd === phase) throw message;
    return 'ticket';
  });
  const {setPublishing} = session();
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  if (phase === 'otioz_begin') expect(invoke).toHaveBeenCalledTimes(1);
  else expect(invoke).toHaveBeenLastCalledWith('otioz_cancel', {token: 'ticket'});
  expect(setPublishing).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole('status')).toBeNull();
});

it('explains a failed original-speed verification and discards the private stage', async () => {
  const {stream, setPublishing} = session();
  stream.mockRejectedValueOnce(new Error('otio.speedChanged'));
  expect(await screen.findByRole('alert')).toHaveTextContent('otio.speedChanged');
  expect(setPublishing).not.toHaveBeenCalledWith(true);
  expect(invoke).toHaveBeenLastCalledWith('otioz_cancel', {token: 'ticket'});
});

it('keeps browser downloads independent of native staging', async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const createObjectURL = vi.fn(() => 'blob:edit');
  vi.stubGlobal('URL', {createObjectURL});
  const {build, stream} = session(false);
  expect(await screen.findByText('otio.otiozDownload')).toBeVisible();
  expect(build).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
  expect(stream).not.toHaveBeenCalled();
  expect(saveNative).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('shows the import warning, media format and acknowledged bytes for a large desktop export', async () => {
  const size = 2 ** 32 + 1234;
  const controller = new AbortController();
  const gate = Promise.withResolvers<void>();
  const review: OtiozReview = {id: 'big', name: 'Voice', tracks: 1, clips: 1, markers: 0, warnings: [],
    files: [{name: 'media/0001.wav', source: 'Take', seconds: 14400, size: size - 1200, linked: true, rf64: true}],
    size, zip64: true, build: vi.fn(), signal: controller.signal,
    async stream(signal, write) {
      const block = new Uint8Array(1024 * 1024);
      for (let i = 0; i < 5; i++) await write('data', i * block.length, block);
      await gate.promise;
      signal.throwIfAborted();
    },
  };
  render(<OtiozControls review={review} desktop busy={false} name="Edit"
    setBusy={vi.fn()} setPublishing={vi.fn()}/>);
  expect(screen.getByText(/ZIP64/)).toBeVisible();
  expect(screen.getByText('otio.otiozLarge')).toBeVisible();
  expect(screen.getByText(/otio.otiozLinked/)).toHaveTextContent('RF64');
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', {name: 'otio.otiozConfirm'}));
  fireEvent.click(screen.getByRole('button', {name: 'otio.otiozSave'}));
  await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('value', String(5 * 1024 * 1024 / size)));
  expect(invoke).toHaveBeenCalledWith('otioz_begin', {output: '/out.otioz', size});
  await act(async () => {
    controller.abort();
    gate.resolve();
  });
  expect(invoke).toHaveBeenLastCalledWith('otioz_cancel', {token: 'ticket'});
  expect(review.build).not.toHaveBeenCalled();
});
