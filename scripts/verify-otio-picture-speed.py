#!/usr/bin/env python3
"""Check OTIO picture frames and corresponding Web Audio pulses independently.

Invoke after npm ci and cargo build --locked --manifest-path media/Cargo.toml.
Requires OpenTimelineIO, Playwright Chromium and FFmpeg with libx264. The
Tauri bridge is simulated. Native renders use the compiled media CLI.
"""
import argparse
import base64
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
HZ, WIDTH, LENGTH, GAP, PULSE = 48000, 64, 8, 2, 4
# Disjoint camera windows, with a sync pulse on a whole frame of both
# clocks. The quarter-speed edit finishes on the camera's last frame.
SPEEDS = (1, 2, 3, 4, .5, .75, 1.5, 1.25, 2.5, .25)
TOTAL = len(SPEEDS) * (LENGTH + GAP)
TRIMS = (3, 15, 36, 65, 100, 106, 114, 128, 140, 162)
SOURCE = 164
# In output frames, cut both edges at 1.5× and keep one camera frame at EOF.
TRIM_EDITS = {1.5: (2, 2), .25: (4, 0)}

# Apply through production code. Supply only the two chosen paths, never
# the file URLs in the timeline. Re-open both schemas and compare the mix.
BRIDGE = """async ({text, camera, microphone, duration, fps, frames, samples, trims}) => {
  const {readOtio} = await import('/src/lib/interchange/readOtio.ts');
  const {cutInterchange} = await import('/src/lib/cutInterchange.ts');
  const {verifySpeedExport} = await import('/src/lib/interchange/otioSpeed.ts');
  const {assembleTimedCutImport} = await import('/src/lib/interchange/stageMedia.ts');
  const {TimelineEngine} = await import('/src/audio/engine/TimelineEngine.ts');
  const {trimClips} = await import('/src/lib/projectEdits.ts');
  window.__TAURI_INTERNALS__ = {invoke: (command, args) => {
    if (command !== 'retime_media_asset') throw Error(command);
    return window.derivePicture(args.path, args.settings);
  }};
  const ctx = new OfflineAudioContext(2, 1, 48000);
  const buffer = await ctx.decodeAudioData(Uint8Array.from(atob(samples), c => c.charCodeAt(0)).buffer);
  const original = {id:'mic', name:'Sync', filePath:microphone, buffer, sampleRate:48000,
    channels:2, duration:buffer.duration};
  const signal = new AbortController().signal;
  async function apply(doc) {
    const cuts = readOtio(doc);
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
  const outputs = [];
  for (const edit of [project,trimmed]) {
    await verifySpeedExport(edit,sources,signal);
    const returns = [];
    for (const schema of ['Clip.1','Clip.2']) {
      const output = JSON.stringify(cutInterchange(edit,sources,schema,'en',true).document);
      const returned = await apply(output);
      if (returned.pcm!==pcm) throw Error('Different PCM after '+schema);
      returns.push({output, images:returned.images});
    }
    outputs.push(returns);
  }
  return {pcm,images,outputs};
}"""


def fixture(fps):
    tracks = []
    for kind, rate, filename in [('Video', fps, 'unselected.avi'), ('Audio', HZ, 'unselected.wav')]:
        track = otio.schema.Track(kind=kind, name=kind)
        unit = rate // fps
        origin = (7200 if kind == 'Video' else 10800) * rate
        for speed, trim in zip(SPEEDS, TRIMS, strict=True):
            track.append(otio.schema.Gap(duration=RT(GAP * unit, rate)))
            ref = otio.schema.ExternalReference(target_url='file:///' + filename,
                available_range=TR(RT(origin, rate), RT(SOURCE * unit, rate)))
            track.append(otio.schema.Clip(name=kind + str(speed), media_reference=ref,
                source_range=TR(RT(origin + trim * unit, rate), RT(LENGTH * unit, rate)),
                effects=[otio.schema.LinearTimeWarp(time_scalar=speed)]))
        tracks.append(track)
    tl = otio.schema.Timeline(name='Slate', tracks=tracks, global_start_time=RT(3600 * fps, fps))
    return otio.adapters.write_to_string(tl, adapter_name='otio_json')


