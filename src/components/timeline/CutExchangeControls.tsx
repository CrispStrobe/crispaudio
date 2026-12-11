import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../../stores/projectStore';
import { useUIStore } from '../../stores/uiStore';
import { cutInterchange } from '../../lib/cutInterchange';
import { saveText } from '../../lib/transcript';
import { readOtio, OTIO_MAX_BYTES } from '../../lib/interchange/readOtio';
import { matchCutMedia, mediaChoices } from '../../lib/interchange/applyCuts';
import { assembleCutImport, chooseCutMedia, type CutReview, type StagedMedia } from '../../lib/interchange/stageMedia';
import type { CutMedia, CutTimeline } from '../../lib/interchange/model';
import { projectCuts } from '../../lib/interchange/projectCuts';
import { frameRateLabel } from '../../lib/interchange/projectClock';
import { openXmeml } from '../../lib/interchange/readXmeml';
import { writeXmeml } from '../../lib/interchange/writeXmeml';
import { openFcpxml } from '../../lib/interchange/readFcpxml';
import { writeFcpxml } from '../../lib/interchange/writeFcpxml';

type XmlFormat = 'xmeml' | 'fcpxml';
type ExportFormat = 'Clip.1' | 'Clip.2' | XmlFormat;
type Sequences = {format: XmlFormat; names: string[]; read: (index: number) => CutTimeline};
interface ExportReview {
  text: string;
  warnings: string[];
  name: string;
  fps: number;
  dropFrame: boolean;
  start: number;
  tracks: number;
  clips: number;
  markers: number;
}

function filename(name: string) {
  return name.replace(/[\\/<>:"|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120) || 'cuts';
}

const pageSize = 6;

function MediaRow({media, review, desktop, disabled, onChoose, onBind}: {
  media: CutMedia;
  review: CutReview;
  desktop: boolean;
  disabled: boolean;
  onChoose: (media: CutMedia, file?: File) => void;
  onBind: (key: string, id: string) => void;
}) {
  const {t} = useTranslation();
  const audio = useRef<HTMLInputElement>(null);
  const choices = mediaChoices(review.project, review.sources, media.kind);
  const staged = review.staged.get(media.key);
  const label = [t('otio.' + media.kind), media.name || media.url || t('delivery.missing')].join(' · ');
  return <div className="space-y-1 border-t border-gray-700 py-2">
    <div className="break-words text-sm">{label}</div>
    {(media.channels || media.reel) && <p className="break-words text-xs text-gray-300">
      {[media.channels && t('otio.sourceChannels', {count: media.channels}), media.reel && t('otio.reel', {reel: media.reel})]
        .filter(Boolean).join(' · ')}
    </p>}
    {media.url && <p className="break-all text-xs text-gray-400">{media.url}</p>}
    {staged ? <div className="flex items-center gap-2">
      <p className="flex-1 break-all text-emerald-300">{staged.kind === 'Video' ? staged.info.path : staged.source.filePath || staged.source.name}</p>
      <button className="timeline-tool" disabled={disabled} onClick={() => onBind(media.key, '')}>{t('otio.clear')}</button>
    </div> : <div className="flex flex-wrap items-center gap-2">
      {choices.length > 0 && <select aria-label={label} className="min-h-11 min-w-0 flex-1 rounded bg-gray-800 px-2"
        disabled={disabled} value={review.bindings.get(media.key) ?? ''} onChange={e => onBind(media.key, e.target.value)}>
        <option value="">{t('otio.select')}</option>
        {choices.map((c, i) => <option key={c.id} value={c.id}>{i + 1}. {c.path || c.name} · {c.duration.toFixed(3)} s</option>)}
      </select>}
      {desktop || media.kind === 'Audio' ? <>
        {!desktop && <input type="file" hidden accept="audio/*" ref={audio} onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onChoose(media, file);
        }}/>}
        <button className="timeline-tool" disabled={disabled}
          aria-label={t('otio.locate') + ' · ' + label}
          onClick={() => desktop ? onChoose(media) : audio.current?.click()}>{t('otio.locate')}</button>
      </> : !choices.length && <p className="text-amber-200">{t('otio.desktopVideo')}</p>}
    </div>}
  </div>;
}

