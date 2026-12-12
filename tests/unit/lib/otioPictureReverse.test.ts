import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {readOtio, OtioReverseAnchorRequired, OtioReverseRangeError, type OtioReverseAnchor} from '../../../src/lib/interchange/readOtio';
import {assembleTimedCutImport, type CutReview} from '../../../src/lib/interchange/stageMedia';
import {pictureSpeedReport} from '../../../src/lib/interchange/otioPictureSpeed';
import {verifySpeedExport} from '../../../src/lib/interchange/otioSpeed';
import {cutInterchange, writeOtio} from '../../../src/lib/cutInterchange';
import {serializeProject, deserializeProject} from '../../../src/lib/projectFile';
import {splitClips, trimClips} from '../../../src/lib/projectEdits';
import {applyRetime, planRetime} from '../../../src/lib/clipRetime';

const invoke = vi.fn();
beforeEach(() => {
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === 'cancel_media_job') return true;
    expect(command).toBe('otio_picture_assets');
    return args.existing ?? args.requests.map((_: unknown, i: number) => '/reverse-' + i + '.mp4');
  });
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
});
afterEach(() => vi.unstubAllGlobals());

function document(rate = 25, start = 12, length = 8, available = 100, speed = -1) {
  const origin = Math.round(7200 * rate);
  const rt = (value: number) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
  const range = (first: number, count: number) => ({OTIO_SCHEMA: 'TimeRange.1', start_time: rt(first), duration: rt(count)});
  return {OTIO_SCHEMA: 'Timeline.1', name: 'Reverse', global_start_time: rt(Math.round(3600 * rate)),
    metadata: {crispaudio: {} as Record<string, unknown>},
    tracks: {OTIO_SCHEMA: 'Stack.1', children: [{OTIO_SCHEMA: 'Track.1', kind: 'Video', name: 'Camera', children: [
      {OTIO_SCHEMA: 'Gap.1', source_range: range(0, 3)},
      {OTIO_SCHEMA: 'Clip.1', name: 'Reverse', source_range: range(origin + start, length),
        effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: speed}],
        media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///camera.avi', available_range: range(origin, available)}},
    ]}]}};
}
function version(doc: ReturnType<typeof document>, schema: 'Clip.1' | 'Clip.2') {
  if (schema === 'Clip.1') return doc;
  return {...doc, tracks: {...doc.tracks, children: doc.tracks.children.map(track => ({...track,
    children: track.children.map(clip => {
      if (!clip.media_reference) return clip;
      const {media_reference, ...rest} = clip;
      return {...rest, OTIO_SCHEMA: 'Clip.2', active_media_reference_key: 'camera',
        media_references: {camera: media_reference}};
    }),
  }))}};
}
const read = (doc = document(), anchor?: OtioReverseAnchor, schema: 'Clip.1' | 'Clip.2' = 'Clip.1') =>
  readOtio(JSON.stringify(version(doc, schema)), 'en', undefined, anchor);
function review(cuts = read(document(), 'first-displayed-frame'), duration = 4): CutReview {
  return {cuts, project: {id: 'p', name: 'Review', duration: 0, sampleRate: 48000, frameRate: cuts.frameRate,
    masterEffects: [], tracks: []}, sources: new Map(), bindings: new Map(),
    staged: new Map([['media-0', {kind: 'Video', info: {path: '/camera.avi', has_video: true,
      channels: 0, sample_rate: 0, duration}}]])};
}
const apply = (input = review(), signal = new AbortController().signal) => assembleTimedCutImport(input, false, true, signal);

it('requires an explicit interpretation and shows the different camera ranges for both conventions', () => {
  expect(() => read()).toThrow(OtioReverseAnchorRequired);
  const first = read(document(), 'first-displayed-frame');
  const range = read(document(), 'range-start');
  expect(first.pictureReverseAnchor).toBe('first-displayed-frame');
  expect(range.pictureReverseAnchor).toBe('range-start');
  expect(pictureSpeedReport(first)).toMatchObject([{speed: -1, offset: 5, input: 8, output: 8, firstFrame: 12, lastFrame: 5}]);
  expect(pictureSpeedReport(range)).toMatchObject([{speed: -1, offset: 12, input: 8, output: 8, firstFrame: 19, lastFrame: 12}]);
  expect(pictureSpeedReport(first)).toEqual(pictureSpeedReport(read(document(25, 5), 'range-start')));
  expect(invoke).not.toHaveBeenCalled();
});

