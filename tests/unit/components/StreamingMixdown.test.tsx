import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {StreamingMixdown} from '../../../src/components/timeline/StreamingMixdown';
import {openStreamingMixdown} from '../../../src/lib/streamingMixdown';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

const {saveNative, invoke} = vi.hoisted(() => ({saveNative: vi.fn(), invoke: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({saveNative}));
vi.mock('@tauri-apps/api/core', () => ({invoke}));
vi.mock('../../../src/lib/codecClient', () => ({
  async runCodec(job: import('../../../src/lib/codecProtocol').CodecJob) {
    if (job.type === 'float-block') return {type: 'encoded', bytes: job.pcm};
    if (job.type !== 'wav') throw Error('Unexpected job');
    return {type: 'encoded', bytes: new ArrayBuffer(job.channelData[0].byteLength * 2 + 56)};
  },
}));

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({t: (key: string) => key}),
}));

beforeEach(() => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  saveNative.mockReset().mockResolvedValue('/new.wav');
  invoke.mockReset().mockResolvedValue('ticket');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(tail = false) {
  const {state, source} = recallFixture();
  if (tail) {
    state.project.name = 'recall-fixture';
    state.project.masterEffects = [{type: 'delay', enabled: true, params: {time: 1, feedback: 0, mix: 1}}];
  }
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

it('uses native publication without a browser picker and includes only the requested extra tail', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  await open(true);
  expect(screen.getByText('streamingMix.desktop')).toBeInTheDocument();
  const tails = screen.getByRole('checkbox', {name: 'streamingMix.tails'});
  expect(tails).not.toBeChecked();
  fireEvent.click(tails);
  fireEvent.click(screen.getByRole('button', {name: 'common.save'}));
  expect(await screen.findByText('streamingMix.saved')).toBeInTheDocument();
  expect(saveNative).toHaveBeenCalledWith({defaultPath: 'recall-fixture-mix.wav', filters: [{name: 'WAV', extensions: ['wav']}]});
  const size = 56 + 146400 * 8;
  expect(invoke).toHaveBeenNthCalledWith(1, 'wav_begin', {output: '/new.wav', size});
  let offset = 0;
  for (const [cmd, data, options] of invoke.mock.calls.slice(1, -1)) {
    expect(cmd).toBe('otioz_write');
    expect(options.headers).toEqual({'x-otioz-kind': 'wav', 'x-otioz-token': 'ticket', 'x-otioz-offset': String(offset)});
    offset += data.byteLength;
  }
  expect(offset).toBe(size);
  expect(invoke).toHaveBeenLastCalledWith('otioz_publish', {token: 'ticket'});
});

it('does not stage after a cancelled picker and reports disk pressure or name conflicts on retry', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  saveNative.mockResolvedValueOnce(null);
  await open();
  const save = () => fireEvent.click(screen.getByRole('button', {name: 'common.save'}));
  save();
  await screen.findByRole('button', {name: 'common.save'});
  expect(invoke).not.toHaveBeenCalled();
  invoke.mockRejectedValueOnce('otio.otiozSpace');
  save();
  expect(await screen.findByRole('alert')).toHaveTextContent('streamingMix.full');
  invoke.mockRejectedValueOnce('otio.aafExists');
  save();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('otio.aafExists'));
  expect(invoke).toHaveBeenCalledTimes(2);
});
