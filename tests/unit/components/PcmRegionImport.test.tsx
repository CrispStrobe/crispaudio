import {webcrypto} from 'node:crypto';
import {requiredPcmIdentity} from '../../../src/lib/pcmPeaks';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {PcmRegionImport} from '../../../src/components/timeline/PcmRegionImport';
import type {AudioEngineHandle} from '../../../src/hooks/useAudioEngine';
import {useProjectStore} from '../../../src/stores/projectStore';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';

vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({t: (key: string) => key}),
}));

beforeEach(() => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  // A preceding locked-track fixture rejects ordinary same-project edits.
  // Replace the arrangement through the load action before resetting view state.
  const initial = useProjectStore.getInitialState();
  useProjectStore.getState().loadProjectState(initial.project, new Map());
  useProjectStore.setState(initial);
  useProjectStore.temporal.getState().clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function browse(target = 'new') {
  const original = new AudioBuffer({sampleRate: 48000, numberOfChannels: 1, length: 48000});
  original.getChannelData(0)[47999] = 1.25;
  const file = new File([encodeAudioBufferToWav(original, 32, true)], 'Interview.wav');
  const onClose = vi.fn();
  const react = render(<PcmRegionImport file={file} audio={{} as AudioEngineHandle}
    onClose={onClose} onBack={vi.fn()} target={target}/>);
  const insert = await screen.findByRole('button', {name: 'pcmRegion.insert'});
  return {file, onClose, insert, ...react};
}

it('inserts just the selected frame at the playhead with a new track and one undo step', async () => {
  useProjectStore.getState().addTrack('Previous');
  useProjectStore.setState({playheadPosition: 3});
  const previous = useProjectStore.getState().project;
  const {insert, onClose} = await browse();
  const from = screen.getByLabelText('pcmRegion.from');
  fireEvent.change(from, {target: {value: '2'}});
  expect(insert).toBeDisabled();
  fireEvent.change(from, {target: {value: '0,999979'}});
  fireEvent.click(insert);
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  const state = useProjectStore.getState();
  expect(state.project.tracks).toHaveLength(2);
  const [segment] = state.project.tracks[1].segments;
  expect(segment).toMatchObject({startTime: 3, duration: 1 / 48000, sourceOffset: 0});
  const audio = state.sources.get(segment.sourceId)!;
  expect(audio.buffer.getChannelData(0)).toEqual(Float32Array.of(1.25));
  expect(audio.filePath).toBeUndefined();
  expect(audio.provenance).toBeUndefined();
  useProjectStore.temporal.getState().undo();
  expect(useProjectStore.getState().project).toBe(previous);
});

it.each(['missing', 'locked', 'bus'])('does not insert on a %s destination or fall back to another track', async target => {
  useProjectStore.getState().addTrack('Available');
  const initial = useProjectStore.getState().project;
  const track = initial.tracks[0];
  if (target !== 'missing') useProjectStore.setState({project: {...initial, tracks: [
    {...track, id: target, locked: target === 'locked', kind: target === 'bus' ? 'bus' : undefined}, track,
  ]}});
  const {insert, onClose} = await browse(target);
  fireEvent.click(insert);
  expect(await screen.findByRole('alert')).toHaveTextContent('pcmRegion.destination');
  expect(onClose).not.toHaveBeenCalled();
  expect(useProjectStore.getState().sources.size).toBe(0);
});

it.each(['cancel', 'replace project', 'unmount'])('discards delayed file reads on %s', async action => {
  const {file, insert, onClose, unmount} = await browse();
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const slice = file.slice.bind(file);
  vi.spyOn(file, 'slice').mockImplementationOnce((a, b) => ({
    arrayBuffer: async () => { await wait; return slice(a, b).arrayBuffer(); },
  }) as Blob);
  fireEvent.click(insert);
  if (action === 'cancel') fireEvent.click(screen.getByRole('button', {name: 'common.cancel'}));
  else if (action === 'unmount') unmount();
  else useProjectStore.getState().addTrack('Changed');
  await act(async () => { finish(); await wait; });
  if (action === 'replace project') expect(await screen.findByRole('alert')).toHaveTextContent('usability.importProjectChanged');
  expect(onClose).not.toHaveBeenCalled();
  expect(useProjectStore.getState().sources.size).toBe(0);
});

it.each([false, true])('links the whole recording at the playhead without a resident buffer (already scanned = %s)', async scanned => {
  vi.stubGlobal('crypto', webcrypto);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  useProjectStore.setState({playheadPosition: 90});
  const before = useProjectStore.getState().project;
  const {file, onClose} = await browse();
  const whole = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('Whole file read'));
  const reads = vi.spyOn(file, 'slice');
  const allocation = vi.fn(() => { throw new Error('Unexpected PCM allocation'); });
  vi.stubGlobal('AudioBuffer', allocation);
  fireEvent.change(screen.getByLabelText('pcmRegion.from'), {target: {value: '0.9'}});
  if (scanned) {
    fireEvent.click(screen.getByRole('button', {name: 'pcmRegion.scan'}));
    await screen.findByRole('button', {name: 'pcmRegion.link'});
    reads.mockClear();
  }
  fireEvent.click(screen.getByRole('button', {name: 'pcmRegion.link'}));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(whole).not.toHaveBeenCalled();
  expect(allocation).not.toHaveBeenCalled();
  // Pre-scanned snapshots only recheck the final frame for availability.
  expect(reads.mock.calls).toEqual([[scanned ? file.size - 4 : 56, file.size]]);
  const state = useProjectStore.getState();
  const [segment] = state.project.tracks[0].segments;
  expect(segment).toMatchObject({startTime: 90, sourceOffset: 0, duration: 1});
  const source = state.sources.get(segment.sourceId)!;
  expect(source.buffer).toBeUndefined();
  expect(source.peaks.max.at(-1)).toEqual(1.25);
  expect(requiredPcmIdentity(source.regions!.wav)).toMatch(/^[a-f0-9]{64}$/);
  useProjectStore.temporal.getState().undo();
  expect(useProjectStore.getState().project).toBe(before);
  useProjectStore.temporal.getState().redo();
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  const last = await useProjectStore.getState().sources.get(segment.sourceId)!.regions!.buffer(47999, 1, new AbortController().signal);
  expect(last.getChannelData(0)[0]).toBe(1.25);
});

it.each(['cancel', 'change', 'unavailable'])('never publishes a failed full recording scan on %s', async mode => {
  vi.stubGlobal('crypto', webcrypto);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const {file, onClose} = await browse();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const slice = file.slice.bind(file);
  vi.spyOn(file, 'slice').mockImplementationOnce((a, b) => ({
    arrayBuffer: async () => {
      await pending;
      if (mode === 'unavailable') throw new Error('Drive unavailable');
      return slice(a, b).arrayBuffer();
    },
  }) as Blob);
  fireEvent.click(screen.getByRole('button', {name: 'pcmRegion.link'}));
  if (mode === 'cancel') fireEvent.click(screen.getByRole('button', {name: 'common.cancel'}));
  if (mode === 'change') useProjectStore.getState().addTrack('Changed');
  await act(async () => { finish(); await pending; });
  await screen.findByRole('button', {name: 'pcmRegion.link'});
  if (mode !== 'cancel') expect(screen.getByRole('alert')).toHaveTextContent(
    mode === 'change' ? 'usability.importProjectChanged' : 'pcmRegion.unreadable');
  expect(onClose).not.toHaveBeenCalled();
  expect(useProjectStore.getState().sources.size).toBe(0);
});
