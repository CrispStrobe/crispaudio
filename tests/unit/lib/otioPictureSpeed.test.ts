import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {assembleCutImport, assembleTimedCutImport, type CutReview} from '../../../src/lib/interchange/stageMedia';
import {pictureSpeedReport} from '../../../src/lib/interchange/otioPictureSpeed';
import {speedReport, verifySpeedExport} from '../../../src/lib/interchange/otioSpeed';
import {cutInterchange, writeOtio} from '../../../src/lib/cutInterchange';
import {serializeProject, deserializeProject} from '../../../src/lib/projectFile';
import {applyRetime, planRetime} from '../../../src/lib/clipRetime';

const invoke = vi.fn();
beforeEach(() => {
  invoke.mockReset().mockResolvedValue('/render.mp4');
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
});
afterEach(() => vi.unstubAllGlobals());
const fps = 25;
const rt = (value: number, rate = fps) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
const range = (start: number, length: number) =>
  ({OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start), duration: rt(length)});
const origin = 7200 * fps;
function clip(speed = 2) {
  return {OTIO_SCHEMA: 'Clip.1', name: 'Camera', source_range: range(origin + 5, 8),
    effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: speed}],
    media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///unselected.avi',
      available_range: range(origin, 100)}};
}
function read(body: unknown[] = [clip()], rate = fps) {
  return readOtio(JSON.stringify({OTIO_SCHEMA: 'Timeline.1', global_start_time: rt(3600 * rate, rate),
    tracks: {OTIO_SCHEMA: 'Stack.1', children: [
      {OTIO_SCHEMA: 'Track.1', name: 'Rushes', kind: 'Video',
        children: [{OTIO_SCHEMA: 'Gap.1', source_range: range(0, 4)}, ...body]},
    ]}}));
}
function review(cuts = read()): CutReview {
  return {cuts, project: {id: 'p', name: 'Review', duration: 0, sampleRate: 48000, frameRate: fps,
    masterEffects: [], tracks: []}, sources: new Map(), bindings: new Map(),
    staged: new Map([['media-0', {kind: 'Video', info: {path: '/chosen.avi', has_video: true,
      channels: 0, sample_rate: 0, duration: 4}}]])};
}
const apply = (input = review(), signal = new AbortController().signal) =>
  assembleTimedCutImport(input, false, true, signal);

it('reviews independent frame counts, derives from the chosen camera and can restore the whole source window', async () => {
  const input = review();
  expect(speedReport(input.cuts)).toEqual([]);
  expect(pictureSpeedReport(input.cuts)).toMatchObject([
    {speed: 2, startTime: 4/fps, offset: 5, input: 16, output: 8, frameRate: fps}]);
  expect(() => assembleCutImport(input, false)).toThrow('otio.pictureSpeedMedia');
  expect((await assembleTimedCutImport(input, true, true, new AbortController().signal)).project.video).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();
  const {project, sources} = await apply(input);
  expect(invoke).toHaveBeenCalledWith('retime_media_asset', expect.objectContaining({path: '/chosen.avi',
    settings: {offset: 5/fps, duration: 16/fps, rate: 2, frameRate: fps, video: true,
      otioPicture: true, reverse: false, semitones: 0, preservePitch: false}}), undefined);
  expect(input.project.video).toBeUndefined();
  const item = project.video!.clips![0];
  expect(item).toMatchObject({sourceId: project.video!.sources![0].id, sourceOffset: 0, duration: 8/fps,
    startTime: 4/fps, retime: {rate: 2, original: {offset: 5/fps, duration: 16/fps, path: '/chosen.avi'}}});
  const plans = planRetime(project, [item.id], item.retime!, sources);
  const restored = applyRetime(project, plans, new Map(), true);
  expect(restored.video!.clips![0]).toMatchObject({sourceOffset: 5/fps, duration: 16/fps, sourceId: undefined});
});

