import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {invoke} from '@tauri-apps/api/core';
import {open} from '../../lib/nativeDialog';
import {saveText} from '../../lib/transcript';
import {AafLevelOptions} from './AafLevelOptions';
import {aafFolderPath, validAafFolder} from '../../lib/interchange/aaf';
import {mediaUrl} from '../../lib/interchange/projectCuts';
import {portableDocuments, type PortableFormats, type Snapshot} from '../../lib/interchange/portable';

export interface PortableSession {
  id: string;
  signal: AbortSignal;
  folder: string;
  language: 'en' | 'de';
  snapshot?: Snapshot;
}

interface Summary {
  output: string;
  documents: string[];
  media: {path: string; bytes: number; sha256: string}[];
  bytes: number;
}

function errorKey(e: unknown, fallback: string) {
  switch (e) {
    case 'otio.aafExists': return e;
    case 'otio.aafSpace': return 'otio.portableSpace';
    case 'otio.aafChanged': return 'otio.portableChanged';
    case 'otio.aafCancelled': return 'otio.portableCancelled';
    default: return fallback;
  }
}
const cancel = async (token: string) => invoke<boolean>('cancel_portable', {token});

// A preview can hash hours of recordings. Tie both that request and the
// subsequent single-use reservation to the lifetime of the reviewed edit.
function watch(signal: AbortSignal, token: string) {
  function detach() { signal.removeEventListener('abort', release); }
  function release() {
    detach();
    void cancel(token).catch(() => {});
  }
  signal.addEventListener('abort', release, {once: true});
  return {token, detach, release};
}