def slate(n):
    # Eight bits in broad columns. Read the centre of each field after H.264.
    return b''.join(bytes([220 if n & (1 << k) else 25]) * 8 for k in range(8)) * WIDTH


def decode(movie, fps, length):
    info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
        'stream=codec_type,time_base:frame=pts:frame_side_data=', '-of', 'json', str(movie)]))
    stream, = info['streams']
    assert stream['codec_type'] == 'video'
    n, d = map(int, stream['time_base'].split('/'))
    assert [f['pts'] * n * fps for f in info['frames']] == [i * d for i in range(length)]
    frames = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(movie), '-fps_mode', 'passthrough',
                                       '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:'])
    assert len(frames) == length * WIDTH * WIDTH
    return [sum(1 << k for k in range(8) if frames[pos + WIDTH * 32 + 8 * k + 4] > 128)
            for pos in range(0, len(frames), WIDTH * WIDTH)]


class Window(NamedTuple):
    speed: float
    start: int
    offset: int
    length: int
    consumed: int


def windows(trimmed):
    result = []
    for i, (speed, trim) in enumerate(zip(SPEEDS, TRIMS, strict=True)):
        left, right = TRIM_EDITS.get(speed, (0, 0)) if trimmed else (0, 0)
        length = LENGTH - left - right
        offset = trim + left * speed
        consumed = length * speed
        assert offset == int(offset) and consumed == int(consumed) and offset + consumed <= SOURCE
        result.append(Window(speed, GAP + i * (LENGTH + GAP) + left, int(offset), length, int(consumed)))
    return result


def check_otio(path, text, fps, camera, mic, picture, sound):
    path.write_text(text, encoding='utf-8')
    timeline = otio.adapters.read_from_string(text, adapter_name='otio_json')
    assert timeline.duration() == RT(TOTAL, fps)
    assert sorted(track.kind for track in timeline.tracks) == ['Audio', 'Video']
    for track in timeline.tracks:
        if track.kind == 'Video':
            rate, origin, media, cases = fps, 7200, camera, picture
        else:
            rate, origin, media, cases = HZ, 10800, mic, sound
        unit = rate // fps
        for clip, cut in zip(track.find_clips(), cases, strict=True):
            assert clip.range_in_parent().start_time == RT(cut.start, fps)
            assert clip.source_range.start_time.rate == clip.source_range.duration.rate == rate
            assert clip.source_range.start_time == RT(origin * rate + cut.offset * unit, rate)
            assert clip.source_range.duration == RT(cut.length * unit, rate)
            assert clip.media_reference.target_url == media.as_uri()
            effect, = clip.effects
            assert isinstance(effect, otio.schema.LinearTimeWarp) and effect.time_scalar == cut.speed


