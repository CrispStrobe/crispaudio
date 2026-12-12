#!/usr/bin/env python3
"""Exercise native OTIO picture limits with the media CLI, FFmpeg and FFprobe.

Requires FFV1 and libx264. No browser, npm or Python packages are needed.
"""
import argparse
from fractions import Fraction
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

CLOCKS = (Fraction(24000, 1001), Fraction(30000, 1001), Fraction(60000, 1001),
          Fraction(50), Fraction(60))
# Camera and output lengths. Each cut ends exactly at the short source's EOF.
WINDOWS = ((900, 3600), (3600, 900), (3599, 3557), (1, 4), (1, 1))
LIMIT, PREFIX, BITS, HEIGHT = 3600, 216_000, 18, 16
WIDTH = BITS * 8
# Hold a frame in the middle and the very last frame, including both
# duration limits. The interior hold must not advance into the next slate.
HOLDS = ((0, 1), (1782, 11), (LIMIT - 1, LIMIT))
REVERSES = ((13, 13), (LIMIT, LIMIT), *WINDOWS, (6, 8), (6, 4))


def slate(n):
    # Eighteen eight-pixel bars encode the absolute camera frame number.
    return b''.join(bytes([240 if n & (1 << k) else 12]) * 8 for k in range(BITS)) * HEIGHT


def render(cli, source, clock, offset, consumed, length, *, reject=None, freeze=False, reverse=False, rate=None):
    fps = float(clock)
    settings = dict(frameRate=fps, offset=offset / fps, duration=consumed / fps,
                    rate=consumed / length if rate is None else rate,
                    reverse=reverse, semitones=0, preservePitch=False, video=True, otioPicture=True)
    if freeze:
        settings.update(rate=0, freezeFrames=length)
    opts = source.with_suffix('.json')
    opts.write_text(json.dumps(settings), encoding='utf-8')
    kind = 'hold' if freeze else ('reverse-' if reverse else '') + str(consumed)
    out = source.parent / f'{source.stem}-{offset}-{kind}-{length}{"-wrong" if reject else ""}.mp4'
    result = subprocess.run([cli, '--backend', 'ffmpeg', 'retime-media', '--input', source,
                             '--output', out, '--settings', opts], stderr=subprocess.PIPE)
    if result.returncode and not reject:
        raise AssertionError((source, clock, consumed, length, result.stderr))
    if reject:
        if not result.returncode or reject not in result.stderr or out.exists():
            raise AssertionError((source, clock, result.stderr, out.exists()))
    elif not out.is_file():
        raise AssertionError(f'Missing render at {clock} fps: {out}')
    return out


def verify(movie, clock, offset, consumed, length, *, reverse=False):
    info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
        'stream=codec_name,time_base,duration_ts:frame=pts:frame_side_data=', '-of', 'json', movie]))
    stream, = info['streams']
    tick = Fraction(stream['time_base']) * clock
    if stream['codec_name'] != 'h264' or stream['duration_ts'] * tick != length:
        raise AssertionError((movie, clock, stream))
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', movie, '-fps_mode', 'passthrough',
                                   '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:'])
    if len(raw) != length * WIDTH * HEIGHT or len(info['frames']) != length:
        raise AssertionError(f'Unexpected decoded frame count for {movie}')
    for i, frame in enumerate(info['frames']):
        # Sample the centre of each bar after lossy H.264 encoding.
        pos = (i * HEIGHT + HEIGHT // 2) * WIDTH + 4
        number = sum(1 << k for k in range(BITS) if raw[pos + k * 8] > 128)
        expected = offset + (consumed - 1 - i * consumed // length if reverse else i * consumed // length)
        if number != expected or frame['pts'] * tick != i:
            raise AssertionError((movie, clock, i, number, expected, frame['pts'] * tick))


def camera(source, clock, raw, padding=0):
    # Only send the numbered tail over the pipe for a long camera.
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pixel_format', 'gray',
                    '-video_size', f'{WIDTH}x{HEIGHT}', '-framerate', str(clock), '-i', 'pipe:',
                    '-vf', f'tpad=start={padding}', '-c:v', 'ffv1', '-threads', '1', source],
                   input=raw, check=True)


def check(folder, cli, clock, raw):
    source = folder / 'camera.avi'
    camera(source, clock, raw)
    for consumed, length in WINDOWS:
        offset = LIMIT - consumed
        movie = render(cli, source, clock, offset, consumed, length)
        verify(movie, clock, offset, consumed, length)
    for offset, length in HOLDS:
        movie = render(cli, source, clock, offset, 1, length, freeze=True)
        verify(movie, clock, offset, 1, length)
    for consumed, length in REVERSES:
        offset = LIMIT - consumed
        movie = render(cli, source, clock, offset, consumed, length, reverse=True)
        verify(movie, clock, offset, consumed, length, reverse=True)
    # Reverse still requires an admitted exact ratio and cannot be a freeze.
    for consumed, length in ((1, 5), (5, 1)):
        render(cli, source, clock, 0, consumed, length, reverse=True,
               reject=b'Invalid OTIO picture speed or freeze frame')
    render(cli, source, clock, 0, 1, 4, reverse=True, freeze=True,
           reject=b'Invalid OTIO picture speed window')
    render(cli, source, clock, 0, 24, 16, reverse=True, rate=1.500000001,
           reject=b'Invalid OTIO picture speed window')

    # With one frame PTS zero matches every rate. Its duration must also match.
    single = folder / 'single.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'lavfi', '-i', f'color=size=16x16:rate={clock}',
                    '-frames:v', '1', '-c:v', 'libx264', single], check=True)
    render(cli, single, clock, 0, 1, 4)
    other = Fraction(60000, 1001) if clock == 60 else Fraction(60)
    render(cli, single, other, 0, 1, 4, reject=b'constant-rate')
    render(cli, single, clock, 0, 1, 4, reverse=True)
    render(cli, single, other, 0, 1, 4, reverse=True, reject=b'constant-rate')
    print(f'PASS {clock} fps: {len(WINDOWS)} speed, {len(HOLDS)} freeze and {len(REVERSES)} reverse renders, '
          f'{sum(n for _, n in WINDOWS + HOLDS + REVERSES)} decoded frames, '
          'single-frame camera accepted and wrong clock refused', flush=True)


