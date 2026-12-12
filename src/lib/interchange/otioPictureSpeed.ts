import type {TimelineProject, VideoClip, VideoSource} from '../../types/audio';
import {mediaJob} from '../mediaJob';
import {isIOSApp, isTauri} from '../native';
import {videoSources} from '../videoEditing';
import type {CutItem, CutMedia, CutTimeline} from './model';
import type {PreparedSpeed} from './otioSpeed';

function requirePicture(ok: unknown, key = 'otio.pictureSpeedGrid'): asserts ok {
  if (!ok) throw new Error(key);
}

// The native FFmpeg operation verifies each timestamp from frame zero
// through this half-open source window before selecting every nth frame.
export function pictureWindow(clip: CutItem, media: CutMedia, fps?: number) {
  const speed = clip.speed;
  requirePicture(fps && [24, 25, 30].includes(fps) && media.kind === 'Video' && media.sourceRate === fps &&
    speed !== undefined && [1, 2, 3, 4].includes(speed) && !clip.linkGroup && !clip.dissolve);
  function frames(seconds: number) {
    const n = seconds * fps!;
    requirePicture(n >= 0 && Number.isSafeInteger(Math.round(n)) && Math.abs(n - Math.round(n)) <= 1e-7);
    return Math.round(n);
  }
  frames(clip.startTime);
  const offset = frames(clip.sourceOffset);
  const output = frames(clip.duration);
  const input = output * speed;
  requirePicture(output && offset + input <= 3600 && media.duration !== undefined &&
    Number.isFinite(media.duration) && offset + input <= media.duration * fps + 1e-7);
  return {frameRate: fps, offset, input, output};
}

type PictureEvidence = {
  path: string; camera: string; cameraId: string; duration: number; fps: number;
  speed: number; sourceOffset: number; sourceStart?: number; output: number;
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
    const {offset, input, output, frameRate} = pictureWindow(clip, ref, edit.frameRate);
    const camera = cameras.get(bindings.get(clip.mediaKey) ?? '');
    requirePicture(camera?.path && Number.isFinite(camera.duration) && offset + input <= camera.duration * frameRate + 1e-7 &&
      (!camera.frameRate || camera.frameRate === frameRate), 'otio.pictureSpeedMedia');
    total += offset + input;
    requirePicture(total <= 14400, 'otio.pictureSpeedLimit');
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
      fps: frameRate, speed: rate, sourceOffset: settings.offset, sourceStart, output: duration});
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
    r.original.offset === proof.sourceOffset && r.original.duration === Math.round(proof.output * fps) * proof.speed / fps &&
    r.rate === proof.speed && !r.reverse && !r.preservePitch && r.semitones === 0 && !clip.linkGroup &&
    !clip.multicam && clip.transition === 'cut' && !clip.transitionDuration && clip.sourceOffset === 0 &&
    clip.sourceClock?.sourceId === camera.id && clip.sourceClock.sourceRate === fps &&
    clip.sourceClock.sourceStart === proof.sourceStart && fps === proof.fps && source.frameRate === fps &&
    r.renderDuration === proof.output && clip.duration === proof.output && source.duration === proof.output,
    'otio.pictureSpeedChanged');
  return {...clip, sourceId: camera.id, sourceOffset: r.original.offset};
}

export function pictureSpeedReport(cuts: CutTimeline) {
  const media = new Map(cuts.media.map(m => [m.key, m]));
  return cuts.tracks.filter(t => t.kind === 'Video').flatMap(t =>
    t.clips.filter(c => c.speed !== undefined).map(c => ({
      track: t.name, clip: c.name, speed: c.speed!, startTime: c.startTime, mediaKey: c.mediaKey,
      ...pictureWindow(c, media.get(c.mediaKey)!, cuts.frameRate),
    })));
}