def check_sync(fps, picture, sound, pcm, impulses, decoded):
    unit = HZ // fps
    for cut, original in zip(picture, sound, strict=True):
        # An output frame holds the camera frame active at its leading edge.
        expected = [cut.offset + j * cut.consumed // cut.length for j in range(cut.length)]
        assert decoded[cut] == expected, (fps, cut, decoded[cut], expected)
        start = original.start * unit
        peak = max(range(start, start + LENGTH * unit), key=lambda n: abs(pcm[n]))
        assert abs(pcm[peak]) > .1 and peak == start + PULSE * unit
        frame = peak // unit - cut.start
        assert 0 <= frame < cut.length and decoded[cut][frame] * unit in impulses
        assert all(s == 0 for s in pcm[start-GAP*unit:start])


def check(folder, cli, page, fps):
    unit = HZ // fps
    camera, mic = folder / 'camera.avi', folder / 'sync.wav'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pixel_format', 'gray',
                    '-video_size', f'{WIDTH}x{WIDTH}', '-framerate', str(fps), '-i', 'pipe:',
                    '-c:v', 'ffv1', str(camera)], input=b''.join(map(slate, range(SOURCE))), check=True)
    impulses = {(trim + speed * PULSE) * unit for trim, speed in zip(TRIMS, SPEEDS, strict=True)}
    common['put'](mic, HZ, (1 << 22 if n//2 in impulses else 0 for n in range(2 * SOURCE * unit)))
    movies = {}
    full, edited = windows(False), windows(True)
    # Initial import and two full returns, then two edited returns.
    pending = iter(full * 3 + edited * 2)

    def derive(path, settings):
        assert path == str(camera)
        cut = next(pending)
        assert settings == dict(frameRate=fps, offset=cut.offset/fps, duration=cut.consumed/fps,
            rate=cut.speed, reverse=False, semitones=0, preservePitch=False, video=True, otioPicture=True)
        if cut not in movies:
            name = str(cut.speed) + ('-trim' if cut.length != LENGTH else '')
            opts, out = folder / f'{name}.json', folder / f'{name}.mp4'
            opts.write_text(json.dumps(settings))
            subprocess.run([str(cli), '--backend', 'ffmpeg', 'retime-media', '--input', str(camera),
                            '--output', str(out), '--settings', str(opts)], check=True)
            movies[cut] = out
        return str(movies[cut])

    page.expose_function('derivePicture', derive)
    result = page.evaluate(BRIDGE, dict(text=fixture(fps), camera=str(camera), microphone=str(mic),
        trims=[[SPEEDS.index(speed), *edges] for speed, edges in TRIM_EDITS.items()],
        fps=fps, duration=SOURCE / fps, frames=TOTAL * unit, samples=base64.b64encode(mic.read_bytes()).decode()))
    assert next(pending, None) is None
    pcm = struct.unpack(f'<{TOTAL * unit}f', base64.b64decode(result['pcm']))
    decoded = {cut: decode(movie, fps, cut.length) for cut, movie in movies.items()}
    for picture, outputs, suffix in zip((full, edited), result['outputs'], ('', '-trim'), strict=True):
        check_sync(fps, picture, full, pcm, impulses, decoded)
        imports = [output['images'] for output in outputs]
        if not suffix:
            imports.append(result['images'])
        for images in imports:
            for cut, image in zip(picture, images, strict=True):
                assert abs(image['time'] * fps - cut.start) < 1e-9 and image['offset'] == 0
                assert image['duration'] == cut.length / fps and image['path'] == str(movies[cut])
        for schema, output in zip(('Clip.1', 'Clip.2'), outputs, strict=True):
            text = output['output']
            assert text.count('"OTIO_SCHEMA":"' + schema + '"') == 2 * len(SPEEDS)
            check_otio(folder / f'{schema}{suffix}.otio', text, fps, camera, mic, picture, full)
    # Wrong camera clock must not produce a derivative.
    settings = json.loads((folder / '2.json').read_text())
    other = 25 if fps != 25 else 30
    settings.update(frameRate=other, offset=3/other, duration=16/other)
    invalid = folder / 'wrong-clock.json'
    invalid.write_text(json.dumps(settings))
    out = folder / 'bad.mp4'
    failed = subprocess.run([str(cli), '--backend', 'ffmpeg', 'retime-media', '--input', str(camera),
                            '--output', str(out), '--settings', str(invalid)], capture_output=True)
    assert failed.returncode and not out.exists() and b'constant-rate' in failed.stderr
    print(f'PASS {fps} fps: {sum(map(len, decoded.values()))} decoded frames, {len(SPEEDS)} exact 48 kHz pulse positions, '
          'both OTIO schemas before and after trims')


def run(folder, cli):
    with common['vite']() as url, sync_playwright() as pw:
        for fps in (24, 25, 30):
            browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
            try:
                target = folder / str(fps)
                target.mkdir()
                page = browser.new_page()
                page.route(url, lambda r: r.fulfill(content_type='text/html', body='<!doctype html>'))
                page.goto(url)
                check(target, cli, page, fps)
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
