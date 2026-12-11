import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import type {CodecJob} from '../../../src/lib/codecProtocol';
import {reviewOtioz} from '../../../src/lib/interchange/otioz';
import {otiozOutput, readOtiozZip} from '../../../src/lib/interchange/otiozZip';
import {readOtioz} from '../../../src/lib/interchange/readOtioz';
import {saveOtioz} from '../../../src/lib/interchange/saveOtioz';
import {pcmPeaks, requiredPcmIdentity} from '../../../src/lib/pcmPeaks';
import {pcmRegions} from '../../../src/lib/pcmRegions';
import {inspectPcmWav} from '../../../src/lib/pcmWav';
import {fileAudioSource} from '../../../src/lib/timelineSource';
import type {AudioSource} from '../../../src/types/audio';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));
// The browser probe uses the real worker. Keep only the transport out of
// these tests, so a write can be held or a recording replaced mid-transfer.
vi.mock('../../../src/lib/codecClient', () => ({
  async runCodec(job: CodecJob) {
    const {encodeAudioBufferToWav, writeFloatPcm} = await import('../../../src/audio/utils/audioBufferUtils');
    if (job.type === 'wav') {
      const channels = job.channelData.map(data => new Float32Array(data));
      const buffer = {length: channels[0].length, sampleRate: job.sampleRate, numberOfChannels: channels.length,
        getChannelData: (c: number) => channels[c]} as AudioBuffer;
      return {type: 'encoded', bytes: encodeAudioBufferToWav(buffer, 32, true)};
    }
    if (job.type !== 'float-block') throw Error('Unexpected codec job');
    const planes = new Float32Array(job.pcm).slice(), n = planes.length / job.channels;
    const channels = job.channels === 1 ? [planes] : [planes.subarray(0, n), planes.subarray(n)];
    writeFloatPcm(new DataView(job.pcm), 0, channels, n);
    return {type: 'encoded', bytes: job.pcm};
  },
}));

const signal = new AbortController().signal;
const frames = 2 * 131072 + 17, rate = 48000;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  vi.stubGlobal('indexedDB', undefined);
  invoke.mockReset().mockResolvedValue('token');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture(scan = true) {
  const input = new AudioBuffer({length: frames, sampleRate: rate, numberOfChannels: 2});
  input.getChannelData(0)[0] = 2;
  input.getChannelData(1)[frames - 1] = -1.5;
  input.getChannelData(0)[131072] = .25;
  const bytes = encodeAudioBufferToWav(input, 32, true);
  const slice = vi.fn((a: number, b: number) => new Blob([bytes.slice(a, b)]));
  const wav = await inspectPcmWav({size: bytes.byteLength, slice}, signal);
  const peaks = await pcmPeaks(wav, signal, undefined, scan);
  const linked = fileAudioSource('/private/take.wav', pcmRegions(wav), peaks);
  const {state, clip, source} = recallFixture();
  const first = {...clip, sourceEdit: undefined, startTime: 0, sourceId: linked.id};
  const alias = {...linked, id: 'alias', name: 'Two'};
  const segments = [first, {...first, id: 'two', sourceId: alias.id, startTime: 1,
    sourceClock: {sourceId: alias.id, sourceStart: 3.5, reel: 'B'}}, clip];
  const tracks = [{...state.project.tracks[0], segments, muted: true}];
  const project = {...state.project, tracks};
  const sources = new Map<string, AudioSource>([[linked.id, linked], [alias.id, alias], [source.id, source]]);
  slice.mockClear();
  const review = (schema: 'Clip.1' | 'Clip.2' = 'Clip.2') =>
    reviewOtioz(project, sources, schema, 'en', false, 'desktop');
  return {wav, linked, bytes, slice, review, project, sources};
}

