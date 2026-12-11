import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';
import {inspectOtiozWav} from '../../../src/lib/interchange/otiozWav';

beforeEach(() => {vi.stubGlobal('AudioBuffer', RecallBuffer);});
afterEach(() => {vi.unstubAllGlobals();});
const signal = new AbortController().signal;
const invalid = 'otio.otiozWav';

// Python wave.writeframes, with the minimum, -1, 0, 1 and maximum signed value.
const pcm = [
  [16, '524946462e00000057415645666d7420100000000100010080bb00000077010002001000646174610a0000000080ffff00000100ff7f'],
  [24, '524946463300000057415645666d7420100000000100010080bb00008032020003001800646174610f000000000080ffffff000000010000ffff7f'],
  [32, '524946463800000057415645666d7420100000000100010080bb000000ee020004002000646174611400000000000080ffffffff0000000001000000ffffff7f'],
] as const;

it.each(pcm)('decodes %i-bit PCM at the original rate including the last frame', async (bits, hex) => {
  const archive = Buffer.from('123456' + hex + '7890', 'hex');
  const member = archive.subarray(3, archive.length - 2);
  const plan = inspectOtiozWav(member);
  expect(plan).toMatchObject({sampleRate: 48000, channels: 1, frames: 5});
  const wav = await plan.decode(signal);
  const step = 2 ** (1 - bits);
  expect(wav.getChannelData(0)).toEqual(Float32Array.of(-1, -step, 0, step, 1 - step));
  if (bits === 24) {
    const padded = Buffer.concat([member, Buffer.of(0)]);
    padded.writeUInt32LE(padded.length - 8, 4);
    expect((await inspectOtiozWav(padded).decode(signal)).getChannelData(0)).toEqual(wav.getChannelData(0));
  }
});

function floatWav(length = 3, sampleRate = 44100) {
  const buffer = new AudioBuffer({length, numberOfChannels: 2, sampleRate});
  buffer.getChannelData(0).set([-2, 1, .25]);
  buffer.getChannelData(1).set([.5, 0, 1.125]);
  return new Uint8Array(encodeAudioBufferToWav(buffer, 32, true));
}

// The same stereo signal from FFmpeg pcm_f32le with extensible fmt, fact and LIST.
const ffmpeg = Buffer.from(
  '524946468200000057415645666d742028000000feff02000077010000b80b0008002000160020000300000003000000' +
  '00001000800000aa00389b716661637404000000030000004c4953541a000000494e464f495346540d0000004c617666' +
  '36312e372e31303300006461746118000000000000c00000003f0000803f000000000000803e0000903f', 'hex');

it.each([8000, 44100, 96000, 192000])('preserves float headroom and stereo order at %i Hz', async hz => {
  const plan = inspectOtiozWav(hz === 96000 ? ffmpeg : floatWav(3, hz));
  const buffer = await plan.decode(signal);
  expect(buffer).toMatchObject({length: 3, numberOfChannels: 2, sampleRate: hz});
  expect(buffer.getChannelData(0)).toEqual(Float32Array.of(-2, 1, .25));
  expect(buffer.getChannelData(1)).toEqual(Float32Array.of(.5, 0, 1.125));
});

it('rejects malformed sizes, layout, frame counts and unsupported stream types before allocation', () => {
  const unsupported = [floatWav(3, 7999), floatWav(3, 192001)];
  const partial = Buffer.from(ffmpeg.subarray(0, -1));
  partial.writeUInt32LE(partial.length - 8, 4);
  partial.writeUInt32LE(23, 110);
  const allocate = vi.fn();
  vi.stubGlobal('AudioBuffer', allocate);
  const raw = ffmpeg;
  for (const pos of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 38, 40, 44, 56, 68, 76, 106, 110]) {
    const bad = Uint8Array.from(raw);
    bad[pos] ^= 1;
    expect(() => inspectOtiozWav(bad), 'byte ' + pos).toThrow(invalid);
  }
  for (const member of [...unsupported, partial, raw.subarray(0, 10), raw.subarray(0, -1),
    ...[raw.subarray(12, 60), raw.subarray(60, 72), raw.subarray(106), Buffer.of(0)].map(extra => {
      const duplicate = Buffer.concat([raw, extra]);
      duplicate.writeUInt32LE(duplicate.length - 8, 4);
      return duplicate;
    })]) expect(() => inspectOtiozWav(member)).toThrow(invalid);
  expect(allocate).not.toHaveBeenCalled();
});

it('rejects non-finite float values even in the last channel and frame', async () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    const member = floatWav();
    new DataView(member.buffer).setFloat32(member.length - 4, value, true);
    await expect(inspectOtiozWav(member).decode(signal)).rejects.toThrow(invalid);
  }
});

it('honours cancellation before allocation and during PCM conversion', async () => {
  const plan = inspectOtiozWav(floatWav(262144));
  const controller = new AbortController();
  const pending = plan.decode(controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  await expect(plan.decode(controller.signal)).rejects.toMatchObject({name: 'AbortError'});
});