export function PortableControls({session, busy, setBusy, publishing, setPublishing}: {
  session: PortableSession;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  publishing: boolean;
  setPublishing: (publishing: boolean) => void;
}) {
  const {t, i18n} = useTranslation();
  const {snapshot, signal, language} = session;
  const collecting = !!snapshot;
  const [formats, setFormats] = useState<PortableFormats>({otio: true, schema: 'Clip.2', fcpxml: false, aaf: false});
  const [folder, setFolder] = useState(session.folder);
  const [approved, setApproved] = useState(new Map<string, string>());
  const [summary, setSummary] = useState<Summary>();
  const [plan, setPlan] = useState<ReturnType<typeof watch>>();
  const [request, setRequest] = useState('');
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const fallback = collecting ? 'otio.portableError' : 'otio.relinkError';
  const build = useMemo(() => {
    if (!snapshot) return {};
    try { return {edit: portableDocuments(snapshot, formats, language)}; }
    catch (e) { return {issue: e instanceof Error ? e.message : 'otio.portableError'}; }
  }, [snapshot, formats, language]);
  const {edit, issue} = build;
  const links = edit?.links ?? [];
  const selected = links.filter(link => approved.has(link)).map(link => approved.get(link)!);
  const ready = !busy && validAafFolder(folder) && (!collecting || !!edit && selected.length === links.length);
  const warnings = [
    t(collecting ? 'otio.portableNotice' : 'otio.relinkNotice'),
    ...(edit?.warnings ?? []),
    ...(edit?.documents.aaf ? [t('otio.portableAaf')] : []),
    ...(edit?.documents.aaf?.sources.some(s => s.clock?.sub) ? [t('otio.aafSubframe')] : []),
  ];

  function clear() {
    plan?.release();
    setPlan(undefined);
    setSummary(undefined);
    setSaved(false);
    setError('');
  }

  async function pick() {
    setBusy(true);
    setError('');
    try {
      const files = await open({directory: false, multiple: true});
      if (!files || signal.aborted) return;
      const next = new Map(approved);
      for (const file of Array.isArray(files) ? files : [files]) {
        const link = mediaUrl(file);
        if (!link || !links.includes(link)) return setError('otio.aafSelection');
        next.set(link, file);
      }
      clear();
      setApproved(next);
    } catch {
      if (!signal.aborted) setError('otio.aafSelection');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function preview() {
    if (!ready) return;
    clear();
    setBusy(true);
    let pending: ReturnType<typeof watch> | undefined;
    try {
      const root = await open({directory: true, multiple: false,
        title: t(collecting ? 'otio.portableParent' : 'otio.relinkRoot')});
      if (typeof root !== 'string' || signal.aborted) return;
      const output = aafFolderPath(root, folder);
      const requestId = crypto.randomUUID();
      pending = watch(signal, requestId);
      setRequest(requestId);
      const {token, ...details} = await invoke<Summary & {token: string}>(
        edit ? 'preview_portable' : 'preview_relink',
        edit ? {requestId, output, selected, documents: edit.documents} : {requestId, root, output});
      if (signal.aborted) return void cancel(token).catch(() => {});
      setPlan(watch(signal, token));
      setSummary(details);
    } catch (e) {
      if (!signal.aborted) setError(errorKey(e, fallback));
    } finally {
      pending?.detach();
      if (!signal.aborted) {
        setRequest('');
        setStopping(false);
        setBusy(false);
      }
    }
  }

  async function publish() {
    if (!plan || !ready) return;
    setError('');
    setBusy(true);
    setPublishing(true);
    try {
      await invoke('export_portable', {token: plan.token});
      if (!signal.aborted) setSaved(true);
    } catch (e) {
      if (!signal.aborted) {
        setError(errorKey(e, fallback));
        setSummary(undefined);
      }
    } finally {
      plan.detach();
      if (!signal.aborted) {
        setPlan(undefined);
        setStopping(false);
        setPublishing(false);
        setBusy(false);
      }
    }
  }

  async function stop() {
    const token = request || plan?.token;
    if (!token || stopping) return;
    setStopping(true);
    try { await cancel(token); }
    catch { if (!signal.aborted) setStopping(false); }
  }

  function report() {
    if (!summary) return;
    const {media, documents, bytes} = summary;
    const details = {profile: 'crispaudio-portable-review-1', action: collecting ? 'collect' : 'relink',
      saved, warnings, media, documents, bytes, formats: collecting ? {...formats, aafLevels: formats.aaf ? formats.aafLevels ?? 'separate' : undefined} : undefined};
    void saveText(JSON.stringify(details, null, 2), folder + '.report', 'json').catch(() => {
      if (!signal.aborted) setError('otio.saveError');
    });
  }

  return <section className="min-w-0 space-y-2 rounded border border-gray-700 p-2"
    aria-label={t(collecting ? 'otio.portable' : 'otio.relink')}>
    {collecting && <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-center gap-x-3">
      <legend className="font-medium">{t('otio.portableFormats')}</legend>
      {(['otio', 'fcpxml', 'aaf'] as const).map(key =>
        <label key={key} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={formats[key]} onChange={() => {
            clear();
            setFormats({...formats, [key]: !formats[key]});
          }}/>
          {{otio: 'OTIO', fcpxml: 'FCPXML 1.10', aaf: 'AAF · PCM'}[key]}
        </label>)}
      {formats.otio && <select className="min-h-11 rounded bg-gray-800 px-2"
        aria-label={t('otio.portableSchema')} value={formats.schema}
        onChange={e => {clear(); setFormats({...formats, schema: e.target.value as PortableFormats['schema']});}}>
        <option>Clip.1</option><option>Clip.2</option>
      </select>}
    </fieldset>}
    {collecting && formats.aaf && <AafLevelOptions value={formats.aafLevels} disabled={busy}
      onChange={aafLevels => {clear(); setFormats({...formats, aafLevels});}}/>}
    <div className="max-h-44 space-y-1 overflow-y-auto" tabIndex={0} role="region" aria-label={t('otio.notices')}>
      {warnings.map(message => <p key={message} className="break-words text-amber-200">{message}</p>)}
    </div>
    {issue && <p className="break-words" role="alert">{issue.startsWith('otio.') ? t(issue) : issue}</p>}
    {edit && <>
      <p>{t('otio.portableConfirm', {selected: selected.length, total: links.length})}</p>
      <ul className="max-h-44 overflow-y-auto text-xs">{links.map(link =>
        <li className="break-all" key={link}>{approved.has(link) ? '✓ ' : '○ '}{link}</li>)}</ul>
      <button className="timeline-tool" disabled={busy} onClick={() => void pick()}>{t('otio.portablePick')}</button>
    </>}
    <label className="flex min-w-0 flex-col gap-1">{t('otio.aafFolder')}
      <input className="min-h-11 min-w-0 rounded bg-gray-800 px-2" value={folder} maxLength={128}
        disabled={busy} aria-invalid={!validAafFolder(folder)}
        onChange={e => {clear(); setFolder(e.target.value);}}/>
    </label>
    {!validAafFolder(folder) && <p role="alert">{t('otio.aafFolderError')}</p>}
    <button className="timeline-tool" disabled={!ready} onClick={() => void preview()}>
      {t(collecting ? 'otio.portablePreview' : 'otio.relinkPreview')}
    </button>
    {summary && <div className="space-y-2">
      <p className="break-all">{summary.output}</p>
      <p>{summary.documents.join(' · ')}</p>
      <p role="status">{t(collecting ? 'otio.portableEstimate' : 'otio.relinkEstimate', {
        originals: selected.length, files: summary.media.length, bytes: summary.bytes.toLocaleString(i18n.language),
        size: (summary.bytes / 1048576).toLocaleString(i18n.language, {maximumFractionDigits: 2}),
      })}</p>
      <ul className="max-h-44 overflow-y-auto text-xs">{summary.media.map(item =>
        <li key={item.path} className="break-all">
          <strong>{item.path}</strong> · {t('otio.portableBytes', {bytes: item.bytes.toLocaleString(i18n.language)})}
          <p className="font-mono text-gray-300">SHA-256 {item.sha256}</p>
        </li>)}</ul>
      <div className="flex flex-wrap gap-2">
        {plan && <button className="timeline-tool" disabled={busy} onClick={() => void publish()}>
          {t(collecting ? 'otio.portableSave' : 'otio.relinkSave')}
        </button>}
        <button className="timeline-tool" disabled={busy} onClick={report}>{t('otio.report')}</button>
      </div>
      {saved && <p role="status" className="break-all text-emerald-300">{t('otio.aafSaved', {path: summary.output})}</p>}
    </div>}
    {(request || publishing) && <>
      <p role="status">{t(request ? 'otio.portableChecking' : 'otio.portableWriting')}</p>
      <button className="timeline-tool" disabled={stopping} onClick={() => void stop()}>
        {t(stopping ? 'otio.aafStopping' : 'otio.portableStop')}
      </button>
    </>}
    {error && <p role="alert" className="text-amber-200">{t(error)}</p>}
  </section>;
}