it.each(['Clip.1', 'Clip.2'] as const)('keeps the picture warp editable with %s and detects stripped effects', async schema => {
  const {project, sources} = await apply();
  const flat = cutInterchange(project, sources, schema).document;
  expect(JSON.stringify(flat)).not.toMatch(/LinearTimeWarp|chosen\.avi/);
  expect(readOtio(JSON.stringify(flat)).media[0].url).toBe('file:///render.mp4');
  await verifySpeedExport(project, sources, new AbortController().signal);
  const native = () => cutInterchange(project, sources, schema, 'en', true).document;
  const out = JSON.parse(JSON.stringify(native()));
  expect(JSON.stringify(out)).not.toContain('render.mp4');
  const returned = readOtio(JSON.stringify(out));
  expect(returned.media[0]).toMatchObject({sourceStart: 7200, sourceRate: fps, url: 'file:///chosen.avi'});
  expect(returned.tracks[0].clips).toEqual(read().tracks[0].clips);
  out.tracks.children[0].children[1].effects = [];
  expect(() => readOtio(JSON.stringify(out))).toThrow(/number of picture speed/);
  const loaded = await deserializeProject(serializeProject(project, sources), {} as AudioContext);
  expect(loaded.project.video?.clips).toEqual(project.video?.clips);
  expect(() => cutInterchange(loaded.project, sources, schema, 'en', true)).toThrow('otio.pictureSpeedChanged');
  project.video!.path = '/replacement.avi';
  expect(native).toThrow('otio.pictureSpeedChanged');
  project.video!.path = '/chosen.avi';
  project.video!.clips![0].duration /= 2;
  expect(native).toThrow('otio.pictureSpeedChanged');
});

it('rejects unsupported clocks, effect shapes, links, subframes and over-budget ranges before render', () => {
  for (const rate of [0, -1, .5, 1.5, 4.001]) expect(() => read([clip(rate)])).toThrow();
  for (const change of [
    {source_range: range(origin + .5, 8)}, {source_range: range(origin + 5, 8.1)},
    {source_range: range(origin + 85, 8)}, {metadata: {crispaudio: {link_group: 'av'}}},
    {effects: [clip().effects[0], clip().effects[0]]},
    {media_reference: {...clip().media_reference, available_range: null}},
    {source_range: range(origin + 3590, 8), media_reference: {...clip().media_reference,
      available_range: range(origin, 4000)}},
  ]) expect(() => read([{...clip(), ...change}])).toThrow();
  expect(() => read([clip()], 30)).toThrow();
  const cuts = read();
  cuts.tracks[0].clips[0].speed = .5;
  expect(() => writeOtio(cuts, 'Clip.1', 'en')).toThrow('otio.pictureSpeedGrid');
  expect(invoke).not.toHaveBeenCalled();
});

it('rejects a short replacement, frame-rate conflict and missing native backend before the first job', async () => {
  const input = review(read([clip(), {...clip(), source_range: range(origin + 80, 8)}]));
  input.staged.set('media-0', {kind: 'Video', info: {path: '/short.avi', has_video: true, channels: 0,
    sample_rate: 0, duration: 2}});
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedMedia');
  input.project.frameRate = 30;
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedGrid');
  vi.unstubAllGlobals();
  await expect(apply()).rejects.toThrow('otio.pictureSpeedDesktop');
  expect(invoke).not.toHaveBeenCalled();
});

it('never applies a partial picture edit on failure or cancellation', async () => {
  const input = review(read([clip(), clip()]));
  invoke.mockResolvedValueOnce('/first.mp4').mockRejectedValueOnce(new Error('fail'));
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedMedia');
  const cancel = new AbortController();
  invoke.mockImplementationOnce(() => { cancel.abort(); return Promise.resolve('/unused.mp4'); });
  await expect(apply(input, cancel.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(input.project.video).toBeUndefined();
  expect(input.sources.size).toBe(0);
});
