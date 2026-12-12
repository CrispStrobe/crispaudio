import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import {open} from '../../lib/nativeDialog';
import {aafFolderPath, validAafFolder} from '../../lib/interchange/aaf';
import {saveSelectiveAaf, type SelectiveAaf} from '../../lib/interchange/selectiveAaf';
import {saveSelectivePortable, type SelectivePortable} from '../../lib/interchange/selectivePortable';

const rows = 12;
const messages = new Set(['otio.aafSpace', 'otio.aafExists', 'otio.aafCancelled',
  'otio.aafRenderSource', 'otio.aafRenderPeak', 'otio.otiozChanged']);

export function SelectiveFolderControls({review, name, signal, busy, setBusy, setPublishing}: {
  review: SelectiveAaf | SelectivePortable; name: string; signal: AbortSignal; busy: boolean;
  setBusy: (value: boolean) => void; setPublishing: (value: boolean) => void;
}) {
  const {t, i18n} = useTranslation();
  const aaf = 'edit' in review;
  const extension = aaf ? 'aaf' : review.extension;
  const [first, setFirst] = useState(0);
  const [approved, setApproved] = useState(false);
  const [folder, setFolder] = useState(name + '-' + (aaf ? 'AAF' : review.format.toUpperCase()));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [verification, setVerification] = useState<AbortController>();
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<number>();
  const valid = validAafFolder(folder);
  const count = new Intl.NumberFormat(i18n.language);
  async function save() {
    if (!valid || !approved || busy || signal.aborted) return;
    setBusy(true);
    setError('');
    setSaved('');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, {once: true});
    try {
      const parent = await open({directory: true, multiple: false, title: t(aaf ? 'otio.aafParent' : 'otio.portableParent')});
      if (typeof parent !== 'string' || signal.aborted) return;
      const output = aafFolderPath(parent, folder);
      setProgress(0);
      const verifying = () => {
        setPublishing(true);
        setVerification(controller);
      };
      if (aaf) await saveSelectiveAaf(output, review, controller.signal, verifying, setProgress);
      else await saveSelectivePortable(output, review, controller.signal, verifying, setProgress);
      if (!signal.aborted) setSaved(output);
    } catch (error) {
      const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      if (!signal.aborted) setError(controller.signal.aborted ? 'otio.aafCancelled'
        : message === 'otio.aafSpace' ? 'otio.portableSpace' : messages.has(message) ? message
        : aaf ? 'otio.aafRenderError' : 'otio.portableRenderError');
    } finally {
      signal.removeEventListener('abort', abort);
      if (!signal.aborted) {
        setVerification(undefined);
        setStopping(false);
        setProgress(undefined);
        setPublishing(false);
        setBusy(false);
      }
    }
  }
  return <div className="space-y-2 rounded border border-gray-700 p-2">
    <p className="break-words font-medium tabular-nums">{t('otio.renderFolderSummary', {
      extension, printed: aaf ? review.edit.tracks.length : review.tracks,
      originals: aaf ? review.originals.tracks.length : review.originalTracks,
      files: review.files.length, bytes: count.format(review.size),
    })}</p>
    <ul className="max-h-44 overflow-y-auto break-words text-sm tabular-nums" tabIndex={0}>
      {review.files.map(file => <li key={file.name} className="py-1">
        <b>{file.name}</b> · {file.source}
        <p className="text-gray-300">
          {file.linked && <>{t('otio.otiozLinked')} · </>}
          {file.seconds.toFixed(4)} s · {count.format(file.size)} B
        </p>
      </li>)}
    </ul>
    <details>
      <summary className="min-h-11 cursor-pointer content-center">Originals.{extension} · {t('otio.aafRenderHandles')}</summary>
      <ol className="max-h-44 overflow-y-auto break-words text-sm tabular-nums" tabIndex={0}>
        {review.handles.slice(first, first + rows).map((h, i) => <li key={i} className="py-1">
          {t('otio.processingLocation', {track: h.track})} · {h.name} · {h.file} · {h.rate} Hz
          <p className="text-gray-300">{t('otio.aafWindow', {...h})}</p>
        </li>)}
      </ol>
      {review.handles.length > rows && <div className="flex justify-between items-center">
        <button className="timeline-tool" disabled={!first}
          onClick={() => setFirst(first - rows)}>{t('otio.previous')}</button>
        {first + 1}–{Math.min(first + rows, review.handles.length)} / {review.handles.length}
        <button className="timeline-tool" disabled={first + rows >= review.handles.length}
          onClick={() => setFirst(first + rows)}>{t('otio.next')}</button>
      </div>}
    </details>
    <label className="flex flex-col gap-1">{t('otio.aafFolder')}
      <input className="min-h-11 min-w-0 rounded bg-gray-800 px-2" value={folder} maxLength={128}
        disabled={busy} aria-invalid={!valid} onChange={e => {setFolder(e.target.value); setError(''); setSaved('');}}/>
    </label>
    {!valid && <p role="alert">{t('otio.aafFolderError')}</p>}
    <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" checked={approved} disabled={busy}
        onChange={e => setApproved(e.target.checked)}/>{t('otio.otiozConfirm')}
    </label>
    <button className="timeline-tool" disabled={!valid || !approved || busy}
      onClick={() => void save()}>{t(aaf ? 'otio.aafRenderSave' : 'otio.portableRenderSave')}</button>
    {progress !== undefined && <label className="block" role="status">
      {t(progress < 1 ? 'otio.aafRenderWriting' : 'otio.renderFolderFinishing')} · {Math.floor(progress * 100)}%
      <progress className="block w-full" value={progress}/>
    </label>}
    {verification && <button className="timeline-tool" disabled={stopping}
      onClick={() => {setStopping(true); verification.abort();}}>
      {t(stopping ? 'otio.aafStopping' : 'otio.aafStop')}
    </button>}
    {error && <p role="alert" className="text-amber-200">{t(error)}</p>}
    {saved && <p role="status" className="break-all text-emerald-300">{t('otio.aafSaved', {path: saved})}</p>}
  </div>;
}