it('rejects underflow, overflow, subframes and unsupported negative scalars without choosing another convention', () => {
  expect(() => read(document(25, 3), 'first-displayed-frame')).toThrow(/outside/);
  expect(() => read(document(25, 99), 'range-start')).toThrow(/outside/);
  expect(read(document(25, 3), 'range-start').tracks[0].clips[0].sourceOffset).toBe(3/25);
  expect(read(document(25, 99), 'first-displayed-frame').tracks[0].clips[0].sourceOffset).toBe(92/25);
  expect(() => read(document(25, 215999, 8, 216100), 'range-start')).toThrow(OtioReverseRangeError);
  expect(pictureSpeedReport(read(document(25, 215999, 8, 216100), 'first-displayed-frame')))
    .toMatchObject([{offset: 215992, firstFrame: 215999, lastFrame: 215992}]);
  const repeated = document(25, 143999, 8, 216001);
  const shot = repeated.tracks.children[0].children[1];
  repeated.tracks.children[0].children.push({...shot}, {...shot});
  expect(() => read(repeated, 'range-start')).toThrow(OtioReverseRangeError);
  expect(pictureSpeedReport(read(repeated, 'first-displayed-frame'))).toHaveLength(3);
  for (const [start, length] of [[12.5, 8], [12, 8.5], [3599, 3601], [216000, 1]]) {
    expect(() => read(document(25, start, length, 216001), 'first-displayed-frame')).toThrow();
  }
  for (const scalar of [-4.000000001, -.249999999, -5]) {
    const doc = document();
    doc.tracks.children[0].children[1].effects![0].time_scalar = scalar;
    expect(() => read(doc, 'range-start')).toThrow(/constant speed/);
  }
  expect(() => read(document(25, 12, 8, 100, -1.000000001), 'range-start')).toThrow(/whole frames/);
  const sound = document();
  sound.tracks.children[0].kind = 'Audio';
  expect(() => read(sound, 'range-start')).toThrow(/constant speed/);
  expect(() => readOtio(JSON.stringify(document()), 'en', new Map())).toThrow('otio.otiozAudio');
  expect(invoke).not.toHaveBeenCalled();
});

it('requires a valid marker/count pair and rejects conflicting or stripped reverse metadata', () => {
  for (const metadata of [
    {picture_reverse_anchor: 'first-displayed-frame'}, {picture_reverse_clips: 1},
    {picture_reverse_anchor: 'guess', picture_reverse_clips: 1},
    ...[0, -1, 1.5, '1'].map(picture_reverse_clips => ({picture_reverse_anchor: 'range-start', picture_reverse_clips})),
  ]) {
    const doc = document();
    doc.metadata.crispaudio = metadata;
    expect(() => read(doc)).toThrow(/reverse picture convention/);
    expect(() => read(doc, 'range-start')).not.toThrow(OtioReverseAnchorRequired);
  }
  const doc = document();
  doc.metadata.crispaudio = {picture_reverse_anchor: 'first-displayed-frame', picture_reverse_clips: 1};
  expect(read(doc).pictureReverseAnchor).toBe('first-displayed-frame');
  expect(() => read(doc, 'range-start')).toThrow(/conflicting/);
  doc.metadata.crispaudio.picture_reverse_clips = 2;
  expect(() => read(doc)).toThrow(/number of reverse/);
  doc.metadata.crispaudio.picture_reverse_clips = 1;
  doc.tracks.children[0].children[1].effects![0].time_scalar = 1;
  expect(() => read(doc)).toThrow(/number of reverse/);
});

