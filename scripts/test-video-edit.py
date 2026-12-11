#!/usr/bin/env python3
"""Exercise the real CLI/FFmpeg picture edit path, not a mocked filter graph."""
import json, os, pathlib, signal, subprocess, sys, tempfile, time
CLI = str(pathlib.Path(sys.argv[1]).resolve())
def run(*args):
    try: return subprocess.check_output([str(a) for a in args], stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as error:
        print(error.stderr.decode(), file=sys.stderr);raise

def render_project(project, output, *args):
    # A broken FFmpeg graph can write silence indefinitely, including to the
    # temporary WAV used by --video. Bound FFmpeg itself as well as its parent.
    limit = 4 * 1024 * 1024
    def cap_files():
        import resource
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))

    command = [CLI, 'render-project', '--backend', 'ffmpeg', '--input', project, '--output', output, *args]
    with tempfile.TemporaryDirectory(dir=project.parent) as folder:
        env = dict(os.environ, TMPDIR=folder, TEMP=folder, TMP=folder)
        posix = os.name == 'posix'
        process = subprocess.Popen(command, env=env, start_new_session=posix,
                                   preexec_fn=cap_files if posix else None)
        try:
            deadline = time.monotonic() + 20
            while process.poll() is None:
                if time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(command, 20)
                if not posix:  # Windows has no RLIMIT_FSIZE.
                    for path in [output, *pathlib.Path(folder).rglob('*.wav')]:
                        try:
                            if path.stat().st_size > limit:
                                raise AssertionError(f'Unbounded project render: {path}')
                        except FileNotFoundError:
                            pass
                time.sleep(.02)
        except BaseException:
            if posix:
                try: os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError: pass
            else:
                subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], timeout=5)
            process.wait(timeout=5)
            raise
        if process.returncode:
            raise subprocess.CalledProcessError(process.returncode, command)

