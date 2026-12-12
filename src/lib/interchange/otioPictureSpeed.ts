import type {TimelineProject, VideoClip, VideoSource} from '../../types/audio';
import {mediaJob} from '../mediaJob';
import {isIOSApp, isTauri} from '../native';
import {videoSources} from '../videoEditing';
import type {CutItem, CutMedia, CutTimeline} from './model';
import type {PreparedSpeed} from './otioSpeed';

function requirePicture(ok: unknown, key = 'otio.pictureSpeedGrid'): asserts ok {
  if (!ok) throw new Error(key);
}

const changed = 'otio.pictureSpeedChanged';
export const maxPictureFrames = 14400;
const pictureRates = [24000/1001, 24, 25, 30000/1001, 30, 50, 60000/1001, 60];

// FFprobe reports container duration to the nearest microsecond. Recover
// the boundary only for camera metadata. OTIO ranges remain strict and
// the native renderer still requires every requested frame through EOF.
export function cameraDuration(seconds: number, fps: number) {
  const boundary = Math.round(seconds * fps) / fps;
  return Math.abs(boundary - seconds) <= .5e-6 ? boundary : seconds;
}

function frames(seconds: number, fps: number, key?: string) {
  const n = seconds * fps;
  requirePicture(n >= 0 && Number.isSafeInteger(Math.round(n)) && Math.abs(n - Math.round(n)) <= 1e-7, key);
  return Math.round(n);
}

// Count the larger of the checked camera prefix and the rendered span.
// A short camera prefix can produce four times as many output frames.
export function pictureFrameCost({offset, input, output}: ReturnType<typeof pictureWindow>) {
  return Math.max(offset + input, output);
}

export function pictureWindow(clip: CutItem, media: CutMedia, fps?: number) {
  const speed = clip.speed;
  requirePicture(fps && pictureRates.includes(fps) && media.kind === 'Video' && media.sourceRate === fps &&
    speed !== undefined && speed >= .25 && speed <= 4 && !clip.linkGroup && !clip.dissolve);
  frames(clip.startTime, fps);
  const offset = frames(clip.sourceOffset, fps);
  const output = frames(clip.duration, fps);
  const input = Math.round(output * speed);
  // A whole source span must yield the exact scalar declared in OTIO.
  requirePicture(output && output <= 3600 && speed === input / output && offset + input <= 3600 &&
    media.duration !== undefined && Number.isFinite(media.duration) && offset + input <= media.duration * fps + 1e-7);
  return {frameRate: fps, offset, input, output};
}

type PictureEvidence = {
  path: string; camera: string; cameraId: string; duration: number; fps: number;
  offset: number; input: number; output: number; sourceStart?: number;
};
// Preserve evidence only for this session's own rendered sources. Do not
// trust a loaded project to nominate an unrelated file as the original.
const rendered = new WeakMap<VideoSource, PictureEvidence>();