it.each([24000/1001, 24, 25, 30000/1001, 30, 50, 60000/1001, 60])(
  'keeps reverse frames through trims, a split, reopening and both returns at %s fps', async fps => {
    const input = review(read(document(fps, 163, 8, 164), 'first-displayed-frame'), Number((164/fps).toFixed(6)));
    const {project, sources} = await apply(input);
    const request = invoke.mock.calls[0][1].requests;
    expect(request).toMatchObject([{settings: {rate: 1, reverse: true, offset: 156/fps, duration: 8/fps, frameRate: fps}}]);
    const clip = project.video!.clips![0];
    expect(clip.retime).toMatchObject({rate: 1, reverse: true, renderDuration: 8/fps});
    const left = trimClips(project, [clip.id], 'left', 2/fps, sources);
    const trimmed = trimClips(left, [clip.id], 'right', -1/fps, sources);
    const split = splitClips(trimmed, [clip.id], 7/fps);
    const loaded = await deserializeProject(serializeProject(split, sources), {} as AudioContext);
    expect(() => cutInterchange(loaded.project, loaded.sources, 'Clip.1', 'en', true)).toThrow('otio.pictureSpeedChanged');
    await verifySpeedExport(loaded.project, loaded.sources, new AbortController().signal);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][1]).toMatchObject({requests: request, existing: ['/reverse-0.mp4']});
    for (const schema of ['Clip.1', 'Clip.2'] as const) {
      const {document: out} = cutInterchange(loaded.project, loaded.sources, schema, 'en', true);
      expect(out.metadata.crispaudio).toMatchObject({picture_reverse_anchor: 'first-displayed-frame', picture_reverse_clips: 2});
      expect(pictureSpeedReport(readOtio(JSON.stringify(out)))).toMatchObject([
        {speed: -1, offset: 160, input: 2, output: 2, firstFrame: 161, lastFrame: 160},
        {speed: -1, offset: 157, input: 3, output: 3, firstFrame: 159, lastFrame: 157},
      ]);
      expect(out.tracks.children[0].children.filter(c => c.OTIO_SCHEMA !== 'Gap.1').map(c => c.source_range.start_time.value))
        .toEqual([Math.round(7200 * fps) + 161, Math.round(7200 * fps) + 159]);
    }
    const flat = cutInterchange(loaded.project, loaded.sources).document;
    expect(JSON.stringify(flat)).not.toContain('LinearTimeWarp');
    expect(flat.metadata.crispaudio.picture_reverse_anchor).toBeUndefined();
    const plans = planRetime(loaded.project, [clip.id], clip.retime!, loaded.sources);
    const restored = applyRetime(loaded.project, plans, new Map(), true);
    expect(restored.video!.clips![0].sourceOffset).toBeCloseTo(160/fps, 10);
    expect(restored.video!.clips![0].duration).toBeCloseTo(2/fps, 10);
    expect(restored.video!.clips![0].retime).toBeUndefined();
  });

it('canonically writes a chosen interval start and admits the last source frame and one-frame reverse', async () => {
  const cuts = read(document(25, 215992, 8, 216001), 'range-start');
  const written = writeOtio(cuts, 'Clip.2', 'en').document;
  expect(written.metadata.crispaudio.picture_reverse_anchor).toBe('first-displayed-frame');
  expect(pictureSpeedReport(readOtio(JSON.stringify(written)))).toEqual(pictureSpeedReport(cuts));
  const {project, sources} = await apply(review(read(document(25, 215999, 1, 216001), 'first-displayed-frame'), 216001/25));
  expect(invoke.mock.calls[0][1].requests[0].settings).toMatchObject({offset: 215999/25, duration: 1/25, rate: 1, reverse: true});
  expect(pictureSpeedReport(readOtio(JSON.stringify(cutInterchange(project, sources, 'Clip.1', 'en', true).document))))
    .toMatchObject([{firstFrame: 215999, lastFrame: 215999, output: 1}]);
  project.video!.clips![0].retime!.reverse = false;
  expect(() => cutInterchange(project, sources, 'Clip.1', 'en', true)).toThrow('otio.pictureSpeedChanged');
});

