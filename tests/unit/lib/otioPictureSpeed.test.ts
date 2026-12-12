import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {assembleCutImport, assembleTimedCutImport, type CutReview} from '../../../src/lib/interchange/stageMedia';
import {pictureSpeedReport} from '../../../src/lib/interchange/otioPictureSpeed';
import {speedReport, verifySpeedExport} from '../../../src/lib/interchange/otioSpeed';
import {cutInterchange, writeOtio} from '../../../src/lib/cutInterchange';
import {serializeProject, deserializeProject} from '../../../src/lib/projectFile';
import {splitClips, trimClips} from '../../../src/lib/projectEdits';
import {applyRetime, planRetime} from '../../../src/lib/clipRetime';
import {withFrameRate} from '../../../src/lib/interchange/projectClock';

const invoke = vi.fn();
beforeEach(() => {
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === 'cancel_media_job') return true;
    expect(command).toBe('otio_picture_assets');
    return args.existing ?? args.requests.map((_: unknown, i: number) => i ? '/second.mp4' : '/render.mp4');
  });
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
});
afterEach(() => vi.unstubAllGlobals());
const fps = 25;
const rt = (value: number, rate = fps) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
const range = (start: number, length: number, rate = fps) =>
  ({OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start, rate), duration: rt(length, rate)});
const origin = 7200 * fps;
function clip(speed = 2) {
  return {OTIO_SCHEMA: 'Clip.1', name: 'Camera', source_range: range(origin + 5, 8),
    effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: speed}],
    media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///unselected.avi',
      available_range: range(origin, 100)}};
}
const freezeEffect = {OTIO_SCHEMA: 'FreezeFrame.1', name: '', effect_name: 'FreezeFrame',
  metadata: {}, enabled: true, time_scalar: 0};
const freeze = (offset = 99, length = 9) =>
  ({...clip(), source_range: range(origin + offset, length), effects: [freezeEffect]});
function read(body: unknown[] = [clip()], rate = fps) {
  return readOtio(JSON.stringify({OTIO_SCHEMA: 'Timeline.1', global_start_time: rt(3600 * rate, rate),
    tracks: {OTIO_SCHEMA: 'Stack.1', children: [
      {OTIO_SCHEMA: 'Track.1', name: 'Rushes', kind: 'Video',
        children: [{OTIO_SCHEMA: 'Gap.1', source_range: range(0, 4)}, ...body]},
    ]}}));
}
// Leave one extra camera frame beyond the supported prefix to distinguish
// the decode budget from the available_range check.
const cameraFrames = 216001;
function longShot(offset: number, length: number, speed: number) {
  const item = speed === 0 ? freeze() : clip(speed);
  return {...item, source_range: range(origin + offset, length),
    media_reference: {...item.media_reference, available_range: range(origin, cameraFrames)}};
}
function review(cuts = read(), duration = 4): CutReview {
  return {cuts, project: {id: 'p', name: 'Review', duration: 0, sampleRate: 48000, frameRate: fps,
    masterEffects: [], tracks: []}, sources: new Map(), bindings: new Map(),
    staged: new Map([['media-0', {kind: 'Video', info: {path: '/chosen.avi', has_video: true,
      channels: 0, sample_rate: 0, duration}}]])};
}
const apply = (input = review(), signal = new AbortController().signal) =>
  assembleTimedCutImport(input, false, true, signal);

function endCut(rate: number, available = 164) {
  const first = Math.round(7200 * rate);
  const drop = rate === 30000/1001 || rate === 60000/1001;
  const shot = {...clip(.5), source_range: range(first + 160, 8, rate),
    media_reference: {...clip().media_reference, available_range: range(first, available, rate),
      metadata: {crispaudio: {drop_frame: drop}}}};
  return readOtio(JSON.stringify({OTIO_SCHEMA: 'Timeline.1', global_start_time: rt(Math.round(3600 * rate), rate),
    metadata: {crispaudio: {drop_frame: drop}}, tracks: {OTIO_SCHEMA: 'Stack.1', children: [
      {OTIO_SCHEMA: 'Track.1', name: 'Camera', kind: 'Video',
        children: [{OTIO_SCHEMA: 'Gap.1', source_range: range(0, 3, rate)}, shot]},
    ]}}));
}

