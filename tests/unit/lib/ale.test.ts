import {describe, expect, it} from 'vitest';
import {aleFrameRate, aleLimits, aleRange, type AleLog} from '../../../src/lib/interchange/ale';
import {readAle} from '../../../src/lib/interchange/readAle';
import {writeAle} from '../../../src/lib/interchange/writeAle';

const path = 'file:///Bühne/' + '語'.repeat(200) + ' 🎬.wav';
const input = [
  'Heading', 'FIELD_DELIM\tTABS\tVIDEO_FORMAT\t1080', 'FPS\t25.000', 'PROJECT\tTöne',
  '', 'Column', 'Name\tTape\tScene\tTake\tSource File\tStart\tEnd\tDuration\tCamera unit',
  '', 'Data', 'Tür\t001\t03A\t01\t' + path + '\t01:00:00:00\t01:00:02:00\t00:00:02:00\t青',
  'Hof\t001\t03A\t02\t' + path + '\t01:00:02:00\t01:00:02:01',
].join('\n');

function range(start: string, end: string, duration = '', fps = '29.97'): AleLog {
  return {heading: [['FIELD_DELIM', 'TABS'], ['FPS', fps]],
    columns: ['Start', 'End', 'Duration'], rows: [[start, end, duration]]};
}

describe('Avid Log Exchange', () => {
  it('preserves heading pairs, repeated reel and file labels, Unicode, order and trailing blanks', () => {
    for (const newline of ['\r', '\n', '\r\n']) {
      const log = readAle('\ufeff' + input.replaceAll('\n', newline));
      expect(log.rows[0].slice(1, 5)).toEqual(['001', '03A', '01', path]);
      expect(log.rows[0].at(-1)).toBe('青');
      expect(log.rows[1].slice(-2)).toEqual(['', '']);
      expect(log.heading.at(-1)).toEqual(['PROJECT', 'Töne']);
      expect(readAle(writeAle(log))).toEqual(log);
    }
  });

  it('maps custom columns explicitly without interpreting their values or changing other columns', () => {
    const log = readAle(input.replace('Camera unit', '__proto__'));
    const mapped = {...log, columns: log.columns.map(name => name === '__proto__' ? 'Sound unit' : name)};
    const back = readAle(writeAle(mapped));
    expect(back.columns.at(-1)).toBe('Sound unit');
    expect(back.rows).toEqual(log.rows);
    expect(readAle(writeAle({...log, rows: [['no clocks', ...Array(8).fill('')]]})).rows[0][0]).toBe('no clocks');
  });

  it('checks exact NTSC frame labels across drop and non-drop boundaries with an exclusive out', () => {
    for (const [fps, start, end] of [
      ['29.97', '00:00:59;29', '00:01:00;02'],
      ['59.94', '00:00:59;59', '00:01:00;04'],
      ['29.97', '00:09:59;29', '00:10:00;00'],
      ['29.97', '00:59:59:29', '01:00:00:00'],
      ['23.976', '00:59:59:23', '01:00:00:00'],
    ]) {
      const log = readAle(writeAle(range(start, '', '00:00:00:01', fps)));
      const rate = aleFrameRate(log.heading);
      expect(rate).toBe(Math.round(Number(fps)) * 1000 / 1001);
      expect(aleRange(log.columns, log.rows[0], rate, 0)).toMatchObject({end, frames: 1});
    }
  });

  it('rejects invalid, mixed, contradictory or next-day timecodes on read and write', () => {
    for (const log of [
      range('00:01:00;01', '00:01:00;03'), range('00:00:00;00', '00:00:00:10'),
      range('00:00:00:00', '00:00:00:00'), range('00:00:00:10', '00:00:00:02'),
      range('00:00:00:00', '00:00:00:10', '00:00:00:11'), range('23:59:59;29', '', '00:00:00;01'),
      range('00:00:00;00', '00:00:00;01', '', '25'), range('', '00:00:00:01'), range('00:00:00:01', ''),
    ]) expect(() => writeAle(log)).toThrow('ale.clock');
    const bad = input.replace('01:00:02:01', '24:00:00:00');
    expect(() => readAle(bad)).toThrow('ale.clock');
    expect(() => writeAle(readAle(bad, {draft: true}))).toThrow('ale.clock');
  });

  it('rejects malformed files, duplicate headings and column collisions, including after mapping', () => {
    for (const invalid of [
      input.replace('TABS', 'COMMAS'), input.replace('25.000', '2.5e1'), input.replace('25.000', '29.9'),
      input.replace('PROJECT', 'FPS'), input.replace('Take', 'tape'), input.replace('Column', 'Data'),
      input.replace('Camera unit', ''), input.replace('青', 'a\tb'), input.replace('青', 'a\u0000b'),
      input.replace('FPS\t25.000', ''), input.slice(0, input.indexOf('Data')),
    ]) expect(() => readAle(invalid)).toThrow();
    const log = readAle(input);
    log.columns[1] = 'Name';
    expect(() => writeAle(log)).toThrow('ale.invalidColumn');
    for (const value of ['bad\tcolumn', 'new\nrecord', 'bad\raddress', 'bad\u2028separator', 'x'.repeat(4097)]) {
      const edited = readAle(input);
      edited.rows[0][0] = value;
      expect(() => writeAle(edited)).toThrow('ale.invalidField');
    }
  });

  it('bounds encoded bytes, columns and rows before accepting an oversized log', () => {
    expect(() => readAle('ü'.repeat(aleLimits.bytes / 2 + 1))).toThrow('ale.limit');
    expect(() => readAle(input.replace('Take', 't\t'.repeat(65)))).toThrow('ale.limit');
    expect(() => readAle(input + '\nlog'.repeat(aleLimits.rows))).toThrow('ale.limit');
    const log = readAle(input);
    log.rows = Array.from({length: 1100}, () => ['ü'.repeat(4096), ...Array(8).fill('')]);
    expect(() => writeAle(log)).toThrow('ale.limit');
  });
});
