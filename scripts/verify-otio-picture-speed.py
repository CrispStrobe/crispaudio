#!/usr/bin/env python3
"""Check OTIO picture frames and corresponding Web Audio pulses independently.

Invoke after npm ci and cargo build --locked --manifest-path media/Cargo.toml.
Requires OpenTimelineIO, Playwright Chromium and FFmpeg with libx264. The
Tauri bridge is simulated. Native renders use the compiled media CLI.
"""
import argparse
import base64
from fractions import Fraction
import json
import os
from pathlib import Path
import runpy
import struct
import subprocess
from tempfile import TemporaryDirectory
from typing import NamedTuple

import opentimelineio as otio
from playwright.sync_api import sync_playwright

common = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))
RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
HZ, WIDTH, LENGTH, PULSE = 48000, 64, 8, 4
CLOCKS = (Fraction(24), Fraction(25), Fraction(30), Fraction(50), Fraction(60),
          Fraction(24000, 1001), Fraction(30000, 1001), Fraction(60000, 1001))
# Freeze the last camera frame, then play the last two at quarter speed.
# During the hold, replay the first microphone pulse at normal speed.
SPEEDS = (1, 2, 3, 4, .5, .75, 1.5, 1.25, 2.5, -1, -.25, -.5, -.75, -1.5, -4, 0, .25)
FREEZE_MIC_PULSE = 7
# Vary the record positions to exercise all five sample phases at 29.97 and 59.94.
GAPS = (1, 1, 1, 1, 6) * 3 + (2, 1)
TOTAL = len(SPEEDS) * LENGTH + sum(GAPS)
# The camera kept running for another 7,200 frames before the final
# two-frame slate. Just those two edits exceed the old 14,400-frame
# prefix budget. Keep the original, shorter microphone recording.
MIC_FRAMES = 256
EXTRA_FRAMES = 7200  # Keep fractional microseconds in the NTSC file duration.
SOURCE = MIC_FRAMES + EXTRA_FRAMES
# Reverse microphone windows use isolated source pulses. The microphone
# keeps playing forwards while the picture repeats or skips descending frames.
TRIMS = (3, 15, 36, 65, 100, 106, 114, 128, 140, 60, 180, 170, 190, 204, 222, SOURCE - 1, SOURCE - 2)
# Every trim and split restarts on a whole camera frame. Keep the original
# pulse at output frame four visible, including the two-sided freeze trim.
TRIM_EDITS = {1.5: (2, 2), -1: (1, 2), -.25: (4, 0), -.5: (2, 2), -.75: (4, 0),
              -1.5: (2, 2), -4: (1, 2), 0: (3, 2), .25: (4, 0)}
SPLIT_EDITS = {-1: 3, -.25: 4, -.5: 2, -.75: 4, -1.5: 2, -4: 3}