it.each([[23.976, 24000/1001], [24, 24], [25, 25], [29.97, 30000/1001],
  [30, 30], [50, 50], [59.94, 60000/1001], [60, 60]])(
  'uses the exact %s menu clock through an EOF split and both editable returns', async (label, rate) => {
    const input = review(endCut(rate));
    input.project = withFrameRate(input.project, label);
    const probed = Number((164/rate).toFixed(6));
    input.staged.set('media-0', {kind: 'Video', info: {path: '/chosen.avi', has_video: true,
      channels: 0, sample_rate: 0, duration: probed}});
    const {project, sources} = await apply(input);
    expect(invoke.mock.calls[0][1].requests[0].settings).toMatchObject({rate: .5, frameRate: rate, offset: 160/rate, duration: 4/rate});
    expect(project.video!.duration).toBe(probed);
    const id = project.video!.clips![0].id;
    const split = splitClips(project, [id], 7/rate);
    const loaded = await deserializeProject(serializeProject(split, sources), {} as AudioContext);
    expect(invoke).toHaveBeenCalledTimes(1);
    await verifySpeedExport(loaded.project, loaded.sources, new AbortController().signal);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][1].requests).toEqual(invoke.mock.calls[0][1].requests);
    expect(invoke.mock.calls[1][1].existing).toEqual(['/render.mp4']);
    for (const schema of ['Clip.1', 'Clip.2'] as const) {
      const {document} = cutInterchange(loaded.project, loaded.sources, schema, 'en', true);
      const returned = readOtio(JSON.stringify(document));
      expect(returned.frameRate).toBe(rate);
      expect(returned.dropFrame).toBe(input.cuts.dropFrame);
      expect(returned.media[0]).toMatchObject({duration: 164/rate, sourceRate: rate,
        sourceStart: input.cuts.media[0].sourceStart, sourceDropFrame: input.cuts.media[0].sourceDropFrame});
      expect(pictureSpeedReport(returned)).toMatchObject([
        {input: 2, output: 4, offset: 160, frameRate: rate},
        {input: 2, output: 4, offset: 162, frameRate: rate},
      ]);
    }
  });

it('distinguishes probe rounding from a short file, a short OTIO range and a rounded clock', async () => {
  const rate = 30000/1001;
  const input = review(endCut(rate));
  input.project.frameRate = rate;
  input.staged.set('media-0', {kind: 'Video', info: {path: '/short.avi', has_video: true,
    channels: 0, sample_rate: 0, duration: 164/rate - 2e-6}});
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedMedia');
  expect(() => endCut(rate, 164 - rate * .3e-6)).toThrow(/outside/);
  for (const rounded of [23.976, 29.97, 59.94, 48, 120]) expect(() => endCut(rounded)).toThrow(/fps/);
  expect(invoke).not.toHaveBeenCalled();
});

it('reviews independent frame counts, derives from the chosen camera and can restore the whole source window', async () => {
  const input = review();
  expect(speedReport(input.cuts)).toEqual([]);
  expect(pictureSpeedReport(input.cuts)).toMatchObject([
    {speed: 2, startTime: 4/fps, offset: 5, input: 16, output: 8, frameRate: fps}]);
  expect(() => assembleCutImport(input, false)).toThrow('otio.pictureSpeedMedia');
  expect((await assembleTimedCutImport(input, true, true, new AbortController().signal)).project.video).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();
  const {project, sources} = await apply(input);
  expect(invoke).toHaveBeenCalledWith('otio_picture_assets', expect.objectContaining({
    requests: [expect.objectContaining({path: '/chosen.avi', cameraDuration: 4, sourceStart: 7200,
      settings: {offset: 5/fps, duration: 16/fps, rate: 2, frameRate: fps, video: true,
        otioPicture: true, reverse: false, semitones: 0, preservePitch: false}})],
  }), undefined);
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
  project.video!.clips![0].duration += 1/fps;
  expect(native).toThrow('otio.pictureSpeedChanged');
});

