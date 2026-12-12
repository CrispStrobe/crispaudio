import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../../stores/projectStore';
import { useUIStore } from '../../stores/uiStore';
import {levelCounts} from '../../lib/interchange/audioLevels';
import { cutInterchange } from '../../lib/cutInterchange';
import { saveText } from '../../lib/transcript';
import { readOtio, OTIO_MAX_BYTES, OtioReverseAnchorRequired, OtioReverseRangeError, type OtioReverseAnchor } from '../../lib/interchange/readOtio';
import { canRetainFcpxHierarchy, matchCutMedia, mediaChoices } from '../../lib/interchange/applyCuts';
import {pictureSpeedReport} from '../../lib/interchange/otioPictureSpeed';
import {speedReport, verifySpeedExport} from '../../lib/interchange/otioSpeed';
import {RenderedWavs, SpeedReview} from './OtioSpeedControls';
import type {AudioSource} from '../../types/audio';
import { assembleTimedCutImport, assembleCutImport, chooseCutMedia, chooseExtractedWavs, type CutReview, type StagedMedia } from '../../lib/interchange/stageMedia';
import type { CutMedia, CutTimeline } from '../../lib/interchange/model';
import {invoke} from '@tauri-apps/api/core';
import {open} from '../../lib/nativeDialog';
import {aafFolderPath, aafWarnings, fromAaf, initialAafDelivery, toAaf, validAafFolder, type AafEdit, type AafLevels} from '../../lib/interchange/aaf';
import {reviewSelectiveAaf, type SelectiveAaf} from '../../lib/interchange/selectiveAaf';
import {reviewSelectivePortable, type SelectivePortable} from '../../lib/interchange/selectivePortable';
import {SelectiveFolderControls} from './SelectiveFolderControls';
import {largeExtractedAaf, linkExtractedAaf, type ExtractedAaf} from '../../lib/interchange/linkExtractedAaf';
import {AafLevelOptions} from './AafLevelOptions';
import {AafExportControls, type AafDelivery} from './AafExportControls';
import {OtiozControls, OtiozRecordings, type OtiozReview} from './OtiozControls';
import {reviewOtioz} from '../../lib/interchange/otioz';
import {processingReview, type ProcessingFormat} from '../../lib/interchange/processingReview';
import {reviewSelectiveOtioz} from '../../lib/interchange/selectiveOtioz';
import {ProcessingReview} from './ProcessingReview';
import {otiozMemoryLimit} from '../../lib/interchange/otiozZip';
import {readOtioz, type PackedAudioReview} from '../../lib/interchange/readOtioz';
import {PortableControls, type PortableSession} from './PortableControls';
import {PremiereInspector} from './PremiereInspector';
import type {PremiereSequence} from '../../lib/interchange/inspectPremiere';
import {readPremiere, type PremiereNests} from '../../lib/interchange/readPremiere';
import { projectCuts } from '../../lib/interchange/projectCuts';
import { frameRateLabel } from '../../lib/interchange/projectClock';
import { openXmeml } from '../../lib/interchange/readXmeml';
import { writeXmeml } from '../../lib/interchange/writeXmeml';
import {FcpxmlContainers} from './FcpxmlContainers';
import {containerReport} from '../../lib/interchange/containerReport';
import { openFcpxml } from '../../lib/interchange/readFcpxml';
import {writeFcpxmlHierarchy} from '../../lib/interchange/writeFcpxmlHierarchy';
import {captionSidecar} from '../../lib/interchange/captionSidecars';
import { writeFcpxml } from '../../lib/interchange/writeFcpxml';

import { edlRates, readEdl, withEdlSourceStart } from '../../lib/interchange/readEdl';
import { writeEdl } from '../../lib/interchange/writeEdl';
import { formatTimecode } from '../../lib/interchange/xmemlTime';

type XmlFormat = 'xmeml' | 'fcpxml';
type ExportFormat = ProcessingFormat;
const portableFormat = (format: ExportFormat) =>
  format === 'Clip.1' || format === 'Clip.2' || format === 'fcpxml' || format === 'xmeml';
type Sequences = {format: XmlFormat; names: string[]; read: (index: number) => CutTimeline};
interface ExportReview {
  pictureReverseAnchor?: OtioReverseAnchor;
  // Immutable projection used to write the reviewed XML, never the live project.
  captionCuts?: CutTimeline;
  archive?: OtiozReview;
  hierarchy?: ReturnType<typeof writeFcpxmlHierarchy>['hierarchy'];
  text: string;
  warnings: string[];
  name: string;
  fps: number;
  dropFrame: boolean;
  start: number;
  tracks: number;
  clips: number;
  markers: number;
  aaf?: {edit: AafEdit; signal: AbortSignal; id: string; processed?: SelectiveAaf};
  folder?: {review: SelectivePortable; signal: AbortSignal; id: string};
  pictureTrack?: string;
  reels?: ReturnType<typeof writeEdl>['reels'];
}

