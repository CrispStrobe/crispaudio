import type {AudioSource, TimelineProject} from '../../types/audio';
import {writeOtio} from '../cutInterchange';
import type {PcmWav} from '../pcmWav';
import {videoClips} from '../videoEditing';
import {sourceWavBlocks, type StreamingPcm} from '../wavExport';
import type {SelectivePlan} from './selectiveOtioz';
import {otiozPcm, type PageDigests} from './otiozLinked';
import {otiozOutput, otiozBlob, otiozBlocks, otiozMemoryLimit, planOtiozStream, type OtiozSink} from './otiozZip';
import {verifySpeedExport} from './otioSpeed';
import {projectCuts} from './projectCuts';
import {OTIO_MAX_BYTES, readOtio} from './readOtio';

type FileDetails = {name: string; source: string; size: number; seconds: number; rf64?: true; linked?: true; rendered?: true};
type Recording = {file: FileDetails; wave: {rate: number; channels: number; frames: number}; open: (digests?: PageDigests) => AudioBuffer | StreamingPcm};
type Render = {id: string; name: string; filePath: string; channels: number; sampleRate: number;
  duration: number; length: number; open: (digests?: PageDigests) => StreamingPcm};
const validRate = (rate: number) => Number.isSafeInteger(rate) && rate >= 8000 && rate <= 192000;

// A label can have been filled from a path by a previous import. Replace it
// before projectCuts builds any warnings (those also go in the document).
function label(value: string | undefined, fallback: string) {
  return typeof value !== 'string' || !value || /[\\/]|file:|%2f|%5c|^[a-z]:/i.test(value) ? fallback : value;
}

// Shared by OTIOZ and selective folders with two separate edits.
// Number by PCM owner and open each original before any derivative.
export function prepareAudioFiles(
  project: TimelineProject, sources: Map<string, AudioSource>, language: 'en' | 'de',
  originalSpeed: boolean, target: 'desktop' | 'browser' | 'aaf' | 'portable', selective?: SelectivePlan,
) {
  const pcm32 = target === 'aaf' || target === 'portable';
  function requireSource(valid: unknown): asserts valid {
    if (!valid) throw new Error(pcm32 ? 'otio.aafRenderSource' : 'otio.otiozSource');
  }
  requireSource(validRate(project.sampleRate));
  const virtual = new Map<string, AudioSource>();
  const generated = new Map<string, Render>();
  const references = new Map<string, AudioSource | Render>();
  const links = new Map<string, string>();
  function register(id: string) {
    const rendered = selective?.generated.get(id);
    if (rendered) {
      requireSource(!originalSpeed && !sources.has(id));
      if (!generated.has(id)) {
        const filePath = 'render-' + generated.size;
        const copy = {...rendered, filePath, id};
        generated.set(id, copy);
        references.set(filePath, copy);
      }
      return rendered;
    }
    const src = sources.get(id);
    requireSource(id && src && src.id === id && !!src.buffer !== !!src.regions);
    if (!virtual.has(id)) {
      const {buffer, regions, channels, sampleRate, duration} = src;
      const wav = regions?.wav;
      if (wav && target === 'browser') throw new Error('otio.otiozLinkedDesktop');
      const frames = buffer ? buffer.length : regions.wav.frames;
      requireSource(validRate(sampleRate) && sampleRate === (buffer?.sampleRate ?? wav?.sampleRate) &&
        (channels === 1 || channels === 2) && channels === (buffer?.numberOfChannels ?? wav?.channels) &&
        Number.isSafeInteger(frames) && frames > 0 && Math.abs(duration - frames / sampleRate) <= 1e-9 &&
        (!buffer || Math.abs(buffer.duration - duration) <= 1e-9));
      const path = 'asset-' + virtual.size;
      const copy = {...src, name: label(src.name, 'Audio ' + (virtual.size + 1)), filePath: path};
      virtual.set(id, copy);
      references.set(path, copy);
    }
    return src;
  }
  let rendered = false;
  const tracks = project.tracks.map((track, index) => ({
    ...track, name: label(track.name, 'Track ' + (index + 1)),
    segments: track.kind === 'bus' ? [] : track.segments.map((clip, i) => {
      const id = clip.sourceId;
      const src = register(id);
      if (originalSpeed && clip.retime) {
        requireSource(clip.retime.original.sourceId);
        register(clip.retime.original.sourceId);
      }
      requireSource(clip.sourceOffset + clip.duration <= src.duration + 1e-9);
      if (clip.linkGroup && !links.has(clip.linkGroup)) links.set(clip.linkGroup, 'link-' + links.size);
      rendered ||= !!clip.retime;
      // The archive supplies the derivative, so the loose-file instruction
      // to save and relink that WAV separately does not apply.
      return {...clip, name: label(clip.name, 'Clip ' + (i + 1)), retime: originalSpeed ? clip.retime : undefined,
        linkGroup: clip.linkGroup ? links.get(clip.linkGroup) : undefined};
    }),
  }));
  if (!virtual.size) throw new Error(pcm32 ? 'otio.aafRenderSource' : 'otio.otiozAudio');
  const cuts = projectCuts({
    ...project, video: undefined, tracks, name: label(project.name, target === 'aaf' ? 'AAF' : target === 'portable' ? 'Timeline' : 'OTIO'),
    markers: project.markers?.map(m => ({...m, name: label(m.name, 'Marker')})),
    sections: project.sections?.map(s => ({...s, name: label(s.name, 'Section')})),
  }, virtual, language, selective?.format === 'xmeml' ? 'xmeml' : 'flat',
    originalSpeed, generated, target === 'portable');
  if (rendered && !originalSpeed) cuts.warnings.unshift(language === 'de'
    ? 'Tempoänderungen sind in den enthaltenen WAV-Dateien bereits gerendert. Mit normalem Tempo abspielen.'
    : 'Speed changes are rendered into the included WAVs. Play these files at normal speed.');

  // Distinct timecodes and aliases can share one PCM owner. Never match
  // on a label or path. Keep the captured fingerprint private to this review.
  const audio = new Map<AudioBuffer | PcmWav | Render, Recording>();
  const paths = new Map<string, string>();
  // The writer visits members in insertion order. Verify all originals
  // before rendering from them, without changing the actual track order.
  const rank = (m: typeof cuts.media[number]) => Number(!!m.url?.startsWith('render-'));
  const ordered = selective ? [...cuts.media].sort((a, b) => rank(a) - rank(b)) : cuts.media;
  for (const media of ordered) {
    const src = media.url && references.get(media.url);
    requireSource(src && media.sampleRate === src.sampleRate && media.channels === src.channels);
    const owner = 'open' in src ? src : src.buffer ?? src.regions.wav;
    let item = audio.get(owner);
    if (!item) {
      const name = 'media/' + String(audio.size + 1).padStart(4, '0') + '.wav';
      const frames = 'open' in src ? src.length : src.buffer ? src.buffer.length : src.regions.wav.frames;
      const bytes = 4 * frames * src.channels;
      const rf64 = !pcm32 && bytes + 48 > 0xffffffff;
      const size = bytes + (pcm32 ? 44 : rf64 ? 92 : 56);
      const file: FileDetails = {name, source: src.name, size, seconds: frames / src.sampleRate};
      if (rf64) file.rf64 = true;
      if ('open' in owner) file.rendered = true;
      else if ('readBlock' in owner) file.linked = true;
      item = {file, wave: {rate: src.sampleRate, channels: src.channels, frames}, open: 'open' in owner ? owner.open : otiozPcm(owner)};
      audio.set(owner, item);
    }
    media.url = item.file.name;
    paths.set(src.id, media.url);
    delete media.width;
    delete media.height;
    media.reel = label(media.reel, '') || undefined;
    if (target !== 'aaf') media.sourceStart ??= 0;
  }
  return {cuts, audio, paths, rendered};
}

