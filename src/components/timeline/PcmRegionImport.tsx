import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {auditionPcm} from '../../audio/engine/PcmAudition';
import type {AudioEngineHandle} from '../../hooks/useAudioEngine';
import {prepareDecodedAudio} from '../../lib/audioImport';
import {pcmPeaks} from '../../lib/pcmPeaks';
import {frameTimeText, pcmRegions, pcmSelection, regionBytes, type PcmRegions} from '../../lib/pcmRegions';
import {inspectPcmWav} from '../../lib/pcmWav';
import {useProjectStore} from '../../stores/projectStore';
import type {AudioSource} from '../../types/audio';

type Props = {
  file: File;
  audio: AudioEngineHandle;
  target: string;
  onClose: () => void;
  onBack: () => void;
};

function Overview({peaks}: {peaks?: AudioSource['peaks']}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !peaks) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const {width, height} = canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#67e8f9';
    const step = peaks.min.length / width;
    for (let x = 0; x < width; x++) {
      let lo = 0, hi = 0;
      for (let i = Math.floor(x * step); i < Math.min(peaks.min.length, (x + 1) * step); i++) {
        lo = Math.min(lo, peaks.min[i]);
        hi = Math.max(hi, peaks.max[i]);
      }
      ctx.fillRect(x, (1 - hi) * height / 2, 1, Math.max(1, (hi - lo) * height / 2));
    }
  }, [peaks]);
  return <canvas ref={ref} width={800} height={128} className="w-full h-16" aria-hidden="true"/>;
}

/** Only the chosen excerpt leaves this modal. The File, LRU and preview
 * nodes are transient and cannot leak into Undo, recovery or delivery. */