function filename(name: string) {
  return name.replace(/[\\/<>:"|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120) || 'cuts';
}

const pageSize = 6;
const formats = {
  'Clip.1': ['OTIO Clip.1', 'otio', 'delivery.cutNote', 'delivery.saveCuts'],
  'Clip.2': ['OTIO Clip.2', 'otio', 'delivery.cutNote', 'delivery.saveCuts'],
  otioz1: ['OTIOZ Clip.1', 'otioz', 'otio.otiozNote', 'otio.otiozSave'],
  otioz2: ['OTIOZ Clip.2', 'otioz', 'otio.otiozNote', 'otio.otiozSave'],
  xmeml: ['xmeml v5', 'xml', 'otio.xmlNote', 'otio.saveXml'],
  hierarchy: ['FCPXML hierarchy', 'fcpxml', 'otio.hierarchyNote', 'otio.saveFcpx'],
  fcpxml: ['FCPXML 1.10', 'fcpxml', 'otio.fcpxNote', 'otio.saveFcpx'],
  aaf: ['Linked PCM AAF', 'aaf', 'otio.aafNotice', 'otio.saveAaf'],
  edl: ['CMX 3600', 'edl', 'otio.edlNote', 'otio.saveEdl'],
} as const;

interface EdlReview {
  text: string;
  rate?: number;
  starts: Map<string, {value: string; problem?: string}>;
}
interface PictureChoice {
  index: number;
  name: string;
  enabled: boolean;
}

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

function PremierePositions({tracks}: {tracks: CutTimeline['tracks']}) {
  const {t, i18n} = useTranslation();
  const [first, setFirst] = useState(0);
  const times = new Intl.NumberFormat(i18n.language, {minimumFractionDigits: 3, maximumFractionDigits: 9});
  const clips = tracks.flatMap(track => track.clips.map(item => ({item, track})));
  const groups = new Map<string, number>();
  for (const {item} of clips) {
    if (item.linkGroup && !groups.has(item.linkGroup)) groups.set(item.linkGroup, groups.size + 1);
  }
  return <details>
    <summary className="min-h-11 cursor-pointer content-center">{t('premiereInspector.positions')}</summary>
    <ol start={first + 1} className="space-y-2 text-xs">
      {clips.slice(first, first + pageSize).map(({item, track}, i) => <li key={i} className="break-words">
        <p>{first + i + 1}. {track.name} · <b>{item.name}</b>
          {item.linkGroup && ' · ' + t('premiereInspector.group', {number: groups.get(item.linkGroup)})}</p>
        <p className="tabular-nums text-gray-300">{t('premiereInspector.interval', {
          start: times.format(item.startTime), end: times.format(item.startTime + item.duration),
          input: times.format(item.sourceOffset), output: times.format(item.sourceOffset + item.duration),
        })}</p>
      </li>)}
    </ol>
    {clips.length > pageSize && <div className="flex flex-wrap items-center justify-between">
      <button type="button" className="timeline-tool" disabled={!first}
        onClick={() => setFirst(first - pageSize)}>{t('otio.previous')}</button>
      {first + 1}–{Math.min(first + pageSize, clips.length)} / {clips.length}
      <button type="button" className="timeline-tool" disabled={first + pageSize >= clips.length}
        onClick={() => setFirst(first + pageSize)}>{t('otio.next')}</button>
    </div>}
  </details>;
}

export function CutExchangeControls({desktop}: {desktop: boolean}) {
  const {t, i18n} = useTranslation();
  const language = i18n?.language?.startsWith('de') ? 'de' : 'en';
  const [archiveProgress, setArchiveProgress] = useState<number>();
  const [review, setReview] = useState<CutReview & {archive?: PackedAudioReview; linkedAaf?: boolean}>();
  const [sequences, setSequences] = useState<Sequences>();
  const [reverseReview, setReverseReview] = useState<{text: string; anchor: OtioReverseAnchor | ''; token: AbortController}>();
  const [output, setOutput] = useState<ExportReview>();
  const [exporting, setExporting] = useState(false);
  const [schema, setSchema] = useState<ExportFormat>('Clip.1');
  const [aafLevels, setAafLevels] = useState<AafLevels>('separate');
  const [keepHierarchy, setKeepHierarchy] = useState(true);
  const [allowSpeed, setAllowSpeed] = useState(false);
  const [originalSpeed, setOriginalSpeed] = useState(false);
  const [processing, setProcessing] = useState<ReturnType<typeof processingReview>>();
  const [selective, setSelective] = useState(false);
  const [xmlGain, setXmlGain] = useState<'render' | 'editable'>();
  const [renderSession, setRenderSession] = useState<{signal: AbortSignal; assets: AudioSource[]}>();
  const renders = renderSession?.assets ?? [];
  const [hasSpeed, setHasSpeed] = useState(false);
  const [pictureExport, setPictureExport] = useState(false);
  const [keepLevels, setKeepLevels] = useState(true);
  const [keepCaptions, setKeepCaptions] = useState(true);
  const [captionChoice, setCaptionChoice] = useState('');
  const [captionExport, setCaptionExport] = useState<{count: number; included: boolean; visible: boolean}>();
  const [audioOnly, setAudioOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [premiere, setPremiere] = useState<PremiereSequence & {nests: PremiereNests}>();
  const [importedAaf, setImportedAaf] = useState<{edit: ExtractedAaf; folder?: string}>();
  const [extracting, setExtracting] = useState<{stop: () => void; stopping: boolean}>();
  const [extraction, setExtraction] = useState<{path: string; folder: string}>();
  const [portable, setPortable] = useState<PortableSession>();
  const [delivery, setDelivery] = useState<AafDelivery>();
  const [publishing, setPublishing] = useState(false);
  const [edl, setEdl] = useState<EdlReview>();
  const [lanes, setLanes] = useState<PictureChoice[]>([]);
  const [selectedLane, setSelectedLane] = useState<number>();
  const edlInput = useRef<HTMLInputElement>(null);
  const fcpxInput = useRef<HTMLInputElement>(null);
  const bundleInput = useRef<HTMLInputElement>(null);
  const xmlInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const extractedInput = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  const hasHierarchy = useProjectStore(s => !!s.project.fcpxmlHierarchy);
  const playing = useProjectStore(s => s.isPlaying);
  const recording = useUIStore(s => s.timelineRecording);
  const blocked = playing || recording;

  // Snapshot invalidation is permanent even if a project change is immediately undone.
  useEffect(() => {
    const invalidate = () => {
      if (!pending.current) return;
      pending.current.abort();
      pending.current = undefined;
      setArchiveProgress(undefined);
      setReview(undefined);
      setReverseReview(undefined);
      setPremiere(undefined);
      setDelivery(undefined);
      setPortable(undefined);
      setImportedAaf(undefined);
      setExtraction(undefined);
      setExtracting(undefined);
      setPublishing(false);
      setEdl(undefined);
      setLanes([]);
      setSequences(undefined);
      setOutput(undefined);
      setExporting(false);
      setBusy(false);
      setRenderSession(undefined);
      setAllowSpeed(false);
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
    setArchiveProgress(undefined);
    setBusy(false);
    setError('');
    setReview(undefined);
    setReverseReview(undefined);
    setEdl(undefined);
    setLanes([]);
    setImportedAaf(undefined);
    setExtraction(undefined);
    setExtracting(undefined);
    setPublishing(false);
    setPremiere(undefined);
    setDelivery(undefined);
    setPortable(undefined);
    setSelectedLane(undefined);
    setSequences(undefined);
    setExporting(false);
    setOutput(undefined);
    setDone(false);
    setPage(0);
    setAudioOnly(false);
    setAllowSpeed(false);
    setOriginalSpeed(false);
    setSelective(false);
    setXmlGain(undefined);
    setCaptionExport(undefined);
    setProcessing(undefined);
    setRenderSession(undefined);
    setHasSpeed(false);
    setPictureExport(false);
  }

  function startPortable(relink: boolean) {
    reset();
    const {project, sources} = useProjectStore.getState();
    pending.current = new AbortController();
    setPortable({
      id: crypto.randomUUID(), signal: pending.current.signal, language,
      folder: relink ? 'Relinked' : filename(project.name) + '-Media',
      snapshot: relink ? undefined : {project, sources},
    });
  }

  function inspect(cuts: CutTimeline) {
    setKeepHierarchy(true);
    setKeepLevels(true);
    setKeepCaptions(true);
    setCaptionChoice('');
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

  function chooseRate(rate: number) {
    if (!edl || !pending.current || busy) return;
    setReview(undefined);
    setEdl({text: edl.text, rate, starts: new Map()});
    setPage(0);
    setError('');
    try { inspect(readEdl(edl.text, rate, language)); }
    catch (e) { setError(e instanceof Error ? e.message : t('otio.failed')); }
  }

  // Keep invalid edits visible and block Apply even if the user pages away.
  const invalidClock = !!edl && [...edl.starts.values()].some(item => item.problem);
  function changeClock(key: string, value: string) {
    if (!edl || !review || !pending.current || busy) return;
    const starts = new Map(edl.starts);
    setError('');
    try {
      const cuts = withEdlSourceStart(review.cuts, key, value, language);
      setReview({...review, cuts});
      starts.set(key, {value});
    } catch (e) {
      starts.set(key, {value, problem: e instanceof Error ? e.message : t('otio.failed')});
    }
    setEdl({...edl, starts});
  }

  async function read(file: File, format?: XmlFormat | 'edl' | 'otioz') {
    reset();
    const {isPlaying, project, sources} = useProjectStore.getState();
    if (isPlaying || useUIStore.getState().timelineRecording) return setError(t('otio.stop'));
    if (format !== 'otioz' && file.size > OTIO_MAX_BYTES) return setError(t('otio.large'));
    const token = pending.current = new AbortController();
    let otioText: string | undefined;
    setBusy(true);
    try {
      if (format === 'otioz') {
        if (file.size > otiozMemoryLimit) setArchiveProgress(0);
        const packed = await readOtioz(file, language, token.signal, setArchiveProgress);
        if (token.signal.aborted) return;
        setKeepLevels(true);
        setReview({...packed, project, sources, bindings: new Map()});
        return;
      }
      const text = await file.text();
      if (token.signal.aborted) return;
      if (format === 'edl') {
        setEdl({text, starts: new Map()});
      } else if (format) {
        const open = format === 'fcpxml' ? openFcpxml : openXmeml;
        const doc = {format, ...open(text, language)};
        setSequences(doc);
        if (doc.names.length === 1) pickSequence(doc, 0);
      } else {
        otioText = text;
        inspect(readOtio(text, language));
      }
    } catch (e) {
      if (token.signal.aborted) return;
      if (e instanceof OtioReverseAnchorRequired && otioText !== undefined) {
        // Keep this token alive so project/playback changes invalidate the
        // unresolved interpretation just as they invalidate an ordinary review.
        setReverseReview({text: otioText, anchor: '', token});
        return;
      }
      pending.current = undefined;
      const message = e instanceof Error ? e.message : t('otio.failed');
      setError(message.startsWith('otio.') || message === 'pcmRegion.noIdentity' ? t(message) : message);
    } finally {
      if (!token.signal.aborted) {
        setArchiveProgress(undefined);
        setBusy(false);
      }
    }
  }

  function reviewReverse() {
    const token = pending.current;
    if (!reverseReview?.anchor || !token || token !== reverseReview.token || token.signal.aborted || busy || blocked) return;
    setReview(undefined);
    setAllowSpeed(false);
    setAudioOnly(false);
    setPage(0);
    setError('');
    try {
      const cuts = readOtio(reverseReview.text, language, undefined, reverseReview.anchor);
      if (pending.current === token && !token.signal.aborted) inspect(cuts);
    } catch (e) {
      if (pending.current !== token || token.signal.aborted) return;
      if (!(e instanceof OtioReverseRangeError)) {
        setReverseReview(undefined);
        pending.current = undefined;
      }
      const message = e instanceof Error ? e.message : t('otio.failed');
      setError(message.startsWith('otio.') ? t(message) : message);
    }
  }

  async function reviewPremiere(file: File, sequence: PremiereSequence, nests: PremiereNests) {
    reset();
    if (useProjectStore.getState().isPlaying || useUIStore.getState().timelineRecording) return setError(t('otio.stop'));
    const token = pending.current = new AbortController();
    setBusy(true);
    setPremiere({...sequence, nests});
    try {
      const cuts = await readPremiere(file, sequence.key, language, nests);
      if (!token.signal.aborted) inspect(cuts);
    } catch (e) {
      if (token.signal.aborted) return;
      pending.current = undefined;
      const message = e instanceof Error ? e.message : 'premiereInspector.invalid';
      setError(message.startsWith('premiereInspector.') ? t(message) : message);
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  async function importAaf(embedded = false) {
    reset();
    if (useProjectStore.getState().isPlaying || useUIStore.getState().timelineRecording) return setError(t('otio.stop'));
    const token = pending.current = new AbortController();
    setBusy(true);
    try {
      const path = await open({multiple: false, directory: false, filters: [{name: 'AAF', extensions: ['aaf']}]});
      if (token.signal.aborted) return;
      if (typeof path !== 'string') { pending.current = undefined; return; }
      if (embedded) {
        const name = path.split(/[\\/]/).pop()?.replace(/\.aaf$/i, '') ?? '';
        setExtraction({path, folder: filename(name) + '-PCM'});
        return;
      }
      const edit = await invoke<AafEdit>('import_linked_aaf', {path});
      if (token.signal.aborted) return;
      inspect(fromAaf(edit, t('otio.aafCheck')));
      setImportedAaf({edit});
    } catch {
      if (!token.signal.aborted) {
        pending.current = undefined;
        setError(t(embedded ? 'otio.aafExtractError' : 'otio.aafRead'));
      }
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  async function extractAaf() {
    const token = pending.current;
    if (!token || !extraction || busy || blocked || !validAafFolder(extraction.folder)) return;
    setError('');
    setBusy(true);
    const requestId = crypto.randomUUID();
    let finished = false, stopping = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // The blocking worker may not have registered this request yet. As in
    // mediaJob, retry until acknowledged or the native operation settles.
    const cancel = async () => {
      try {
        if (await invoke<boolean>('cancel_aaf_extraction', {requestId})) return;
      } catch {
        if (!finished && !token.signal.aborted) {
          stopping = false;
          setExtracting({stop, stopping: false});
        } else if (!finished) {
          // No button remains after the review closes.
          retry = setTimeout(cancel, 1000);
        }
        return;
      }
      if (!finished) retry = setTimeout(cancel, 100);
    };
    const stop = () => {
      if (stopping || finished) return;
      stopping = true;
      if (!token.signal.aborted) setExtracting({stop, stopping: true});
      void cancel();
    };
    try {
      const parent = await open({directory: true, multiple: false, title: t('otio.aafExtractParent')});
      if (typeof parent !== 'string' || token.signal.aborted) return;
      const folder = aafFolderPath(parent, extraction.folder);
      setPublishing(true);
      setExtracting({stop, stopping: false});
      token.signal.addEventListener('abort', stop, {once: true});
      // Only the extraction result determines whether publication won.
      const edit = await invoke<ExtractedAaf>('extract_aaf', {requestId, path: extraction.path, output: folder});
      if (token.signal.aborted) return;
      // A previously loaded asset can still point at a deleted file with the
      // same path. Require an explicit choice for each newly created WAV.
      const {project, sources} = useProjectStore.getState();
      const cuts = fromAaf(edit, t(largeExtractedAaf(edit) ? 'otio.aafLinkLarge' : 'otio.aafExtracted', {folder}));
      setReview({cuts, project, sources, bindings: new Map(), staged: new Map()});
      setImportedAaf({edit, folder});
      setExtraction(undefined);
    } catch (e) {
      if (!token.signal.aborted) {
        setError(t(e === 'otio.aafCancelled' ? 'otio.aafExtractCancelled'
          : e === 'otio.aafExists' || e === 'otio.aafSpace' ? e : 'otio.aafExtractError'));
      }
    } finally {
      finished = true;
      clearTimeout(retry);
      token.signal.removeEventListener('abort', stop);
      if (!token.signal.aborted) {
        setExtracting(undefined);
        setPublishing(false);
        setBusy(false);
      }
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
      const speed = speeds.some(c => c.mediaKey === media.key);
      // Decode at the source clock whenever it is known. Chromium can
      // shorten a 48 kHz file by one frame on conversion to 44.1 kHz,
      // making an exact end trim fail the media bounds check.
      const declared = media.kind === 'Audio' ? media.sampleRate : undefined;
      const knownRate = declared && Number.isInteger(declared) && declared >= 8000 && declared <= 192000;
      const rate = importedAaf || speed || knownRate ? declared ?? review.project.sampleRate : review.project.sampleRate;
      const asset = await chooseCutMedia(media.kind, rate, token.signal, file, speed);
      if (!token.signal.aborted && asset) bind(media.key, '', asset);
    } catch (error) {
      if (!token.signal.aborted) setError(t(error instanceof Error && error.message === 'otio.speedWav'
        ? 'otio.speedWav' : 'otio.mediaError'));
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  const extracted = importedAaf?.folder ? importedAaf.edit : undefined;
  const largeBatch = extracted && largeExtractedAaf(extracted);
  const linkable = !!extracted?.pcmLinks && extracted.sources.every(src => src.rate <= 192000);
  const batchOnly = largeBatch || review?.linkedAaf;

  async function linkExtracted(files: File[]) {
    const token = pending.current;
    if (!token || !review || !extracted || !linkable || busy || token.signal.aborted) return;
    // A failed replacement must never fall back to old path matches, a
    // previous successful selection, or a partially verified batch.
    const empty = {...review, bindings: new Map(), staged: new Map(), linkedAaf: false};
    setReview(empty);
    setError('');
    setBusy(true);
    setArchiveProgress(0);
    try {
      const staged = await linkExtractedAaf(extracted, files, token.signal, setArchiveProgress);
      if (!token.signal.aborted) setReview({...empty, staged, linkedAaf: true});
    } catch (e) {
      if (!token.signal.aborted) setError(t(e instanceof Error && e.message === 'pcmRegion.noIdentity'
        ? e.message : 'otio.aafLinkError'));
    } finally {
      if (!token.signal.aborted) {
        setArchiveProgress(undefined);
        setBusy(false);
      }
    }
  }

  async function locateExtracted() {
    const token = pending.current;
    if (!review || !importedAaf?.folder || !token || busy || batchOnly) return;
    setError('');
    setBusy(true);
    try {
      const staged = await chooseExtractedWavs(importedAaf.edit, importedAaf.folder, token.signal);
      if (staged && !token.signal.aborted) setReview({...review, staged, bindings: new Map()});
    } catch {
      if (!token.signal.aborted) setError(t('otio.aafBatchError'));
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  async function apply() {
    const state = useProjectStore.getState();
    if (!review || !pending.current || busy || invalidClock || state.isPlaying || useUIStore.getState().timelineRecording ||
      review.project !== state.project || review.sources !== state.sources) return setError(t('otio.stale'));
    const token = pending.current;
    if (needCaptionChoice || unavailableSpeed || (timed && !allowSpeed)) return;
    try {
      if (timed) setBusy(true);
      const next = timed
        ? await assembleTimedCutImport(review, audioOnly, keepLevels, token.signal)
        : assembleCutImport(review, audioOnly, keepLevels, keepHierarchy,
          includeCaptions && (captionTracks ? Number(captionChoice) : true));
      if (token.signal.aborted) return;
      const current = useProjectStore.getState();
      if (review.project !== current.project || review.sources !== current.sources || current.isPlaying ||
          useUIStore.getState().timelineRecording) throw new Error('otio.stale');
      reset();
      useProjectStore.setState({...next, selection: null, rangePlayback: false});
      if (useProjectStore.getState().project !== next.project) return setError(t('otio.locked'));
      setDone(true);
    } catch (e) {
      if (!token.signal.aborted) setError(t(e instanceof Error ? e.message : 'otio.failed'));
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  async function preview(format: ExportFormat, options: {
    laneIndex?: number; mode?: AafLevels; originals?: boolean; render?: boolean;
    gain?: 'render' | 'editable'; captions?: boolean;
  } = {}) {
    const {laneIndex, mode = 'separate', originals = false, render = false, gain = 'render', captions = false} = options;
    reset();
    setSchema(format);
    setAafLevels(mode);
    setExporting(true);
    pending.current = new AbortController();
    const {project, sources} = useProjectStore.getState();
    const token = pending.current;
    const speedIds = new Set(project.tracks.flatMap(t => t.segments.filter(c => c.retime).map(c => c.sourceId)));
    const pictureSpeed = (format === 'Clip.1' || format === 'Clip.2') && !!project.video?.clips?.some(c => c.retime);
    setHasSpeed(speedIds.size > 0 || pictureSpeed);
    setPictureExport(pictureSpeed);
    setRenderSession({signal: token.signal,
      assets: [...sources.values()].filter(src => speedIds.has(src.id) && !src.filePath)});
    setOriginalSpeed(originals);
    setSelective(render);
    const lane = project.video?.captions;
    if (format === 'fcpxml' && !render && lane?.cues.length) {
      setCaptionExport({count: lane.cues.length, included: captions, visible: lane.visible});
    }
    if (desktop && render && (format === 'fcpxml' || format === 'xmeml') &&
        project.tracks.some(t => !t.muted && t.segments.length && t.automation?.length)) setXmlGain(gain);
    const summary = {
      name: project.name, fps: project.frameRate ?? 25, dropFrame: !!project.sequenceDropFrame,
      start: project.sequenceStartSeconds ?? 0,
    };
    try {
      // A failed ordinary XML projection must still allow the user to
      // request the independent audio-only render and its own validation.
      let xml: CutTimeline | undefined;
      let projectionError: unknown;
      if (format === 'xmeml') {
        try { xml = projectCuts(project, sources, language, 'xmeml'); }
        catch (error) { projectionError = error; }
      }
      const analysis = processingReview(project, format, language, mode, originals, xml);
      setProcessing(!desktop && portableFormat(format) ? {...analysis, canRender: false} : analysis);
      if (projectionError && !render) throw projectionError;
      if (originals) {
        setBusy(true);
        await verifySpeedExport(project, sources, token.signal);
        if (token.signal.aborted) return;
      }
      if (format === 'otioz1' || format === 'otioz2') {
        const clip = format === 'otioz1' ? 'Clip.1' : 'Clip.2';
        const target = desktop ? 'desktop' : 'browser';
        const result = render
          ? reviewSelectiveOtioz(project, sources, clip, language, token.signal, target)
          : reviewOtioz(project, sources, clip, language, originals, target);
        const {warnings, tracks, clips, markers} = result;
        setOutput({...summary, name: result.name, warnings, tracks, clips, markers, text: '',
          archive: {...result, id: crypto.randomUUID(), signal: token.signal}});
      } else if (format === 'aaf') {
        const aaf = {signal: token.signal, id: crypto.randomUUID()};
        const processed = render ? reviewSelectiveAaf(project, sources, mode, language, token.signal) : undefined;
        const cuts = processed ? undefined : projectCuts(project, sources, language, 'aaf');
        const edit = processed?.edit ?? toAaf(cuts!, mode);
        const warnings = processed
          ? [t('otio.aafRenderPrivacy'), ...processed.warnings, ...(processed.speed ? [t('otio.aafRenderSpeed')] : [])]
          : [t('otio.aafNotice'), ...aafWarnings(cuts!, language, mode), ...cuts!.warnings];
        const initial = initialAafDelivery(edit);
        if (initial) {
          setDelivery(initial);
          warnings.unshift(t('otio.aafReselectNotice'));
        }
        if (edit.sources.some(s => s.clock?.sub) || processed?.originals.sources.some(s => s.clock?.sub))
          warnings.push(t('otio.aafSubframe'));
        setOutput({...summary, name: edit.name, aaf: {...aaf, edit, processed},
          text: '', tracks: edit.tracks.length, warnings, markers: 0,
          clips: edit.tracks.reduce((n, track) => n + track.clips.length, 0)});
      } else if (format === 'edl') {
        const cuts = projectCuts(project, sources, language, 'edl');
        const choices = cuts.tracks.flatMap(({kind, name, enabled}, index) =>
          kind === 'Video' ? [{index, name, enabled}] : []).reverse();
        setLanes(choices);
        if (!choices.length) return setError(t('otio.edlEmpty'));
        const index = laneIndex ?? (choices.length === 1 ? choices[0].index : undefined);
        if (index === undefined) return;
        setSelectedLane(index);
        const {document, warnings, reels} = writeEdl(cuts, index, language);
        const track = cuts.tracks[index];
        setOutput({...summary, text: document, warnings, reels, tracks: 1,
          pictureTrack: track.name, clips: track.clips.length, markers: 0});
      } else if (format === 'hierarchy') {
        setOutput({...summary, ...writeFcpxmlHierarchy(project, sources, language)});
      } else if (desktop && render && portableFormat(format)) {
        const result = reviewSelectivePortable(project, sources, format, language, token.signal, gain);
        const {name, tracks, clips, markers} = result;
        const warnings = [t('otio.portableRenderPrivacy'),
          t(result.format === 'otio' ? 'otio.portableRenderOtio'
            : gain === 'editable' ? 'otio.portableEditableXml' : 'otio.portableRenderXml'),
          ...result.warnings, ...(result.speed ? [t('otio.aafRenderSpeed')] : [])];
        setOutput({...summary, name, tracks, clips, markers, text: '', warnings,
          folder: {review: result, signal: token.signal, id: crypto.randomUUID()}});
      } else if (format === 'xmeml' || format === 'fcpxml') {
        const cuts = xml ?? projectCuts(project, sources, language, captions ? 'fcpxmlCaptions' : 'flat');
        const write = format === 'xmeml' ? writeXmeml : writeFcpxml;
        setOutput({...summary, ...write(cuts, language),
          captionCuts: format === 'fcpxml' && captions ? cuts : undefined, tracks: cuts.tracks.length,
          clips: cuts.tracks.reduce((n, track) => n + track.clips.length, 0), markers: cuts.markers.length});
      } else {
        const {document, warnings} = cutInterchange(project, sources, format, language, originals);
        const tracks = document.tracks.children;
        const encoder = new TextEncoder();
        let text = JSON.stringify(document, null, 2);
        if (encoder.encode(text).length > OTIO_MAX_BYTES) text = JSON.stringify(document);
        if (encoder.encode(text).length > OTIO_MAX_BYTES) return setError(t('otio.tooLargeToReopen'));
        setOutput({...summary, text, warnings, tracks: tracks.length,
          pictureReverseAnchor: document.metadata.crispaudio.picture_reverse_anchor as OtioReverseAnchor | undefined,
          clips: tracks.reduce((n, track) => n + track.children.filter(c => c.OTIO_SCHEMA !== 'Gap.1').length, 0),
          markers: document.tracks.markers.length});
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : t('otio.failed');
      if (!token.signal.aborted) setError(/^(otio|streamingMix|pcmRegion)\./.test(message) ? t(message) : message);
    } finally {
      if (!token.signal.aborted) setBusy(false);
    }
  }

  function save(text: string, name: string, extension: string) {
    const token = pending.current;
    if (!token) return;
    setError('');
    void saveText(text, filename(name), extension).catch(() => {
      if (!token.signal.aborted) setError(t('otio.saveError'));
    });
  }

  function saveSidecar(format: 'srt' | 'vtt') {
    if (!output?.captionCuts || !captionExport?.included) return;
    try {
      save(captionSidecar(output.captionCuts, format), output.name, format);
    } catch (e) {
      setError(t(e instanceof Error && e.message === 'otio.captionSrtMarkup'
        ? e.message : 'otio.captionSidecarInvalid'));
    }
  }

  const cuts = review?.cuts;
  const speeds = cuts ? speedReport(cuts) : [];
  const pictures = cuts && !audioOnly ? pictureSpeedReport(cuts) : [];
  const timed = speeds.length + pictures.length > 0;
  const pictureRateConflict = pictures.length > 0 && desktop && review?.project.frameRate !== undefined &&
    review.project.frameRate !== cuts?.frameRate;
  const unavailableSpeed = pictures.length > 0 && (!desktop || pictureRateConflict);
  const media = cuts?.media.filter(m => !audioOnly || m.kind === 'Audio') ?? [];
  const missing = media.filter(m => !review?.bindings.has(m.key) && !review?.staged.has(m.key)).length;
  const hasAudio = cuts?.tracks.some(track => track.kind === 'Audio' && track.clips.length);
  const hasPicture = cuts?.tracks.some(track => track.kind === 'Video');
  const tracks = cuts?.tracks.filter(track => !audioOnly || track.kind === 'Audio') ?? [];
  const clips = tracks.reduce((total, track) => total + track.clips.length, 0);

  const levels = levelCounts(tracks);
  const hasLevels = Object.values(levels).some(Boolean);
  const importWarnings = cuts?.warnings.slice() ?? [];
  const dest = review?.project;
  const captionTracks = cuts?.captionTracks;
  const captionCount = captionTracks?.reduce((n, track) => n + track.cues.length, 0) ?? cuts?.captions?.length ?? 0;
  const canKeepCaptions = !!hasPicture && !audioOnly && !dest?.video?.captions;
  const chosen = captionChoice === '' ? undefined : captionTracks?.[Number(captionChoice)];
  const needCaptionChoice = canKeepCaptions && !!captionTracks && captionChoice !== 'skip' && !chosen;
  const includeCaptions = captionCount > 0 && canKeepCaptions && (captionTracks ? !!chosen : keepCaptions);
  const canKeepHierarchy = !!dest && !!cuts && !audioOnly && keepLevels && canRetainFcpxHierarchy(cuts, dest);
  if (dest && cuts) {
    if (pictureRateConflict) {
      importWarnings.unshift(t('otio.pictureSpeedProjectRate', {fps: frameRateLabel(pictures[0].frameRate)}));
    } else if ((dest.frameRate !== undefined && cuts.frameRate !== undefined &&
        frameRateLabel(dest.frameRate) !== frameRateLabel(cuts.frameRate)) ||
        (dest.sequenceStartSeconds !== undefined && Math.abs(dest.sequenceStartSeconds - cuts.globalStart) > 1e-9) ||
        (dest.sequenceStartSeconds !== undefined && !!dest.sequenceDropFrame !== !!cuts.dropFrame)) {
      importWarnings.unshift(t('otio.clockConflict', {
        start: (dest.sequenceStartSeconds ?? cuts.globalStart).toFixed(3),
        fps: frameRateLabel(dest.frameRate ?? cuts.frameRate ?? 25),
      }));
    }
    if (hasLevels && !keepLevels) importWarnings.unshift(t('otio.discardLevels'));
    if (needCaptionChoice) importWarnings.unshift(t('otio.chooseCaptionRole'));
    else if (captionCount && !includeCaptions) {
      importWarnings.unshift(t(dest.video?.captions ? 'otio.captionOccupied' : 'otio.captionOmitted'));
    }
    if (audioOnly) importWarnings.unshift(t('otio.omitPicture'));
    if (importWarnings.length > 64) importWarnings.splice(63, Infinity, t('otio.moreWarnings'));
  }

  const processed = output?.aaf?.processed;
  const folder = output?.folder;
  const pair = folder?.review;
  const renderHistory = output?.archive?.renders ?? processed?.renders ?? pair?.renders;
  const renderNote = t(schema === 'aaf' ? 'otio.aafRenderNote'
    : portableFormat(schema) ? 'otio.portableRenderNote' : 'otio.selectiveNote');
  function report() {
    if (!output && !cuts) return;
    const details = output ? {
      direction: 'export', format: processed ? 'Selective PCM AAF' : pair ? 'Selective ' + formats[schema][0]
        : delivery?.embedded ? 'Embedded PCM AAF' : formats[schema][0], sequence: output.name,
      captions: captionExport && {count: captionExport.count, included: captionExport.included},
      originalSpeed: hasSpeed ? originalSpeed : undefined,
      pictureReverseAnchor: output.pictureReverseAnchor,
      audioProcessing: renderHistory ? {beforeRendering: processing?.findings, renders: renderHistory}
        : processing?.findings.length ? {findings: processing.findings} : undefined,
      otioz: output.archive && {bytes: output.archive.size, zip64: output.archive.zip64, files: output.archive.files,
        fullRecordings: true, sampleFormat: 'float32', warning: t('otio.otiozPrivacy')},
      portableDelivery: pair && {
        xmlGain, timeline: 'Timeline.' + pair.extension, originals: 'Originals.' + pair.extension, originalTracks: pair.originalTracks,
        files: pair.files, handles: pair.handles, wavBytes: pair.size, fullRecordings: true, sampleFormat: 'pcm32',
        history: 'processing.json', references: pair.format === 'otio' ? 'relative' : 'absolute', warning: renderNote,
      },
      renderedWavs: !output.archive && !processed && !pair && !originalSpeed && renders.length ? renders.map(r => r.name) : undefined,
      aaf: output.aaf?.edit,
      aafLevels: output.aaf ? aafLevels : undefined,
      aafDelivery: processed ? {
        originals: processed.originals, files: processed.files, handles: processed.handles, wavBytes: processed.size,
        fullRecordings: true, sampleFormat: 'pcm32', history: 'processing.json',
        warning: t('otio.aafRenderNote'),
      } : output.aaf && (delivery ?? {handles: null}),
      pictureTrack: output.pictureTrack, reels: output.reels, fcpxml: output.hierarchy,
      fps: output.fps, dropFrame: output.dropFrame, startSeconds: output.start,
      warnings: output.aaf && !processed ? [...output.warnings,
        t(delivery?.embedded ? 'otio.aafEmbedNotice' : delivery ? 'otio.aafTrimNotice' : 'otio.aafWhole'),
        ...(delivery && delivery.channels !== 'keep'
          ? [t(delivery.channels === 'split' ? 'otio.aafSplitNotice' : 'otio.aafSingleNotice')] : []),
      ] : output.warnings,
      tracks: output.tracks, clips: output.clips, markers: output.markers,
    } : {
      captions: captionCount ? {count: captionCount, included: includeCaptions,
        ...(captionTracks && {roles: captionTracks.length, selectedCount: includeCaptions ? chosen!.cues.length : 0}),
      } : undefined,
      fcpxml: containerReport(cuts!.containers, tracks, media),
      retainHierarchy: cuts!.containers?.length ? canKeepHierarchy && keepHierarchy : undefined,
      pictureSpeeds: pictures.length ? pictures : undefined,
      pictureReverseAnchor: pictures.some(p => p.speed === -1) ? cuts!.pictureReverseAnchor : undefined,
      audioSpeeds: speeds.length ? {pitchFollowsSpeed: true, clips: speeds} : undefined,
      audioLevels: hasLevels ? {enabled: keepLevels, ...levels, tracks: tracks.filter(track =>
        track.mix || track.clips.some(c => c.audio)).map(track => ({
          name: track.name, mix: track.mix, clips: track.clips.filter(c => c.audio).map(c =>
            ({name: c.name, startTime: c.startTime, duration: c.duration, audio: c.audio})),
        }))} : undefined,
      direction: 'import', aaf: importedAaf?.edit, aafExtractionFolder: importedAaf?.folder,
      verifiedAafLinks: review?.linkedAaf || undefined,
      sequence: cuts!.name, fps: cuts!.frameRate,
      otioz: review?.archive,
      format: review?.archive ? 'OTIOZ' : premiere ? 'PremiereData' : importedAaf?.folder ? 'Embedded PCM AAF'
        : importedAaf ? formats.aaf[0] : edl ? 'CMX 3600' : sequences?.format ?? 'OTIO',
      premiere: premiere && {
        key: premiere.key, nestedSequenceKeys: premiere.nestedSequenceKeys, nests: premiere.nests,
        ticksPerFrame: premiere.ticksPerFrame, zeroPointTicks: premiere.zeroPointTicks,
        tracks, markers: cuts!.markers,
      },
      reels: edl ? media.map(({name, reel, sourceStart, sourceDropFrame}) =>
        ({name, reel, sourceStart, sourceDropFrame})) : undefined,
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
      <input hidden type="file" accept=".otioz" ref={archiveInput} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void read(file, 'otioz');
      }}/>
      <button className="timeline-tool" disabled={busy || blocked}
        onClick={() => archiveInput.current?.click()}>{t('otio.importOtioz')}</button>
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
      <input hidden type="file" accept=".edl" ref={edlInput} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void read(file, 'edl');
      }}/>
      <button className="timeline-tool" disabled={busy || blocked} onClick={() => edlInput.current?.click()}>{t('otio.importEdl')}</button>
      {desktop && <button className="timeline-tool" disabled={busy || blocked}
        onClick={() => void importAaf()}>{t('otio.importAaf')}</button>}
      {desktop && <button className="timeline-tool" disabled={busy || blocked}
        onClick={() => void importAaf(true)}>{t('otio.importEmbeddedAaf')}</button>}
      <button className="timeline-tool" disabled={busy} onClick={() => preview(schema)}>{t('delivery.reviewCuts')}</button>
      {desktop && <>
        <button className="timeline-tool" disabled={busy || blocked}
          onClick={() => startPortable(false)}>{t('otio.portable')}</button>
        <button className="timeline-tool" disabled={busy || blocked}
          onClick={() => startPortable(true)}>{t('otio.relink')}</button>
      </>}
    </div>
    {portable && <PortableControls key={portable.id} session={portable} busy={busy} setBusy={setBusy}
      publishing={publishing} setPublishing={setPublishing}/>}
    {extraction && <div className="space-y-2 rounded border border-gray-700 p-2">
      <p className="break-all">{extraction.path}</p>
      <p className="text-amber-200">{t('otio.aafExtractNotice')}</p>
      <label className="flex min-w-0 flex-col gap-1">{t('otio.aafFolder')}
        <input className="min-h-11 min-w-0 rounded bg-gray-800 px-2" value={extraction.folder} maxLength={128}
          disabled={busy} aria-invalid={!validAafFolder(extraction.folder)}
          onChange={e => {setError(''); setExtraction({...extraction, folder: e.target.value});}}/>
      </label>
      {!validAafFolder(extraction.folder) && <p role="alert">{t('otio.aafFolderError')}</p>}
      <button className="timeline-tool" disabled={busy || blocked || !validAafFolder(extraction.folder)}
        onClick={() => void extractAaf()}>{t('otio.aafExtract')}</button>
      {extracting && <>
        <p role="status">{t('otio.aafExtracting')}</p>
        <button className="timeline-tool" disabled={extracting.stopping} onClick={extracting.stop}>
          {t(extracting.stopping ? 'otio.aafStopping' : 'otio.aafExtractStop')}
        </button>
      </>}
    </div>}
    <details>
      <summary className="min-h-11 cursor-pointer content-center">{t('otio.aafHelp')}</summary>
      {desktop && <p className="break-words text-gray-300">{t('otio.aafDesktop')}</p>}
      <p className="break-words text-gray-300">{t('otio.aafNote')}</p>
    </details>
    <PremiereInspector disabled={busy || blocked}
      onChange={() => { if (premiere) reset(); }} onReview={reviewPremiere}/>
    {edl && <>
      <label className="flex flex-wrap items-center gap-2">{t('otio.edlRate')}
        <select className="min-h-11 max-w-full rounded bg-gray-800 px-2" disabled={busy}
          value={edl.rate ?? ''} onChange={e => chooseRate(Number(e.target.value))}>
          <option disabled value="">{t('otio.edlChoose')}</option>
          {edlRates.map(rate => <option value={rate} key={rate}>{frameRateLabel(rate)} fps</option>)}
        </select>
      </label>
      <p className="text-gray-300">{t('otio.edlRateHint')}</p>
    </>}
    {blocked && <p>{t('otio.stop')}</p>}
    {reverseReview && <div className="space-y-2 rounded border border-gray-700 p-2">
      <p>{t('otio.pictureReverseChoose')}</p>
      <label className="flex min-w-0 flex-col gap-1">{t('otio.pictureReverseAnchor')}
        <select className="min-h-11 min-w-0 max-w-full rounded bg-gray-800 px-2" disabled={busy || blocked}
          value={reverseReview.anchor} onChange={e => {
            if (pending.current !== reverseReview.token || reverseReview.token.signal.aborted || busy || blocked) return;
            const anchor = e.target.value;
            if (anchor !== 'first-displayed-frame' && anchor !== 'range-start') return;
            setReverseReview({...reverseReview, anchor});
            setReview(undefined); setAllowSpeed(false); setAudioOnly(false); setPage(0); setError('');
          }}>
          <option value="" disabled>{t('otio.pictureReverseSelect')}</option>
          <option value="first-displayed-frame">{t('otio.pictureReverseFirst')}</option>
          <option value="range-start">{t('otio.pictureReverseRange')}</option>
        </select>
      </label>
      <button className="timeline-tool" disabled={busy || blocked || !reverseReview.anchor}
        onClick={reviewReverse}>{t('otio.pictureReverseReview')}</button>
    </div>}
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
        {premiere && <p className="text-xs text-gray-300">{t('premiereInspector.selected')}</p>}
        <strong className="break-all">{cuts.name || t('otio.title')}</strong>
        <p>{t('otio.summary', {tracks: tracks.length, clips, markers: cuts.markers.length, seconds: cuts.duration.toFixed(3)})}</p>
        <p className="text-gray-300">{t('otio.clock', {start: cuts.globalStart.toFixed(3), fps: cuts.frameRate ? frameRateLabel(cuts.frameRate) : '–', mode: cuts.dropFrame ? 'DF' : 'NDF'})}</p>
        <p>{t('otio.append')}</p>
        {timed && <SpeedReview items={speeds} pictures={pictures} disabled={busy || unavailableSpeed}
          checked={allowSpeed} onChange={setAllowSpeed}/>}
        {pictures.some(p => p.speed === -1) && cuts.pictureReverseAnchor && <p className="text-gray-300">
          {t('otio.pictureReverseConvention', {convention: t(cuts.pictureReverseAnchor === 'first-displayed-frame'
            ? 'otio.pictureReverseFirst' : 'otio.pictureReverseRange')})}
        </p>}
        {unavailableSpeed && !desktop && <p className="text-amber-200">{t('otio.pictureSpeedDesktop')}</p>}
        {captionTracks ? <label className="flex flex-wrap items-center gap-2">
          {t('otio.captionRole')}
          <select aria-label={t('otio.captionRole')} className="min-h-11 min-w-0 max-w-full rounded bg-gray-800 px-2"
            disabled={busy || !canKeepCaptions} value={canKeepCaptions ? captionChoice : 'skip'}
            onChange={e => { setCaptionChoice(e.target.value); setError(''); }}>
            <option value="" disabled>{t('otio.chooseCaptionRole')}</option>
            <option value="skip">{t('otio.skipCaptions')}</option>
            {captionTracks.map(({role, cues}, i) => <option key={i} value={i}>
              {i + 1}. {role || t('otio.unnamedRole')} · {cues.length}
            </option>)}
          </select>
        </label> : captionCount > 0 && <>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" disabled={busy || !canKeepCaptions} checked={includeCaptions}
              onChange={e => setKeepCaptions(e.target.checked)}/>{t('otio.keepCaptions', {count: captionCount})}
          </label>
          {cuts.captionRole && <p className="break-all text-sm">{t('otio.captionRole')} · <bdi>{cuts.captionRole}</bdi></p>}
        </>}
        {hasLevels && <div className="space-y-1 rounded border border-gray-700 p-2">
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" disabled={busy} checked={keepLevels}
              onChange={e => setKeepLevels(e.target.checked)}/>{t('otio.keepLevels')}
          </label>
          <p className="text-sm tabular-nums">{t('otio.levelCounts', levels)}</p>
          <p className="text-xs text-gray-300">{t('otio.levelDetails')}</p>
        </div>}
        {hasPicture && hasAudio && <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" disabled={busy} checked={audioOnly} onChange={e => {
            setAudioOnly(e.target.checked); setAllowSpeed(false); setPage(0); setError('');
          }}/>{t('otio.audioOnly')}
        </label>}
        <details><summary className="min-h-11 cursor-pointer content-center">{t('otio.tracks')}</summary>
          <ul className="max-h-44 space-y-1 overflow-y-auto">{tracks.map((track, index) =>
            <li key={index} className="break-words">{t('otio.' + track.kind)} · {track.name} · {track.clips.length} {!track.enabled && t('otio.disabled')}</li>)}</ul>
        </details>
        {!!cuts.containers?.length && <>
          <FcpxmlContainers key={cuts.name} items={cuts.containers}/>
          {canKeepHierarchy ? <>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={keepHierarchy} disabled={busy}
                onChange={e => setKeepHierarchy(e.target.checked)}/>{t('otio.keepHierarchy')}
            </label>
            <p className="text-gray-300">{t(keepHierarchy ? 'otio.hierarchyImport' : 'otio.hierarchyFlat')}</p>
          </> : <p className="text-gray-300">{t('otio.hierarchyFlat')}</p>}
        </>}
        {premiere && <PremierePositions key={audioOnly ? 'sound' : 'all'} tracks={tracks}/>}
        {importWarnings.map((warning, index) => <p key={index} className="break-words text-amber-200">{warning}</p>)}
      </div>
      {review.archive ? <OtiozRecordings archive={review.archive}/> : <>
      {!batchOnly && <p className="text-gray-300">{t('otio.bindingHelp')}</p>}
      {linkable && <div className="space-y-1">
        <p className="text-gray-300">{t('otio.aafLinkHelp')}</p>
        <input type="file" hidden multiple accept=".wav" ref={extractedInput} disabled={busy}
          onChange={e => {
            const files = e.target.files;
            if (!files?.length) return;
            const selected = files.length <= 512 ? Array.from(files) : [];
            e.target.value = '';
            void linkExtracted(selected);
          }}/>
        <button className="timeline-tool" disabled={busy}
          onClick={() => extractedInput.current?.click()}>{t('otio.aafLinkBatch')}</button>
        {review.linkedAaf && <p role="status" className="text-emerald-300">{t('otio.aafLinkReady')}</p>}
        {review.linkedAaf && !largeBatch && <button className="timeline-tool" disabled={busy}
          onClick={() => setReview({...review, staged: new Map(), linkedAaf: false})}>{t('otio.clear')}</button>}
      </div>}
      {largeBatch && !linkable && <p role="alert" className="text-amber-200">{t('otio.aafLinkUnsupported')}</p>}
      {extracted && !batchOnly && <button className="timeline-tool" disabled={busy}
        onClick={() => void locateExtracted()}>{t('otio.aafBatch')}</button>}
      <p role="status">{t('otio.remaining', {missing, total: media.length})}</p>
      {edl && <p className="text-gray-300">{t('otio.edlSourceHint')}</p>}
      {media.slice(page * pageSize, (page + 1) * pageSize).map(m => {
        const start = edl?.starts.get(m.key);
        return <div key={m.key}>
          {batchOnly ? <p className="break-all text-sm">
            {m.name} · {m.url} · {m.sampleRate} Hz · {m.channels === 1 ? 'Mono' : 'Stereo'}
          </p> : <MediaRow media={m} review={review} desktop={desktop} disabled={busy} onChoose={locate} onBind={bind}/>}
          {edl && <label className="flex flex-wrap items-center gap-2">
            {t('otio.edlSource')} · {m.sourceDropFrame ? 'DF' : 'NDF'}
            <input className="min-h-11 w-36 rounded bg-gray-800 px-2 font-mono"
              aria-label={t('otio.edlSource') + ' · ' + m.name} aria-invalid={!!start?.problem}
              disabled={busy} maxLength={11} value={start?.value ??
                formatTimecode(Math.round((m.sourceStart ?? 0) * cuts.frameRate!), cuts.frameRate!, !!m.sourceDropFrame)}
              onChange={e => changeClock(m.key, e.target.value)}/>
          </label>}
          {start?.problem && <p role="alert" className="text-amber-200">{start.problem}</p>}
        </div>;
      })}
      {media.length > pageSize && <div className="flex items-center justify-between">
        <button className="timeline-tool" disabled={!page || busy || invalidClock} onClick={() => setPage(page - 1)}>{t('otio.previous')}</button>
        {page + 1} / {Math.ceil(media.length / pageSize)}
        <button className="timeline-tool" disabled={(page + 1) * pageSize >= media.length || busy || invalidClock} onClick={() => setPage(page + 1)}>{t('otio.next')}</button>
      </div>}
      </>}
    </>}
    {archiveProgress !== undefined ? <label className="block" role="status">
      {t(extracted ? 'otio.aafLinkChecking' : 'otio.otiozChecking')} · {Math.floor(archiveProgress * 100)}%
      <progress className="block w-full" value={archiveProgress}/>
    </label> : busy && !portable && !folder && !processed && !publishing && <p role="status">{t(output?.archive ? 'otio.otiozPacking' : 'otio.reading')}</p>}
    {exporting && <>
      <label className="flex flex-wrap items-center gap-2">{t('otio.schema')}
        <select className="min-h-11 max-w-full rounded bg-gray-800 px-2" disabled={busy} value={schema}
          onChange={e => preview(e.target.value as ExportFormat)}>
          <option value="Clip.1">OTIO · Clip.1</option><option value="Clip.2">OTIO · Clip.2</option>
          <option value="otioz1">OTIOZ · Clip.1 · Audio</option>
          <option value="otioz2">OTIOZ · Clip.2 · Audio</option>
          <option value="xmeml">Final Cut Pro 7 XML · xmeml v5</option>
          <option value="fcpxml">Final Cut Pro · FCPXML 1.10</option>
          {hasHierarchy && <option value="hierarchy">{t('otio.hierarchy')}</option>}
          {desktop && <option value="aaf">{t('otio.aafHelp')} · PCM</option>}
          <option value="edl">CMX 3600 · EDL</option>
        </select>
      </label>
      {schema === 'aaf' && <AafLevelOptions value={aafLevels} disabled={busy}
        onChange={mode => preview('aaf', {mode, render: selective && mode !== 'dry'})}/>}
      {schema === 'edl' && lanes.length > 0 && <label className="flex flex-wrap items-center gap-2">
        {t('otio.edlLane')}
        <select className="min-h-11 max-w-full rounded bg-gray-800 px-2" value={selectedLane ?? ''}
          onChange={e => preview('edl', {laneIndex: Number(e.target.value)})}>
          <option disabled value="">{t('otio.edlSelect')}</option>
          {lanes.map((lane, i) => <option value={lane.index} key={lane.index}>
            {i + 1}. {lane.name} {!lane.enabled && t('otio.disabled')}
          </option>)}
        </select>
      </label>}
      {hasSpeed && (schema === 'Clip.1' || schema === 'Clip.2' || schema === 'otioz1' || schema === 'otioz2') &&
        <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={originalSpeed} disabled={busy || selective}
          onChange={e => void preview(schema, {originals: e.target.checked})}/>{t(pictureExport ? 'otio.originalPictureSpeed' : 'otio.originalSpeed')}
      </label>}
      {processing && <ProcessingReview key={[schema, aafLevels, originalSpeed, selective].join('-')}
        analysis={processing} note={renderNote} rendered={renderHistory} disabled={busy} selected={selective}
        onChange={value => void preview(schema, {mode: aafLevels, render: value})}/>}
      {captionExport && <div className="space-y-1">
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" disabled={busy || !captionExport.visible} checked={captionExport.included}
            onChange={e => void preview('fcpxml', {captions: e.target.checked})}/>
          {t('otio.includeCaptions', {count: captionExport.count})}
        </label>
        <p className="text-sm text-gray-300">{t(captionExport.visible ? 'otio.captionDetails' : 'otio.captionUnavailable')}</p>
        {output?.captionCuts && <>
          {output.captionCuts.captionRole && <p className="break-all text-sm">
            {t('otio.captionRole')} · <bdi>{output.captionCuts.captionRole}</bdi>
          </p>}
          <p className="text-sm text-gray-300">{t('otio.sidecarNote')}</p>
          <div className="flex flex-wrap gap-2">
            <button className="timeline-tool" disabled={busy} onClick={() => saveSidecar('srt')}>{t('otio.saveSrt')}</button>
            <button className="timeline-tool" disabled={busy} onClick={() => saveSidecar('vtt')}>{t('otio.saveVtt')}</button>
          </div>
        </>}
      </div>}
      {xmlGain && <div className="space-y-1">
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" disabled={busy} checked={xmlGain === 'editable'}
            onChange={e => void preview(schema, {render: true, gain: e.target.checked ? 'editable' : 'render'})}/>
          {t('otio.editableXmlGain')}
        </label>
        <p className="text-sm text-gray-300">{t('otio.editableXmlNote')}</p>
      </div>}
      {!originalSpeed && !selective && schema !== 'otioz1' && schema !== 'otioz2' && schema !== 'edl' && renders.length > 0 && renderSession &&
        <RenderedWavs assets={renders} disabled={busy} signal={renderSession.signal}
          setBusy={setBusy} onError={() => setError(t('otio.saveError'))}/>}
      {!output?.aaf && !(selective && portableFormat(schema)) && <p>{t(originalSpeed && (schema === 'otioz1' || schema === 'otioz2')
        ? 'otio.otiozOriginal' : formats[schema][2])}</p>}
    </>}
    {output && <>
      <p>{t('otio.exportClock', {fps: frameRateLabel(output.fps), mode: output.dropFrame ? 'DF' : 'NDF',
        start: output.start.toFixed(3)})}</p>
      {output.hierarchy && <>
        <p>{t('otio.hierarchyCount', {version: output.hierarchy.version, angles: output.hierarchy.angles,
          offline: output.hierarchy.offlineAssets.length})}</p>
        <FcpxmlContainers items={output.hierarchy.containers}/>
      </>}
      {output.reels && <details>
        <summary className="min-h-11 cursor-pointer content-center">{t('otio.edlMap')}</summary>
        <ul className="max-h-44 overflow-y-auto">{output.reels.map(({id, reel, name, url}) =>
          <li key={id} className="break-all"><strong>{id}</strong> · {[reel, name, url].filter(Boolean).join(' · ')}</li>)}</ul>
      </details>}
      <div className="max-h-56 space-y-1 overflow-y-auto" tabIndex={0} role="region" aria-label={t('otio.notices')}>
        {output.warnings.map(w => <p className="break-words text-sm text-amber-200" key={w}>{w}</p>)}
      </div>
    </>}
    {output?.archive && <OtiozControls key={output.archive.id} review={output.archive} desktop={desktop}
      name={filename(output.name)} busy={busy} setBusy={setBusy} setPublishing={setPublishing}/>}
    {output && folder && <SelectiveFolderControls key={folder.id} review={folder.review}
      signal={folder.signal} name={filename(output.name)} busy={busy} setBusy={setBusy} setPublishing={setPublishing}/>}
    {output?.aaf && processed && <SelectiveFolderControls key={output.aaf.id} review={processed}
      signal={output.aaf.signal} name={filename(output.name)} busy={busy} setBusy={setBusy} setPublishing={setPublishing}/>}
    {output?.aaf && !processed && <AafExportControls key={output.aaf.id} edit={output.aaf.edit}
      signal={output.aaf.signal} name={filename(output.name)} busy={busy} setBusy={setBusy}
      publishing={publishing} setPublishing={setPublishing} onDelivery={setDelivery}/>}
    {error && <p role="alert" className="break-words text-amber-200">{error === 'otio.stale' ? t(error) : error}</p>}
    {done && <p role="status" className="text-emerald-300">{t('otio.done')}</p>}
    {(busy || portable || review || reverseReview || extraction || edl || sequences || exporting) && <div className="flex flex-wrap justify-end gap-2">
      <button className="timeline-tool" disabled={publishing} onClick={reset}>{t('common.cancel')}</button>
      {(output || review) && <button className="timeline-tool" disabled={busy || invalidClock} onClick={report}>{t('otio.report')}</button>}
      {review && <button className="timeline-tool" disabled={busy || blocked || invalidClock || needCaptionChoice || missing > 0 || unavailableSpeed || (timed && !allowSpeed)} onClick={apply}>{t('otio.apply')}</button>}
      {output && !output.aaf && !output.archive && !folder && <button className="timeline-tool" disabled={busy}
        onClick={() => save(output.text, output.name, formats[schema][1])}>
        {t(formats[schema][3])}
      </button>}
    </div>}
  </section>;
}
