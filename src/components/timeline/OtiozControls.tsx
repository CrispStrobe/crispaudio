import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {reviewOtioz} from '../../lib/interchange/otioz';
import type {PackedAudioReview} from '../../lib/interchange/readOtioz';
import {saveNative} from '../../lib/nativeDialog';

export type OtiozReview = ReturnType<typeof reviewOtioz> & {id: string; signal: AbortSignal};

export function OtiozRecordings({archive}: {archive: PackedAudioReview}) {
  const {t, i18n} = useTranslation();
  const count = new Intl.NumberFormat(i18n.language);
  return <div className="space-y-2 rounded border border-gray-700 p-2">
    <p className="font-medium tabular-nums" role="status">{t('otio.otiozSummary', {
      total: archive.files.length, bytes: count.format(archive.bytes),
    })}</p>
    <ul className="max-h-44 overflow-y-auto break-words text-sm tabular-nums" tabIndex={0}>
      {archive.files.map(file => <li key={file.name} className="py-1">
        <b>{file.name}</b>
        <p className="text-gray-300">{t('otio.otiozRecording', {
          hz: count.format(file.sampleRate), frames: count.format(file.frames), clips: file.clips,
          channels: file.channels === 1 ? 'Mono' : 'Stereo',
        })}</p>
      </li>)}
    </ul>
    <p className="text-sm text-gray-300">{t('otio.otiozStaged')}</p>
  </div>;
}

export function OtiozControls({review, name, desktop, busy, setBusy, setPublishing}: {
  review: OtiozReview; name: string; desktop: boolean; busy: boolean;
  setBusy: (value: boolean) => void; setPublishing: (value: boolean) => void;
}) {
  const {t, i18n} = useTranslation();
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const {files, signal, size} = review;
  const count = new Intl.NumberFormat(i18n.language);
  async function save() {
    if (!approved || busy || signal.aborted) return;
    setBusy(true);
    setSaved(false);
    setError('');
    const filename = name + '.otioz';
    try {
      const path = desktop
        ? await saveNative({defaultPath: filename, filters: [{name: 'OTIOZ', extensions: ['otioz']}]})
        : filename;
      if (!path || signal.aborted) return;
      const blob = await review.build(signal);
      signal.throwIfAborted();
      if (blob.size !== size) throw new Error('Unexpected OTIOZ size');
      if (desktop) {
        const [{writeFile}, buffer] = await Promise.all([import('@tauri-apps/plugin-fs'), blob.arrayBuffer()]);
        signal.throwIfAborted();
        setPublishing(true);
        await writeFile(path, new Uint8Array(buffer), {createNew: true});
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
      }
      if (!signal.aborted) setSaved(true);
    } catch (err) {
      if (!signal.aborted) {
        const message = err instanceof Error ? err.message : '';
        setError(['otio.speedChanged', 'otio.speedMedia', 'otio.speedGrid', 'otio.speedLimit',
          'otio.otiozSource', 'otio.otiozLimit'].includes(message) ? message
          : desktop ? 'otio.otiozSaveError' : 'otio.saveError');
      }
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        setPublishing(false);
      }
    }
  }
  return <div className="space-y-2 rounded border border-gray-700 p-2">
    <p className="font-medium tabular-nums">{t('otio.otiozSummary', {
      total: files.length, bytes: count.format(size),
    })}</p>
    <ul className="max-h-44 overflow-y-auto break-words text-xs tabular-nums" tabIndex={0}>
      {files.map(file => <li key={file.name} className="py-1">
        <b>{file.name}</b> · {file.source}
        <p className="text-gray-300">{file.seconds.toFixed(4)} s · {count.format(file.size)} B</p>
      </li>)}
    </ul>
    <p className="text-sm text-amber-200">{t('otio.otiozPrivacy')}</p>
    <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" checked={approved} disabled={busy}
        onChange={e => setApproved(e.target.checked)}/>{t('otio.otiozConfirm')}
    </label>
    <button className="timeline-tool" disabled={!approved || busy}
      onClick={() => void save()}>{t('otio.otiozSave')}</button>
    {error && <p role="alert">{t(error)}</p>}
    {saved && <p role="status">{t(desktop ? 'otio.otiozSaved' : 'otio.otiozDownload')}</p>}
  </div>;
}