it.each([.25, .5, .75, 1.25, 1.5, 2.5, 3.75])('renders and returns an exact %d× window', async speed => {
  // Ending at EOF is valid even if the output is longer than the recording left.
  const item = {...clip(speed), source_range: range(origin + 100 - 8*speed, 8)};
  const input = review(read([item]));
  const {project, sources} = await apply(input);
  expect(invoke.mock.calls[0][1].requests[0].settings).toMatchObject({rate: speed, duration: 8*speed/fps,
    offset: (100 - 8*speed)/fps});
  expect(project.video!.clips![0].duration).toBe(8/fps);
  await verifySpeedExport(project, sources, new AbortController().signal);
  for (const schema of ['Clip.1', 'Clip.2'] as const) {
    const {document} = cutInterchange(project, sources, schema, 'en', true);
    const returned = readOtio(JSON.stringify(document));
    expect(pictureSpeedReport(returned)).toEqual(pictureSpeedReport(input.cuts));
  }
});

it.each([.25, .75, 1.5, 2])('maps split halves at %d× back to the same camera frames', async speed => {
  const {project, sources} = await apply(review(read([clip(speed)])));
  const split = splitClips(project, [project.video!.clips![0].id], 8/fps);
  await verifySpeedExport(split, sources, new AbortController().signal);
  for (const schema of ['Clip.1', 'Clip.2'] as const) {
    const edit = cutInterchange(split, sources, schema, 'en', true);
    expect(pictureSpeedReport(readOtio(JSON.stringify(edit.document)))).toMatchObject([
      {startTime: 4/fps, offset: 5, input: speed*4, output: 4, speed},
      {startTime: 8/fps, offset: 5 + speed*4, input: speed*4, output: 4, speed},
    ]);
  }
});

it('keeps the final camera frame through trim, split, reopen and both editable returns', async () => {
  const input = review(read([freeze()]));
  expect(pictureSpeedReport(input.cuts)).toMatchObject([{offset: 99, input: 1, output: 9, speed: 0}]);
  expect(() => assembleCutImport(input, false)).toThrow('otio.pictureSpeedMedia');
  const {project, sources} = await apply(input);
  const requests = invoke.mock.calls[0][1].requests;
  expect(requests).toMatchObject([{path: '/chosen.avi', sourceStart: 7200,
    settings: {otioPicture: true, video: true, frameRate: fps, offset: 99/fps, duration: 1/fps,
      rate: 0, freezeFrames: 9, reverse: false, preservePitch: false, semitones: 0}}]);
  const item = project.video!.clips![0];
  expect(item.retime).toMatchObject({rate: 0, renderDuration: 9/fps,
    original: {offset: 99/fps, duration: 1/fps}});
  const trimmed = trimClips(project, [item.id], 'left', 2/fps, sources);
  const split = splitClips(trimmed, [item.id], 9/fps);
  const loaded = await deserializeProject(serializeProject(split, sources), {} as AudioContext);
  const edit = loaded.project;
  expect(() => cutInterchange(edit, loaded.sources, 'Clip.2', 'en', true)).toThrow('otio.pictureSpeedChanged');
  const flat = JSON.stringify(cutInterchange(edit, loaded.sources).document);
  expect(flat).not.toMatch(/FreezeFrame|LinearTimeWarp|chosen\.avi/);
  expect(readOtio(flat).media[0].url).toBe('file:///render.mp4');
  await verifySpeedExport(edit, loaded.sources, new AbortController().signal);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.calls[1][1]).toMatchObject({requests, existing: ['/render.mp4']});
  for (const schema of ['Clip.1', 'Clip.2'] as const) {
    const {document} = cutInterchange(edit, loaded.sources, schema, 'en', true);
    const returned = readOtio(JSON.stringify(document));
    expect(returned.media[0]).toMatchObject({sourceStart: 7200, url: 'file:///chosen.avi'});
    expect(pictureSpeedReport(returned)).toMatchObject([
      {speed: 0, offset: 99, input: 1, output: 3, startTime: 6/fps},
      {speed: 0, offset: 99, input: 1, output: 4, startTime: 9/fps},
    ]);
  }
});