export async function preparePictureSpeeds(
  edit: CutTimeline, project: TimelineProject, bindings: Map<string, string>,
  prepared: Map<CutItem, PreparedSpeed>, signal: AbortSignal,
) {
  const media = new Map(edit.media.map(m => [m.key, m]));
  const cameras = new Map(videoSources(project.video).map(s => [s.id, s]));
  let total = 0;
  const jobs = edit.tracks.filter(t => t.kind === 'Video').flatMap(track => track.clips.flatMap((clip, i) => {
    if (clip.speed === undefined) return [];
    requirePicture(isTauri() && !isIOSApp(), 'otio.pictureSpeedDesktop');
    requirePicture(!project.video?.locked, 'otio.locked');
    const ref = media.get(clip.mediaKey);
    requirePicture(ref && !track.clips[i + 1]?.dissolve && (!project.frameRate || project.frameRate === edit.frameRate));
    const span = pictureWindow(clip, ref, edit.frameRate);
    const {offset, input, output, frameRate} = span;
    const camera = cameras.get(bindings.get(clip.mediaKey) ?? '');
    requirePicture(camera?.path && Number.isFinite(camera.duration) &&
      offset + input <= cameraDuration(camera.duration, frameRate) * frameRate + 1e-7 &&
      (!camera.frameRate || camera.frameRate === frameRate), 'otio.pictureSpeedMedia');
    total += pictureFrameCost(span);
    requirePicture(total <= maxPictureFrames, 'otio.pictureSpeedLimit');
    return [{clip, camera, offset, input, output, frameRate, sourceStart: ref.sourceStart}];
  }));
  if (!jobs.length) return project;
  requirePicture(jobs.length + prepared.size <= 64, 'otio.speedLimit');
  const video = project.video!;
  const sources = [...(video.sources ?? [])];
  for (const {clip, camera, offset, input, output, frameRate, sourceStart} of jobs) {
    signal.throwIfAborted();
    const rate = clip.speed!, duration = output / frameRate;
    const options = {rate, reverse: false, semitones: 0, preservePitch: false};
    const settings = {...options, frameRate, offset: offset / frameRate, duration: input / frameRate,
      video: true, otioPicture: true};
    let path: string;
    try {
      path = await mediaJob<string>('retime_media_asset', {path: camera.path, settings}, signal);
    } catch {
      signal.throwIfAborted();
      throw new Error('otio.pictureSpeedMedia');
    }
    signal.throwIfAborted();
    requirePicture(typeof path === 'string' && path.trim() && path !== camera.path, 'otio.pictureSpeedMedia');
    const id = crypto.randomUUID();
    const source = {id, path, name: 'Speed-' + id + '.mp4', frameRate, duration};
    sources.push(source);
    rendered.set(source, {path, camera: camera.path, cameraId: camera.id, duration: camera.duration,
      fps: frameRate, offset, input, output, sourceStart});
    prepared.set(clip, {sourceId: id, retime: {...options, renderDuration: duration,
      original: {path: camera.path, ...(camera.id !== 'legacy-video' && {sourceId: camera.id}),
        offset: settings.offset, duration: settings.duration}}});
  }
  return {...project, video: {...video, sources}};
}

export function originalPictureClip(clip: VideoClip, cameras: ReadonlyMap<string, VideoSource>, fps: number) {
  const r = clip.retime;
  const source = cameras.get(clip.sourceId ?? '');
  const camera = cameras.get(r?.original.sourceId ?? 'legacy-video');
  const proof = source && rendered.get(source);
  requirePicture(proof && r && source && camera && source.path === proof.path && camera.id === proof.cameraId &&
    camera.path === proof.camera && camera.duration === proof.duration && r.original.path === camera.path &&
    r.original.offset === proof.offset / fps && r.original.duration === proof.input / fps &&
    r.rate === proof.input / proof.output && !r.reverse && !r.preservePitch && r.semitones === 0 && !clip.linkGroup &&
    !clip.multicam && clip.transition === 'cut' && !clip.transitionDuration &&
    clip.sourceClock?.sourceId === camera.id && clip.sourceClock.sourceRate === fps &&
    clip.sourceClock.sourceStart === proof.sourceStart && fps === proof.fps && source.frameRate === fps &&
    r.renderDuration === proof.output / fps && source.duration === proof.output / fps, changed);
  const start = frames(clip.startTime, fps, changed);
  const offset = frames(clip.sourceOffset, fps, changed);
  const length = frames(clip.duration, fps, changed);
  // A new cut may only restart the sampling pattern on an exact camera
  // boundary. Use the verified integer ratio even for e.g. 1/3 speed.
  requirePicture(length && offset + length <= proof.output &&
    (offset * proof.input) % proof.output === 0 && (length * proof.input) % proof.output === 0, changed);
  return {...clip, sourceId: camera.id, startTime: start / fps, duration: length / fps,
    sourceOffset: (proof.offset + offset * proof.input / proof.output) / fps};
}

export function pictureSpeedReport(cuts: CutTimeline) {
  const media = new Map(cuts.media.map(m => [m.key, m]));
  return cuts.tracks.filter(t => t.kind === 'Video').flatMap(t =>
    t.clips.filter(c => c.speed !== undefined).map(c => ({
      track: t.name, clip: c.name, speed: c.speed!, startTime: c.startTime, mediaKey: c.mediaKey,
      ...pictureWindow(c, media.get(c.mediaKey)!, cuts.frameRate),
    })));
}