export function PcmRegionImport({file, audio, target, onClose, onBack}: Props) {
  const {t} = useTranslation();
  const [source, setSource] = useState<PcmRegions>();
  const [from, setFrom] = useState('0'), [to, setTo] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'insert' | 'preview'>();
  const [position, setPosition] = useState<number>();
  const [peaks, setPeaks] = useState<AudioSource['peaks']>();
  const [progress, setProgress] = useState<number>();
  const work = useRef<AbortController | null>(null);
  const scan = useRef<AbortController | null>(null);
  const [projectId] = useState(() => useProjectStore.getState().project.id);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    void inspectPcmWav(file, signal).then(wav => {
      if (signal.aborted) return;
      setSource(pcmRegions(wav));
      setTo(frameTimeText(Math.min(wav.frames, wav.sampleRate * 10), wav.sampleRate));
    }).catch(() => { if (!signal.aborted) setError('pcmRegion.unreadable'); });
    return () => {
      controller.abort();
      work.current?.abort();
      scan.current?.abort();
    };
  }, [file]);

  const wav = source?.wav;
  const selection = wav && pcmSelection(wav, from, to);
  const oversized = selection && selection.bytes > regionBytes;
  const format = (frame: number) => frameTimeText(frame, wav!.sampleRate);
  function move(first: number) {
    if (!wav || busy) return;
    const span = Math.min(wav.frames, selection?.count ?? 10 * wav.sampleRate);
    first = Math.max(0, Math.min(first, wav.frames - span));
    setFrom(format(first));
    setTo(format(first + span));
  }
  async function overview() {
    if (!wav || scan.current) return;
    const controller = new AbortController();
    scan.current = controller;
    setProgress(0);
    setError('');
    try {
      await pcmPeaks(wav, controller.signal, (preview, fraction) => {
        setPeaks(preview);
        setProgress(fraction);
      }, true);
    } catch {
      if (!controller.signal.aborted) setError('pcmRegion.unreadable');
      setPeaks(undefined);
      setProgress(undefined);
    } finally {
      scan.current = null;
    }
  }
  async function run(mode: 'insert' | 'preview') {
    if (!source || !selection || work.current) return;
    const controller = new AbortController();
    work.current = controller;
    const {signal} = controller;
    const {first, end, count} = selection;
    const initial = useProjectStore.getState();
    setError('');
    setBusy(mode);
    try {
      if (mode === 'preview') {
        initial.setIsPlaying(false);
        setPosition(first);
        await audio.resume();
        await auditionPcm(source, first, end, audio.masterGain, signal, setPosition);
        return;
      }
      const buffer = await source.buffer(first, count, signal);
      const name = file.name + ' · ' + format(first) + '–' + format(end);
      const excerpt = await prepareDecodedAudio(buffer, {name}, signal);
      signal.throwIfAborted();
      const state = useProjectStore.getState();
      const track = state.project.tracks.find(item => item.id === target);
      if (state.project.id !== projectId || state.project !== initial.project) {
        setError('usability.importProjectChanged');
      } else if (target !== 'new' && (!track || track.kind === 'bus' || track.locked || track.freeze)) {
        setError('pcmRegion.destination');
      } else {
        state.importAudioSource(excerpt, initial.playheadPosition, target === 'new' ? {newTrack: file.name} : target);
        onClose();
      }
    } catch (error) {
      if (!signal.aborted) setError(error instanceof Error && error.message === 'pcmRegion.underrun'
        ? error.message : 'pcmRegion.unreadable');
    } finally {
      work.current = null;
      setBusy(undefined);
      setPosition(undefined);
    }
  }

  return <section className="space-y-3 text-sm text-gray-200" aria-label={t('pcmRegion.title')}>
    <div className="border-t border-gray-700 pt-3">
      <p className="font-medium break-words">{file.name}</p>
      {wav && <p className="text-xs text-gray-400 mt-1 tabular-nums">
        {wav.rf64 ? 'RF64' : 'WAV'} · {wav.sampleRate} Hz · {wav.channels} ch · {format(wav.frames)}
      </p>}
    </div>
    {error && <p role="alert" className="text-amber-300">{t(error)}</p>}
    {wav && <>
      <div className="relative bg-gray-950 overflow-hidden rounded">
        {peaks ? <Overview peaks={peaks}/> : <div className="h-16 flex items-center" aria-hidden="true">
          <div className="w-full border-t border-gray-700 flex justify-between">
            {Array.from({length: 21}, (_, i) => <i key={i} className={i % 5 ? 'h-1 border-l border-gray-700' : 'h-3 border-l border-gray-500'}/>)}
          </div>
        </div>}
        {/* A few seconds at the end of a long recording can span less than a pixel. */}
        {selection && <div data-pcm-selection className="absolute inset-y-0 bg-indigo-400/30 border-x border-indigo-300"
          style={{left: `min(${100 * selection.first / wav.frames}%, calc(100% - 2px))`,
            width: `max(2px, ${100 * selection.count / wav.frames}%)`}}/>}
        <input type="range" min={0} max={wav.frames - 1} step={1} value={selection?.first ?? 0}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer focus-visible:opacity-80"
          disabled={!!busy} aria-label={t('pcmRegion.move')} aria-valuetext={format(selection?.first ?? 0)}
          onChange={event => move(Number(event.target.value))}/>
      </div>
      {progress !== 1 && <div className="flex items-center gap-2">
        {progress === undefined
          ? <button className="timeline-tool" onClick={overview}>{t('pcmRegion.scan')}</button>
          : <><progress className="flex-1 w-24" aria-label={t('pcmRegion.scan')} value={progress}/>
            <button className="timeline-tool" onClick={() => scan.current?.abort()}>{t('common.cancel')}</button></>}
      </div>}
      <p className="text-xs text-gray-400">{t('pcmRegion.hint')}</p>
      <div className="grid grid-cols-2 gap-2">
        {([['from', from, setFrom], ['to', to, setTo]] as const).map(([key, text, change]) =>
          <label key={key} className="text-xs">{t('pcmRegion.' + key)}
            <input className="block w-full mt-1 bg-gray-800 font-mono text-sm rounded p-2" disabled={!!busy}
              value={text} onChange={event => change(event.target.value)} aria-invalid={!selection}/>
          </label>)}
      </div>
      {selection
        ? <p className="text-xs tabular-nums">{t('pcmRegion.summary', {frames: selection.count, mib: (selection.bytes / 1048576).toFixed(2)})}</p>
        : <p role="alert" className="text-amber-300">{t('pcmRegion.invalid')}</p>}
      {oversized && <p className="text-amber-300">{t('pcmRegion.limit', {
        mib: regionBytes / 1048576, seconds: Math.floor(regionBytes / (4 * wav.channels * wav.sampleRate)),
      })}</p>}
      {busy ? <div className="flex items-center gap-2">
        <button className="timeline-tool" onClick={() => work.current?.abort()}>{t('common.cancel')}</button>
        <span role="status" className="font-mono">{position === undefined ? t('usability.decoding') : format(position)}</span>
      </div> : <div className="flex flex-wrap gap-2">
        <button className="timeline-tool" disabled={!selection} onClick={() => run('preview')}>{t('pcmRegion.preview')}</button>
        <button className="timeline-tool !bg-indigo-600" disabled={!selection || !!oversized} onClick={() => run('insert')}>{t('pcmRegion.insert')}</button>
      </div>}
    </>}
    <button className="text-sm text-indigo-300 underline" onClick={onBack}>{t('pcmRegion.back')}</button>
  </section>;
}