it('distinguishes a one-frame freeze from the same picture at normal speed', async () => {
  const {project, sources} = await apply(review(read([freeze(5, 1), clip(1)])));
  const out = JSON.parse(JSON.stringify(cutInterchange(project, sources, 'Clip.2', 'en', true).document));
  expect(out.metadata.crispaudio).toMatchObject({picture_speed_clips: 2, picture_freeze_clips: 1});
  const [, held, moving] = out.tracks.children[0].children;
  expect(held.effects).toEqual([freezeEffect]);
  expect(moving.effects[0].OTIO_SCHEMA).toBe('LinearTimeWarp.1');
  expect(pictureSpeedReport(readOtio(JSON.stringify(out)))).toMatchObject([
    {speed: 0, input: 1, output: 1}, {speed: 1, input: 8, output: 8},
  ]);
  held.effects = moving.effects;
  expect(() => readOtio(JSON.stringify(out))).toThrow(/freeze/i);
  // Identical frame counts do not authorize changing an existing render's recipe.
  project.video!.clips![0].retime!.rate = 1;
  expect(() => cutInterchange(project, sources, 'Clip.2', 'en', true)).toThrow('otio.pictureSpeedChanged');
});

it('requires a single explicit picture freeze and one complete source frame within budget', async () => {
  for (const change of [
    {enabled: false}, {time_scalar: undefined}, {time_scalar: '0'}, {time_scalar: 1},
    {effect_name: 'LinearTimeWarp'}, {OTIO_SCHEMA: 'LinearTimeWarp.1', effect_name: 'LinearTimeWarp'},
    {metadata: {speed_map: [0, 1]}}, {keyframes: [1, 2]},
  ]) expect(() => read([{...freeze(), effects: [{...freezeEffect, ...change}]}])).toThrow();
  for (const item of [
    {...freeze(), effects: [freezeEffect, clip().effects[0]]},
    {...freeze(), metadata: {crispaudio: {link_group: 'av'}}},
    {...freeze(), source_range: null}, freeze(100), freeze(4.5), freeze(0, 1.5), freeze(0, 3601),
  ]) expect(() => read([item])).toThrow();
  const longest = freeze(0, 3600);
  expect(pictureSpeedReport(read(Array(4).fill(longest)))).toHaveLength(4);
  expect(() => read(Array(5).fill(longest))).toThrow(/import limits/);
  const input = review(read([freeze()]));
  input.staged.set('media-0', {kind: 'Video', info: {path: '/short.avi', has_video: true,
    channels: 0, sample_rate: 0, duration: 99/fps}});
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedMedia');
  expect(invoke).not.toHaveBeenCalled();
});

it('permits a true one-third ratio and a matching trim without approximating the source edge', async () => {
  const {project, sources} = await apply(review(read([{...clip(1/3), source_range: range(origin + 5, 9)}])));
  const id = project.video!.clips![0].id;
  const trimmed = trimClips(project, [id], 'left', 6/fps, sources);
  const edit = cutInterchange(trimmed, sources, 'Clip.2', 'en', true);
  expect(pictureSpeedReport(readOtio(JSON.stringify(edit.document)))).toMatchObject([
    {startTime: 10/fps, offset: 7, input: 1, output: 3, speed: 1/3},
  ]);
});