it('reports reverse buffer refusal and cancellation without publishing the project', async () => {
  const input = review();
  invoke.mockRejectedValueOnce('OTIO reverse picture buffer limit exceeded');
  await expect(apply(input)).rejects.toThrow('otio.pictureReverseLimit');
  invoke.mockRejectedValueOnce(new Error('OTIO reverse picture needs constant frame dimensions'));
  await expect(apply(input)).rejects.toThrow('otio.pictureReverseDimensions');
  const signal = new AbortController();
  invoke.mockImplementationOnce(() => { signal.abort(); return ['/unused.mp4']; });
  await expect(apply(input, signal.signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(input.project.video).toBeUndefined();
  expect(input.sources.size).toBe(0);
});

const cameraRates = [24000/1001, 24, 25, 30000/1001, 30, 50, 60000/1001, 60];

it.each(cameraRates)('reviews the displayed endpoints of slow and fast reverse in both schemas at %s fps', fps => {
  // Fast reverse can skip the lowest selected camera frame. These expected
  // endpoints are independent of the ascending source range in the document.
  for (const [speed, input, output, firstFrame, lastFrame] of [
    [-.25, 4, 16, 103, 100], [-.5, 8, 16, 107, 100], [-.75, 12, 16, 111, 100],
    [-1.5, 24, 16, 123, 101], [-2, 32, 16, 131, 101], [-3, 48, 16, 147, 102],
    [-4, 64, 16, 163, 103], [-7/5, 7, 5, 106, 101], [-3599/3557, 3599, 3557, 3698, 101],
  ]) {
    for (const schema of ['Clip.1', 'Clip.2'] as const) {
      const high = document(fps, firstFrame, output, 4000, speed);
      const low = document(fps, 100, output, 4000, speed);
      expect(() => read(high, undefined, schema)).toThrow(OtioReverseAnchorRequired);
      const displayed = read(high, 'first-displayed-frame', schema);
      const interval = read(low, 'range-start', schema);
      expect(pictureSpeedReport(displayed)).toEqual(pictureSpeedReport(interval));
      expect(pictureSpeedReport(displayed)).toMatchObject([{speed, offset: 100, input, output, firstFrame, lastFrame}]);
      const written = writeOtio(interval, schema, 'en').document;
      expect(written.metadata.crispaudio).toMatchObject({picture_reverse_anchor: 'first-displayed-frame', picture_reverse_clips: 1});
      expect(written.tracks.children[0].children[1].source_range.start_time.value).toBe(Math.round(7200 * fps) + firstFrame);
      expect(pictureSpeedReport(readOtio(JSON.stringify(written)))).toEqual(pictureSpeedReport(displayed));
    }
  }
  expect(invoke).not.toHaveBeenCalled();
});

it.each(cameraRates)('keeps slow and fast reverse corrections at EOF and the camera cap at %s fps', fps => {
  for (const speed of [-.25, -.5, -1.5, -2, -4]) {
    const input = -speed * 16;
    const doc = document(fps, 215999, 16, 216100, speed);
    expect(() => read(doc, 'range-start')).toThrow(OtioReverseRangeError);
    expect(pictureSpeedReport(read(doc, 'first-displayed-frame')))
      .toMatchObject([{speed, offset: 216000 - input, input, output: 16, firstFrame: 215999}]);
    const eof = document(fps, 163, 16, 164, speed);
    expect(() => read(eof, 'range-start')).toThrow(OtioReverseRangeError);
    expect(pictureSpeedReport(read(eof, 'first-displayed-frame')))
      .toMatchObject([{offset: 164 - input, input, output: 16, firstFrame: 163}]);
    expect(() => read(document(fps, input - 2, 16, 164, speed), 'first-displayed-frame')).toThrow(OtioReverseRangeError);
  }
  for (const speed of [-.25, -.5, -1.5, -2, -4]) {
    const doc = document(fps, 100, 16, 164, speed);
    doc.tracks.children[0].kind = 'Audio';
    expect(() => read(doc, 'range-start')).toThrow(/constant speed/);
  }
  expect(() => read(document(fps, 100, 1, 164, -.25), 'range-start')).toThrow(/whole frames/);
  expect(() => read(document(fps, 100, 3600, 20000, -4), 'range-start')).toThrow(/whole frames/);
  expect(() => read(document(fps, 100, 3601, 10000, -.25), 'range-start')).toThrow(/whole frames/);
  expect(invoke).not.toHaveBeenCalled();
});

it.each(cameraRates)('returns trimmed slow and fast reverse subsequences after split and reopen at %s fps', async fps => {
  const cases = [
    {speed: -.5, first: 115, pieces: [
      {offset: 110, input: 4, output: 8, firstFrame: 113, lastFrame: 110},
      {offset: 104, input: 6, output: 12, firstFrame: 109, lastFrame: 104},
    ]},
    {speed: -1.5, first: 147, pieces: [
      {offset: 130, input: 12, output: 8, firstFrame: 141, lastFrame: 131},
      {offset: 112, input: 18, output: 12, firstFrame: 129, lastFrame: 113},
    ]},
    {speed: -2, first: 163, pieces: [
      {offset: 140, input: 16, output: 8, firstFrame: 155, lastFrame: 141},
      {offset: 116, input: 24, output: 12, firstFrame: 139, lastFrame: 117},
    ]},
  ];
  for (const {speed, first, pieces} of cases) {
    invoke.mockClear();
    const input = review(read(document(fps, first, 32, 164, speed), 'first-displayed-frame'), Number((164/fps).toFixed(6)));
    const {project, sources} = await apply(input);
    const request = invoke.mock.calls[0][1].requests;
    expect(request).toMatchObject([{settings: {rate: -speed, reverse: true, offset: 100/fps,
      duration: (-32 * speed)/fps, frameRate: fps}}]);
    const clip = project.video!.clips![0];
    const left = trimClips(project, [clip.id], 'left', 4/fps, sources);
    const trimmed = trimClips(left, [clip.id], 'right', -8/fps, sources);
    const split = splitClips(trimmed, [clip.id], 15/fps);
    const loaded = await deserializeProject(serializeProject(split, sources), {} as AudioContext);
    expect(() => cutInterchange(loaded.project, loaded.sources, 'Clip.1', 'en', true)).toThrow('otio.pictureSpeedChanged');
    await verifySpeedExport(loaded.project, loaded.sources, new AbortController().signal);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][1]).toMatchObject({requests: request, existing: ['/reverse-0.mp4']});
    for (const schema of ['Clip.1', 'Clip.2'] as const) {
      const {document: out} = cutInterchange(loaded.project, loaded.sources, schema, 'en', true);
      expect(out.metadata.crispaudio).toMatchObject({picture_reverse_anchor: 'first-displayed-frame', picture_reverse_clips: 2});
      expect(pictureSpeedReport(readOtio(JSON.stringify(out)))).toMatchObject(pieces.map(piece => ({speed, ...piece})));
      const clips = out.tracks.children[0].children.filter(c => c.OTIO_SCHEMA !== 'Gap.1');
      expect(clips.map(c => c.source_range.start_time.value)).toEqual(pieces.map(p => Math.round(7200 * fps) + p.firstFrame));
      expect(clips.map(c => 'effects' in c && c.effects?.[0]?.time_scalar)).toEqual([speed, speed]);
    }
    const flat = cutInterchange(loaded.project, loaded.sources).document;
    expect(JSON.stringify(flat)).not.toContain('LinearTimeWarp');
    expect(flat.metadata.crispaudio.picture_reverse_anchor).toBeUndefined();
    const last = loaded.project.video!.clips![1];
    const plans = planRetime(loaded.project, [last.id], last.retime!, loaded.sources);
    const restored = applyRetime(loaded.project, plans, new Map(), true);
    expect(restored.video!.clips![1].sourceOffset).toBeCloseTo(pieces[1].offset/fps, 10);
    expect(restored.video!.clips![1].duration).toBeCloseTo(pieces[1].input/fps, 10);
    expect(restored.video!.clips![1].retime).toBeUndefined();
  }
});

