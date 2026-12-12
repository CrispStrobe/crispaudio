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
# Camera and output lengths. Each cut ends exactly at the 3,600-frame limit.
WINDOWS = ((900, 3600), (3600, 900), (3599, 3557), (1, 4), (1, 1))
LIMIT, BITS, HEIGHT = 3600, 12, 16
WIDTH = BITS * 8
# Hold a frame in the middle and the very last frame, including both
# duration limits. The interior hold must not advance into the next slate.
HOLDS = ((0, 1), (1782, 11), (LIMIT - 1, LIMIT))


def slate(n):
    # Twelve eight-pixel bars encode the camera frame number.
    return b''.join(bytes([240 if n & (1 << k) else 12]) * 8 for k in range(BITS)) * HEIGHT


def render(cli, source, clock, offset, consumed, length, *, reject=False, freeze=False):
    fps = float(clock)
    settings = dict(frameRate=fps, offset=offset / fps, duration=consumed / fps, rate=consumed / length,
                    reverse=False, semitones=0, preservePitch=False, video=True, otioPicture=True)
    if freeze:
        settings.update(rate=0, freezeFrames=length)
    opts = source.with_suffix('.json')
    opts.write_text(json.dumps(settings), encoding='utf-8')
    kind = 'hold' if freeze else str(consumed)
    out = source.parent / f'{source.stem}-{kind}-{length}{"-wrong" if reject else ""}.mp4'
    result = subprocess.run([cli, '--backend', 'ffmpeg', 'retime-media', '--input', source,
                             '--output', out, '--settings', opts], stderr=subprocess.PIPE)
    if result.returncode and not reject:
        raise AssertionError((source, clock, consumed, length, result.stderr))
    if reject:
        if not result.returncode or b'constant-rate' not in result.stderr or out.exists():
            raise AssertionError((source, clock, result.stderr, out.exists()))
    elif not out.is_file():
        raise AssertionError(f'Missing render at {clock} fps: {out}')
    return out


def verify(movie, clock, offset, consumed, length):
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
        expected = offset + i * consumed // length
        if number != expected or frame['pts'] * tick != i:
            raise AssertionError((movie, clock, i, number, expected, frame['pts'] * tick))


def check(folder, cli, clock, raw):
    source = folder / 'camera.avi'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pixel_format', 'gray',
                    '-video_size', f'{WIDTH}x{HEIGHT}', '-framerate', str(clock), '-i', 'pipe:',
                    '-c:v', 'ffv1', source], input=raw, check=True)
    for consumed, length in WINDOWS:
        offset = LIMIT - consumed
        movie = render(cli, source, clock, offset, consumed, length)
        verify(movie, clock, offset, consumed, length)
    for offset, length in HOLDS:
        movie = render(cli, source, clock, offset, 1, length, freeze=True)
        verify(movie, clock, offset, 1, length)

    # With one frame PTS zero matches every rate. Its duration must also match.
    single = folder / 'single.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'lavfi', '-i', f'color=size=16x16:rate={clock}',
                    '-frames:v', '1', '-c:v', 'libx264', single], check=True)
    render(cli, single, clock, 0, 1, 4)
    other = Fraction(60000, 1001) if clock == 60 else Fraction(60)
    render(cli, single, other, 0, 1, 4, reject=True)
    print(f'PASS {clock} fps: {len(WINDOWS)} speed and {len(HOLDS)} freeze renders, '
          f'{sum(n for _, n in WINDOWS + HOLDS)} decoded frames, '
          'single-frame camera accepted and wrong clock refused')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cli', type=Path)
    args = parser.parse_args()
    pictures = b''.join(map(slate, range(LIMIT)))
    for rate in CLOCKS:
        with TemporaryDirectory() as temp:
            check(Path(temp), args.cli.resolve(), rate, pictures)
