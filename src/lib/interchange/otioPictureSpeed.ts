import type {TimelineProject, VideoClip, VideoSource} from '../../types/audio';
import {mediaJob} from '../mediaJob';
import {isIOSApp, isTauri} from '../native';
import {videoSources} from '../videoEditing';
import type {CutItem, CutMedia, CutTimeline} from './model';
import {maxCameraPrefix, maxPictureSpan, pictureBudget} from './otioPictureLimits';
import {isOtioPictureRate} from './projectClock';
import type {PreparedSpeed} from './otioSpeed';

function requirePicture(ok: unknown, key = 'otio.pictureSpeedGrid'): asserts ok {
  if (!ok) throw new Error(key);
}

const changed = 'otio.pictureSpeedChanged';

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

function matchesSpeed(speed: number, input: number, output: number) {
  const rate = Math.abs(speed);
  return speed === 0 ? input === 1 : rate >= .25 && rate <= 4 && rate === input / output;
}

export function pictureWindow(clip: CutItem, media: CutMedia, fps?: number) {
  const speed = clip.speed;
  requirePicture(fps && isOtioPictureRate(fps) && media.kind === 'Video' && media.sourceRate === fps &&
    speed !== undefined && !clip.linkGroup && !clip.dissolve);
  frames(clip.startTime, fps);
  const offset = frames(clip.sourceOffset, fps);
  const output = frames(clip.duration, fps);
  const input = speed === 0 ? 1 : Math.round(output * Math.abs(speed));
  requirePicture(output && output <= maxPictureSpan && input <= maxPictureSpan &&
    matchesSpeed(speed, input, output) && offset + input <= maxCameraPrefix &&
    media.duration !== undefined && Number.isFinite(media.duration) && offset + input <= media.duration * fps + 1e-7);
  return {frameRate: fps, offset, input, output, speed};
}

type Span = ReturnType<typeof pictureWindow>;
type Origin = Pick<CutMedia, 'sourceStart' | 'sourceDropFrame' | 'reel'>;
function pictureRequest(camera: VideoSource, {frameRate, offset, input, output, speed}: Span, clock: Origin) {
  const settings = {rate: Math.abs(speed), ...(speed === 0 && {freezeFrames: output}),
    reverse: speed < 0, semitones: 0, preservePitch: false,
    frameRate, offset: offset / frameRate, duration: input / frameRate, video: true, otioPicture: true};
  return {path: camera.path, cameraDuration: camera.duration, settings,
    sourceStart: clock.sourceStart, sourceDropFrame: clock.sourceDropFrame, reel: clock.reel};
}
type PictureRequest = ReturnType<typeof pictureRequest>;

// Only a completed native render or a full byte check can supply evidence.
// Project files store the edit and references, never the verification result.
const rendered = new WeakMap<VideoSource, string>();
function identity(source: VideoSource, camera: VideoSource, request: PictureRequest) {
  return JSON.stringify([source.id, source.path, camera.id, request]);
}

async function pictureAssets(requests: PictureRequest[], signal: AbortSignal, existing?: string[]) {
  const error = existing ? changed : 'otio.pictureSpeedMedia';
  try {
    const paths = await mediaJob<string[]>('otio_picture_assets', {requests, existing}, signal);
    signal.throwIfAborted();
    requirePicture(Array.isArray(paths) && paths.length === requests.length && requests.every((request, i) =>
      typeof paths[i] === 'string' && paths[i].trim() && paths[i] !== request.path &&
      (!existing || existing[i] === paths[i])), error);
    return paths;
  } catch (failure) {
    signal.throwIfAborted();
    if (!existing) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (message === 'OTIO reverse picture buffer limit exceeded') throw new Error('otio.pictureReverseLimit', {cause: failure});
      if (message === 'OTIO reverse picture needs constant frame dimensions') throw new Error('otio.pictureReverseDimensions', {cause: failure});
    }
    throw new Error(error, {cause: failure});
  }
}

