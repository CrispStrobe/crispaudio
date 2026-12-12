import {preparePictureSpeeds} from './otioPictureSpeed';
import type { AudioSource, TimelineProject } from '../../types/audio';
import { prepareAudioImport, type AudioImportInput } from '../audioImport';
import type { MediaInfo } from '../media';
import { open } from '../nativeDialog';
import { invoke } from '@tauri-apps/api/core';
import { readFile } from '@tauri-apps/plugin-fs';
import type { CutKind, CutTimeline } from './model';
import type { AafEdit } from './aaf';
import {prepareSpeeds, speedWav} from './otioSpeed';
import {selectCaptions} from './fcpxmlCaptions';
import { applyCuts } from './applyCuts';
import { mediaUrl } from './projectCuts';

export type StagedMedia =
  | { kind: 'Audio'; source: AudioSource }
  | { kind: 'Video'; info: MediaInfo };

export interface CutReview {
  project: TimelineProject;
  sources: Map<string, AudioSource>;
  cuts: CutTimeline;
  bindings: Map<string, string>;
  staged: Map<string, StagedMedia>;
}

function pickedAudio(path: string): AudioImportInput {
  return {
    name: path.split(/[\\/]/).pop() || path, filePath: path,
    read: async () => {
      const bytes = await readFile(path);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
  };
}

/** Stage the full set or return nothing. AAF labels and picker order never determine channel assignment. */
export async function chooseExtractedWavs(edit: AafEdit, folder: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const selection = await open({multiple: true, directory: false, defaultPath: folder,
    filters: [{name: 'WAV', extensions: ['wav']}]});
  signal.throwIfAborted();
  if (!selection) return;
  const paths = Array.isArray(selection) ? selection : [selection];
  const byUrl = new Map<string, string>();
  for (const path of paths) {
    // Rust's local_url escapes these five characters in addition to encodeURIComponent.
    const url = mediaUrl(path)?.replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    if (!url?.startsWith('file:///') || byUrl.has(url)) throw new Error('otio.aafBatchError');
    byUrl.set(url, path);
  }
  if (byUrl.size !== edit.sources.length) throw new Error('otio.aafBatchError');
  const ordered = edit.sources.map(({url}) => {
    const path = byUrl.get(url);
    if (!path) throw new Error('otio.aafBatchError');
    byUrl.delete(url);
    return path;
  });
  // Verify every path before the first read, then decode sequentially at the original rates.
  const staged = new Map<string, StagedMedia>();
  let context: OfflineAudioContext | undefined;
  for (const [i, path] of ordered.entries()) {
    signal.throwIfAborted();
    const {rate, channels, frames} = edit.sources[i];
    if (context?.sampleRate !== rate) context = new OfflineAudioContext(2, 1, rate);
    const source = await prepareAudioImport(context, pickedAudio(path), signal, () => {});
    signal.throwIfAborted();
    if (source.channels !== channels || source.buffer.length !== frames || source.sampleRate !== rate) {
      throw new Error('otio.aafBatchError');
    }
    staged.set(String(i), {kind: 'Audio', source});
  }
  return staged;
}

// Only user-selected paths enter the media APIs. A timeline URL is display/match data.
export async function chooseCutMedia(
  kind: CutKind, rate: number, signal: AbortSignal, file?: File, speed = false,
): Promise<StagedMedia | undefined> {
  let audio: AudioImportInput;
  if (file) {
    audio = { name: file.name, read: () => file.arrayBuffer() };
  } else {
    const extensions = speed ? ['wav'] : kind === 'Video'
      ? ['mov', 'mp4', 'm4v', 'mkv', 'webm', 'avi', 'mpg', 'mpeg', 'ogv']
      : ['wav', 'aif', 'aiff', 'm4a', 'aac', 'flac', 'mp3', 'ogg', 'opus', 'caf'];
    const path = await open({multiple: false, directory: false, filters: [{name: kind, extensions}]});
    signal.throwIfAborted();
    if (typeof path !== 'string') return;
    if (kind === 'Video') {
      const info = await invoke<MediaInfo>('probe_media', {path});
      signal.throwIfAborted();
      if (!info.has_video || !Number.isFinite(info.duration) || info.duration <= 0) {
        throw new Error('otio.invalidVideo');
      }
      return {kind, info: {...info, path}};
    }
    audio = pickedAudio(path);
  }
  let expected: ReturnType<typeof speedWav> | undefined;
  if (speed) {
    const original = audio;
    audio = {...original, read: async () => {
      const bytes = await original.read();
      signal.throwIfAborted();
      expected = speedWav(bytes, rate);
      return bytes;
    }};
  }
  const source = await prepareAudioImport(new OfflineAudioContext(2, 1, rate), audio, signal, () => {});
  if (expected && (source.channels !== expected.channels || source.buffer.length !== expected.frames ||
      source.sampleRate !== rate)) throw new Error('otio.speedWav');
  return {kind: 'Audio', source};
}

/** Resolve staged choices on a copy. Discard unused choices and never create an uncut media clip. */
function bindCutImport(review: CutReview, audioOnly: boolean, keepLevels = true) {
  const { project, cuts } = review;
  const selected = audioOnly ? {
    ...selectCaptions(cuts, false),
    tracks: cuts.tracks.filter(t => t.kind === 'Audio'),
    media: cuts.media.filter(m => m.kind === 'Audio'),
  } : cuts;
  const bindings = new Map(review.bindings);
  let video = project.video;
  const sources = new Map(review.sources);
  for (const media of selected.media) {
    const item = review.staged.get(media.key);
    if (!item) continue;
    if (item.kind !== media.kind) throw new Error('otio.unresolved');
    if (item.kind === 'Audio') {
      sources.set(item.source.id, item.source);
      bindings.set(media.key, item.source.id);
    } else {
      const {info} = item;
      const {path, duration} = info;
      if (!video) {
        video = {path, duration, clips: [], session: {format: 'crispaudio-sync', version: 1, video: info, tracks: []}};
        bindings.set(media.key, 'legacy-video');
      } else {
        const id = crypto.randomUUID();
        const name = path.split(/[\\/]/).pop() || 'Video';
        video = {...video, sources: [...(video.sources ?? []), {id, path, name, duration}]};
        bindings.set(media.key, id);
      }
    }
  }
  // Transition timing is structural. Deselecting levels leaves the original
  // matched dissolve in place and discards only the optional mix attributes.
  const edit = keepLevels ? selected : {...selected, tracks: selected.tracks.map(track =>
    track.kind === 'Video' ? track : {...track, mix: undefined,
      clips: track.clips.map(c => ({...c, audio: undefined}))})};
  return {edit, project: video === project.video ? project : {...project, video}, sources, bindings};
}

export function assembleCutImport(review: CutReview, audioOnly: boolean, keepLevels = true, keepHierarchy = true,
  keepCaptions: boolean | number = true) {
  const {edit, project, sources, bindings} = bindCutImport(review, audioOnly, keepLevels);
  const complete = audioOnly || !keepLevels || !keepHierarchy ? {...edit, fcpxmlHierarchy: undefined} : edit;
  const next = applyCuts(selectCaptions(complete, audioOnly ? false : keepCaptions), project, sources, bindings);
  return {project: next, sources: sources.size === review.sources.size ? review.sources : sources};
}

export async function assembleTimedCutImport(
  review: CutReview, audioOnly: boolean, keepLevels: boolean, signal: AbortSignal,
) {
  const {edit, project, sources, bindings} = bindCutImport(review, audioOnly, keepLevels);
  const prepared = await prepareSpeeds(edit, sources, bindings, signal);
  const staged = await preparePictureSpeeds(edit, project, bindings, prepared, signal);
  signal.throwIfAborted();
  return {project: applyCuts(edit, staged, sources, bindings, prepared), sources};
}
