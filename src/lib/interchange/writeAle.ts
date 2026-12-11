import {checkLog, checkSize, type AleLog} from './ale';

/** Selected output names are positional. A remap never drops a field or merges rows. */
export function writeAle(log: AleLog) {
  checkLog(log);
  const line = (fields: string[]) => fields.join('\t');
  const text = [
    'Heading', ...log.heading.map(line), '', 'Column', line(log.columns), '', 'Data', ...log.rows.map(line), '',
  ].join('\r\n');
  checkSize(text);
  return text;
}
