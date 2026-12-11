import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {frameTimeText} from '../../lib/pcmRegions';
import {
  streamingMixEvent, streamingMixPlan, writeStreamingMix, type StreamingRequest,
} from '../../lib/streamingMixdown';
import {Modal} from '../common/Modal';

type Picker = (options: {
  suggestedName: string;
  types: {description: string; accept: Record<string, string[]>}[];
}) => Promise<FileSystemFileHandle>;

function prepare(request: StreamingRequest) {
  try {
    return {plan: streamingMixPlan(request), error: ''};
  } catch (error) {
    return {plan: undefined, error: error instanceof Error && error.message.startsWith('streamingMix.')
      ? error.message : 'streamingMix.invalid'};
  }
}

function MixDialog({request, onClose}: {request: StreamingRequest; onClose: () => void}) {
  const {t} = useTranslation();
  const [{plan, error}] = useState(() => prepare(request));
  const [failure, setFailure] = useState('');
  const [progress, setProgress] = useState<number>();
  const [saved, setSaved] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const picker = (window as Window & {showSaveFilePicker?: Picker}).showSaveFilePicker;
  const issue = error || (!picker && 'streamingMix.browser') || failure;
  const closing = progress === 1 && !saved;
  const close = () => {
    if (closing) return;
    active.current?.abort();
    onClose();
  };

  async function save() {
    if (!plan || !picker || active.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    active.current = controller;
    setFailure('');
    setProgress(0);
    const name = request.project.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 96);
    let picking = true;
    try {
      const handle = await picker.call(window, {
        suggestedName: (name || 'CrispAudio') + (request.range ? '-range.wav' : '-mix.wav'),
        types: [{description: 'WAV', accept: {'audio/wav': ['.wav']}}],
      });
      picking = false;
      signal.throwIfAborted();
      // Browser pickers do not expose full source paths.
      const target = handle.name.normalize().toLowerCase();
      if (Array.from(request.sources.values()).some(source =>
        source.regions && (source.regions.wav.fileName ?? source.name).normalize().toLowerCase() === target)) {
        throw new Error('streamingMix.conflict');
      }
      const sink = await handle.createWritable();
      let last = 0;
      await writeStreamingMix(plan, sink, signal, value => {
        if (value === 1 || value - last >= .001) {
          setProgress(value);
          last = value;
        }
      });
      setSaved(true);
    } catch (cause) {
      if (signal.aborted) return;
      setProgress(undefined);
      if (picking && cause instanceof DOMException && cause.name === 'AbortError') return;
      setFailure(cause instanceof Error && cause.message === 'streamingMix.conflict'
        ? cause.message : 'streamingMix.failed');
    } finally {
      active.current = null;
    }
  }

  return <Modal isOpen onClose={close} title={t('streamingMix.title')}>
    <div className="space-y-3 text-sm text-gray-200">
      <p className="break-words">{request.project.name}</p>
      {plan && <>
        <p className="font-mono text-xs">
          {frameTimeText(plan.first, plan.pcm.sampleRate)} – {frameTimeText(plan.end, plan.pcm.sampleRate)}<br/>
          {plan.rf64 ? 'RF64' : 'WAV'}{t('streamingMix.details', {
            rate: plan.pcm.sampleRate, size: (plan.size / 1048576).toFixed(2),
          })}
        </p>
        {!saved && <p>{t('streamingMix.hint')}</p>}
      </>}
      {issue && <p role="alert" className="text-amber-300">{t(issue)}</p>}
      {saved ? <p role="status">{t('streamingMix.saved')}</p> :
        progress !== undefined && <div role="status" className="space-y-1">
          <span>{closing ? t('streamingMix.saving') : Math.floor(progress * 100) + '%'}</span>
          <progress className="block w-full" value={progress} aria-label={t('audioExport.rendering')}/>
        </div>}
      <div className="flex justify-end gap-2">
        <button className="timeline-tool" disabled={closing} onClick={close}>
          {t(progress === undefined || saved ? 'common.close' : 'audioExport.cancel')}
        </button>
        {plan && picker && progress === undefined &&
          <button className="timeline-tool !bg-indigo-600" onClick={save}>{t('common.save')}</button>}
      </div>
    </div>
  </Modal>;
}

export function StreamingMixdown() {
  const [request, setRequest] = useState<StreamingRequest>();
  useEffect(() => {
    const open = (event: Event) => {
      const next = (event as CustomEvent<StreamingRequest>).detail;
      setRequest(current => current ?? next);
    };
    window.addEventListener(streamingMixEvent, open);
    return () => window.removeEventListener(streamingMixEvent, open);
  }, []);
  return request ? <MixDialog request={request} onClose={() => setRequest(undefined)}/> : null;
}
