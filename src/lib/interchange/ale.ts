import {formatTimecode, parseTimecode, xmemlRate} from './xmemlTime';

// Column position identifies a field, row position identifies a recording.
// Filenames and reel names are neither unique keys nor instructions to open media.
export interface AleLog {
  heading: [string, string][];
  columns: string[];
  rows: string[][];
}

export const aleLimits = {bytes: 8 * 1024 * 1024, rows: 10_000, columns: 64, field: 4096, label: 128};
export const aleRates = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
export const aleFields = ['Name', 'Scene', 'Take', 'Tape', 'Source File', 'Start', 'End', 'Duration', 'Tracks'];

export class AleError extends Error {
  row?: number;
  constructor(key: string, row?: number) {
    super('ale.' + key);
    this.row = row;
  }
}

export function checkSize(text: string) {
  if (text.length > aleLimits.bytes || new TextEncoder().encode(text).length > aleLimits.bytes) {
    throw new AleError('limit');
  }
}

function field(value: string, row?: number) {
  if (value.length > aleLimits.field ||
      /[^\u0020-\u007e\u00a0-\u2027\u202a-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value)) {
    throw new AleError('invalidField', row);
  }
}

export function checkNames(names: string[]) {
  if (!names.length || names.length > aleLimits.columns) throw new AleError('limit');
  const seen = new Set<string>();
  for (const name of names) {
    field(name);
    const key = name.normalize().toLowerCase();
    if (!name || name !== name.trim() || name.length > aleLimits.label || seen.has(key)) {
      throw new AleError('invalidColumn');
    }
    seen.add(key);
  }
}

/** ALE carries a decimal FPS label. Use its exact rational rate for timecode math. */
export function aleFrameRate(heading: AleLog['heading']) {
  checkNames(heading.map(([key]) => key));
  for (const [, value] of heading) field(value);
  const values = new Map(heading);
  if (values.get('FIELD_DELIM') !== 'TABS') throw new AleError('structure');
  const label = values.get('FPS') ?? '';
  if (!/^\d{2}(?:\.\d{1,6})?$/.test(label) || !aleRates.includes(Number(label))) throw new AleError('rate');
  return xmemlRate(Number(label)).fps;
}

/** A source interval is optional. When supplied, End is exclusive. */
export function aleRange(columns: string[], row: string[], fps: number, index: number) {
  const [start, end, duration] = ['start', 'end', 'duration'].map(
    key => row[columns.findIndex(name => name.toLowerCase() === key)] || '',
  );
  if (!start && !end && !duration) return undefined;
  const drop = start.includes(';');
  const invalid = () => new AleError('clock', index);
  if (!start || (!end && !duration) || (end && drop !== end.includes(';'))) throw invalid();
  try {
    const first = parseTimecode(start, fps, drop);
    const length = duration ? parseTimecode(duration, fps, duration.includes(';')) : undefined;
    const last = end ? parseTimecode(end, fps, drop) : first + (length ?? 0);
    if (first >= last || (length !== undefined && last - first !== length)) throw invalid();
    // A derived end address must not roll into the next day.
    return {first, last, frames: last - first, end: formatTimecode(last, fps, drop), drop};
  } catch {
    throw invalid();
  }
}

export function checkLog(log: AleLog, draft = false) {
  const fps = aleFrameRate(log.heading);
  checkNames(log.columns);
  if (!log.rows.length || log.rows.length > aleLimits.rows) throw new AleError('limit');
  let length = 0;
  for (const [index, row] of log.rows.entries()) {
    if (row.length !== log.columns.length || !row.some(value => value.trim())) throw new AleError('row', index);
    for (const value of row) {
      field(value, index);
      length += value.length + 1;
    }
    if (length > aleLimits.bytes) throw new AleError('limit');
    // The logging view allows mapping an originally non-standard In/Out pair
    // even if only one of the input names matched ALE. Export is always strict.
    if (!draft) aleRange(log.columns, row, fps, index);
  }
}