export async function preparePictureSpeeds(
  edit: CutTimeline, project: TimelineProject, bindings: Map<string, string>,
  prepared: Map<CutItem, PreparedSpeed>, signal: AbortSignal,
) {
  const media = new Map(edit.media.map(m => [m.key, m]));
  const available = videoSources(project.video);
  const cameras = new Map(available.map(s => [s.id, s]));
  const charge = pictureBudget();
  const jobs = edit.tracks.filter(t => t.kind === 'Video').flatMap(track => track.clips.flatMap((clip, i) => {
    if (clip.speed === undefined) return [];
    requirePicture(isTauri() && !isIOSApp(), 'otio.pictureSpeedDesktop');
    requirePicture(!project.video?.locked, 'otio.locked');
    const ref = media.get(clip.mediaKey);
    requirePicture(ref && !track.clips[i + 1]?.dissolve && (!project.frameRate || project.frameRate === edit.frameRate));
    const span = pictureWindow(clip, ref, edit.frameRate);
    const {offset, input, frameRate} = span;
    const camera = cameras.get(bindings.get(clip.mediaKey) ?? '');
    requirePicture(camera?.path && Number.isFinite(camera.duration) &&
      offset + input <= cameraDuration(camera.duration, frameRate) * frameRate + 1e-7 &&
      (!camera.frameRate || camera.frameRate === frameRate), 'otio.pictureSpeedMedia');
    requirePicture(charge(span), 'otio.pictureSpeedLimit');
    return [{clip, camera, span, request: pictureRequest(camera, span, ref)}];
  }));
  if (!jobs.length) return project;
  requirePicture(available.length === cameras.size && available.every(s => typeof s.id === 'string' && s.id), changed);
  requirePicture(jobs.length + prepared.size <= 64, 'otio.speedLimit');
  const video = project.video!;
  const sources = [...(video.sources ?? [])];
  const paths = await pictureAssets(jobs.map(job => job.request), signal);
  signal.throwIfAborted();
  for (const [index, {clip, camera, span, request}] of jobs.entries()) {
    const {frameRate, output} = span;
    const {rate, reverse, offset, duration} = request.settings;
    const id = crypto.randomUUID();
    const source = {id, path: paths[index], name: 'Speed-' + id + '.mp4', frameRate, duration: output / frameRate};
    sources.push(source);
    rendered.set(source, identity(source, camera, request));
    prepared.set(clip, {sourceId: id, retime: {rate, reverse, semitones: 0, preservePitch: false,
      renderDuration: source.duration,
      original: {path: camera.path, ...(camera.id !== 'legacy-video' && {sourceId: camera.id}), offset, duration}}});
  }
  return {...project, video: {...video, sources}};
}