it('keeps rendered export when a trim would restart on a fractional camera frame', async () => {
  const {project, sources} = await apply(review(read([clip(.5)])));
  const clipId = project.video!.clips![0].id;
  const left = trimClips(project, [clipId], 'left', 1/fps, sources);
  // The first two edits have a fractional first frame, even the second one
  // whose total span maps to exactly three source frames.
  for (const edit of [left, trimClips(left, [clipId], 'right', -1/fps, sources),
    trimClips(project, [clipId], 'right', -1/fps, sources)]) {
    await expect(verifySpeedExport(edit, sources, new AbortController().signal)).rejects.toThrow('otio.pictureSpeedChanged');
    expect(() => cutInterchange(edit, sources, 'Clip.1', 'en', true)).toThrow('otio.pictureSpeedChanged');
    expect(JSON.stringify(cutInterchange(edit, sources).document)).toContain('render.mp4');
  }
});

it('bounds slow-motion output per clip and across the entire edit before rendering', async () => {
  const slow = {...clip(.25), source_range: range(origin, 3600),
    media_reference: {...clip().media_reference, available_range: range(origin, 1000)}};
  expect(() => read([{...slow, source_range: range(origin, 3604)}])).toThrow(/3,600/);
  const cuts = read(Array(4).fill(slow));
  expect(pictureSpeedReport(cuts)).toHaveLength(4);
  expect(() => read(Array(5).fill(slow))).toThrow(/import limits/);
  const clips = cuts.tracks[0].clips;
  clips.push({...clips[0], startTime: cuts.duration});
  expect(() => writeOtio(cuts, 'Clip.2', 'en')).toThrow('otio.pictureSpeedLimit');
  const input = review(cuts);
  input.staged.set('media-0', {kind: 'Video', info: {path: '/long.avi', has_video: true,
    channels: 0, sample_rate: 0, duration: 40}});
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedLimit');
  expect(invoke).not.toHaveBeenCalled();
});

it('returns late motion and a hold after trimming and reopening at the camera prefix limit', async () => {
  const cuts = read([longShot(212400, 1800, 2), longShot(215999, 9, 0)]);
  const {project, sources} = await apply(review(cuts, cameraFrames/fps));
  const requests = invoke.mock.calls[0][1].requests;
  expect(requests).toMatchObject([
    {sourceStart: 7200, settings: {offset: 212400/fps, duration: 3600/fps, rate: 2}},
    {sourceStart: 7200, settings: {offset: 215999/fps, duration: 1/fps, rate: 0, freezeFrames: 9}},
  ]);
  const [motion, hold] = project.video!.clips!;
  const left = trimClips(project, [motion.id], 'left', 2/fps, sources);
  const trimmed = trimClips(left, [hold.id], 'left', 3/fps, sources);
  const loaded = await deserializeProject(serializeProject(trimmed, sources), {} as AudioContext);
  await verifySpeedExport(loaded.project, loaded.sources, new AbortController().signal);
  expect(invoke.mock.calls[1][1]).toMatchObject({requests, existing: ['/render.mp4', '/second.mp4']});
  for (const schema of ['Clip.1', 'Clip.2'] as const) {
    const {document} = cutInterchange(loaded.project, loaded.sources, schema, 'en', true);
    const returned = readOtio(JSON.stringify(document));
    expect(returned.media[0]).toMatchObject({duration: cameraFrames/fps, sourceStart: 7200});
    expect(pictureSpeedReport(returned)).toMatchObject([
      {offset: 212404, input: 3596, output: 1798, speed: 2},
      {offset: 215999, input: 1, output: 6, speed: 0},
    ]);
  }
});

it('bounds camera position independently of input, output and media length', () => {
  expect(pictureSpeedReport(read([longShot(3590, 8, 2)]))).toMatchObject([{offset: 3590, input: 16}]);
  for (const shot of [
    longShot(215985, 8, 2), longShot(216000, 1, 0),
    longShot(0, 1800, 3601/1800), longShot(0, 3601, 1800/3601),
  ]) expect(() => read([shot])).toThrow(/3,600/);
});

