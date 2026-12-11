import { describe, expect, it } from 'vitest';
import { edlRates, readEdl, withEdlSourceStart } from '../../../src/lib/interchange/readEdl';
import { writeEdl } from '../../../src/lib/interchange/writeEdl';
import type { CutTimeline } from '../../../src/lib/interchange/model';
import { formatTimecode, supportsDropFrame } from '../../../src/lib/interchange/xmemlTime';

const external = [
  'TITLE: Scene 7', 'FCM: NON-DROP FRAME',
  '001  AX V C 02:00:01:00 02:00:03:00 01:00:00:00 01:00:02:00',
  '* FROM CLIP NAME:  Room tone', '* FROM FILE: C:\\A\\Reel 1.mov',
  '002  AX V C 02:00:03:00 02:00:03:00 01:00:02:00 01:00:02:00',
  '002  B2 V D 011 03:00:00:00 03:00:02:00 01:00:02:00 01:00:04:00',
  '* FROM CLIP NAME: Room tone', '* FROM FILE: C:\\A\\Reel 1.mov',
  '* TO CLIP NAME: Doorway', '* TO FILE: C:\\B\\Reel 1.mov',
  '003  AX V C 02:00:00:00 02:00:00:15 01:00:06:00 01:00:06:15',
  '* FROM CLIP NAME:  Return', '* FROM CLIP: C:\\A\\Reel 1.mov',
].join('\n');

function sequence(fps = 25, dropFrame = false): CutTimeline {
  const media = ['A', 'B'].map((key, i) => ({
    kind: 'Video' as const, key, name: 'Köln ' + key + ' ' + 'x'.repeat(160) + '.mov',
    url: 'file:///Sync/' + key + '%20%231.mov', reel: 'CAMERA01-' + key, duration: 500 / fps,
    sourceRate: fps, sourceStart: (100000 + i) / fps, sourceDropFrame: false,
  }));
  return {
    name: 'EDL', duration: 120 / fps, globalStart: 10000 / fps, frameRate: fps, dropFrame,
    markers: [{name: 'Check', start: 0, duration: 0}], media, warnings: [],
    tracks: [
      {kind: 'Audio', name: 'A1', enabled: true, clips: []},
      {kind: 'Video', name: 'V1', enabled: true, clips: [
        {mediaKey: 'A', name: 'First', sourceOffset: 5 / fps, startTime: 4 / fps, duration: 60 / fps},
        {mediaKey: 'B', name: 'Second', sourceOffset: 8 / fps, startTime: 53 / fps, duration: 45 / fps,
          dissolve: {alignment: 'center', duration: 11 / fps}},
      ]},
      {kind: 'Video', name: 'V2', enabled: false, clips: [
        {mediaKey: 'A', name: 'Overlay', sourceOffset: 0, startTime: 0, duration: 95 / fps},
      ]},
    ],
  };
}