// Reconstruct the whole rendered window independently of any timeline trim.
// Validate the visible edit against the same integer ratio before native I/O.
function pictureReturn(clip: VideoClip, cameras: ReadonlyMap<string, VideoSource>, fps: number) {
  const r = clip.retime;
  const source = cameras.get(clip.sourceId ?? '');
  const camera = cameras.get(r?.original.sourceId ?? 'legacy-video');
  requirePicture(isOtioPictureRate(fps) && r && source?.path && camera?.path &&
    source.path !== camera.path && r.original.path === camera.path && Number.isFinite(camera.duration) &&
    (camera.frameRate === undefined || camera.frameRate === fps) && source.frameRate === fps &&
    r.rate >= 0 && (r.reverse === false || (r.reverse === true && r.rate > 0)) &&
    !r.preservePitch && r.semitones === 0 && !clip.linkGroup && !clip.multicam &&
    clip.transition === 'cut' && !clip.transitionDuration && clip.sourceClock?.sourceId === camera.id &&
    clip.sourceClock.sourceRate === fps && r.renderDuration === source.duration, changed);
  const first = frames(r.original.offset, fps, changed);
  const input = frames(r.original.duration, fps, changed);
  const output = frames(source.duration, fps, changed);
  requirePicture(input && output && output <= maxPictureSpan && input <= maxPictureSpan && first + input <= maxCameraPrefix &&
    first + input <= cameraDuration(camera.duration, fps) * fps + 1e-7 &&
    r.original.offset === first / fps && r.original.duration === input / fps && source.duration === output / fps &&
    matchesSpeed(r.rate, input, output), changed);
  const start = frames(clip.startTime, fps, changed);
  const offset = frames(clip.sourceOffset, fps, changed);
  const length = frames(clip.duration, fps, changed);
  // A split hold still reads the same frame on both sides of the cut.
  // Other effects can restart only on an integral camera boundary.
  const advance = r.rate === 0 ? 0 : input;
  requirePicture(length && offset + length <= output &&
    (offset * advance) % output === 0 && (length * advance) % output === 0, changed);
  const span = {offset: first, input, output, frameRate: fps, speed: r.reverse ? -r.rate : r.rate};
  const request = pictureRequest(camera, span, clip.sourceClock);
  const original = {...clip, sourceId: camera.id, startTime: start / fps, duration: length / fps,
    sourceOffset: (first + (r.reverse ? input - (offset + length) * advance / output
      : offset * advance / output)) / fps};
  return {source, request, span, original, key: identity(source, camera, request)};
}

// Invalidate before the first await, including a cancelled audio replay.
export function clearPictureVerification(project: TimelineProject) {
  for (const source of project.video?.sources ?? []) rendered.delete(source);
}

export async function verifyPictureExport(project: TimelineProject, signal: AbortSignal) {
  const clips = project.video?.clips?.filter(c => c.retime);
  if (!clips?.length) return;
  requirePicture(isTauri() && !isIOSApp(), 'otio.pictureSpeedDesktop');
  const sources = videoSources(project.video);
  const cameras = new Map(sources.map(v => [v.id, v]));
  requirePicture(sources.length === cameras.size && sources.every(s => typeof s.id === 'string' && s.id), changed);
  const pending = new Map<VideoSource, string>();
  const copies = new Map<string, PictureRequest>();
  const charge = pictureBudget();
  for (const clip of clips) {
    const {source, request, span, key} = pictureReturn(clip, cameras, project.frameRate ?? 25);
    requirePicture(!pending.has(source) || pending.get(source) === key, changed);
    pending.set(source, key);
    const previous = copies.get(source.path);
    if (previous) {
      requirePicture(JSON.stringify(previous) === JSON.stringify(request), changed);
      continue;
    }
    requirePicture(charge(span), 'otio.pictureSpeedLimit');
    copies.set(source.path, request);
  }
  await pictureAssets([...copies.values()], signal, [...copies.keys()]);
  signal.throwIfAborted();
  for (const [source, key] of pending) rendered.set(source, key);
}

export function originalPictureClip(clip: VideoClip, cameras: ReadonlyMap<string, VideoSource>, fps: number) {
  const {source, key, original} = pictureReturn(clip, cameras, fps);
  requirePicture(rendered.get(source) === key, changed);
  return original;
}

export function pictureSpeedReport(cuts: CutTimeline) {
  const media = new Map(cuts.media.map(m => [m.key, m]));
  return cuts.tracks.filter(t => t.kind === 'Video').flatMap(t =>
    t.clips.filter(c => c.speed !== undefined).map(c => {
      const span = pictureWindow(c, media.get(c.mediaKey)!, cuts.frameRate);
      return {track: t.name, clip: c.name, startTime: c.startTime, mediaKey: c.mediaKey, ...span,
        ...(span.speed < 0 && {firstFrame: span.offset + span.input - 1,
          lastFrame: span.offset + span.input - 1 - Math.floor((span.output - 1) * span.input / span.output)})};
    }));
}