with tempfile.TemporaryDirectory(prefix='crispaudio-video-edit-') as folder:
    root=pathlib.Path(folder); source=root/'source.mp4'
    run('ffmpeg','-v','error','-f','lavfi','-i','color=red:s=320x180:r=30:d=3','-f','lavfi','-i','color=blue:s=320x180:r=30:d=3','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','libx264','-threads','2',source)
    def clip(start,offset,duration,transition='cut',overlap=0,fade=0):
        return dict(id=str(start),startTime=start,sourceOffset=offset,duration=duration,fadeIn=fade,fadeOut=0,transition=transition,transitionDuration=overlap)
    def export(clips,name,extras=(),**options):
        edl=root/(name+'.json');edl.write_text(json.dumps(dict(path=str(source),clips=clips,**options)));output=root/(name+'.mp4')
        run(CLI,'edit-video','--edit',edl,'--output',output,*extras);return output
    def rgb(path,time):
        raw=run('ffmpeg','-v','error','-ss',time,'-i',path,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-');return tuple(raw[:3])
    def duration(path):return float(json.loads(run('ffprobe','-v','error','-show_entries','format=duration','-of','json',path))['format']['duration'])
    edited=export([clip(0,0,3,fade=.5),clip(2,3,3,'fade',1)],'dissolve')
    assert abs(duration(edited)-5)<.04
    assert max(rgb(edited,0))<8
    assert rgb(edited,1)[0]>220
    mid=rgb(edited,2.5);assert mid[0]>90 and mid[2]>90,mid
    assert rgb(edited,4)[2]>220
    gap=export([clip(0,0,1),clip(2,3,1)],'gap');assert max(rgb(gap,1.5))<8
    cut=export([clip(0,0,1),clip(1,3,1)],'cut');assert abs(duration(cut)-2)<.04;assert rgb(cut,1.5)[2]>220
    # Check the actual frames. A 30 fps input can leak a 31st frame into
    # the gap at 30000/1001 even when the overall duration looks right.
    rate=30000/1001
    chain=export([clip(0,0,30/rate),clip(45/rate,0,30/rate),
                  clip(60/rate,3,30/rate,'fade',15/rate)],'fractional',frameRate=rate)
    stream=json.loads(run('ffprobe','-v','error','-count_frames','-select_streams','v:0',
                          '-show_entries','stream=nb_read_frames,avg_frame_rate','-of','json',chain))['streams'][0]
    assert stream==dict(nb_read_frames='90',avg_frame_rate='30000/1001'),stream
    raw=run('ffmpeg','-v','error','-i',chain,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-')
    pixels=[raw[i:i+3] for i in range(0,len(raw),3)]
    assert pixels[29][0]>220 and pixels[45][0]>220
    assert all(max(pixel)<8 for pixel in pixels[30:45])
    assert pixels[67][0]>90 and pixels[67][2]>90 and pixels[75][2]>220
    # concat has no PTS interval to measure for one-frame segments.
    flashes=export([clip(i/30,3*(i%2),1/30) for i in range(8)]+[clip(8/30,0,16/30)],'flashes')
    raw=run('ffmpeg','-v','error','-i',flashes,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-')
    assert len(raw)==24*3,len(raw)
    assert all(raw[3*i+2*(i%2)]>220 for i in range(8)),raw[:24]
    for transition in ['fadeblack','fadewhite','wipeleft','wiperight','wipeup','wipedown','slideleft','slideright','slideup','slidedown','hblur','zoomin','pixelize','whip','glitch','pagepeel']:
        out=export([clip(0,0,2),clip(1,3,2,transition,1)],transition)
        assert abs(duration(out)-3)<.04,(transition,duration(out))
        assert rgb(out,.5)[0]>220,transition
        assert rgb(out,2.5)[2]>220,transition
        if transition=='fadeblack':assert max(rgb(out,1.5))<20
        if transition=='fadewhite':assert min(rgb(out,1.5))>220
    # Distinct stereo channels and phases at each second expose a repeated first take.
    mix = root/'mix.wav'
    run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
        'aevalsrc=0.125*sin(2*PI*440.25*t)|0.1875*cos(2*PI*659.75*t):s=48000:d=2',
        '-c:a', 'pcm_s24le', mix)
    section=export([clip(0,0,3),clip(2,3,3,'fade',1)],'section',['--start','2.25','--end','4.25','--mix',str(mix),'--mix-is-trimmed'])
    assert abs(duration(section)-2)<.04;assert rgb(section,1.5)[2]>220

    # A flat imported project still declares its one picture lane and canvas.
    # The second angle starts one second into a portrait recording. Green in
    # the output means that the switch reset that camera's source clock.
    portrait = root/'portrait.mp4'
    run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=green:s=180x320:r=25:d=1',
        '-f', 'lavfi', '-i', 'color=blue:s=180x320:r=25:d=1',
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-threads', '2', portrait)
    lane = dict(id='picture', name='V1', visible=True, locked=False, rippleEnabled=True)
    cuts = [dict(clip(0, 0, 1), videoTrackId='picture'),
            dict(clip(1, 1, 1), videoTrackId='picture', sourceId='b')]
    video = dict(path=str(source), sources=[dict(id='b', path=str(portrait), duration=2)],
                 tracks=[lane], width=192, height=192, clips=cuts, duration=6, session={})
    segments = [dict(id=f'take-{t}', trackId='t', sourceId='s', name='Recorder', color='red',
                     startTime=t, sourceOffset=t, duration=1, gain=1, effects=[],
                     fadeInDuration=0, fadeOutDuration=0, fadeInCurve='linear', fadeOutCurve='linear')
                for t in (0, 1)]
    track = dict(id='t', name='Dialogue', volume=1, pan=0, muted=False, solo=False, segments=segments)
    project = dict(id='p', name='Angles', frameRate=25, sampleRate=48000, duration=2,
                   video=video, tracks=[track], masterEffects=[])
    recording = dict(id='s', name='Recorder', path=str(mix), duration=2, sampleRate=48000, channels=2)
    linked = root/'angles.crispaudio'
    linked.write_text(json.dumps(dict(format='crispaudio-project', version=3, project=project, sources=[recording])))
    # Compare both sides of the cut and every other sample without resampling
    # or downmixing. The float WAV can represent all 24-bit source values exactly.
    audio = root/'angles.wav'
    render_project(linked, audio)
    def stereo_pcm(path):
        streams = json.loads(run('ffprobe', '-v', 'error', '-show_entries', 'stream=sample_rate,channels',
                                 '-of', 'json', path))['streams']
        assert streams == [dict(sample_rate='48000', channels=2)], streams
        pcm = run('ffmpeg', '-v', 'error', '-i', path, '-t', '2.1', '-f', 's24le', '-')
        assert len(pcm) == 96000 * 6, (path, len(pcm))
        return pcm
    original, rendered = stereo_pcm(mix), stereo_pcm(audio)
    if original != rendered:
        i = next(i for i, (a, b) in enumerate(zip(original, rendered)) if a != b)
        raise AssertionError(f'PCM mismatch at frame {i // 6}, channel {(i // 3) % 2}')

    movie = root/'angles.mov'
    render_project(linked, movie, '--video', '--video-format', 'mov')
    streams = json.loads(run('ffprobe', '-v', 'error', '-count_frames', '-show_entries',
                             'stream=codec_type,width,height,avg_frame_rate,nb_read_frames,sample_rate,duration',
                             '-of', 'json', movie))['streams']
    picture, = [s for s in streams if s['codec_type'] == 'video']
    sound, = [s for s in streams if s['codec_type'] == 'audio']
    assert (picture['width'], picture['height'], picture['avg_frame_rate'], picture['nb_read_frames']) == (
        192, 192, '25/1', '50'), picture
    assert sound['sample_rate'] == '48000' and abs(float(sound['duration']) - 2) < .025, sound
    tone = run('ffmpeg', '-v', 'error', '-i', movie, '-vn', '-ac', '1', '-f', 'u8', '-')
    for second in (0, 1):
        window = tone[second*48000+12000:second*48000+36000]
        assert max(window) > 132 and min(window) < 124, second
    raw = run('ffmpeg', '-v', 'error', '-i', movie, '-an', '-fps_mode', 'passthrough',
              '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
    assert len(raw) == 50 * 192 * 192 * 3
    # Centered 192 x 108 and 108 x 192 content with 42 px bars on either side.
    for i in range(50):
        for x, y in [(96, 37), (96, 47), (96, 144), (96, 154), (4, 96), (187, 96)]:
            if i >= 25:
                x, y = y, x
            pos = ((i * 192 + y) * 192 + x) * 3
            pixel = raw[pos:pos+3]
            inside = 42 <= (y if i < 25 else x) < 150
            if inside:
                assert pixel[0 if i < 25 else 2] > 220, (i, x, y, pixel)
            else:
                assert max(pixel) < 12, (i, x, y, pixel)

    # Match the editor's per-axis canvas defaults on short direct edits.
    for axis, expected in [('width', (320, 1080)), ('height', (1920, 180))]:
        direct = export([dict(cuts[0], duration=2/25)], axis+'-only', ['--backend', 'ffmpeg'],
                        tracks=[lane], frameRate=25, **{axis: 320 if axis == 'width' else 180})
        actual = json.loads(run('ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0',
                                '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', direct))
        assert actual['streams'] == [dict(width=expected[0], height=expected[1], nb_read_frames='2')], actual
    composition = dict(x=0, y=0, scale=.5, rotation=0, opacity=1,
                       crop=dict(left=0, top=0, right=0, bottom=0))
    for name, changes in [
        ('hidden', dict(tracks=[dict(lane, visible=False)])),
        ('layers', dict(tracks=[lane, dict(lane, id='upper')])),
        ('odd-width', dict(width=193, height=192)), ('odd-height', dict(width=192, height=193)),
        ('composition', dict(clips=[dict(cuts[0], composition=composition)])),
    ]:
        edl, output = root/(name+'.json'), root/(name+'.mp4')
        edl.write_text(json.dumps(dict(path=str(source), clips=cuts[:1], tracks=[lane]) | changes))
        result = subprocess.run([CLI, 'edit-video', '--backend', 'ffmpeg', '--edit', edl, '--output', output],
                                capture_output=True)
        assert result.returncode != 0 and not output.exists(), (name, result.stderr)

    bad=root/'invalid.json';bad.write_text(json.dumps(dict(path=str(source),clips=[clip(0,0,3),clip(2,3,3)])))
    rejected=subprocess.run([CLI,'edit-video','--edit',str(bad),'--output',str(root/'invalid.mp4')],capture_output=True)
    assert rejected.returncode!=0 and not (root/'invalid.mp4').exists()
    print('Video edits passed for single-frame cuts, fractional gaps, fades, 17 transitions, section + mix, '
          'a sample-exact stereo cut, a linked two-camera project, aspect fit, unsupported layers and invalid overlap.')
