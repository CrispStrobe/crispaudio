import {expect, it} from 'vitest';
import type {CutTimeline} from '../../../src/lib/interchange/model';
import {premiereSourceOffset, ticksForFrames} from '../../../src/lib/interchange/premiereTime';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {writeXmeml} from '../../../src/lib/interchange/writeXmeml';

const tps = 254016000000n;
const sample = 5292000n; // 48 kHz
function xml(extra: string, kind = 'audio', fileFrames = 100) {
  return `<xmeml version="4"><sequence><rate><timebase>25</timebase></rate>
    <media><${kind}><track><clipitem><start>75</start><end>100</end><in>25</in><out>50</out>${extra}
    <file><duration>${fileFrames}</duration><pathurl>file:///a.mov</pathurl>
    <timecode><frame>180000</frame></timecode></file></clipitem></track></${kind}></media></sequence></xmeml>`;
}
function pair(from: string | bigint, to: string | bigint) {
  return `<pproTicksIn>${from}</pproTicksIn><pproTicksOut>${to}</pproTicksOut>`;
}
function edit(sourceOffset: number, sampleRate = 48000, frameRate = 25): CutTimeline {
  const duration = 25 / frameRate;
  return {
    name:'Stereo', frameRate, duration, globalStart:3600, warnings:[], markers:[],
    media:[{name:'Boom', key:'s', kind:'Audio', url:'file:///boom.wav',
      sampleRate, channels:2, duration:sourceOffset + 10}],
    tracks:[{name:'A1', kind:'Audio', enabled:true, clips:[
      {name:'Mic', mediaKey:'s', startTime:0, sourceOffset, duration},
    ]}],
  };
}

it('computes absolute integral ticks at fractional, decimal-label and integer rates', () => {
  expect(ticksForFrames(1, 24000 / 1001)).toBe(10594584000n);
  expect(ticksForFrames(1, 29.97)).toBe(8475667200n);
  expect(ticksForFrames(1, 60000 / 1001)).toBe(4237833600n);
  expect(ticksForFrames(1, 11)).toBeUndefined();
  expect(ticksForFrames(11, 11)).toBe(tps);
  expect(ticksForFrames(168 * 3600 * 25, 25)).toBe(168n * 3600n * tps);
});

it.each([sample, -sample, -tps / 50n])('applies a %s tick audio slip independently of record and file clocks', slip => {
  const fields = pair(tps + slip, 2n * tps + slip);
  const result = openXmeml(xml(fields)).read(0);
  expect(result.media[0].sourceStart).toBe(7200);
  expect(result.tracks[0].clips[0]).toMatchObject({startTime:3, duration:1});
  expect(result.tracks[0].clips[0].sourceOffset).toBeCloseTo(1 + Number(slip) / Number(tps), 13);
  expect(result.warnings.join()).toMatch(/Premiere ticks/);
  expect(openXmeml(xml(fields, 'video')).read(0).tracks[0].clips[0].sourceOffset).toBe(1);
  expect(() => openXmeml(xml(fields + '<subframeoffset>1</subframeoffset>')).read(0)).toThrow(/subframeoffset/);
});

it('retains legacy frame fallback for unsupported pairs and refuses ambiguous or out-of-bounds trims', () => {
  for (const fields of [
    pair(tps + sample, 2n * tps), pair(tps * 2n, tps * 3n),
    pair('1.2', '2.2'), pair('-1', '0'), pair('1e8', '2e8'), pair('9'.repeat(32), 0n),
    '<pproTicksIn>254016000000</pproTicksIn>',
  ]) {
    const result = openXmeml(xml(fields), 'de').read(0);
    expect(result.tracks[0].clips[0].sourceOffset).toBe(1);
    expect(result.warnings.join()).toMatch(/A1.*Element 1.*Premiere-Ticks/);
  }
  const aligned = pair(tps, tps * 2n);
  expect(openXmeml(xml(aligned)).read(0).warnings.join()).not.toMatch(/tick/i);
  expect(() => openXmeml(xml(aligned + aligned)).read(0)).toThrow();
  expect(() => openXmeml(xml(pair(tps + sample, 2n * tps + sample), 'audio', 50)).read(0)).toThrow(/outside/);
});

it.each([44100, 48000, 96000, 192000])('round-trips one sample at %i Hz through stereo XML beyond 2^53 ticks', hz => {
  const first = 6n * 86400n * tps + tps / BigInt(hz);
  const fields = pair(first, first + tps);
  const offset = 6 * 86400 + 1 / hz;
  const {text, warnings} = writeXmeml(edit(offset, hz));
  expect(text.split(fields)).toHaveLength(3);
  expect(warnings.join()).toMatch(/Premiere ticks/);
  const cuts = openXmeml(text).read(0);
  expect(cuts.tracks).toHaveLength(1);
  expect(cuts.tracks[0].clips[0].sourceOffset).toBe(offset);
  expect(writeXmeml(cuts).text).toContain(fields);
  // A one-tick duration disagreement is invisible to Number at this range.
  expect(premiereSourceOffset(String(first), String(first + tps + 1n),
    12960000, 12960025, 25, true)).toBeUndefined();
  const mismatched = text.replace(fields, pair(first + sample, first + tps + sample));
  expect(() => openXmeml(mismatched).read(0)).toThrow(/stereo/);
});

it('preserves NTSC frame-relative sample slips while keeping rounded or unavailable spans frame-only', () => {
  const fps = 30000 / 1001;
  const offset = 1 / fps - 1 / 48000;
  const {text} = writeXmeml(edit(offset, 48000, fps));
  expect(text).toContain(pair(8475667200n - sample, 26n * 8475667200n - sample));
  expect(openXmeml(text).read(0).tracks[0].clips[0].sourceOffset).toBeCloseTo(offset, 13);
  const editA = edit(1.01), editB = edit(1.01);
  editA.media[0].duration = 2.01; // Rounds down to 2s in XML.
  editB.duration = editB.tracks[0].clips[0].duration = .99;
  for (const cuts of [editA, editB, edit(1 + 0.5 / 48000), edit(1.01, 44099)]) {
    const result = writeXmeml(cuts);
    expect(result.text).not.toContain('pproTicks');
    expect(result.warnings.join()).toContain('In rounded');
  }
});

it('keeps the subframe source slip distinct from a transition cutPointTicks', () => {
  const cuts = edit(1 + 1 / 48000);
  cuts.duration = 1.8;
  cuts.tracks[0].clips.push({...cuts.tracks[0].clips[0], sourceOffset:2 - 1 / 48000,
    startTime:.8, dissolve:{duration:.2, alignment:'center'}});
  const {text} = writeXmeml(cuts);
  expect(text).toContain('<cutPointTicks>20321280000</cutPointTicks>');
  expect(text).toContain(pair(tps + sample, 2n * tps + sample));
  expect(text).toContain(pair(2n * tps - sample, 3n * tps - sample));
  const [first, second] = openXmeml(text).read(0).tracks[0].clips;
  expect(first.sourceOffset).toBeCloseTo(1 + 1 / 48000, 12);
  expect(second.sourceOffset).toBeCloseTo(2 - 1 / 48000, 12);
  expect(second).toMatchObject({startTime:.8, duration:1, dissolve:{duration:.2, alignment:'center'}});
});
