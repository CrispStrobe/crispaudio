import {AleError, aleLimits, checkLog, checkSize, type AleLog} from './ale';

/** Read a single UTF-8, tab-separated log. No path resolution or timeline edits. */
export function readAle(text: string, options: {draft?: boolean} = {}): AleLog {
  checkSize(text);
  const maxLines = aleLimits.rows * 2 + 256;
  const lines = text.replace(/^\ufeff/, '').split(/\r\n?|\n/, maxLines + 1);
  if (lines.length > maxLines) throw new AleError('limit');
  let cursor = 0;
  function next() {
    while (cursor < lines.length && !lines[cursor].trim()) cursor++;
    return lines[cursor++];
  }
  if (next() !== 'Heading') throw new AleError('structure');
  const heading: AleLog['heading'] = [];
  let line = next();
  while (line !== 'Column') {
    if (line === undefined) throw new AleError('structure');
    const fields = line.split('\t', 2 * aleLimits.columns + 1);
    if (fields.length % 2) throw new AleError('structure');
    if (heading.length + fields.length / 2 > aleLimits.columns) throw new AleError('limit');
    for (let i = 0; i < fields.length; i += 2) heading.push([fields[i], fields[i + 1]]);
    line = next();
  }
  const columns = next()?.split('\t', aleLimits.columns + 1);
  if (!columns || next() !== 'Data') throw new AleError('structure');
  if (columns.length > aleLimits.columns) throw new AleError('limit');
  const rows: string[][] = [];
  for (let data = next(); data !== undefined; data = next()) {
    if (rows.length >= aleLimits.rows) throw new AleError('limit');
    const row = data.split('\t', columns.length + 1);
    if (row.length > columns.length) throw new AleError('row', rows.length);
    while (row.length < columns.length) row.push('');
    rows.push(row);
  }
  const log = {heading, columns, rows};
  checkLog(log, options.draft);
  return log;
}
