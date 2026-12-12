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

import opentimelineio as otio
from playwright.sync_api import sync_playwright

common = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))
RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
HZ, WIDTH, LENGTH, GAP, PULSE = 48000, 64, 8, 2, 3
SPEEDS = (1, 2, 3, 4)
TOTAL = len(SPEEDS) * (LENGTH + GAP)
TRIMS = (3, 15, 36, 65)
SOURCE = 100

# Apply through production code. Supply only the two chosen paths, never
# the file URLs in the timeline. Re-open both schemas and compare the mix.
BRIDGE = """async ({text, camera, microphone, duration, fps, frames, samples}) => {
  const {readOtio} = await import('/src/lib/interchange/readOtio.ts');
  const {cutInterchange} = await import('/src/lib/cutInterchange.ts');
  const {verifySpeedExport} = await import('/src/lib/interchange/otioSpeed.ts');
  const {assembleTimedCutImport} = await import('/src/lib/interchange/stageMedia.ts');
  const {TimelineEngine} = await import('/src/audio/engine/TimelineEngine.ts');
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
  await verifySpeedExport(project,sources,signal);
  const outputs = [];
  for (const schema of ['Clip.1','Clip.2']) {
    const output = JSON.stringify(cutInterchange(project,sources,schema,'en',true).document);
    const returned = await apply(output);
    if (returned.pcm!==pcm || JSON.stringify(returned.images)!==JSON.stringify(images))
      throw Error('Different picture or PCM after '+schema);
    outputs.push(output);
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
    # Seven bits in broad columns. Read the centre of each field after H.264.
    return b''.join(bytes([220 if n & (1 << k) else 25]) * 8 for k in range(8)) * WIDTH


def decode(movie):
    frames = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(movie), '-f', 'rawvideo',
                                       '-pix_fmt', 'gray', 'pipe:'])
    assert len(frames) == LENGTH * WIDTH * WIDTH
    return [sum(1 << k for k in range(8) if frames[pos + WIDTH * 32 + 8 * k + 4] > 128)
            for pos in range(0, len(frames), WIDTH * WIDTH)]


def check(folder, cli, page, fps):
    unit = HZ // fps
    camera, mic = folder / 'camera.avi', folder / 'sync.wav'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pixel_format', 'gray',
                    '-video_size', f'{WIDTH}x{WIDTH}', '-framerate', str(fps), '-i', 'pipe:',
                    '-c:v', 'ffv1', str(camera)], input=b''.join(map(slate, range(SOURCE))), check=True)
    impulses = {(trim + speed * PULSE) * unit for trim, speed in zip(TRIMS, SPEEDS, strict=True)}
    common['put'](mic, HZ, (1 << 22 if n//2 in impulses else 0 for n in range(2 * SOURCE * unit)))
    calls, movies = [], {}

    def derive(path, settings):
        assert path == str(camera)
        speed = settings['rate']
        i = SPEEDS.index(speed)
        assert settings == dict(frameRate=fps, offset=TRIMS[i]/fps, duration=LENGTH*speed/fps,
            rate=speed, reverse=False, semitones=0, preservePitch=False, video=True, otioPicture=True)
        calls.append(speed)
        if speed not in movies:
            opts, out = folder / f'{speed}.json', folder / f'{speed}.mp4'
            opts.write_text(json.dumps(settings))
            subprocess.run([str(cli), '--backend', 'ffmpeg', 'retime-media', '--input', str(camera),
                            '--output', str(out), '--settings', str(opts)], check=True)
            movies[speed] = out
        return str(movies[speed])

    page.expose_function('derivePicture', derive)
    result = page.evaluate(BRIDGE, dict(text=fixture(fps), camera=str(camera), microphone=str(mic),
        fps=fps, duration=SOURCE / fps, frames=TOTAL * unit, samples=base64.b64encode(mic.read_bytes()).decode()))
    assert calls == list(SPEEDS) * 3
    pcm = struct.unpack(f'<{TOTAL * unit}f', base64.b64decode(result['pcm']))
    for i, (speed, trim, image) in enumerate(zip(SPEEDS, TRIMS, result['images'], strict=True)):
        start = GAP + i * (LENGTH + GAP)
        assert abs(image['time'] * fps - start) < 1e-9 and image['offset'] == 0
        assert image['duration'] == LENGTH / fps and image['path'] == str(movies[speed])
        decoded = decode(movies[speed])
        assert decoded == [trim + speed * index for index in range(LENGTH)]
        peak = max(range(start * unit, (start + LENGTH) * unit), key=lambda n: abs(pcm[n]))
        assert abs(pcm[peak]) > .1 and peak == (start + PULSE) * unit
        assert decoded[peak//unit - start] * unit in impulses
        assert all(s == 0 for s in pcm[(start-GAP)*unit:start*unit])
    for schema, text in zip(('Clip.1', 'Clip.2'), result['outputs'], strict=True):
        assert text.count('"OTIO_SCHEMA":"' + schema + '"') == 2 * len(SPEEDS)
        (folder / f'{schema}.otio').write_text(text, encoding='utf-8')
        timeline = otio.adapters.read_from_string(text, adapter_name='otio_json')
        assert timeline.duration() == RT(TOTAL, fps)
        for track in timeline.tracks:
            video = track.kind == 'Video'
            rate = fps if video else HZ
            for i, clip in enumerate(track.find_clips()):
                assert clip.range_in_parent().start_time == RT(GAP + i * (LENGTH + GAP), fps)
                assert clip.source_range.start_time == RT((7200 if video else 10800)*rate + TRIMS[i]*(rate//fps), rate)
                assert clip.source_range.duration == RT(LENGTH * (rate//fps), rate)
                assert clip.media_reference.target_url == (camera if video else mic).as_uri()
                effect, = clip.effects
                assert isinstance(effect, otio.schema.LinearTimeWarp) and effect.time_scalar == SPEEDS[i]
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
    print(f'PASS {fps} fps: {LENGTH * len(SPEEDS)} decoded frames, 4 exact 48 kHz pulse positions, both OTIO schemas')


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
