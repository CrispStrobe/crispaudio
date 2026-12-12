import {File as NodeFile} from 'node:buffer';
import {createHash} from 'node:crypto';
import type {ExtractedAaf} from '../../src/lib/interchange/linkExtractedAaf';

// Little-endian PCM test input with an independent identity calculation.
// Fixtures span a final short page, an odd mono PCM24 pad and stereo PCM32.
export function extractedAaf(count = 3, frames = 131075) {
  const edit: ExtractedAaf = {name: 'Radio', clock: null, tracks: [], sources: [], pcmLinks: []};
  const files: File[] = [], bytes: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const bits = [16, 24, 32][i % 3], channels = i % 3 === 2 ? 2 : 1;
    const stride = bits * channels / 8, rate = i % 2 ? 44100 : 48000;
    const pcm = Buffer.alloc(frames * stride);
    pcm[bits / 8 - 1] = 32 + i;
    pcm[pcm.length - 1] = 192;
    const wav = Buffer.alloc(44 + pcm.length + pcm.length % 2);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(channels, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * stride, 28);
    wav.writeUInt16LE(stride, 32);
    wav.writeUInt16LE(bits, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(pcm.length, 40);
    pcm.copy(wav, 44);
    const name = String(i + 1).padStart(4, '0') + '.wav';
    files.push(new NodeFile([wav], name) as unknown as File);
    bytes.push(wav);
    const hash = createHash('sha256'), page = stride * 131072;
    for (let pos = 0; pos < pcm.length; pos += page) {
      hash.update(createHash('sha256').update(pcm.subarray(pos, pos + page)).digest());
    }
    edit.pcmLinks!.push({bits, frames, codec: 1, sha256: hash.digest('hex')});
    edit.sources.push({frames, rate, channels, name: 'Microphone', reel: '', clock: null,
      url: 'file:///out/Radio-PCM/' + name});
    edit.tracks.push({rate, name: 'Talk', length: frames, clips: [
      {source: i, name: 'Edit', start: 0, offset: 1, length: frames - 1},
    ]});
  }
  return {files, edit, bytes};
}