/** Package resident or linked sources of the flat audio edit. Never open a
 * path. Opt-in editable speed requires a verified original and derivative. */
export function reviewOtioz(
  project: TimelineProject, sources: Map<string, AudioSource>, schema: 'Clip.1' | 'Clip.2', language: 'en' | 'de',
  originalSpeed = false, target: 'browser' | 'desktop' = 'browser', selective?: SelectivePlan,
) {
  if (videoClips(project.video).length || project.video?.graphics?.some(t => t.clips.length) ||
      project.video?.captions?.cues.length) throw new Error('otio.otiozAudio');
  const {cuts, audio, paths} = prepareAudioFiles(project, sources, language, originalSpeed, target, selective);
  const {document, warnings} = writeOtio(cuts, schema, language);
  const renders = selective?.history(paths);
  if (renders) Object.assign(document.metadata.crispaudio, {renders});
  const encoder = new TextEncoder();
  const text = JSON.stringify(document);
  const headers = [
    {name: 'version.txt', bytes: encoder.encode('1.0.0')},
    {name: 'content.otio', bytes: encoder.encode(text)},
  ];
  const files = Array.from(audio.values(), ({file}) => ({...file}));
  const linked = files.some(f => f.linked);
  const {size, zip64} = otiozOutput([...headers.map(h => ({name: h.name, size: h.bytes.length})), ...files], target);
  if (headers[1].bytes.length > OTIO_MAX_BYTES) throw new Error('otio.large');
  readOtio(text, language);

  async function* wavBlocks({file, open}: Recording, signal: AbortSignal, digests?: PageDigests) {
    try {
      yield* sourceWavBlocks(open(digests), signal, 'borrowed', file.rf64 ? 'rf64' : 'riff');
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.message === 'otio.otiozChanged') throw error;
      throw new Error(file.linked ? 'otio.otiozChanged' : 'otio.otiozSource', {cause: error});
    }
  }

  async function members(signal: AbortSignal) {
    signal.throwIfAborted();
    // The save dialog may have stayed open while a recording changed.
    if (originalSpeed) await verifySpeedExport(project, sources, signal);
    const digests: PageDigests | undefined = selective && linked ? new Map() : undefined;
    return [
      ...headers.map(({name, bytes}) => ({name, size: bytes.length, blocks: otiozBlocks(bytes)})),
      ...Array.from(audio.values(), item => ({
        name: item.file.name, size: item.file.size, blocks: wavBlocks(item, signal, digests),
      })),
    ];
  }

  async function build(signal: AbortSignal) {
    signal.throwIfAborted();
    if (size > otiozMemoryLimit) throw new Error('otio.otiozLimit');
    if (linked) throw new Error('otio.otiozLinkedDesktop');
    const blob = await otiozBlob(await members(signal), signal);
    if (blob.size !== size) throw new Error('otio.otiozSource');
    return blob;
  }
  async function stream(signal: AbortSignal, write: OtiozSink) {
    const archive = planOtiozStream(await members(signal));
    if (archive.size !== size) throw new Error('otio.otiozSource');
    await archive.stream(signal, write);
  }
  return {name: cuts.name, size, zip64, files, warnings, build, stream, ...(renders && {renders}),
    tracks: cuts.tracks.length, markers: cuts.markers.length,
    clips: cuts.tracks.reduce((total, track) => total + track.clips.length, 0)};
}
