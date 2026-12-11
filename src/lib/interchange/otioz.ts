import type {AudioSource, TimelineProject} from '../../types/audio';
import {writeOtio} from '../cutInterchange';
import {videoClips} from '../videoEditing';
import {sourceWavBlocks} from '../wavExport';
import {otiozSize, otiozBlob, otiozBlocks, streamOtiozZip, type OtiozSink} from './otiozZip';
import {verifySpeedExport} from './otioSpeed';
import {projectCuts} from './projectCuts';
import {OTIO_MAX_BYTES, readOtio} from './readOtio';

const maxBytes = 64 * 1024 * 1024;
const validRate = (rate: number) => Number.isSafeInteger(rate) && rate >= 8000 && rate <= 192000;

function requireSource(valid: unknown): asserts valid {
  if (!valid) throw new Error('otio.otiozSource');
}

// A label can have been filled from a path by a previous import. Replace it
// before projectCuts builds any warnings (those also go in the document).
function label(value: string | undefined, fallback: string) {
  return typeof value !== 'string' || !value || /[\\/]|file:|%2f|%5c|^[a-z]:/i.test(value) ? fallback : value;
}

/** Package the current decoded sources of the flat audio edit. Never open a
 * path. Opt-in editable speed requires a verified original and derivative. */
export function reviewOtioz(
  project: TimelineProject, sources: Map<string, AudioSource>, schema: 'Clip.1' | 'Clip.2', language: 'en' | 'de',
  originalSpeed = false,
) {
  if (videoClips(project.video).length || project.video?.graphics?.some(t => t.clips.length) ||
      project.video?.captions?.cues.length) throw new Error('otio.otiozAudio');
  requireSource(validRate(project.sampleRate));
  const virtual = new Map<string, AudioSource>();
  const references = new Map<string, AudioSource>();
  const links = new Map<string, string>();
  function register(id: string) {
    const src = sources.get(id);
    requireSource(id && src && src.id === id && src.buffer);
    if (!virtual.has(id)) {
      const {buffer, channels, sampleRate, duration} = src;
      requireSource(validRate(sampleRate) && sampleRate === buffer.sampleRate &&
        (channels === 1 || channels === 2) && channels === buffer.numberOfChannels &&
        Number.isSafeInteger(buffer.length) && buffer.length > 0 &&
        Math.abs(duration - buffer.length / sampleRate) <= 1e-9 &&
        Math.abs(buffer.duration - duration) <= 1e-9);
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

  // Distinct timecodes and aliases can all refer to one decoded recording.
  const audio = new Map<AudioBuffer, {name: string; source: string; size: number; seconds: number}>();
  let pcm = 0;
  for (const media of cuts.media) {
    const src = media.url && references.get(media.url);
    requireSource(src && src.buffer && media.sampleRate === src.sampleRate && media.channels === src.channels);
    let file = audio.get(src.buffer);
    if (!file) {
      const name = 'media/' + String(audio.size + 1).padStart(4, '0') + '.wav';
      // The float encoder includes a 12-byte fact chunk after the PCM header.
      const size = 56 + 4 * src.buffer.length * src.channels;
      pcm += size;
      if (pcm > maxBytes) throw new Error('otio.otiozLimit');
      file = {name, source: src.name, size, seconds: src.buffer.duration};
      audio.set(src.buffer, file);
    }
    media.url = file.name;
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
  const files = Array.from(audio.values(), file => ({...file}));
  const size = otiozSize([...headers.map(h => ({name: h.name, size: h.bytes.length})), ...files]);
  if (size > maxBytes || headers[1].bytes.length > OTIO_MAX_BYTES) throw new Error('otio.otiozLimit');
  readOtio(text, language);

  async function* wavBlocks(buffer: AudioBuffer, signal: AbortSignal) {
    try {
      yield* sourceWavBlocks(buffer, signal, 'borrowed');
    } catch (error) {
      signal.throwIfAborted();
      throw new Error('otio.otiozSource', {cause: error});
    }
  }

  async function members(signal: AbortSignal) {
    signal.throwIfAborted();
    // The save dialog may have stayed open while a recording changed.
    if (originalSpeed) await verifySpeedExport(project, sources, signal);
    return [
      ...headers.map(({name, bytes}) => ({name, size: bytes.length, blocks: otiozBlocks(bytes)})),
      ...Array.from(audio, ([buffer, {name, size}]) => ({name, size, blocks: wavBlocks(buffer, signal)})),
    ];
  }

  async function build(signal: AbortSignal) {
    const blob = await otiozBlob(await members(signal), signal);
    requireSource(blob.size === size);
    return blob;
  }
  async function stream(signal: AbortSignal, write: OtiozSink) {
    await streamOtiozZip(await members(signal), signal, write);
  }
  return {name: cuts.name, size, files, warnings, build, stream, tracks: cuts.tracks.length, markers: cuts.markers.length,
    clips: cuts.tracks.reduce((total, track) => total + track.clips.length, 0)};
}