it('charges the longer side of each cut and each repeated camera prefix before rendering', async () => {
  const fast = longShot(0, 1800, 2);
  const held = longShot(0, 3600, 0);
  const late = longShot(215999, 1, 0);
  const extra = longShot(0, 1, 0);
  for (const batch of [[fast, held, fast, held], [late, late]]) {
    const cuts = read(batch);
    expect(() => read([...batch, extra])).toThrow(/import limits/);
    const clips = cuts.tracks[0].clips;
    clips.push({...read([extra]).tracks[0].clips[0], startTime: cuts.duration});
    expect(() => writeOtio(cuts, 'Clip.2', 'en')).toThrow('otio.pictureSpeedLimit');
    await expect(apply(review(cuts, cameraFrames/fps))).rejects.toThrow('otio.pictureSpeedLimit');
  }
  expect(invoke).not.toHaveBeenCalled();
});

it('rechecks restored camera windows and cumulative scan cost before native verification', async () => {
  const cuts = read([longShot(212400, 1800, 2), longShot(215998, 1, 0), longShot(0, 1, 0)]);
  invoke.mockResolvedValueOnce(['/motion.mp4', '/hold.mp4', '/first.mp4']);
  const edit = await apply(review(cuts, cameraFrames/fps));
  const {project, sources} = await deserializeProject(serializeProject(edit.project, edit.sources), {} as AudioContext);
  const verify = () => verifySpeedExport(project, sources, new AbortController().signal);
  const [motion, hold] = project.video!.clips!;
  hold.retime!.original.offset = 215999/fps;
  await expect(verify()).rejects.toThrow('otio.pictureSpeedLimit');
  hold.retime!.original.offset = 216000/fps;
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  hold.retime!.original.offset = 215998/fps;
  // Keep the ratio and camera end valid while exceeding the input limit by one.
  motion.retime!.original.offset = 212399/fps;
  motion.retime!.original.duration = 3601/fps;
  motion.retime!.rate = 3601/1800;
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('rejects unsupported clocks, effect shapes, links, subframes and over-budget ranges before render', () => {
  for (const rate of [0, -1, .125, .3, .500000001, 1.6, 4.001]) expect(() => read([clip(rate)])).toThrow();
  for (const change of [
    {source_range: range(origin + .5, 8)}, {source_range: range(origin + 5, 8.1)},
    {source_range: range(origin + 85, 8)}, {metadata: {crispaudio: {link_group: 'av'}}},
    {effects: [clip().effects[0], clip().effects[0]]},
    {media_reference: {...clip().media_reference, available_range: null}},
  ]) expect(() => read([{...clip(), ...change}])).toThrow();
  expect(() => read([clip()], 30)).toThrow();
  const cuts = read();
  cuts.tracks[0].clips[0].speed = .3;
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
  invoke.mockResolvedValueOnce(['/first.mp4']);
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedMedia');
  invoke.mockRejectedValueOnce(new Error('fail'));
  await expect(apply(input)).rejects.toThrow('otio.pictureSpeedMedia');
  const cancel = new AbortController();
  invoke.mockImplementationOnce(() => { cancel.abort(); return Promise.resolve(['/unused.mp4']); });
  await expect(apply(input, cancel.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(input.project.video).toBeUndefined();
  expect(input.sources.size).toBe(0);
});

it('revokes a previous check and leaves the rendered edit available on native failure or cancellation', async () => {
  const edit = await apply();
  const {project, sources} = await deserializeProject(serializeProject(edit.project, edit.sources), {} as AudioContext);
  const verify = (signal = new AbortController().signal) => verifySpeedExport(project, sources, signal);
  const original = () => cutInterchange(project, sources, 'Clip.2', 'en', true);
  expect(original).toThrow('otio.pictureSpeedChanged');
  await verify();
  expect(original).not.toThrow();
  const early = new AbortController();
  early.abort();
  await expect(verify(early.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(original).toThrow('otio.pictureSpeedChanged');
  await verify();
  invoke.mockRejectedValueOnce(new Error('file contents changed'));
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  expect(original).toThrow('otio.pictureSpeedChanged');
  invoke.mockResolvedValueOnce(['/other.mp4']);
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  const cancel = new AbortController();
  invoke.mockImplementationOnce(async () => {
    cancel.abort();
    return ['/render.mp4'];
  });
  await expect(verify(cancel.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(original).toThrow('otio.pictureSpeedChanged');
  expect(JSON.stringify(cutInterchange(project, sources).document)).toContain('/render.mp4');
});

it('refuses conflicting split metadata and ambiguous sources before reading files', async () => {
  const {project, sources} = await apply();
  const split = splitClips(project, [project.video!.clips![0].id], 8/fps);
  const verify = () => verifySpeedExport(split, sources, new AbortController().signal);
  const second = split.video!.clips![1];
  second.sourceClock = {...second.sourceClock!, sourceStart: 0};
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  second.sourceClock = {...split.video!.clips![0].sourceClock!};
  const copy = split.video!.sources![0];
  split.video!.sources!.push({...copy});
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  split.video!.sources!.pop();
  split.video!.sources!.push({...copy, id: 'legacy-video'});
  await expect(verify()).rejects.toThrow('otio.pictureSpeedChanged');
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('verifies both complete originals together and publishes no partial batch', async () => {
  const {project, sources} = await apply(review(read([clip(), clip(.5)])));
  const restored = await deserializeProject(serializeProject(project, sources), {} as AudioContext);
  invoke.mockResolvedValueOnce(['/render.mp4']);
  await expect(verifySpeedExport(restored.project, sources, new AbortController().signal))
    .rejects.toThrow('otio.pictureSpeedChanged');
  expect(invoke.mock.calls[1][1].existing).toEqual(['/render.mp4', '/second.mp4']);
  const video = restored.project.video!;
  const first = {...restored.project, video: {...video, clips: video.clips!.slice(0, 1)}};
  expect(() => cutInterchange(first, sources, 'Clip.2', 'en', true)).toThrow('otio.pictureSpeedChanged');
});

it('round-trips an ordinary final frame after restoring a hold on a rounded NTSC camera', async () => {
  const rate = 30000/1001;
  const input = review(endCut(rate));
  const hold = input.cuts.tracks[0].clips[0];
  hold.speed = 0;
  hold.sourceOffset = 163/rate;
  input.project.frameRate = rate;
  const probed = Number((164/rate).toFixed(6));
  expect(probed).toBeLessThan(164/rate);
  input.staged.set('media-0', {kind: 'Video', info: {path: '/end.avi', has_video: true,
    channels: 0, sample_rate: 0, duration: probed}});
  const {project, sources} = await apply(input);
  const id = project.video!.clips![0].id;
  const plans = planRetime(project, [id], {rate: 1, reverse: false, preservePitch: false, semitones: 0}, sources);
  const restored = applyRetime(project, plans, new Map(), true);
  for (const schema of ['Clip.1', 'Clip.2'] as const) {
    const {document} = cutInterchange(restored, sources, schema);
    const returned = readOtio(JSON.stringify(document));
    expect(returned.media[0].duration).toBe(164/rate);
    expect(pictureSpeedReport(returned)).toEqual([]);
    expect(returned.tracks[0].clips[0]).toMatchObject({sourceOffset: 163/rate, duration: 1/rate});
  }
  expect(restored.video!.duration).toBe(probed);
  // A larger discrepancy is not FFprobe rounding. The reader still refuses it.
  const short = {...restored, video: {...restored.video!, duration: 164/rate - 2e-6}};
  const {document} = cutInterchange(short, sources);
  expect(() => readOtio(JSON.stringify(document))).toThrow(/outside/);
});