# Apply through production code. Supply only the two chosen paths, never
# the file URLs in the timeline. Re-open both schemas and compare the mix.
BRIDGE = """async ({text, alternate, anchor, camera, microphone, duration, fps, frames, samples, trims, splits}) => {
  const {readOtio, OtioReverseAnchorRequired} = await import('/src/lib/interchange/readOtio.ts');
  const {cutInterchange} = await import('/src/lib/cutInterchange.ts');
  const {verifySpeedExport} = await import('/src/lib/interchange/otioSpeed.ts');
  const {assembleTimedCutImport} = await import('/src/lib/interchange/stageMedia.ts');
  const {TimelineEngine} = await import('/src/audio/engine/TimelineEngine.ts');
  const {trimClips, splitClips} = await import('/src/lib/projectEdits.ts');
  const {serializeProject, deserializeProject} = await import('/src/lib/projectFile.ts');
  const known = new Map();
  window.__TAURI_INTERNALS__ = {invoke: async (command, {requests, existing}) => {
    if (command === 'relocate_resource_paths') return {};
    if (command !== 'otio_picture_assets') throw Error(command);
    if (existing) {
      if (existing.length !== requests.length || requests.some((job, i) =>
          known.get(existing[i]) !== JSON.stringify(job))) throw Error('Different camera recipe');
      return existing;
    }
    const paths = [];
    for (const job of requests) {
      const path = await window.derivePicture(job.path, job.settings);
      known.set(path, JSON.stringify(job));
      paths.push(path);
    }
    return paths;
  }};
  const ctx = new OfflineAudioContext(2, 1, 48000);
  const buffer = await ctx.decodeAudioData(Uint8Array.from(atob(samples), c => c.charCodeAt(0)).buffer);
  const original = {id:'mic', name:'Sync', filePath:microphone, buffer, sampleRate:48000,
    channels:2, duration:buffer.duration};
  const signal = new AbortController().signal;
  let choiceRequired = false;
  try { readOtio(text); }
  catch (error) { choiceRequired = error instanceof OtioReverseAnchorRequired; }
  if (!choiceRequired) throw Error('Unmarked reverse must require an explicit convention');
  const chosen = readOtio(text, 'en', undefined, anchor);
  const other = readOtio(alternate, 'en', undefined,
    anchor === 'first-displayed-frame' ? 'range-start' : 'first-displayed-frame');
  if (JSON.stringify(chosen.tracks) !== JSON.stringify(other.tracks) ||
      JSON.stringify(chosen.media) !== JSON.stringify(other.media)) {
    throw Error('Explicit reverse conventions selected different camera intervals');
  }
  async function apply(doc) {
    const cuts = readOtio(doc, 'en', undefined, doc === text ? anchor : undefined);
    const project = {id:'p',name:'Return',tracks:[],duration:0,sampleRate:48000,frameRate:fps,masterEffects:[]};
    const bindings = new Map(), staged = new Map();
    for (const media of cuts.media) {
      if (media.kind === 'Audio') bindings.set(media.key, 'mic');
      else staged.set(media.key, {kind:'Video', info:{path:camera, has_video:true, duration, channels:0, sample_rate:0}});
    }
    const result = await assembleTimedCutImport({cuts,project,bindings,staged,sources:new Map([['mic',original]])},
      false, true, signal);
    const engine = new TimelineEngine(ctx);
    engine.setSources(result.sources);
    if (Math.round(result.project.duration * 48000) !== frames) throw Error("Changed clock");
    const mix = await engine.renderMixRange(result.project, 0, result.project.duration);
    const pcm = new Uint8Array(mix.getChannelData(0).buffer);
    let binary = '';
    for (let i=0;i<pcm.length;i+=8192) binary+=String.fromCharCode(...pcm.subarray(i,i+8192));
    const video = result.project.video;
    const images = video.clips.map(c=>({time:c.startTime,offset:c.sourceOffset,duration:c.duration,
      path:video.sources.find(s=>s.id===c.sourceId).path}));
    return {...result, pcm:btoa(binary), images};
  }
  const {project,sources,pcm,images} = await apply(text);
  let trimmed = project;
  for (const [index, left, right] of trims) {
    const ids = [project.video.clips[index].id];
    trimmed = trimClips(trimmed,ids,'left',left/fps,sources);
    if (right) trimmed = trimClips(trimmed,ids,'right',-right/fps,sources);
  }
  let divided = project;
  for (const [index, at] of splits) {
    const clip = project.video.clips[index];
    divided = splitClips(divided,[clip.id],clip.startTime+at/fps);
  }
  const outputs = [];
  for (const current of [project,trimmed,divided]) {
    const saved = serializeProject(current,sources);
    const {project: edit, sources: reopened} = await deserializeProject(saved,ctx);
    // Portable PCM embeds the audio. Keep the chosen mic link for loose OTIO.
    reopened.get('mic').filePath = microphone;
    await verifySpeedExport(edit,reopened,signal);
    const returns = [];
    for (const schema of ['Clip.1','Clip.2']) {
      const output = JSON.stringify(cutInterchange(edit,reopened,schema,'en',true).document);
      const returned = await apply(output);
      if (returned.pcm!==pcm) throw Error('Different PCM after '+schema);
      returns.push({output, images:returned.images});
    }
    outputs.push(returns);
  }
  return {pcm,images,outputs};
}"""


def sample(frame, clock):
    # Round the absolute frame edge once. 48 kHz has no half-sample ties here.
    return round(frame * HZ / clock)


def fixture(clock, picture, sound, anchor):
    fps = float(clock)
    tracks = []
    for kind, rate, filename, size, cuts in [
            ('Video', fps, 'unselected.avi', SOURCE, picture),
            ('Audio', HZ, 'unselected.wav', sample(MIC_FRAMES, clock), sound)]:
        track = otio.schema.Track(kind=kind, name=kind)
        origin = (7200 if kind == 'Video' else 10800) * round(rate)
        end = 0
        for cut in cuts:
            assert end < cut.start and cut.offset + cut.consumed <= size
            track.append(otio.schema.Gap(duration=RT(cut.start - end, rate)))
            ref = otio.schema.ExternalReference(target_url='file:///' + filename,
                available_range=TR(RT(origin, rate), RT(size, rate)))
            effect = (otio.schema.FreezeFrame() if cut.speed == 0 else
                      otio.schema.LinearTimeWarp(time_scalar=cut.speed))
            first = cut.offset + (cut.consumed - 1 if cut.speed < 0 and anchor == 'first-displayed-frame' else 0)
            track.append(otio.schema.Clip(name=kind + str(cut.speed), media_reference=ref,
                source_range=TR(RT(origin + first, rate), RT(cut.length, rate)),
                effects=[effect]))
            end = cut.start + cut.length
        tracks.append(track)
    tl = otio.schema.Timeline(name='Slate', tracks=tracks, global_start_time=RT(3600 * round(fps), fps))
    return otio.adapters.write_to_string(tl, adapter_name='otio_json')