it.each(['Clip.1', 'Clip.2'] as const)('reopens a mixed %s archive with one pass over full linked PCM', async schema => {
  const {slice, wav, linked, bytes, review, project, sources} = await fixture();
  expect(() => reviewOtioz(project, sources, schema, 'en')).toThrow('otio.otiozLinkedDesktop');
  const plan = review(schema);
  expect(plan.zip64).toBe(false);
  expect(plan.files).toHaveLength(2);
  expect(plan.files[0]).toEqual({source: 'Audio 1', name: 'media/0001.wav', size: bytes.byteLength,
    seconds: frames / rate, linked: true});
  expect(JSON.stringify(plan)).not.toContain(requiredPcmIdentity(wav));
  await expect(plan.build(signal)).rejects.toThrow('otio.otiozLinkedDesktop');
  expect(slice).not.toHaveBeenCalled();
  const cache = vi.spyOn(linked.regions, 'buffer');
  const whole = vi.spyOn(wav, 'decode');
  const archive = new Uint8Array(plan.size);
  let max = 0;
  await plan.stream(signal, async (_, at, block) => {
    max = Math.max(max, block.length);
    archive.set(block, at);
  });
  expect(max).toBe(32768 * 8 + 56);
  expect(cache).not.toHaveBeenCalled();
  expect(whole).not.toHaveBeenCalled();
  expect(slice.mock.calls).toEqual([[56, 1048632], [1048632, 2097208], [2097208, bytes.byteLength]]);
  const file = new Blob([archive]);
  const {text} = await readOtiozZip(file, signal);
  expect(text).not.toMatch(/private|asset-|file:|sha256/);
  const {cuts, staged} = await readOtioz(file, 'en', signal);
  expect(cuts.tracks[0].enabled).toBe(false);
  expect(cuts.media.map(m => m.url)).toEqual(['media/0001.wav', 'media/0001.wav', 'media/0002.wav']);
  expect(cuts.media[1].reel).toBe('B');
  const [first, second] = staged.values();
  expect(first).toBe(second);
  if (first.kind !== 'Audio') throw Error('Missing audio');
  const actual = encodeAudioBufferToWav(first.source.buffer!, 32, true);
  expect(Buffer.from(bytes).equals(Buffer.from(actual))).toBe(true);
});

it('refuses an unverified, mislabelled or out-of-range link before any export reads', async () => {
  const {slice, review, linked, project} = await fixture(false);
  expect(review).toThrow('otio.otiozChanged');
  linked.sampleRate++;
  expect(review).toThrow('otio.otiozSource');
  linked.sampleRate--;
  project.tracks[0].segments[0].duration = linked.duration;
  expect(review).toThrow('otio.otiozSource');
  expect(slice).not.toHaveBeenCalled();
});

it.each(['middle', 'last', 'unplugged'])('discards the native stage on a %s change after approval', async kind => {
  const {bytes, slice, linked, review} = await fixture();
  await linked.regions.buffer(0, frames, signal);
  slice.mockClear();
  const plan = review();
  if (kind === 'unplugged') slice.mockImplementation(() => { throw new Error('Lost device'); });
  else new Uint8Array(bytes)[kind === 'middle' ? 1048640 : bytes.byteLength - 4] ^= 1;
  const publish = vi.fn();
  await expect(saveOtioz('/new.otioz', plan, signal, publish)).rejects.toThrow('otio.otiozChanged');
  expect(slice.mock.calls.length).toBe(kind === 'unplugged' ? 1 : 3);
  expect(publish).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith('otioz_cancel', {token: 'token'});
  expect(invoke.mock.calls.some(([, , options]) => options?.headers['x-otioz-kind'] === 'index')).toBe(false);
});

it('stops before another read when cancelled during a linked WAV write, then restarts from frame zero', async () => {
  const {review, slice} = await fixture();
  const plan = review();
  const controller = new AbortController();
  await expect(plan.stream(controller.signal, async (_, __, bytes) => {
    if (bytes.length > 200000) controller.abort();
  })).rejects.toMatchObject({name: 'AbortError'});
  expect(slice.mock.calls).toEqual([[56, 1048632]]);
  slice.mockClear();
  await plan.stream(signal, async () => {});
  expect(slice.mock.calls[0]).toEqual([56, 1048632]);
  expect(slice).toHaveBeenCalledTimes(3);
});

it('enforces native and memory ceilings including ZIP64 overhead for multiple RIFF members', () => {
  const files = (bytes: number) => [
    {name: 'version.txt', size: 5}, {name: 'content.otio', size: 2},
    {name: 'media/0001.wav', size: bytes}, {name: 'media/0002.wav', size: bytes},
  ];
  const plan = (n: number) => otiozOutput(files(n), 'desktop');
  expect(plan(2 ** 31).zip64).toBe(true);
  expect(() => otiozOutput(files(2 ** 25), 'browser')).toThrow('otio.otiozLimit');
  const maximum = 64 * 1024 ** 3;
  const overhead = plan(2 ** 34).size - 2 ** 35;
  const edge = files(2 ** 35);
  edge[3].size -= overhead;
  expect(otiozOutput(edge, 'desktop')).toEqual({size: maximum, zip64: true});
  edge[3].size++;
  expect(() => otiozOutput(edge, 'desktop')).toThrow('otio.otiozNativeLimit');
});