export function CutExchangeControls({desktop}: {desktop: boolean}) {
  const {t, i18n} = useTranslation();
  const language = i18n?.language?.startsWith('de') ? 'de' : 'en';
  const [review, setReview] = useState<CutReview>();
  const [sequences, setSequences] = useState<Sequences>();
  const [output, setOutput] = useState<ExportReview>();
  const [exporting, setExporting] = useState(false);
  const [schema, setSchema] = useState<ExportFormat>('Clip.1');
  const [audioOnly, setAudioOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const fcpxInput = useRef<HTMLInputElement>(null);
  const bundleInput = useRef<HTMLInputElement>(null);
  const xmlInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  const playing = useProjectStore(s => s.isPlaying);
  const recording = useUIStore(s => s.timelineRecording);
  const blocked = playing || recording;

  // Snapshot invalidation is permanent even if a project change is immediately undone.
  useEffect(() => {
    const invalidate = () => {
      if (!pending.current) return;
      pending.current.abort();
      pending.current = undefined;
      setReview(undefined);
      setSequences(undefined);
      setOutput(undefined);
      setExporting(false);
      setBusy(false);
      setError('otio.stale');
    };
    const project = useProjectStore.subscribe((next, prev) => {
      if (next.project !== prev.project || next.sources !== prev.sources || next.isPlaying !== prev.isPlaying) invalidate();
    });
    const ui = useUIStore.subscribe((next, prev) => {
      if (next.timelineRecording !== prev.timelineRecording) invalidate();
    });
    return () => {
      project();
      ui();
      pending.current?.abort();
      pending.current = undefined;
    };
  }, []);

  function reset() {
    pending.current?.abort();
    pending.current = undefined;
    setBusy(false);
    setError('');
    setReview(undefined);
    setSequences(undefined);
    setExporting(false);
    setOutput(undefined);
    setDone(false);
    setPage(0);
    setAudioOnly(false);
  }

  function inspect(cuts: CutTimeline) {
    const {project, sources} = useProjectStore.getState();
    setReview({cuts, project, sources, bindings: matchCutMedia(cuts, project, sources), staged: new Map()});
  }

  function pickSequence(doc: Sequences, index: number) {
    if (!pending.current || pending.current.signal.aborted) return;
    setReview(undefined);
    setPage(0);
    setAudioOnly(false);
    setError('');
    try { inspect(doc.read(index)); }
    catch (e) { setError(e instanceof Error ? e.message : t('otio.failed')); }
  }

  async function read(file: File, xml?: XmlFormat) {
    reset();
    const {isPlaying} = useProjectStore.getState();
    if (isPlaying || useUIStore.getState().timelineRecording) return setError(t('otio.stop'));
    if (file.size > OTIO_MAX_BYTES) return setError(t('otio.large'));
    const token = pending.current = new AbortController();
    setBusy(true);
    try {
      const text = await file.text();
      if (token.signal.aborted) return;
      if (xml) {
        const open = xml === 'fcpxml' ? openFcpxml : openXmeml;
        const doc = {format: xml, ...open(text, language)};
        setSequences(doc);
        if (doc.names.length === 1) pickSequence(doc, 0);
      } else inspect(readOtio(text, language));
    } catch (e) {
      if (token.signal.aborted) return;
      pending.current = undefined;
      setError(e instanceof Error ? e.message : t('otio.failed'));
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  function bind(key: string, id: string, choice?: StagedMedia) {
    if (!review) return;
    const staged = new Map(review.staged), bindings = new Map(review.bindings);
    if (choice) staged.set(key, choice);
    else staged.delete(key);
    if (id) bindings.set(key, id);
    else bindings.delete(key);
    setError('');
    setReview({...review, staged, bindings});
  }

  async function locate(media: CutMedia, file?: File) {
    const token = pending.current;
    if (!review || !token || busy) return;
    setBusy(true);
    setError('');
    try {
      const asset = await chooseCutMedia(media.kind, review.project.sampleRate, token.signal, file);
      if (!token.signal.aborted && asset) bind(media.key, '', asset);
    } catch {
      if (!token.signal.aborted) setError(t('otio.mediaError'));
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  function apply() {
    const state = useProjectStore.getState();
    if (!review || !pending.current || busy || state.isPlaying || useUIStore.getState().timelineRecording ||
      review.project !== state.project || review.sources !== state.sources) return setError(t('otio.stale'));
    try {
      const next = assembleCutImport(review, audioOnly);
      reset();
      useProjectStore.setState({...next, selection: null, rangePlayback: false});
      if (useProjectStore.getState().project !== next.project) return setError(t('otio.locked'));
      setDone(true);
    } catch (e) {
      setError(t(e instanceof Error ? e.message : 'otio.failed'));
    }
  }

  function preview(format: ExportFormat) {
    reset();
    setSchema(format);
    setExporting(true);
    pending.current = new AbortController();
    const {project, sources} = useProjectStore.getState();
    const summary = {
      name: project.name, fps: project.frameRate ?? 25, dropFrame: !!project.sequenceDropFrame,
      start: project.sequenceStartSeconds ?? 0,
    };
    try {
      if (format === 'xmeml' || format === 'fcpxml') {
        const cuts = projectCuts(project, sources, language, format === 'xmeml' ? 'xmeml' : 'flat');
        const write = format === 'xmeml' ? writeXmeml : writeFcpxml;
        setOutput({...summary, ...write(cuts, language), tracks: cuts.tracks.length,
          clips: cuts.tracks.reduce((n, track) => n + track.clips.length, 0), markers: cuts.markers.length});
      } else {
        const {document, warnings} = cutInterchange(project, sources, format, language);
        const tracks = document.tracks.children;
        setOutput({...summary, text: JSON.stringify(document, null, 2), warnings, tracks: tracks.length,
          clips: tracks.reduce((n, track) => n + track.children.filter(c => c.OTIO_SCHEMA !== 'Gap.1').length, 0),
          markers: document.tracks.markers.length});
      }
    } catch (e) { setError(e instanceof Error ? e.message : t('otio.failed')); }
  }

  function save(text: string, name: string, extension: string) {
    const token = pending.current;
    if (!token) return;
    setError('');
    void saveText(text, filename(name), extension).catch(() => {
      if (!token.signal.aborted) setError(t('otio.saveError'));
    });
  }

  const cuts = review?.cuts;
  const media = cuts?.media.filter(m => !audioOnly || m.kind === 'Audio') ?? [];
  const missing = media.filter(m => !review?.bindings.has(m.key) && !review?.staged.has(m.key)).length;
  const hasAudio = cuts?.tracks.some(track => track.kind === 'Audio' && track.clips.length);
  const hasPicture = cuts?.tracks.some(track => track.kind === 'Video');
  const tracks = cuts?.tracks.filter(track => !audioOnly || track.kind === 'Audio') ?? [];
  const clips = tracks.reduce((total, track) => total + track.clips.length, 0);

  const importWarnings = cuts?.warnings.slice() ?? [];
  const dest = review?.project;
  if (dest && cuts) {
    if ((dest.frameRate !== undefined && cuts.frameRate !== undefined &&
        frameRateLabel(dest.frameRate) !== frameRateLabel(cuts.frameRate)) ||
        (dest.sequenceStartSeconds !== undefined && Math.abs(dest.sequenceStartSeconds - cuts.globalStart) > 1e-9) ||
        (dest.sequenceStartSeconds !== undefined && !!dest.sequenceDropFrame !== !!cuts.dropFrame)) {
      importWarnings.unshift(t('otio.clockConflict', {
        start: (dest.sequenceStartSeconds ?? cuts.globalStart).toFixed(3),
        fps: frameRateLabel(dest.frameRate ?? cuts.frameRate ?? 25),
      }));
    }
    if (audioOnly) importWarnings.unshift(t('otio.omitPicture'));
    if (importWarnings.length > 64) importWarnings.splice(63, Infinity, t('otio.moreWarnings'));
  }

  function report() {
    if (!output && !cuts) return;
    const details = output ? {
      direction: 'export', format: schema === 'xmeml' ? 'xmeml v5' : schema === 'fcpxml' ? 'FCPXML 1.10' : 'OTIO ' + schema, sequence: output.name,
      fps: output.fps, dropFrame: output.dropFrame, startSeconds: output.start, warnings: output.warnings,
      tracks: output.tracks, clips: output.clips, markers: output.markers,
    } : {
      direction: 'import', format: sequences?.format ?? 'OTIO', sequence: cuts!.name, fps: cuts!.frameRate,
      dropFrame: cuts!.dropFrame, startSeconds: cuts!.globalStart, warnings: importWarnings, tracks: tracks.length,
      clips, audioOnly, missing, durationSeconds: cuts!.duration, markers: cuts!.markers.length,
    };
    save(JSON.stringify({profile: 'crispaudio-cuts-1', ...details}, null, 2), filename(details.sequence) + '.report', 'json');
  }

  return <section aria-label={t('otio.title')} className="space-y-3 rounded-lg border border-gray-700 p-3">
    <h3 className="font-medium">{t('otio.title')}</h3>
    <div className="flex flex-wrap gap-2">
      <input hidden type="file" accept=".otio" ref={input} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void read(file);
      }}/>
      <button className="timeline-tool" disabled={busy || blocked} onClick={() => input.current?.click()}>{t('otio.import')}</button>
      <input hidden type="file" accept=".xml,.xmeml" ref={xmlInput} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void read(file, 'xmeml');
      }}/>
      <button className="timeline-tool" disabled={busy || blocked} onClick={() => xmlInput.current?.click()}>{t('otio.importXml')}</button>
      <input hidden type="file" accept=".fcpxml" ref={fcpxInput} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void read(file, 'fcpxml');
      }}/>
      <button className="timeline-tool" disabled={busy || blocked} onClick={() => fcpxInput.current?.click()}>{t('otio.importFcpx')}</button>
      <input hidden type="file" ref={bundleInput} onChange={e => {
        const files = e.target.files;
        if (!files?.length) return;
        // The directory picker gives relative names. Only read the single
        // root Info.fcpxml. Media and nested files remain unselected.
        let info: File | undefined;
        if (files.length <= 10000) for (const file of Array.from(files)) {
          if (!/^[^/]+[.]fcpxmld\/Info[.]fcpxml$/i.test(file.webkitRelativePath)) continue;
          if (info) { info = undefined; break; }
          info = file;
        }
        e.target.value = '';
        if (info) void read(info, 'fcpxml');
        else { reset(); setError(t('otio.bundleError')); }
      }}/>
      <button className="timeline-tool" disabled={busy || blocked} onClick={() => {
        const picker = bundleInput.current;
        if (picker && 'webkitdirectory' in picker) {
          picker.webkitdirectory = true;
          picker.click();
        } else { reset(); setError(t('otio.bundleError')); }
      }}>{t('otio.importBundle')}</button>
      <button className="timeline-tool" disabled={busy} onClick={() => preview(schema)}>{t('delivery.reviewCuts')}</button>
    </div>
    {blocked && <p>{t('otio.stop')}</p>}
    {sequences && sequences.names.length > 1 && <label className="flex flex-wrap items-center gap-2">
      {t('otio.sequence')}
      <select className="min-h-11 min-w-0 max-w-full rounded bg-gray-800 px-2" disabled={busy} defaultValue=""
        onChange={e => pickSequence(sequences, Number(e.target.value))}>
        <option value="" disabled>{t('otio.chooseSequence')}</option>
        {sequences.names.map((name, i) => <option key={i} value={i}>{i + 1}. {name}</option>)}
      </select>
    </label>}
    {review && cuts && <>
      <div className="space-y-1">
        <strong className="break-all">{cuts.name || t('otio.title')}</strong>
        <p>{t('otio.summary', {tracks: tracks.length, clips, markers: cuts.markers.length, seconds: cuts.duration.toFixed(3)})}</p>
        <p className="text-gray-300">{t('otio.clock', {start: cuts.globalStart.toFixed(3), fps: cuts.frameRate ? frameRateLabel(cuts.frameRate) : '–', mode: cuts.dropFrame ? 'DF' : 'NDF'})}</p>
        <p>{t('otio.append')}</p>
        {hasPicture && hasAudio && <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" disabled={busy} checked={audioOnly} onChange={e => {
            setAudioOnly(e.target.checked); setPage(0); setError('');
          }}/>{t('otio.audioOnly')}
        </label>}
        <details><summary className="min-h-11 cursor-pointer content-center">{t('otio.tracks')}</summary>
          <ul className="max-h-44 space-y-1 overflow-y-auto">{tracks.map((track, index) =>
            <li key={index} className="break-words">{t('otio.' + track.kind)} · {track.name} · {track.clips.length} {!track.enabled && t('otio.disabled')}</li>)}</ul>
        </details>
        {importWarnings.map((warning, index) => <p key={index} className="break-words text-amber-200">{warning}</p>)}
      </div>
      <p className="text-gray-300">{t('otio.bindingHelp')}</p>
      <p role="status">{t('otio.remaining', {missing, total: media.length})}</p>
      {media.slice(page * pageSize, (page + 1) * pageSize).map(m =>
        <MediaRow key={m.key} media={m} review={review} desktop={desktop} disabled={busy} onChoose={locate} onBind={bind}/>)}
      {media.length > pageSize && <div className="flex items-center justify-between">
        <button className="timeline-tool" disabled={!page || busy} onClick={() => setPage(page - 1)}>{t('otio.previous')}</button>
        {page + 1} / {Math.ceil(media.length / pageSize)}
        <button className="timeline-tool" disabled={(page + 1) * pageSize >= media.length || busy} onClick={() => setPage(page + 1)}>{t('otio.next')}</button>
      </div>}
    </>}
    {busy && <p role="status">{t('otio.reading')}</p>}
    {exporting && <>
      <label className="flex flex-wrap items-center gap-2">{t('otio.schema')}
        <select className="min-h-11 max-w-full rounded bg-gray-800 px-2" value={schema}
          onChange={e => preview(e.target.value as ExportFormat)}>
          <option value="Clip.1">OTIO · Clip.1</option><option value="Clip.2">OTIO · Clip.2</option>
          <option value="xmeml">Final Cut Pro 7 XML · xmeml v5</option>
          <option value="fcpxml">Final Cut Pro · FCPXML 1.10</option>
        </select>
      </label>
      <p>{t(schema === 'xmeml' ? 'otio.xmlNote' : schema === 'fcpxml' ? 'otio.fcpxNote' : 'delivery.cutNote')}</p>
    </>}
    {output && <>
      <p>{t('otio.exportClock', {fps: frameRateLabel(output.fps), mode: output.dropFrame ? 'DF' : 'NDF',
        start: output.start.toFixed(3)})}</p>
      <div className="max-h-56 space-y-1 overflow-y-auto" tabIndex={0} role="region" aria-label={t('otio.notices')}>
        {output.warnings.map(w => <p className="break-words text-sm text-amber-200" key={w}>{w}</p>)}
      </div>
    </>}
    {error && <p role="alert" className="break-words text-amber-200">{error === 'otio.stale' ? t(error) : error}</p>}
    {done && <p role="status" className="text-emerald-300">{t('otio.done')}</p>}
    {(busy || review || sequences || exporting) && <div className="flex flex-wrap justify-end gap-2">
      <button className="timeline-tool" onClick={reset}>{t('common.cancel')}</button>
      {(output || review) && <button className="timeline-tool" disabled={busy} onClick={report}>{t('otio.report')}</button>}
      {review && <button className="timeline-tool" disabled={busy || blocked || missing > 0} onClick={apply}>{t('otio.apply')}</button>}
      {output && <button className="timeline-tool"
        onClick={() => save(output.text, output.name, schema === 'xmeml' ? 'xml' : schema === 'fcpxml' ? 'fcpxml' : 'otio')}>
        {t(schema === 'xmeml' ? 'otio.saveXml' : schema === 'fcpxml' ? 'otio.saveFcpx' : 'delivery.saveCuts')}
      </button>}
    </div>}
  </section>;
}
