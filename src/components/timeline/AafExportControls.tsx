import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import {invoke} from '@tauri-apps/api/core';
import {open, saveNative} from '../../lib/nativeDialog';
import {mediaUrl} from '../../lib/interchange/projectCuts';
import type {AafEdit} from '../../lib/interchange/aaf';

export function AafExportControls({edit, name, signal, busy, setBusy, publishing, setPublishing}: {
  edit: AafEdit;
  name: string;
  signal: AbortSignal;
  busy: boolean;
  setBusy: (value: boolean) => void;
  publishing: boolean;
  setPublishing: (value: boolean) => void;
}) {
  const {t} = useTranslation();
  const [approved, setApproved] = useState(new Map<string, string>());
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const links = [...new Set(edit.sources.map(s => s.url))];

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
      setApproved(next);
    } catch {
      if (!signal.aborted) setError('otio.aafSelection');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function save() {
    setError('');
    setSaved('');
    setBusy(true);
    try {
      const output = await saveNative({defaultPath: name + '.aaf', filters: [{name: 'AAF', extensions: ['aaf']}]});
      if (!output || signal.aborted) return;
      setPublishing(true);
      await invoke('export_linked_aaf', {edit, selected: [...approved.values()], output});
      if (!signal.aborted) setSaved(output);
    } catch (e) {
      if (!signal.aborted) setError(e === 'otio.aafExists' ? e : 'otio.aafWrite');
    } finally {
      if (!signal.aborted) { setPublishing(false); setBusy(false); }
    }
  }

  return <>
    <p>{t('otio.aafConfirm', {selected: approved.size, total: links.length})}</p>
    <ul className="max-h-44 overflow-y-auto">{links.map(url =>
      <li className="break-all" key={url}>{approved.has(url) ? '✓ ' : '○ '}{url}</li>)}</ul>
    <div className="flex flex-wrap gap-2">
      <button className="timeline-tool" disabled={busy} onClick={() => void select()}>{t('otio.aafPick')}</button>
      <button className="timeline-tool" disabled={busy || approved.size !== links.length}
        onClick={() => void save()}>{t('otio.saveAaf')}</button>
    </div>
    {error && <p role="alert" className="text-amber-200">{t(error)}</p>}
    {publishing && <p role="status">{t('otio.aafSaving')}</p>}
    {saved && <p role="status" className="break-all text-emerald-300">{t('otio.aafSaved', {path: saved})}</p>}
  </>;
}
