import {afterEach, expect, it, vi} from 'vitest';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {otiozZip} from '../../../src/lib/interchange/otiozZip';
import {readOtioz} from '../../../src/lib/interchange/readOtioz';

const signal = new AbortController().signal;
const time = (value: number, rate = 48000) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
const range = (start: number, length: number, rate?: number) => ({
  OTIO_SCHEMA: 'TimeRange.1', start_time: time(start, rate), duration: time(length, rate),
});
const reference = {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'media/0001.wav'};
const clip = {OTIO_SCHEMA: 'Clip.1', source_range: range(1, 4799), media_reference: reference};

async function read(clips: unknown[], kind = 'Audio', count = 1) {
  const buffer = new RecallBuffer({sampleRate: 48000, length: 4800, numberOfChannels: 1});
  buffer.getChannelData(0)[4799] = 1.25;
  const wav = new Uint8Array(encodeAudioBufferToWav(buffer as unknown as AudioBuffer, 32, true));
  const text = JSON.stringify({OTIO_SCHEMA: 'Timeline.1', tracks: {OTIO_SCHEMA: 'Stack.1',
    children: [{OTIO_SCHEMA: 'Track.1', kind, children: clips}]}});
  const encoder = new TextEncoder();
  const archive = await otiozZip([
    {name: 'version.txt', bytes: encoder.encode('1.0.0')},
    {name: 'content.otio', bytes: encoder.encode(text)},
    ...Array.from({length: count}, (_, i) => ({name: 'media/000' + (i + 1) + '.wav', bytes: wav})),
  ], signal);
  return readOtioz(archive, 'en', signal);
}

afterEach(() => vi.unstubAllGlobals());

it('requires literal archive matches and a complete active audio edit before decoding', async () => {
  const allocate = vi.fn();
  vi.stubGlobal('AudioBuffer', allocate);
  for (const url of ['file:///Mic.wav', 'https://example.invalid/0001.wav', 'media/%30001.wav',
    'media/0001.WAV', 'media/0002.wav', '0001.wav', '', '../media/0001.wav']) {
    await expect(read([{...clip, media_reference: {...reference, target_url: url}}])).rejects.toThrow('otio.otiozReferences');
  }
  await expect(read([{...clip, media_reference: {OTIO_SCHEMA: 'MissingReference.1'}}])).rejects.toThrow('otio.otiozReferences');
  await expect(read([clip], 'Video')).rejects.toThrow('otio.otiozAudio');
  await expect(read([clip], 'Audio', 2)).rejects.toThrow('otio.otiozReferences');
  await expect(read([{...clip, OTIO_SCHEMA: 'Clip.2', active_media_reference_key: 'other',
    media_references: {preferred: reference, other: {...reference, target_url: 'media/0002.wav'}}}]))
    .rejects.toThrow('otio.otiozReferences');
  expect(allocate).not.toHaveBeenCalled();
});

it('checks each declaration including a repeated reference off by a single source frame', async () => {
  const allocate = vi.fn();
  vi.stubGlobal('AudioBuffer', allocate);
  const exact = {...clip, media_reference: {...reference, available_range: range(0, 4800)}};
  for (const delta of [{available_range: range(0, 4801)}, {metadata: {crispaudio: {channels: 2}}},
    {metadata: {crispaudio: {sample_rate: 44100}}}]) {
    await expect(read([exact, {...exact, media_reference: {...exact.media_reference, ...delta}}]))
      .rejects.toThrow('otio.otiozMismatch');
  }
  await expect(read([clip, {...clip, source_range: range(1, 4800)}])).rejects.toThrow('otio.otiozMismatch');
  await expect(read([{...clip, source_range: range(1, 2400), effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: 2}]}]))
    .rejects.toThrow('otio.otiozMismatch');
  expect(allocate).not.toHaveBeenCalled();
});

it('uses the selected WAV clock for speed with picture-rate timing and shares aliases across clocks', async () => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  const {archive, cuts, staged} = await read([
    {...clip, source_range: range(0, 1, 25), effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: 2}]},
    {...clip, media_reference: {...reference, available_range: range(480000.5, 4800)}, source_range: range(480001.5, 4799)},
  ]);
  expect(archive.files).toEqual([{name: 'media/0001.wav', bytes: 19256, frames: 4800, channels: 1, sampleRate: 48000, clips: 2}]);
  expect(cuts.media.map(m => m.sampleRate)).toEqual([48000, 48000]);
  expect(cuts.tracks[0].clips[1].sourceOffset).toBe(1 / 48000);
  const [first, second] = staged.values();
  expect(first).toBe(second);
  if (first.kind !== 'Audio') throw Error('Expected audio');
  expect(first.source.filePath).toBeUndefined();
  expect(first.source.peaks.max.at(-1)).toBe(1.25);
});

it('checks the final WAV header and CRC before allocating even the first recording', async () => {
  const buffer = new RecallBuffer({sampleRate: 48000, length: 4800, numberOfChannels: 1});
  const wav = new Uint8Array(encodeAudioBufferToWav(buffer as unknown as AudioBuffer, 32, true));
  const next = {...clip, media_reference: {...reference, target_url: 'media/0002.wav'}};
  const text = JSON.stringify({OTIO_SCHEMA: 'Timeline.1', tracks: {OTIO_SCHEMA: 'Stack.1',
    children: [{OTIO_SCHEMA: 'Track.1', kind: 'Audio', children: [clip, next]}]}});
  const encoder = new TextEncoder();
  const first = [
    {name: 'version.txt', bytes: encoder.encode('1.0.0')},
    {name: 'content.otio', bytes: encoder.encode(text)},
    {name: reference.target_url, bytes: wav},
  ];
  const bad = wav.slice();
  bad[0] ^= 1;
  const malformed = await otiozZip([...first, {name: next.media_reference.target_url, bytes: bad}], signal);
  const allocate = vi.fn();
  vi.stubGlobal('AudioBuffer', allocate);
  await expect(readOtioz(malformed, 'en', signal)).rejects.toThrow('otio.otiozWav');
  const bytes = new Uint8Array(await malformed.arrayBuffer());
  const table = new DataView(bytes.buffer).getUint32(bytes.length - 6, true);
  bytes[table - 1] ^= 1;
  await expect(readOtioz(new Blob([bytes]), 'en', signal)).rejects.toThrow('otio.otiozInvalid');
  expect(allocate).not.toHaveBeenCalled();
});
