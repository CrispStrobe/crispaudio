import {useId, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {invoke} from '@tauri-apps/api/core';
import {open, saveNative} from '../../lib/nativeDialog';
import {mediaUrl} from '../../lib/interchange/projectCuts';
import {aafFolderPath, initialAafDelivery, validAafFolder, type AafEdit} from '../../lib/interchange/aaf';

type Channels = 'keep' | 'split' | 'left' | 'right';
interface Options {
  embedded: boolean;
  channels: Channels;
  handles: number;
}
interface PackageSummary extends Options {
  output: string;
  copiedWavBytes: number;
  pcmBytes: number;
  media: {
    name: string;
    clipName: string;
    channel: 'left' | 'right' | null;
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
export interface AafDelivery extends Options {
  preview?: PackageSummary;
  saved?: boolean;
}

const packageErrors = new Set(['otio.aafCancelled', 'otio.aafChanged', 'otio.aafSpace', 'otio.aafExists', 'otio.aafEmbeddedLimit', 'otio.aafIdentity']);
// Match the extensions offered when relinking a project recording.
const waveExtensions = ['wav', 'wave', 'bwf'];
const embeddedExtensions = [...waveExtensions, 'rf64'];
const cancel = (token: string) => invoke<boolean>('cancel_aaf_package', {token});

type Source = AafEdit['sources'][number];
// Different reel clocks may refer to the same recording. The digest
// identifies interleaved PCM bytes, so the layout must also agree.
function recordingKey({pcmLink, rate, channels, frames, url}: Source) {
  return pcmLink ? [pcmLink.sha256, rate, channels, frames, pcmLink.bits, pcmLink.codec].join('/') : url;
}

function packageSources(edit: AafEdit, approved: Map<string, string>) {
  const selected = [...new Set(approved.values())];
  if (!edit.sources.some(s => s.pcmLink)) return {edit, selected};
  const sources = edit.sources.map(source => {
    const {pcmLink, ...original} = source;
    if (!pcmLink) return original;
    const path = approved.get(recordingKey(source));
    const url = path && mediaUrl(path);
    if (!url || !/^file:\/\/\/[^/]/.test(url)) throw new Error('otio.aafSelection');
    return {...original, url};
  });
  const identities = edit.sources.map(({pcmLink}) => pcmLink ? {sha256: pcmLink.sha256, bits: pcmLink.bits} : null);
  return {edit: {...edit, sources}, selected, identities};
}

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
  const mode = useId();
  const [options, setOptions] = useState<Options | undefined>(() => initialAafDelivery(edit));
  const [folder, setFolder] = useState(name + '-AAF');
  const [plan, setPlan] = useState<{token: string; summary: PackageSummary; release: () => void}>();
  const [stopping, setStopping] = useState(false);
  const links = [...new Set(edit.sources.filter(s => !s.pcmLink).map(s => s.url))];
  const recordings = new Map(edit.sources.filter(s => s.pcmLink).map(s => [recordingKey(s), s]));
  const embedOnly = recordings.size > 0;
  const ready = approved.size === links.length + recordings.size && (!embedOnly || options?.embedded) && !busy;
  const validFolder = validAafFolder(folder);
  const hasStereo = edit.sources.some(src => src.channels === 2);
  let tracks = edit.tracks.length, clips = 0, points = 0;
  for (const track of edit.tracks) {
    const count = track.gainPoints?.length ?? 0;
    points += count;
    clips += track.clips.length;
    if (options?.channels === 'split') {
      const pairs = track.clips.filter(c => edit.sources[c.source].channels === 2).length;
      clips += pairs;
      if (pairs) { tracks++; points += count; }
    }
  }
  const tooMany = clips > 512 || tracks > 128 || points > 50000;
  const bytes = plan?.summary.embedded ? plan.summary.pcmBytes : plan?.summary.copiedWavBytes ?? 0;

  function invalidate(next: Options | undefined) {
    plan?.release();
    setPlan(undefined);
    setError('');
    setSaved('');
    setOptions(next);
    onDelivery(next);
  }

  async function select() {
    setBusy(true);
    setError('');
    try {
      const extensions = [...(options?.embedded ? embeddedExtensions : waveExtensions), 'aif', 'aiff'];
      const paths = await open({multiple: true, directory: false, filters: [{name: 'PCM', extensions}]});
      if (!paths || signal.aborted) return;
      const next = new Map(approved);
      for (const path of Array.isArray(paths) ? paths : [paths]) {
        const url = mediaUrl(path);
        if (!url || !links.includes(url)) return setError('otio.aafSelection');
        next.set(url, path);
      }
      invalidate(options);
      setApproved(next);
    } catch {
      if (!signal.aborted) setError('otio.aafSelection');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function reselect(key: string, name: string) {
    setBusy(true);
    setError('');
    try {
      const path = await open({directory: false, multiple: false, title: t('otio.aafReselect', {name}),
        filters: [{name: 'PCM', extensions: embeddedExtensions}]});
      if (!path || signal.aborted) return;
      if (!/^file:\/\/\/[^/]/.test(mediaUrl(path) ?? '')) return setError('otio.aafSelection');
      invalidate(options);
      setApproved(new Map(approved).set(key, path));
    } catch {
      if (!signal.aborted) setError('otio.aafSelection');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function preview() {
    if (!ready || !validFolder || !options || tooMany) return;
    invalidate(options);
    setBusy(true);
    try {
      const parent = await open({directory: true, multiple: false, title: t('otio.aafParent')});
      if (typeof parent !== 'string' || signal.aborted) return;
      const output = aafFolderPath(parent, folder);
      const {token, ...summary} = await invoke<Preview>('preview_aaf_package', {
        ...packageSources(edit, approved), output, handles: options.handles,
        ...(options.embedded && {embedded: true}),
        ...(options.channels !== 'keep' && {channels: options.channels}),
      });
      // Release the native reservation even when review closed before IPC returned.
      const release = () => {
        signal.removeEventListener('abort', release);
        void cancel(token).catch(() => {});
      };
      if (signal.aborted) return release();
      signal.addEventListener('abort', release, {once: true});
      setPlan({token, summary, release});
      onDelivery({...options, preview: summary});
    } catch (e) {
      if (!signal.aborted) setError(typeof e === 'string' && packageErrors.has(e) ? e : 'otio.aafPackageError');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function save() {
    if (!ready || (options && !plan)) return;
    setError('');
    setSaved('');
    setBusy(true);
    try {
      if (options && plan) {
        setPublishing(true);
        await invoke('export_aaf_package', {token: plan.token});
        if (!signal.aborted) {
          setSaved(plan.summary.output);
          onDelivery({...options, preview: plan.summary, saved: true});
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
        setError(typeof e === 'string' && packageErrors.has(e) ? e : options ? 'otio.aafPackageError' : 'otio.aafWrite');
        if (options) onDelivery(options);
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
    {links.length > 0 && <>
      <p>{t('otio.aafConfirm', {selected: links.filter(url => approved.has(url)).length, total: links.length})}</p>
      <ul className="max-h-44 overflow-y-auto">{links.map(url =>
        <li className="break-all" key={url}>{approved.has(url) ? '✓ ' : '○ '}{url}</li>)}</ul>
      <button className="timeline-tool" disabled={busy} onClick={() => void select()}>{t('otio.aafPick')}</button>
    </>}
    {embedOnly && <ul className="max-h-56 space-y-2 overflow-y-auto">
      {[...recordings].map(([key, source]) => <li className="break-all" key={key}>
        <button className="timeline-tool min-h-11" disabled={busy} onClick={() => void reselect(key, source.name)}>
          {t('otio.aafReselect', {name: source.name})}
        </button>
        <p>{source.rate} Hz · {source.channels} × {source.pcmLink!.bits} bit · SHA-256 {source.pcmLink!.sha256.slice(0, 12)}…</p>
        {approved.has(key) && <p>{approved.get(key)}</p>}
      </li>)}
    </ul>}
    <fieldset className="min-w-0" disabled={busy}>
      <legend className="font-medium">{t('otio.aafDelivery')}</legend>
      <label className="flex min-h-11 items-center gap-2">
        <input type="radio" name={mode} disabled={embedOnly} checked={!options} onChange={() => invalidate(undefined)}/>
        {t('otio.aafLink')}
      </label>
      {[false, true].map(embedded => <label className="flex min-h-11 items-center gap-2" key={String(embedded)}>
        <input type="radio" name={mode} disabled={embedOnly && !embedded} checked={options?.embedded === embedded}
          onChange={() => invalidate({handles: 0, channels: 'keep', ...options, embedded})}/>
        {t(embedded ? 'otio.aafEmbed' : 'otio.aafTrim')}
      </label>)}
    </fieldset>
    {options ? <>
      <p className="break-words text-amber-200">{t(options.embedded ? 'otio.aafEmbedNotice' : 'otio.aafTrimNotice')}</p>
      {hasStereo && <>
        <label className="flex flex-wrap items-center gap-2">{t('otio.aafChannels')}
          <select className="min-h-11 max-w-full rounded bg-gray-800 px-2" disabled={busy} value={options.channels}
            onChange={e => invalidate({...options, channels: e.target.value as Channels})}>
            <option value="keep">{t('otio.aafKeep')}</option>
            <option value="split">{t('otio.aafSplit')}</option>
            <option value="left">{t('otio.aafLeft')}</option>
            <option value="right">{t('otio.aafRight')}</option>
          </select>
        </label>
        {options.channels !== 'keep' && <p className="text-amber-200">
          {t(options.channels === 'split' ? 'otio.aafSplitNotice' : 'otio.aafSingleNotice')}
        </p>}
      </>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">{t('otio.aafHandles')}
          <select className="min-h-11 rounded bg-gray-800 px-2" disabled={busy} value={options.handles}
            onChange={e => invalidate({...options, handles: Number(e.target.value)})}>
            {[0, 1, 2, 5, 10].map(n => <option key={n} value={n}>{n} s</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">{t('otio.aafFolder')}
          <input className="min-h-11 min-w-0 rounded bg-gray-800 px-2" value={folder} maxLength={128}
            disabled={busy} aria-invalid={!validFolder} onChange={e => {invalidate(options); setFolder(e.target.value);}}/>
        </label>
      </div>
      {!validFolder && <p role="alert">{t('otio.aafFolderError')}</p>}
      {tooMany && <p role="alert">{t(points > 50000 ? 'otio.aafPoints' : 'otio.aafPackageLimit')}</p>}
      <button className="timeline-tool" disabled={!ready || !validFolder || tooMany}
        onClick={() => void preview()}>{t('otio.aafPreview')}</button>
      {plan && <div className="space-y-1 rounded border border-gray-700 p-2">
        <p className="break-all">{plan.summary.output}</p>
        <p role="status">{t(plan.summary.embedded ? 'otio.aafEmbedEstimate' : 'otio.aafEstimate', {
          files: plan.summary.media.length, tracks, bytes: bytes.toLocaleString(i18n.language),
          size: (bytes / 1048576).toLocaleString(i18n.language, {maximumFractionDigits: 2}),
        })}</p>
        <ol className="max-h-44 overflow-y-auto space-y-1 text-xs">
          {plan.summary.media.map(item => <li className="break-all" key={item.name}>
            <strong>{item.name}</strong> · {item.clipName} · {item.sampleRate} Hz · {item.bits} bit
            {item.channel && <> · {t(item.channel === 'left' ? 'otio.aafLeft' : 'otio.aafRight')}</>}
            <p>{t('otio.aafWindow', {...item})}</p>
          </li>)}
        </ol>
        <button className="timeline-tool" disabled={busy} onClick={() => void save()}>
          {t(options.embedded ? 'otio.aafPublishEmbedded' : 'otio.aafPublish')}
        </button>
        {publishing && <button className="timeline-tool" disabled={stopping}
          onClick={() => void stop()}>{t(stopping ? 'otio.aafStopping' : 'otio.aafStop')}</button>}
      </div>}
    </> : <>
      <p className="text-amber-200">{t('otio.aafWhole')}</p>
      <button className="timeline-tool" disabled={!ready} onClick={() => void save()}>{t('otio.saveAaf')}</button>
    </>}
    {error && <p role="alert" className="text-amber-200">{t(error)}</p>}
    {publishing && <p role="status">{t(options ? 'otio.aafCopying' : 'otio.aafSaving')}</p>}
    {saved && <p role="status" className="break-all text-emerald-300">{t('otio.aafSaved', {path: saved})}</p>}
  </>;
}
