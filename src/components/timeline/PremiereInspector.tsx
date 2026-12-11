import {useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {inspectPremiere, type PremiereReport, type PremiereSequence} from '../../lib/interchange/inspectPremiere';
import type {PremiereNests} from '../../lib/interchange/readPremiere';
import {saveText} from '../../lib/transcript';

const pageSize = 6;

export function PremiereInspector({disabled, onReview, onChange}: {
  disabled?: boolean;
  onReview?: (file: File, sequence: PremiereSequence, nests: PremiereNests) => void;
  onChange?: () => void;
}) {
  const {t} = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<PremiereReport>();
  const panel = useRef<HTMLDetailsElement>(null);
  const [source, setSource] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [index, setIndex] = useState(0);
  const [expand, setExpand] = useState(false);
  const [directOnly, setDirectOnly] = useState(false);
  const [offset, setOffset] = useState(0);

  async function open(file: File) {
    setBusy(true);
    setProblem('');
    setReport(undefined);
    onChange?.();
    setSource(file);
    setIndex(0);
    setOffset(0);
    setExpand(false);
    setDirectOnly(false);
    try {
      setReport(await inspectPremiere(file));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'premiereInspector.invalid');
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setProblem('');
    setBusy(true);
    try {
      await saveText(JSON.stringify(report, null, 2), 'Premiere-inspection', 'json');
    } catch {
      setProblem('premiereInspector.saveFailed');
    } finally {
      setBusy(false);
    }
  }

  const sequence = report?.sequences[index];
  const direct = new Set(sequence?.mediaKeys);
  const media = report?.media.filter(row => !directOnly || direct.has(row.key)) ?? [];
  const nested = new Set(sequence?.nestedSequenceKeys);
  return <details ref={panel} className="min-w-0">
    <summary className="min-h-11 content-center cursor-pointer">{t('premiereInspector.title')}</summary>
    <div className="space-y-2">
      <p className="text-xs text-gray-300">{t('premiereInspector.note')}</p>
      <input type="file" hidden accept=".prproj" ref={input} aria-label={t('premiereInspector.open')}
        disabled={busy || disabled} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void open(file);
        }}/>
      <button type="button" className="timeline-tool" disabled={busy || disabled} onClick={() => input.current?.click()}>
        {t('premiereInspector.open')}
      </button>
      {source && <p className="break-all">{source.name}</p>}
      {problem && <p role="alert" className="text-amber-300">{t(problem)}</p>}
      {report && <>
        <p role="status">{t('premiereInspector.summary', {
          version: report.projectVersion || '–', sequences: report.sequences.length, media: report.media.length,
        })} · {report.compressed ? 'gzip' : 'XML'}</p>
        {sequence && <>
          <label className="block">{t('premiereInspector.sequence')}
            <select className="w-full min-h-11 rounded bg-gray-800 px-2" value={index} disabled={busy || disabled}
              onChange={event => { onChange?.(); setExpand(false); setIndex(Number(event.target.value)); setOffset(0); }}>
              {report.sequences.map((row, i) => <option key={row.key} value={i}>{i + 1}. {row.name || row.key}</option>)}
            </select>
          </label>
          <p>{t('premiereInspector.tracks', {
            video: sequence.videoTracks, audio: sequence.audioTracks, clips: sequence.clipItems,
            ticks: sequence.ticksPerFrame ?? '–', unresolved: sequence.unresolved,
          })}</p>
          {nested.size > 0 && <p className="break-words">{t('premiereInspector.nestedNames', {
            names: report.sequences.filter(s => nested.has(s.key)).map(s => s.name || s.key).join(' · '),
          })}</p>}
          {source && onReview && <div className="space-y-1">
            {nested.size > 0 && <>
              <label className="flex min-h-11 gap-2 items-center">
                <input type="checkbox" checked={expand} disabled={busy || disabled}
                  onChange={event => {onChange?.(); setExpand(event.target.checked);}}/>
                {t('premiereInspector.expand')}
              </label>
              <p className="text-xs text-gray-300">{t(expand ? 'premiereInspector.expandHelp' : 'premiereInspector.renderHelp')}</p>
            </>}
            <button type="button" className="timeline-tool" disabled={busy || disabled} onClick={() => {
              if (panel.current) panel.current.open = false;
              onReview(source, sequence, expand && nested.size ? 'expand' : 'render');
            }}>{t('premiereInspector.reviewCuts')}</button>
            <p className="text-xs text-gray-300">{t('premiereInspector.scope')}</p>
          </div>}
          <label className="flex min-h-11 gap-2 items-center">
            <input type="checkbox" checked={directOnly} onChange={e => {setDirectOnly(e.target.checked); setOffset(0);}}/>
            {t('premiereInspector.direct', {number: direct.size})}
          </label>
        </>}
        {media.slice(offset, offset + pageSize).map(row => <div className="border-t border-gray-700 pt-1 break-all" key={row.key}>
          <p>{row.title || row.key} {row.proxy && ' · ' + t('premiereInspector.proxy')}
            {row.offlineReason && row.offlineReason !== '0' && ' · ' + t('premiereInspector.offline', {reason: row.offlineReason})}</p>
          <div className="text-xs text-gray-300">
            {row.filePath && <p>{row.filePath}</p>}
            {row.actualMediaFilePath && row.actualMediaFilePath !== row.filePath &&
              <p>{t('premiereInspector.actual', {path: row.actualMediaFilePath})}</p>}
            {row.relativePaths.slice(0, 4).map(path => <p key={path}>{path}</p>)}
            {row.relativePaths.length > 4 && <p>{t('premiereInspector.more')}</p>}
          </div>
        </div>)}
        {media.length > pageSize && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="timeline-tool" disabled={!offset}
            onClick={() => setOffset(offset - pageSize)}>{t('premiereInspector.back')}</button>
          <span>{offset + 1}–{Math.min(offset + pageSize, media.length)} / {media.length}</span>
          <button type="button" className="timeline-tool" disabled={offset + pageSize >= media.length}
            onClick={() => setOffset(offset + pageSize)}>{t('premiereInspector.next')}</button>
        </div>}
        <p>{t('premiereInspector.review')}</p>
        {report.warnings.length > 0 &&
          <ul className="list-disc pl-5 text-amber-200 text-xs">
            {report.warnings.map(key => <li key={key}>{t('premiereInspector.warnings.' + key)}</li>)}
          </ul>}
        {report.filters.length > 0 && <p className="text-xs break-words">{report.filters.slice(0, 16).join(' · ')}
          {report.filters.length > 16 && ' · ' + t('premiereInspector.more')}</p>}
        <p className="text-xs text-gray-300">{t('premiereInspector.paths')}</p>
        <button type="button" className="timeline-tool" disabled={busy || disabled} onClick={() => void save()}>
          {t('premiereInspector.save')}
        </button>
      </>}
    </div>
  </details>;
}
