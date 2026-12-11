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
  useProjectStore.setState(useProjectStore.getInitialState());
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
