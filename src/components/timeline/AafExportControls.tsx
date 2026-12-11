import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import {invoke} from '@tauri-apps/api/core';
import {open, saveNative} from '../../lib/nativeDialog';
import {mediaUrl} from '../../lib/interchange/projectCuts';
import type {AafEdit} from '../../lib/interchange/aaf';

interface PackageSummary {
  output: string;
  handles: number;
  copiedWavBytes: number;
  media: {
    name: string;
    sampleRate: number;
    channels: number;
    bits: number;
    frames: number;
    duration: number;
    head: number;
    tail: number;
  }[];
}
type Preview = PackageSummary & {token: string};
export interface AafDelivery {
  handles: number;
  preview?: PackageSummary;
  saved?: boolean;
}

const packageErrors = new Set(['otio.aafCancelled', 'otio.aafChanged', 'otio.aafSpace', 'otio.aafExists']);
const cancel = (token: string) => invoke<boolean>('cancel_aaf_package', {token});

export function AafExportControls({edit, name, signal, busy, setBusy, publishing, setPublishing, onDelivery}: {
  edit: AafEdit;
  name: string;
  signal: AbortSignal;
  busy: boolean;
  setBusy: (value: boolean) => void;
  publishing: boolean;
  setPublishing: (value: boolean) => void;
  onDelivery: (delivery?: AafDelivery) => void;
}) {
  const {t, i18n} = useTranslation();
  const [approved, setApproved] = useState(new Map<string, string>());
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [handles, setHandles] = useState<number>();
  const [folder, setFolder] = useState(name + '-AAF');
  const [plan, setPlan] = useState<{token: string; summary: PackageSummary; release: () => void}>();
  const [stopping, setStopping] = useState(false);
  const links = [...new Set(edit.sources.map(s => s.url))];
  const ready = approved.size === links.length && !busy;
  const clips = edit.tracks.flatMap(track => track.clips);
  const validFolder = !!folder.trim() && folder.trim() === folder
    && !/[\\/<>:"|?*]|[.]$/.test(folder) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])([.]|$)/i.test(folder);
  const packageMode = handles !== undefined;

  function invalidate(next: number | undefined) {
    plan?.release();
    setPlan(undefined);
    setError('');
    setSaved('');
    onDelivery(next === undefined ? undefined : {handles: next});
  }

  async function select() {
    setBusy(true);
    setError('');
    try {
      const paths = await open({multiple: true, directory: false, filters: [{name: 'PCM', extensions: ['wav', 'aif', 'aiff']}]});
      if (!paths || signal.aborted) return;
      const next = new Map(approved);
      for (const path of Array.isArray(paths) ? paths : [paths]) {
        const url = mediaUrl(path);
        if (!url || !links.includes(url)) return setError('otio.aafSelection');
        next.set(url, path);
      }
      invalidate(handles);
      setApproved(next);
    } catch {
      if (!signal.aborted) setError('otio.aafSelection');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function preview() {
    if (!ready || !validFolder || handles === undefined) return;
    invalidate(handles);
    setBusy(true);
    try {
      const parent = await open({directory: true, multiple: false, title: t('otio.aafParent')});
      if (typeof parent !== 'string' || signal.aborted) return;
      const separator = parent.startsWith('/') ? '/' : '\\';
      const output = (parent.endsWith(separator) ? parent : parent + separator) + folder;
      const {token, ...summary} = await invoke<Preview>('preview_aaf_package', {
        edit, selected: [...approved.values()], output, handles,
      });
      // Release the native reservation even when review closed before IPC returned.
      const release = () => {
        signal.removeEventListener('abort', release);
        void cancel(token).catch(() => {});
      };
      if (signal.aborted) return release();
      signal.addEventListener('abort', release, {once: true});
      setPlan({token, summary, release});
      onDelivery({handles, preview: summary});
    } catch (e) {
      if (!signal.aborted) setError(typeof e === 'string' && packageErrors.has(e) ? e : 'otio.aafPackageError');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function save() {
    if (!ready || (packageMode && !plan)) return;
    setError('');
    setSaved('');
    setBusy(true);
    try {
      if (packageMode && plan) {
        setPublishing(true);
        await invoke('export_aaf_package', {token: plan.token});
        if (!signal.aborted) {
          setSaved(plan.summary.output);
          onDelivery({handles, preview: plan.summary, saved: true});
        }
      } else {
        const output = await saveNative({defaultPath: name + '.aaf', filters: [{name: 'AAF', extensions: ['aaf']}]});
        if (!output || signal.aborted) return;
        setPublishing(true);
        await invoke('export_linked_aaf', {edit, selected: [...approved.values()], output});
        if (!signal.aborted) setSaved(output);
      }
    } catch (e) {
      if (!signal.aborted) {
        setError(typeof e === 'string' && packageErrors.has(e) ? e : packageMode ? 'otio.aafPackageError' : 'otio.aafWrite');
        if (packageMode) onDelivery({handles});
      }
    } finally {
      if (plan) signal.removeEventListener('abort', plan.release);
      if (!signal.aborted) {
        setPlan(undefined);
        setStopping(false);
        setPublishing(false);
        setBusy(false);
      }
    }
  }

  async function stop() {
    if (!plan || stopping) return;
    setStopping(true);
    try {
      await cancel(plan.token);
    } catch {
      if (!signal.aborted) setStopping(false);
    }
    // Only the export result can say whether cancellation preceded publication.
  }

  return <>
    <p>{t('otio.aafConfirm', {selected: approved.size, total: links.length})}</p>
    <ul className="max-h-44 overflow-y-auto">{links.map(url =>
      <li className="break-all" key={url}>{approved.has(url) ? '✓ ' : '○ '}{url}</li>)}</ul>
    <button className="timeline-tool" disabled={busy} onClick={() => void select()}>{t('otio.aafPick')}</button>
    <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" disabled={busy} checked={packageMode} onChange={event => {
        const next = event.target.checked ? 0 : undefined;
        invalidate(next);
        setHandles(next);
      }}/>
      {t('otio.aafTrim')}
    </label>
    {packageMode ? <>
      <p className="break-words text-amber-200">{t('otio.aafTrimNotice')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">{t('otio.aafHandles')}
          <select className="min-h-11 rounded bg-gray-800 px-2" disabled={busy} value={handles}
            onChange={e => {const n = Number(e.target.value); invalidate(n); setHandles(n);}}>
            {[0, 1, 2, 5, 10].map(n => <option key={n} value={n}>{n} s</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">{t('otio.aafFolder')}
          <input className="min-h-11 min-w-0 rounded bg-gray-800 px-2" value={folder} maxLength={128}
            disabled={busy} aria-invalid={!validFolder} onChange={e => {invalidate(handles); setFolder(e.target.value);}}/>
        </label>
      </div>
      {!validFolder && <p role="alert">{t('otio.aafFolderError')}</p>}
      {clips.length > 512 && <p role="alert">{t('otio.aafPackageLimit')}</p>}
      <button className="timeline-tool" disabled={!ready || !validFolder || clips.length > 512}
        onClick={() => void preview()}>{t('otio.aafPreview')}</button>
      {plan && <div className="space-y-1 rounded border border-gray-700 p-2">
        <p className="break-all">{plan.summary.output}</p>
        <p role="status">{t('otio.aafEstimate', {
          files: plan.summary.media.length, bytes: plan.summary.copiedWavBytes.toLocaleString(i18n.language),
          size: (plan.summary.copiedWavBytes / 1048576).toLocaleString(i18n.language, {maximumFractionDigits: 2}),
        })}</p>
        <ol className="max-h-44 overflow-y-auto space-y-1 text-xs">
          {plan.summary.media.map((item, i) => <li className="break-all" key={item.name}>
            <strong>{item.name}</strong> · {clips[i]?.name} · {item.sampleRate} Hz · {item.bits} bit
            <p>{t('otio.aafWindow', {...item})}</p>
          </li>)}
        </ol>
        <button className="timeline-tool" disabled={busy} onClick={() => void save()}>{t('otio.aafPublish')}</button>
        {publishing && <button className="timeline-tool" disabled={stopping}
          onClick={() => void stop()}>{t(stopping ? 'otio.aafStopping' : 'otio.aafStop')}</button>}
      </div>}
    </> : <>
      <p className="text-amber-200">{t('otio.aafWhole')}</p>
      <button className="timeline-tool" disabled={!ready} onClick={() => void save()}>{t('otio.saveAaf')}</button>
    </>}
    {error && <p role="alert" className="text-amber-200">{t(error)}</p>}
    {publishing && <p role="status">{t(packageMode ? 'otio.aafCopying' : 'otio.aafSaving')}</p>}
    {saved && <p role="status" className="break-all text-emerald-300">{t('otio.aafSaved', {path: saved})}</p>}
  </>;
}
