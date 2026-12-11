import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {OtiozControls, type OtiozReview} from '../../../src/components/timeline/OtiozControls';

const {saveNative, writeFile} = vi.hoisted(() => ({saveNative: vi.fn(), writeFile: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({saveNative}));
vi.mock('@tauri-apps/plugin-fs', () => ({writeFile}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key, i18n: {language: 'en'}}),
}));

function session() {
  const controller = new AbortController();
  const build = vi.fn(async () => ({size: 3, arrayBuffer: async () => new Uint8Array([80, 75, 3]).buffer}) as Blob);
  const review: OtiozReview = {signal: controller.signal, files: [{source:'Sound', name:'media/0001.wav', seconds: 2, size: 1}],
    size: 3, build, id: 'id', name: 'Edit', clips: 1, tracks: 1, markers: 0, warnings: []};
  const setBusy = vi.fn(), setPublishing = vi.fn();
  render(<OtiozControls review={review} desktop busy={false} name="Edit"
    setBusy={setBusy} setPublishing={setPublishing}/>);
  const button = screen.getByRole('button', {name:'otio.otiozSave'});
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', {name:'otio.otiozConfirm'}));
  fireEvent.click(button);
  return {build, setBusy, setPublishing, controller};
}

beforeEach(() => {
  vi.resetAllMocks();
  saveNative.mockResolvedValue('/out.otioz');
});
afterEach(cleanup);

it('requires approval and uses exclusive native creation after preparing the complete archive', async () => {
  const {setBusy, setPublishing} = session();
  await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
  expect(saveNative).toHaveBeenCalledWith(expect.objectContaining({defaultPath: 'Edit.otioz'}));
  expect(writeFile).toHaveBeenCalledWith('/out.otioz', new Uint8Array([80, 75, 3]), {createNew: true});
  expect(setPublishing.mock.calls).toEqual([[true], [false]]);
  expect(setBusy.mock.calls).toEqual([[true], [false]]);
  expect(screen.getByText('otio.otiozSaved')).toBeVisible();
});

it('does no encoding when the save picker closes without selecting an output', async () => {
  saveNative.mockResolvedValue(null);
  const {build, setBusy} = session();
  await waitFor(() => expect(setBusy).toHaveBeenLastCalledWith(false));
  expect(build).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
});

it('cannot publish a stale snapshot after the native dialog opens', async () => {
  const {controller} = session();
  await act(async () => controller.abort());
  expect(writeFile).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

it('reports write failure and releases the publishing state', async () => {
  writeFile.mockRejectedValue(new Error('Already exists'));
  const {setPublishing} = session();
  expect(await screen.findByRole('alert')).toHaveTextContent('otio.otiozSaveError');
  expect(setPublishing).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole('status')).toBeNull();
});

it('explains a failed original-speed verification before native publication', async () => {
  const {build, setPublishing} = session();
  build.mockRejectedValueOnce(new Error('otio.speedChanged'));
  expect(await screen.findByRole('alert')).toHaveTextContent('otio.speedChanged');
  expect(setPublishing).not.toHaveBeenCalledWith(true);
  expect(writeFile).not.toHaveBeenCalled();
});
