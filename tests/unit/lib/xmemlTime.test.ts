import {expect, it} from 'vitest';
import {formatTimecode, parseTimecode, xmemlRate} from '../../../src/lib/interchange/xmemlTime';

it.each([
  [0, '00:00:00;00'], [1799, '00:00:59;29'], [1800, '00:01:00;02'],
  [3598, '00:02:00;02'], [17981, '00:09:59;29'], [17982, '00:10:00;00'],
  [107892, '01:00:00;00'], [215784, '02:00:00;00'], [2589407, '23:59:59;29'],
] as const)('counts real NTSC frames at %i', (frame, label) => {
  expect(formatTimecode(frame, 30000 / 1001, true)).toBe(label);
  expect(parseTimecode(label, 29.97, true)).toBe(frame);
  expect(parseTimecode(label.replaceAll(':', ';'), 29.97, true)).toBe(frame);
});

it.each([30, 60])('keeps the first real frame of every minute of the day at %i nominal fps', base => {
  const fps = base * 1000 / 1001;
  for (let minute = 0; minute < 1440; minute++) {
    const offset = minute % 10 === 0 ? 0 : base / 15;
    const label = [Math.floor(minute / 60), minute % 60, 0].map(n => String(n).padStart(2, '0')).join(':') + ';0' + offset;
    const real = parseTimecode(label, fps, true);
    expect(formatTimecode(real, fps, true)).toEqual(label);
    if (real > 0) expect(formatTimecode(real - 1, fps, true).endsWith('59;' + (base - 1))).toBe(true);
  }
  expect(() => formatTimecode(base * 86400 - base / 15 * 1296, fps, true)).toThrow();
});

it('keeps NTSC NDF linear and rejects invented rates, skipped labels, invalid fields and wraparound', () => {
  expect(formatTimecode(108000, 30000 / 1001, false)).toBe('01:00:00:00');
  expect(parseTimecode('00:01:00:00', 23.976, false)).toBe(1440);
  expect(xmemlRate(59.94)).toEqual({timebase:60, ntsc:true, fps:60000/1001});
  expect(xmemlRate(25)).toEqual({timebase:25, ntsc:false, fps:25});
  for (const rate of [0, 23.98, 29.971, NaN, Infinity, 121]) expect(() => xmemlRate(rate)).toThrow();
  for (const rate of [24, 25, 30, 60, 24000/1001]) expect(() => formatTimecode(0, rate, true)).toThrow();
  for (const label of ['00:01:00;01','00:01:00;00','01:60:00;00','00:00:60;00','00:00:00;30','24:00:00;00','1:01:00;02']) {
    expect(() => parseTimecode(label, 29.97, true)).toThrow();
  }
  expect(() => parseTimecode('00:01:00;03', 59.94, true)).toThrow();
  expect(() => parseTimecode('00:01:00;04', 59.94, false)).toThrow();
  expect(() => formatTimecode(.5, 25, false)).toThrow();
});
