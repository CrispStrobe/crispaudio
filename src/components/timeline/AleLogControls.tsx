import {useId, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {AleError, aleFields, aleFrameRate, aleLimits, aleRange, aleRates, checkNames, type AleLog} from '../../lib/interchange/ale';
import {readAle} from '../../lib/interchange/readAle';
import {writeAle} from '../../lib/interchange/writeAle';
import {saveText} from '../../lib/transcript';
import {NumberField} from './NumberField';

const inputStyle = 'min-w-0 min-h-11 w-full rounded bg-gray-800 p-2';

function replace<T>(items: T[], index: number, value: T) {
  const copy = items.slice();
  copy[index] = value;
  return copy;
}

function blankLog(rate: number): AleLog {
  return {
    heading: [['FIELD_DELIM', 'TABS'], ['FPS', String(rate)]],
    columns: [...aleFields],
    rows: [aleFields.map(() => '')],
  };
}

function review(log: AleLog, index: number) {
  try {
    checkNames(log.columns);
    return {range: aleRange(log.columns, log.rows[index], aleFrameRate(log.heading), index)};
  } catch (e) {
    return {problem: e instanceof AleError ? e.message : 'ale.structure'};
  }
}

/** Separate from cut review. A media log never touches the session, Undo or source files. */
export function AleLogControls() {
  const {t} = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const fields = useId();
  const [rate, setRate] = useState(25);
  const [log, setLog] = useState<AleLog>();
  const [original, setOriginal] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [extra, setExtra] = useState('');
  const {range, problem} = log ? review(log, index) : {};
  const mappingIssue = problem && problem !== 'ale.clock';

  function change(next: AleLog, position = index) {
    setLog(next);
    setIndex(position);
    setError('');
  }

  function open(next: AleLog) {
    setOriginal(next.columns);
    setExtra('');
    change(next, 0);
  }

  async function load(file: File) {
    setBusy(true);
    setError('');
    try {
      if (file.size > aleLimits.bytes) throw new AleError('limit');
      const text = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
      open(readAle(text, {draft: true}));
    } catch (e) {
      setError(e instanceof AleError ? e.message : 'ale.encoding');
    } finally {
      setBusy(false);
    }
  }

  async function save(current: AleLog) {
    setBusy(true);
    setError('');
    try {
      await saveText(writeAle(current), 'media-log', 'ale');
    } catch (e) {
      if (e instanceof AleError && e.row !== undefined) setIndex(e.row);
      setError(e instanceof AleError ? e.message : 'otio.saveError');
    } finally {
      setBusy(false);
    }
  }

  function addColumn(current: AleLog) {
    const columns = [...current.columns, extra];
    try { checkNames(columns); }
    catch (e) { return setError(e instanceof AleError ? e.message : 'ale.invalidColumn'); }
    setOriginal([...original, extra]);
    setExtra('');
    change({...current, columns, rows: current.rows.map(row => [...row, ''])});
  }

  return <details className="border-t border-gray-700">
    <summary className="min-h-11 content-center cursor-pointer font-medium">{t('ale.title')}</summary>
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <p className="text-xs text-gray-300">{t('ale.note')}</p>
      {!log ? <div className="flex flex-wrap gap-2 items-center">
        <input type="file" hidden ref={input} accept=".ale" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void load(file);
        }}/>
        <button className="timeline-tool" onClick={() => input.current?.click()}>{t('ale.open')}</button>
        <label>{t('ale.newRate')} <select className="min-h-11 rounded bg-gray-800 p-2"
          value={rate} onChange={event => setRate(Number(event.target.value))}>
          {aleRates.map(fps => <option key={fps} value={fps}>{fps}</option>)}
        </select></label>
        <button className="timeline-tool" onClick={() => open(blankLog(rate))}>{t('ale.new')}</button>
      </div> : <>
        <details>
          <summary className="min-h-11 content-center cursor-pointer">{t('ale.mapping')}</summary>
          <p className="text-xs text-gray-300">{t('ale.mappingHint', {fields: aleFields.join(', ')})}</p>
          <datalist id={fields}>{aleFields.map(field => <option key={field} value={field}/>)}</datalist>
          <div className="my-2 grid gap-1">
            {log.columns.map((name, i) => <div key={i} className="grid grid-cols-2 items-center gap-2">
              <span className="break-all">{original[i]}</span>
              <input className={inputStyle} list={fields} maxLength={aleLimits.label} value={name}
                aria-label={t('ale.map') + ' · ' + original[i]} onChange={event =>
                  change({...log, columns: replace(log.columns, i, event.target.value)})}/>
            </div>)}
          </div>
          <div className="flex flex-wrap gap-2">
            <input className="min-h-11 min-w-0 flex-1 bg-gray-800 p-2" value={extra} list={fields}
              aria-label={t('ale.column')} placeholder={t('ale.column')} maxLength={aleLimits.label}
              onChange={event => setExtra(event.target.value)}/>
            <button className="timeline-tool" disabled={!extra || log.columns.length >= aleLimits.columns}
              onClick={() => addColumn(log)}>{t('ale.addColumn')}</button>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2">
          <span>{t('ale.position', {row: index + 1, total: log.rows.length,
            fps: log.heading.find(([key]) => key === 'FPS')?.[1]})}</span>
          <button className="timeline-tool" disabled={!index} onClick={() => change(log, index - 1)}>{t('ale.prev')}</button>
          <NumberField label={t('ale.go')} value={index + 1} min={1} max={log.rows.length} step={1} width="w-20"
            onCommit={position => {
              if (!Number.isInteger(position)) return false;
              change(log, position - 1);
              return true;
            }}/>
          <button className="timeline-tool" disabled={index + 1 >= log.rows.length}
            onClick={() => change(log, index + 1)}>{t('ale.next')}</button>
          <button className="timeline-tool" disabled={log.rows.length >= aleLimits.rows}
            onClick={() => change({...log, rows: [...log.rows, log.columns.map(() => '')]}, log.rows.length)}>
            {t('ale.add')}
          </button>
          {log.rows.length > 1 && log.rows[index].every(value => !value.trim()) &&
            <button className="timeline-tool" onClick={() =>
              change({...log, rows: log.rows.filter((_, i) => i !== index)}, Math.max(0, index - 1))}>
              {t('ale.remove')}
            </button>}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {log.columns.map((name, i) => <label key={i} className="min-w-0 break-all">
            {name || original[i]}
            <input className={inputStyle} maxLength={aleLimits.field} value={log.rows[index][i]}
              onChange={event => change({...log, rows: replace(log.rows, index, replace(log.rows[index], i, event.target.value))})}/>
          </label>)}
        </div>
        <p className="text-xs text-gray-300">{t('ale.clockHint')}</p>
        {range && <p className="text-emerald-300">{t('ale.range', {frames: range.frames,
          end: range.end, mode: range.drop ? 'DF' : 'NDF'})}</p>}
        {problem && <p role="alert" className="text-amber-300">{t(problem)}</p>}
        <div className="flex flex-wrap gap-2">
          <button className="timeline-tool" disabled={!!problem} onClick={() => void save(log)}>{t('ale.save')}</button>
          <button className="timeline-tool" onClick={() => {setLog(undefined); setError('');}}>{t('ale.close')}</button>
        </div>
      </>}
      {busy && <p role="status">{t('ale.busy')}</p>}
      {error && !mappingIssue && error !== problem && <p role="alert" className="text-amber-300">{t(error)}</p>}
    </fieldset>
  </details>;
}