describe('CMX 3600 picture lists', () => {
  it('maps external comments, repeated reels, an eleven-frame overlap and an implicit gap', () => {
    const cuts = readEdl('\ufeff' + external.replaceAll('\n', '\r'), 25);
    expect(cuts.name).toBe('Scene 7');
    expect(cuts.globalStart).toBe(3600);
    expect(cuts.duration).toBe(6.6);
    expect(cuts.media.map(m => m.url)).toEqual(['C:\\A\\Reel 1.mov', 'C:\\B\\Reel 1.mov']);
    const [a, b, c] = cuts.tracks[0].clips;
    expect([a.name, a.sourceOffset, a.duration]).toEqual(['Room tone', 7201, 61 / 25]);
    expect([b.name, b.startTime, b.duration]).toEqual(['Doorway', 2, 2]);
    expect(b.dissolve).toEqual({duration: 11 / 25, alignment: 'start'});
    expect([c.mediaKey, c.startTime]).toEqual([a.mediaKey, 6]);
    expect(cuts.warnings.join(' ')).toContain('file start');
    const fixed = withEdlSourceStart(cuts, a.mediaKey, '02:00:00:00');
    expect(fixed.tracks[0].clips.map(clip => clip.sourceOffset)).toEqual([1, 10800, 0]);
    expect(a.sourceOffset).toBe(7201);
    expect(() => withEdlSourceStart(fixed, a.mediaKey, '02:00:00:01')).toThrow(/after/);
    expect(() => withEdlSourceStart(cuts, 'missing', '00:00:00:00')).toThrow();
    const again = readEdl(writeEdl(fixed, 0).document, 25);
    expect(again.tracks[0].clips).toEqual(fixed.tracks[0].clips);
  });

  it('maps long and colliding reels, carries comments and preserves the entire selected lane', () => {
    const source = sequence();
    const {document, warnings, reels} = writeEdl(source, 1);
    expect(reels.map(r => r.id)).toEqual(['CAMERA01', 'CAMER001']);
    expect(warnings.join(' ')).toMatch(/sound.*markers.*collisions/);
    expect(document.match(/^\d{3} {2}BL /gm)).toHaveLength(2);
    expect(document).toContain('003  CAMERA01 V     C        01:06:42:04 01:06:42:04 00:06:42:03 00:06:42:03');
    expect(document).toContain('003  CAMER001 V     D 011');
    expect(document).not.toContain('Overlay');
    const parsed = readEdl(document, 25);
    expect(parsed.media.map(m => [m.name, m.url, m.reel, m.sourceStart])).toEqual(
      source.media.map(m => [m.name, m.url, m.reel, m.sourceStart]));
    expect(parsed.tracks[0].clips[1].dissolve).toEqual({duration: 0.44, alignment: 'center'});
    expect(writeEdl(parsed, 0).document).toBe(document);
    expect(writeEdl(source, 2, 'de').warnings.join(' ')).toMatch(/ausgeblendete Bildspur/);
    expect(() => writeEdl(source, 0)).toThrow(/picture track/);
  });

  it('uses exact rates across the first minute, tenth minute and one hour in each supported mode', () => {
    for (const fps of edlRates) for (const drop of supportsDropFrame(fps) ? [false, true] : [false]) {
      const base = Math.round(fps);
      for (const minute of [1, 10, 60]) {
        const skip = drop ? (base / 15) * (minute - Math.floor(minute / 10)) : 0;
        const target = base * 60 * minute - skip + (drop && minute === 1 ? base / 15 : 0);
        const source = sequence(fps, drop);
        source.globalStart = (target - 4) / fps;
        const {document} = writeEdl(source, 1);
        expect(document).toContain(formatTimecode(target, fps, drop));
        const result = readEdl(document, fps);
        expect(result.globalStart).toBe(source.globalStart);
        expect(result.dropFrame).toBe(drop);
        expect(result.media[0].sourceDropFrame).toBe(false);
        expect(result.tracks[0].clips[1].sourceOffset).toBe(8 / fps);
        expect(writeEdl(result, 0).document).toBe(document);
      }
    }
  });

  it('distinguishes FCM from the selected frame rate and rejects skipped or wrapping labels', () => {
    const df = '001 R1 V C 00:00:00;00 00:00:00;02 00:00:59;29 00:01:00;03';
    const cuts = readEdl(df, 29.97);
    expect(cuts.warnings.join(' ')).toContain('Missing FCM');
    expect(cuts.duration).toBe(2 / (30000 / 1001));
    expect(cuts.dropFrame).toBe(true);
    expect(() => readEdl(df, 25)).toThrow();
    expect(() => readEdl('FCM: NON-DROP FRAME\n' + df, 29.97)).toThrow();
    expect(() => readEdl(df.replace(';03', ';01'), 29.97)).toThrow();
    expect(() => readEdl(df.replace('00:01:', '24:00:'), 29.97)).toThrow();
    expect(() => readEdl(df, 0, 'de')).toThrow(/Bildrate/);
    expect(() => readEdl(writeEdl(sequence(), 1).document, 24)).toThrow(/conflicts/);
  });

  it('refuses unsupported timing and malformed dissolve pairs', () => {
    for (const bad of [
      external + '\nM2  TEST 12.0 00:00:00:00', external + '\n* * FREEZE FRAME',
      external.replace('V C', 'A C'), external.replace('D 011', 'W001 011'),
      external.replace('D 011', 'D 000'), external.replace('D 011', 'D 050'),
      external.replace('002  B2', '004  B2'), external.replace('002  AX', '002  B2'),
      external.replace('02:00:03:00 02:00:03:00', '02:00:04:00 02:00:04:00'),
      external.replace('03:00:02:00', '03:00:03:00'), external.replace('01:00:06:00', '01:00:03:00'),
      external.replace('01:00:02:00', '01:00:00:00'), external + '\n* FROM FILE: /other.mov',
    ]) expect(() => readEdl(bad, 25)).toThrow();
  });

  it('checks frame drift, dissolves, disappearing gaps, media bounds and output fields', () => {
    const source = sequence();
    const overlay = source.tracks[2].clips[0];
    overlay.startTime = 0.027;
    expect(writeEdl(source, 2).warnings.join(' ')).toContain('13.000 ms');
    overlay.startTime = 0.001;
    expect(() => writeEdl(source, 2)).toThrow(/gap/);
    source.tracks[1].clips[1].sourceOffset += 0.001;
    expect(() => writeEdl(source, 1)).toThrow(/exact/);
    source.media[0].duration = 63 / 25;
    expect(() => writeEdl(source, 1)).toThrow(/handle/);
    source.name = 'x\n001  FAKE';
    expect(() => writeEdl(source, 1)).toThrow(/character/);
    expect(() => readEdl('*'.repeat(9200), 25)).toThrow(/limit/);
    expect(() => readEdl('\n'.repeat(31000), 25)).toThrow(/limit/);
    expect(() => readEdl('x'.repeat(8 * 1024 * 1024 + 1), 25)).toThrow(/limit/);
  });
});