def slate(n):
    # Read all 16 bits, so a late frame cannot pass as an early one.
    return b''.join(bytes([220 if n & (1 << k) else 25]) * 4 for k in range(16)) * WIDTH


def decode(movie, clock, length):
    info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,time_base,avg_frame_rate,duration_ts:frame=pts:frame_side_data=',
        '-of', 'json', str(movie)]))
    stream, = info['streams']
    assert stream['codec_type'] == 'video' and stream['codec_name'] == 'h264'
    assert Fraction(stream['avg_frame_rate']) == clock
    tick = Fraction(stream['time_base']) * clock
    assert stream['duration_ts'] * tick == length
    assert [f['pts'] * tick for f in info['frames']] == list(range(length))
    frames = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(movie), '-fps_mode', 'passthrough',
                                       '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:'])
    assert len(frames) == length * WIDTH * WIDTH
    return [sum(1 << k for k in range(16) if frames[pos + WIDTH * 32 + 4 * k + 2] > 128)
            for pos in range(0, len(frames), WIDTH * WIDTH)]


class Window(NamedTuple):
    speed: float
    start: int
    offset: int
    length: int
    consumed: int


def windows(trimmed):
    result = []
    start = 0
    for speed, trim, gap in zip(SPEEDS, TRIMS, GAPS, strict=True):
        start += gap
        left, right = TRIM_EDITS.get(speed, (0, 0)) if trimmed else (0, 0)
        length = LENGTH - left - right
        offset = trim + (right * abs(speed) if speed < 0 else left * speed)
        consumed = 1 if speed == 0 else length * abs(speed)
        assert offset == int(offset) and consumed == int(consumed) and offset + consumed <= SOURCE
        result.append(Window(speed, start + left, int(offset), length, int(consumed)))
        start += LENGTH
    return result


def split_windows(picture):
    result = []
    for cut in picture:
        at = SPLIT_EDITS.get(cut.speed)
        if at is None:
            result.append(cut)
            continue
        # The first timeline part consumes the high end of a reverse interval.
        consumed = int(at * abs(cut.speed))
        assert consumed == at * abs(cut.speed)
        result.extend((Window(cut.speed, cut.start, cut.offset + cut.consumed - consumed, at, consumed),
            Window(cut.speed, cut.start + at, cut.offset, cut.length - at, cut.consumed - consumed)))
    return result


def mic_frame(camera_frame):
    # The final two camera frames correspond to the final two mic frames.
    return camera_frame - EXTRA_FRAMES if camera_frame >= SOURCE - 2 else camera_frame


