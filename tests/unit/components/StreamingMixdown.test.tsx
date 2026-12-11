import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {StreamingMixdown} from '../../../src/components/timeline/StreamingMixdown';
import {openStreamingMixdown} from '../../../src/lib/streamingMixdown';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({t: (key: string) => key}),
}));

beforeEach(() => vi.stubGlobal('AudioBuffer', RecallBuffer));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  const {state, source} = recallFixture();
  // A renamed recording can have a different project label on reopen.
  const file = new File([encodeAudioBufferToWav(source.buffer, 32, true)], 'Changed.wav');
  const wav = await inspectPcmWav(file, new AbortController().signal);
  const linked = fileAudioSource('Original.wav', pcmRegions(wav), source.peaks);
  state.sources.set(source.id, {...linked, id: source.id});
  render(<StreamingMixdown/>);
  act(() => {
    expect(openStreamingMixdown(state.project, state.sources)).toBe(true);
  });
}

it('explains a missing direct writer without offering an unbounded fallback', async () => {
  await open();
  expect(screen.getByRole('alert')).toHaveTextContent('streamingMix.browser');
  expect(screen.queryByRole('button', {name: 'common.save'})).toBeNull();
});

it('refuses a destination matching the current filename after relink', async () => {
  const createWritable = vi.fn();
  vi.stubGlobal('showSaveFilePicker', async () => ({name: 'CHANGED.wav', createWritable}));
  await open();
  fireEvent.click(screen.getByRole('button', {name: 'common.save'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('streamingMix.conflict');
  expect(createWritable).not.toHaveBeenCalled();
});

it('aborts a late file writer when the user cancels during setup', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const sink = {write: vi.fn(), close: vi.fn(), abort: vi.fn(async () => {})};
  const createWritable = vi.fn(async () => { await wait; return sink; });
  vi.stubGlobal('showSaveFilePicker', async () => ({name: 'mix.wav', createWritable}));
  await open();
  fireEvent.click(screen.getByRole('button', {name: 'common.save'}));
  await waitFor(() => expect(createWritable).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', {name: 'audioExport.cancel'}));
  release();
  await waitFor(() => expect(sink.abort).toHaveBeenCalledTimes(1));
  expect(sink.write).not.toHaveBeenCalled();
  expect(sink.close).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});
