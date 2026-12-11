import type {AudioSource, TimelineProject} from '../../types/audio';
import {writeOtio} from '../cutInterchange';
import type {PcmWav} from '../pcmWav';
import {videoClips} from '../videoEditing';
import {sourceWavBlocks} from '../wavExport';
import {otiozPcm} from './otiozLinked';
import {otiozOutput, otiozBlob, otiozBlocks, otiozMemoryLimit, planOtiozStream, type OtiozSink} from './otiozZip';
import {verifySpeedExport} from './otioSpeed';
import {projectCuts} from './projectCuts';
import {OTIO_MAX_BYTES, readOtio} from './readOtio';

type FileDetails = {name: string; source: string; size: number; seconds: number; rf64?: true; linked?: true};
type Recording = {file: FileDetails; open: ReturnType<typeof otiozPcm>};
const validRate = (rate: number) => Number.isSafeInteger(rate) && rate >= 8000 && rate <= 192000;

function requireSource(valid: unknown): asserts valid {
  if (!valid) throw new Error('otio.otiozSource');
}

// A label can have been filled from a path by a previous import. Replace it
// before projectCuts builds any warnings (those also go in the document).
function label(value: string | undefined, fallback: string) {
  return typeof value !== 'string' || !value || /[\\/]|file:|%2f|%5c|^[a-z]:/i.test(value) ? fallback : value;
}

/** Package resident or linked sources of the flat audio edit. Never open a
 * path. Opt-in editable speed requires a verified original and derivative. */
export function reviewOtioz(
  project: TimelineProject, sources: Map<string, AudioSource>, schema: 'Clip.1' | 'Clip.2', language: 'en' | 'de',
  originalSpeed = false, target: 'browser' | 'desktop' = 'browser',
) {
  if (videoClips(project.video).length || project.video?.graphics?.some(t => t.clips.length) ||
      project.video?.captions?.cues.length) throw new Error('otio.otiozAudio');
  requireSource(validRate(project.sampleRate));
  const virtual = new Map<string, AudioSource>();
  const references = new Map<string, AudioSource>();
  const links = new Map<string, string>();
  function register(id: string) {
    const src = sources.get(id);
    requireSource(id && src && src.id === id && !!src.buffer !== !!src.regions);
    if (!virtual.has(id)) {
      const {buffer, regions, channels, sampleRate, duration} = src;
      const wav = regions?.wav;
      if (wav && target !== 'desktop') throw new Error('otio.otiozLinkedDesktop');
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
  if (!virtual.size) throw new Error('otio.otiozAudio');
  const cuts = projectCuts({
    ...project, video: undefined, tracks, name: label(project.name, 'OTIO'),
    markers: project.markers?.map(m => ({...m, name: label(m.name, 'Marker')})),
    sections: project.sections?.map(s => ({...s, name: label(s.name, 'Section')})),
  }, virtual, language, 'flat', originalSpeed);
  if (rendered && !originalSpeed) cuts.warnings.unshift(language === 'de'
    ? 'Tempoänderungen sind in den enthaltenen WAV-Dateien bereits gerendert. Mit normalem Tempo abspielen.'
    : 'Speed changes are rendered into the included WAVs. Play these files at normal speed.');

  // Distinct timecodes and aliases can share one PCM owner. Never match
  // on a label or path. Keep the captured fingerprint private to this review.
  const audio = new Map<AudioBuffer | PcmWav, Recording>();
  for (const media of cuts.media) {
    const src = media.url && references.get(media.url);
    requireSource(src && media.sampleRate === src.sampleRate && media.channels === src.channels);
    const owner = src.buffer ?? src.regions.wav;
    let item = audio.get(owner);
    if (!item) {
      const name = 'media/' + String(audio.size + 1).padStart(4, '0') + '.wav';
      const frames = src.buffer ? src.buffer.length : src.regions.wav.frames;
      const bytes = 4 * frames * src.channels;
      const rf64 = bytes + 48 > 0xffffffff;
      const size = bytes + (rf64 ? 92 : 56);
      const file: FileDetails = {name, source: src.name, size, seconds: frames / src.sampleRate};
      if (rf64) file.rf64 = true;
      if (src.regions) file.linked = true;
      item = {file, open: otiozPcm(owner)};
      audio.set(owner, item);
    }
    media.url = item.file.name;
    delete media.width;
    delete media.height;
    media.reel = label(media.reel, '') || undefined;
    media.sourceStart ??= 0;
  }
  const {document, warnings} = writeOtio(cuts, schema, language);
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

  async function* wavBlocks({file, open}: Recording, signal: AbortSignal) {
    try {
      yield* sourceWavBlocks(open(), signal, 'borrowed', file.rf64 ? 'rf64' : 'riff');
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(file.linked ? 'otio.otiozChanged' : 'otio.otiozSource', {cause: error});
    }
  }

  async function members(signal: AbortSignal) {
    signal.throwIfAborted();
    // The save dialog may have stayed open while a recording changed.
    if (originalSpeed) await verifySpeedExport(project, sources, signal);
    return [
      ...headers.map(({name, bytes}) => ({name, size: bytes.length, blocks: otiozBlocks(bytes)})),
      ...Array.from(audio.values(), item => ({
        name: item.file.name, size: item.file.size, blocks: wavBlocks(item, signal),
      })),
    ];
  }

  async function build(signal: AbortSignal) {
    signal.throwIfAborted();
    if (size > otiozMemoryLimit) throw new Error('otio.otiozLimit');
    if (linked) throw new Error('otio.otiozLinkedDesktop');
    const blob = await otiozBlob(await members(signal), signal);
    requireSource(blob.size === size);
    return blob;
  }
  async function stream(signal: AbortSignal, write: OtiozSink) {
    const archive = planOtiozStream(await members(signal));
    requireSource(archive.size === size);
    await archive.stream(signal, write);
  }
  return {name: cuts.name, size, zip64, files, warnings, build, stream, tracks: cuts.tracks.length, markers: cuts.markers.length,
    clips: cuts.tracks.reduce((total, track) => total + track.clips.length, 0)};
}