def check_late_cuts(folder, cli):
    clock = Fraction(60000, 1001)
    source = folder / 'long.avi'
    # One extra numbered frame distinguishes the scan limit from EOF.
    offset = PREFIX - LIMIT
    camera(source, clock, b''.join(map(slate, range(offset, PREFIX + 1))), padding=offset)
    movie = render(cli, source, clock, offset, LIMIT, 3557)
    verify(movie, clock, offset, LIMIT, 3557)
    hold = render(cli, source, clock, PREFIX - 1, 1, 11, freeze=True)
    verify(hold, clock, PREFIX - 1, 1, 11)
    for consumed, length in ((LIMIT, LIMIT), (LIMIT, 900), (900, LIMIT), (3599, 3557)):
        offset = PREFIX - consumed
        backwards = render(cli, source, clock, offset, consumed, length, reverse=True)
        verify(backwards, clock, offset, consumed, length, reverse=True)

    window_error = b'Invalid OTIO picture speed window'
    render(cli, source, clock, PREFIX, 1, 11, freeze=True, reject=window_error)
    render(cli, source, clock, 0, LIMIT + 1, 1801, reject=window_error)
    render(cli, source, clock, 0, 1, LIMIT + 1, freeze=True, reject=window_error)
    render(cli, source, clock, PREFIX, 1, 4, reverse=True, reject=window_error)
    render(cli, source, clock, 0, LIMIT + 1, 1801, reverse=True, reject=window_error)
    render(cli, source, clock, 0, 901, LIMIT + 4, reverse=True, reject=window_error)

    # A single timestamp is one tick late after the old prefix limit. The
    # clock is back on time long before the requested frame, so checking
    # just the cut or seeking directly to it would miss this error.
    jitter = folder / 'jitter.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'lavfi', '-i', f'color=size=16x16:rate={clock}',
                    '-frames:v', '4160', '-vf', r'settb=1/60000,setpts=PTS+eq(N\,3700)',
                    '-fps_mode', 'passthrough', '-enc_time_base', '1:60000',
                    '-video_track_timescale', '60000', '-movie_timescale', '60000',
                    '-c:v', 'libx264', '-bf', '0', jitter], check=True)
    probe = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
        'stream=time_base:frame=pts:frame_side_data=', '-of', 'json', jitter]))
    if (probe['streams'][0]['time_base'] != '1/60000' or
            [frame['pts'] for frame in probe['frames'][:4098]] !=
            [i * 1001 + (i == 3700) for i in range(4098)]):
        raise AssertionError('Expected just one displaced timestamp before the late hold')
    # Stop at the exclusive boundary. A later error is irrelevant, one
    # exactly on that boundary or earlier in the prefix must be rejected.
    render(cli, jitter, clock, 3698, 1, 11, freeze=True)
    for start in (3699, 4096):
        render(cli, jitter, clock, start, 1, 11, freeze=True, reject=b'constant-rate')
    render(cli, jitter, clock, 3699, 1, 4, reverse=True, reject=b'constant-rate')
    render(cli, jitter, clock, 4096, 6, 4, reverse=True, reject=b'constant-rate')
    print(f'PASS {clock} fps: 15,225 decoded frames through camera frame {PREFIX - 1}, '
          'six overruns refused, PTS error after, at and before the cut end checked', flush=True)


def check_reverse_budget(folder, cli):
    source = folder / 'full-hd.mp4'
    clock = Fraction(25)
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'lavfi', '-i', 'color=size=1920x1080:rate=25',
                    '-frames:v', '33', '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '2', source], check=True)
    # The conservative padded-frame charge exceeds 256 MiB at 33 frames.
    # Reject before the reverse filter can allocate its frame buffer.
    for length in (33, 11):
        render(cli, source, clock, 0, 33, length, reverse=True,
               reject=b'OTIO reverse picture buffer limit exceeded')
    # Buffer admission counts the input frames before speed sampling: a
    # quarter-speed cut may repeat them, a fast cut may omit some of them.
    for length in (32, 128, 8):
        accepted = render(cli, source, clock, 1, 32, length, reverse=True)
        info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
            'stream=nb_frames,time_base,duration_ts', '-of', 'json', accepted]))
        stream, = info['streams']
        assert stream['nb_frames'] == str(length) and Fraction(stream['time_base']) * stream['duration_ts'] * clock == length
    # An ordinary cut of the same frames keeps the established streaming path.
    render(cli, source, clock, 0, 33, 33)
    print('PASS 1080p: 32 input frames at 0.25x, 1x and 4x accepted; 33 at 1x and 3x refused without output', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cli', type=Path)
    args = parser.parse_args()
    pictures = b''.join(map(slate, range(LIMIT)))
    for rate in CLOCKS:
        with TemporaryDirectory() as temp:
            check(Path(temp), args.cli.resolve(), rate, pictures)
    with TemporaryDirectory() as temp:
        check_late_cuts(Path(temp), args.cli.resolve())
    with TemporaryDirectory() as temp:
        check_reverse_budget(Path(temp), args.cli.resolve())