it('keeps rendered export available when a reverse trim or split cannot restart on a whole camera frame', async () => {
  for (const speed of [-.25, -.5, -.75, -1.5]) {
    invoke.mockClear();
    const {project, sources} = await apply(review(read(document(25, 99, 32, 100, speed), 'first-displayed-frame')));
    const clip = project.video!.clips![0];
    const trimmed = trimClips(project, [clip.id], 'left', 1/25, sources);
    const split = splitClips(project, [clip.id], 4/25);
    for (const changed of [trimmed, split]) {
      expect(() => cutInterchange(changed, sources, 'Clip.1', 'en', true)).toThrow('otio.pictureSpeedChanged');
      await expect(verifySpeedExport(changed, sources, new AbortController().signal)).rejects.toThrow('otio.pictureSpeedChanged');
      expect(() => cutInterchange(changed, sources)).not.toThrow();
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  }
});

it('does not accept a negative stored rate or a changed reverse speed as verified project state', async () => {
  const {project, sources} = await apply(review(read(document(25, 99, 16, 100, -2), 'first-displayed-frame')));
  const clip = project.video!.clips![0];
  for (const settings of [{rate: -2, reverse: false}, {rate: 2, reverse: false}, {rate: 1, reverse: true}]) {
    const changed = {...project, video: {...project.video!, clips: [{...clip, retime: {...clip.retime!, ...settings}}]}};
    expect(() => cutInterchange(changed, sources, 'Clip.1', 'en', true)).toThrow('otio.pictureSpeedChanged');
  }
});