def audio_windows(clock, picture):
    # Centre each microphone cut on the nearest samples to the source and
    # record pulse frames. Shorten the handles independently of picture so
    # the exact same speed consumes and produces whole samples on both sides.
    result = []
    for cut in picture:
        speed = 1 if cut.speed <= 0 else cut.speed
        pulse = (FREEZE_MIC_PULSE if cut.speed == 0 else
                 mic_frame(cut.offset + cut.consumed - 1 - PULSE * cut.consumed // cut.length) if cut.speed < 0 else
                 mic_frame(cut.offset + cut.consumed // 2))
        d = Fraction(speed).denominator
        half = (PULSE * HZ // clock) // d * d
        source_half = int(half * speed)
        start = sample(cut.start + PULSE, clock) - half
        offset = sample(pulse, clock) - source_half
        result.append(Window(speed, start, offset, 2 * half, 2 * source_half))
    return result


def check_otio(path, text, clock, camera, mic, picture, sound):
    fps = float(clock)
    path.write_text(text, encoding='utf-8')
    timeline = otio.adapters.read_from_string(text, adapter_name='otio_json')
    # OTIO can select the audio track's equally long sample clock. Compare
    # exact rational durations; its cross-rate float equality can differ by
    # one ulp (169 frames at 24000/1001 equals 338,338 samples at 48 kHz).
    duration = timeline.duration()
    duration_clock = clock if duration.rate == fps else Fraction(duration.rate)
    assert Fraction(duration.value) / duration_clock == Fraction(TOTAL) / clock
    assert timeline.global_start_time.rate == fps and timeline.global_start_time.value == 3600 * round(fps)
    assert timeline.metadata['crispaudio']['picture_reverse_anchor'] == 'first-displayed-frame'
    assert timeline.metadata['crispaudio']['picture_reverse_clips'] == sum(cut.speed < 0 for cut in picture)
    assert sorted(track.kind for track in timeline.tracks) == ['Audio', 'Video']
    for track in timeline.tracks:
        if track.kind == 'Video':
            rate, origin, media, cases, size = fps, 7200, camera, picture, SOURCE
        else:
            rate, origin, media, cases, size = HZ, 10800, mic, sound, sample(MIC_FRAMES, clock)
        for clip, cut in zip(track.find_clips(), cases, strict=True):
            assert clip.range_in_parent().start_time == RT(cut.start, rate)
            assert clip.source_range.start_time.rate == clip.source_range.duration.rate == rate
            first = cut.offset + (cut.consumed - 1 if cut.speed < 0 else 0)
            assert clip.source_range.start_time == RT(origin * round(rate) + first, rate)
            assert clip.source_range.duration == RT(cut.length, rate)
            assert clip.media_reference.target_url == media.as_uri()
            available = clip.media_reference.available_range
            assert available.start_time.rate == available.duration.rate == rate
            assert available.start_time.value == origin * round(rate) and available.duration.value == size
            effect, = clip.effects
            # FreezeFrame is a subclass of LinearTimeWarp. Require the exact type.
            expected = otio.schema.FreezeFrame if cut.speed == 0 else otio.schema.LinearTimeWarp
            assert type(effect) is expected and effect.time_scalar == cut.speed and effect.enabled


def check_sync(clock, picture, full, sound, pcm, impulses, decoded):
    for cut in picture:
        # An output frame holds the camera frame active at its leading edge.
        advance = [j * cut.consumed // cut.length for j in range(cut.length)]
        expected = [cut.offset + (cut.consumed - 1 - j if cut.speed < 0 else j) for j in advance]
        assert decoded[cut] == expected, (clock, cut, decoded[cut], expected)
    end = 0
    for original, audio in zip(full, sound, strict=True):
        pulse_frame = original.start + PULSE
        cut, = (cut for cut in picture if cut.start <= pulse_frame < cut.start + cut.length)
        assert all(s == 0 for s in pcm[end:audio.start])
        end = audio.start + audio.length
        peak = max(range(audio.start, end), key=lambda n: abs(pcm[n]))
        assert abs(pcm[peak]) > .1 and peak == sample(pulse_frame, clock), (clock, cut, peak)
        frame = pulse_frame - cut.start
        assert 0 <= frame < cut.length
        if cut.speed == 0:
            assert decoded[cut] == [SOURCE - 1] * cut.length
            assert [n for n in range(audio.start, end) if pcm[n] != 0] == [peak]
        else:
            assert sample(mic_frame(decoded[cut][frame]), clock) in impulses
    assert all(s == 0 for s in pcm[end:])


def check(folder, cli, page, clock):
    fps = float(clock)
    frames = sample(TOTAL, clock)
    camera, mic = folder / 'camera.avi', folder / 'sync.wav'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pixel_format', 'gray',
                    '-video_size', f'{WIDTH}x{WIDTH}', '-framerate', str(clock), '-i', 'pipe:',
                    '-c:v', 'ffv1', str(camera)], input=b''.join(map(slate, range(SOURCE))), check=True)
    # Desktop media probing reports the container duration in microseconds.
    duration = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
        'format=duration', '-of', 'csv=p=0', str(camera)]))
    full, edited = windows(False), windows(True)
    impulses = {sample(FREEZE_MIC_PULSE if cut.speed == 0 else
                       mic_frame(cut.offset + cut.consumed - 1 - PULSE * cut.consumed // cut.length) if cut.speed < 0 else
                       mic_frame(cut.offset + PULSE * cut.consumed // cut.length), clock)
                for cut in full}
    common['put'](mic, HZ, (1 << 22 if n//2 in impulses else 0 for n in range(2 * sample(MIC_FRAMES, clock))))
    movies = {}
    divided = split_windows(full)
    sound = audio_windows(clock, full)
    # Initial import, then two schemas for full, trimmed and split returns.
    pending = iter(full * 3 + edited * 2 + divided * 2)

    def derive(path, settings):
        assert path == str(camera)
        cut = next(pending)
        expected = dict(frameRate=fps, offset=cut.offset/fps, duration=cut.consumed/fps,
            rate=abs(cut.speed), reverse=cut.speed < 0, semitones=0, preservePitch=False, video=True, otioPicture=True)
        if cut.speed == 0:
            expected['freezeFrames'] = cut.length
        assert settings == expected, (settings, expected)
        if cut not in movies:
            name = f'{cut.speed}-{cut.start}-{cut.offset}-{cut.consumed}-{cut.length}'
            opts, out = folder / f'{name}.json', folder / f'{name}.mp4'
            opts.write_text(json.dumps(settings))
            subprocess.run([str(cli), '--backend', 'ffmpeg', 'retime-media', '--input', str(camera),
                            '--output', str(out), '--settings', str(opts)], check=True)
            movies[cut] = out
        return str(movies[cut])

    page.expose_function('derivePicture', derive)
    anchor = 'first-displayed-frame' if CLOCKS.index(clock) % 2 == 0 else 'range-start'
    alternate = 'range-start' if anchor == 'first-displayed-frame' else 'first-displayed-frame'
    result = page.evaluate(BRIDGE, dict(text=fixture(clock, full, sound, anchor),
        alternate=fixture(clock, full, sound, alternate), anchor=anchor, camera=str(camera), microphone=str(mic),
        trims=[[SPEEDS.index(speed), *edges] for speed, edges in TRIM_EDITS.items()],
        splits=[[SPEEDS.index(speed), at] for speed, at in SPLIT_EDITS.items()],
        fps=fps, duration=duration, frames=frames, samples=base64.b64encode(mic.read_bytes()).decode()))
    assert next(pending, None) is None
    pcm = struct.unpack(f'<{frames}f', base64.b64decode(result['pcm']))
    decoded = {cut: decode(movie, clock, cut.length) for cut, movie in movies.items()}
    for picture, outputs, suffix in zip((full, edited, divided), result['outputs'], ('', '-trim', '-split'), strict=True):
        check_sync(clock, picture, full, sound, pcm, impulses, decoded)
        imports = [output['images'] for output in outputs]
        if not suffix:
            imports.append(result['images'])
        for images in imports:
            for cut, image in zip(picture, images, strict=True):
                assert abs(image['time'] * fps - cut.start) < 1e-9 and image['offset'] == 0
                assert image['duration'] == cut.length / fps and image['path'] == str(movies[cut])
        for schema, output in zip(('Clip.1', 'Clip.2'), outputs, strict=True):
            text = output['output']
            assert text.count('"OTIO_SCHEMA":"' + schema + '"') == len(picture) + len(sound)
            check_otio(folder / f'{schema}{suffix}.otio', text, clock, camera, mic, picture, sound)
    # Wrong camera clock must not produce a derivative.
    settings = json.loads(movies[full[SPEEDS.index(2)]].with_suffix('.json').read_text())
    other = round(fps) if clock.denominator != 1 else {25: 30, 50: 60}.get(fps, fps * 1000 / 1001)
    settings.update(frameRate=other, offset=3/other, duration=16/other)
    invalid = folder / 'wrong-clock.json'
    invalid.write_text(json.dumps(settings))
    out = folder / 'bad.mp4'
    failed = subprocess.run([str(cli), '--backend', 'ffmpeg', 'retime-media', '--input', str(camera),
                            '--output', str(out), '--settings', str(invalid)], capture_output=True)
    assert failed.returncode and not out.exists() and b'constant-rate' in failed.stderr
    print(f'PASS {clock} fps: {sum(map(len, decoded.values()))} decoded frames, {len(SPEEDS)} exact 48 kHz pulse positions, '
          'both OTIO schemas and explicit reverse conventions, six reverse ratios with trims and splits, late freeze and quarter speed trims')


def run(folder, cli):
    with common['vite']() as url, sync_playwright() as pw:
        for clock in CLOCKS:
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            try:
                target = folder / str(clock).replace('/', '-')
                target.mkdir()
                page = browser.new_page()
                page.route(url, lambda r: r.fulfill(content_type='text/html', body='<!doctype html>'))
                page.goto(url)
                check(target, cli, page, clock)
            finally:
                browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cli', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.output:
        args.output.mkdir()
        run(args.output.resolve(), args.cli.resolve())
    else:
        with TemporaryDirectory() as temp:
            run(Path(temp), args.cli.resolve())
