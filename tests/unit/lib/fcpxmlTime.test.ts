import {expect, it} from 'vitest';
import {fcpxTime, parseFcpxTime} from '../../../src/lib/interchange/fcpxmlTime';

it('retains exact NTSC, sample and mixed-clock positions after a long edit', () => {
  expect(fcpxTime(1001/30000, 29.97)).toBe('1001/30000s');
  expect(fcpxTime(1/48000, 48000)).toBe('1/48000s');
  expect(fcpxTime(-3/25, 25)).toBe('-3/25s');
  expect(fcpxTime(7200 + 1001/30000 + 1/48000)).toBe('576002671/80000s');
  expect(fcpxTime(0)).toBe('0s');
  for (const rate of [24000/1001, 60000/1001, 25, 44100, 48000, 192000]) {
    const seconds = (Math.floor(rate * 7200) + 1) / rate;
    expect(parseFcpxTime(fcpxTime(seconds, rate))).toBeCloseTo(seconds, 10);
  }
});

it('validates rational second units and bounds before division', () => {
  expect(parseFcpxTime('-1/2s')).toBe(-0.5);
  expect(parseFcpxTime('9223372036854775807/4294967295s')).toBeGreaterThan(0);
  for (const value of ['1.5s','1/0s','1/-5s','1/4','1e4s','1sX','1/4294967296s','9223372036854775808s',
    '-9223372036854775809s','9'.repeat(50000) + 's']) {
    expect(() => parseFcpxTime(value)).toThrow();
  }
  for (const seconds of [NaN, Infinity, 2**53]) expect(() => fcpxTime(seconds)).toThrow();
});
