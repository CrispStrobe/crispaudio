#!/usr/bin/env python3
"""Prepare or check the IX-03a editor return exercise. Requires npm ci, FFmpeg and ffprobe.

  python3 scripts/check-editor-return.py --generate /tmp/ix03a
  python3 scripts/check-editor-return.py --check Render.mov --xml Return.xml

Import Exchange.xml, preserve the full four seconds including black and silence,
and export a 25 fps 16:9 movie with one stereo PCM track at 48 kHz, no processing.
Optionally supply a single-sequence xmeml return. Keep editor/build/settings with
the results. A passing Reference.mov checks the harness only, not any editor.
"""
import argparse
from fractions import Fraction
import json
from pathlib import Path
import struct
import subprocess
import wave

from exchange_bridge import crisp

FPS, HZ, SAMPLES = 25, 48000, 1920
WIDTH, HEIGHT = 320, 180
# (record frame, source frame, frame count). Picture cuts at 50, audio at 45.
PICTURE = [(10, 25, 40), (50, 75, 40)]
SOUND = [(5, 20, 40), (45, 70, 45)]
PRORES = ['-c:v', 'prores_ks', '-profile:v', '0', '-pix_fmt', 'yuv422p10le', '-threads:v', '1']


def ffmpeg(*args, data=None):
    return subprocess.run(['ffmpeg', '-v', 'error', '-n', '-nostdin', '-filter_threads', '1',
                           '-filter_complex_threads', '1', *args], input=data, stdout=subprocess.PIPE,
                          check=True, timeout=60).stdout


def slate(frame):
    # Large decimal digits plus an eight-cell code. Reserve zero for the black gaps.
    image = bytearray([24]) * (WIDTH * HEIGHT)

    def box(x, y, size):
        for row in range(y, y + size):
            start = row * WIDTH + x
            image[start:start + size] = bytes([235]) * size

    for bit in range(8):
        if (frame + 1) & (1 << bit):
            box(bit * 40 + 6, 6, 28)
    digits = ('75557', '26227', '71747', '71717', '55711', '74717', '74757', '71111', '75757', '75717')
    for column, digit in enumerate(f'{frame:03}'):
        for y, row in enumerate(digits[int(digit)]):
            for x in range(3):
                if int(row) & (4 >> x):
                    box(50 + column * 80 + x * 20, 56 + y * 20, 19)
    return image


def pulses(edits, channel):
    # L is frame locked. R encodes the source frame in its sample delay.
    return [(start + i) * SAMPLES + channel * (240 + source + i)
            for start, source, length in edits for i in range(length) if (source + i) % 5 == 0]


def timeline(folder):
    def lane(kind, key, edits, enabled=True):
        clips = [dict(name=f'{kind} {i + 1}', mediaKey=key, startTime=start / FPS,
                      sourceOffset=source / FPS, duration=length / FPS, linkGroup=str(i) if enabled else None)
                 for i, (start, source, length) in enumerate(edits)]
        return dict(kind=kind, name=kind if enabled else 'Mute guard', enabled=enabled, clips=clips)

    return dict(name='IX-03a', frameRate=FPS, sampleRate=HZ, duration=4, globalStart=3600,
                width=WIDTH, height=HEIGHT, warnings=[],
                markers=[dict(name='Picture cut', start=2, duration=0)],
                tracks=[lane('Video', 'v', PICTURE), lane('Audio', 'a', SOUND),
                        lane('Audio', 'a', [(0, 25, 5)], False)],
                media=[dict(kind='Video', key='v', name='Slate.mov', url=(folder / 'Slate.mov').as_uri(),
                            duration=5, sourceStart=7200, reel='R01', width=WIDTH, height=HEIGHT),
                       dict(kind='Audio', key='a', name='Clicks.wav', url=(folder / 'Clicks.wav').as_uri(),
                            duration=5, channels=2, sampleRate=HZ)])


def generate(folder):
    folder.mkdir(parents=True, exist_ok=False)
    movie, audio = folder / 'Slate.mov', folder / 'Clicks.wav'
    ffmpeg('-f', 'rawvideo', '-pix_fmt', 'gray', '-s', '320x180', '-r', '25', '-i', '-',
           *PRORES, '-timecode', '02:00:00:00', movie, data=b''.join(map(slate, range(125))))
    pcm = bytearray(5 * HZ * 4)
    for channel in range(2):
        for sample in pulses([(0, 0, 125)], channel):
            for i in range(16):
                struct.pack_into('<h', pcm, 4 * (sample + i) + channel * 2, 16000 if i < 8 else -16000)
    with wave.open(str(audio), 'wb') as wav:
        wav.setparams((2, 2, HZ, 0, 'NONE', 'not compressed'))
        wav.writeframes(pcm)

    exported, = crisp([dict(cuts=timeline(folder))])
    xml, reference = folder / 'Exchange.xml', folder / 'Reference.mov'
    xml.write_text(exported['text'], encoding='utf-8')
    (folder / 'Warnings.json').write_text(json.dumps(exported['warnings'], indent=2), encoding='utf-8')
    # Independent trim graph exercises the actual source files without reading the XML.
    filters = (
        '[0:v]split[v1][v2];[v1]trim=start_frame=25:end_frame=65,setpts=PTS-STARTPTS[v3];'
        '[v2]trim=start_frame=75:end_frame=115,setpts=PTS-STARTPTS[v4];'
        '[v3][v4]concat=n=2:v=1:a=0,fps=25,tpad=start=10:stop=10[v];'
        '[1:a]asplit[a1][a2];[a1]atrim=start_sample=38400:end_sample=115200,asetpts=PTS-STARTPTS[a3];'
        '[a2]atrim=start_sample=134400:end_sample=220800,asetpts=PTS-STARTPTS[a4];'
        '[a3][a4]concat=n=2:v=0:a=1,adelay=9600S:all=1,apad=whole_len=192000[a]')
    ffmpeg('-i', movie, '-i', audio, '-filter_complex', filters, '-map', '[v]', '-map', '[a]',
           *PRORES, '-c:a', 'pcm_s16le', '-timecode', '01:00:00:00', reference)
    return reference, xml


def expect(label, actual, expected):
    if actual != expected:
        raise ValueError(f'{label}: expected {expected}, got {actual}')


def check_render(movie):
    info = subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', movie], timeout=20)
    streams = json.loads(info)['streams']
    video, = [s for s in streams if s['codec_type'] == 'video']
    audio, = [s for s in streams if s['codec_type'] == 'audio']
    expect('picture shape', Fraction(video['width'], video['height']), Fraction(16, 9))
    expect('frame rate', Fraction(video['avg_frame_rate']), FPS)
    expect('audio', (audio['channels'], int(audio['sample_rate']), audio['codec_name'].startswith('pcm_')),
           (2, HZ, True))
    expect('stream start', video['start_pts'] * Fraction(video['time_base']),
           audio['start_pts'] * Fraction(audio['time_base']))

    raw = ffmpeg('-i', movie, '-map', '0:v:0', '-vf', 'scale=320:180', '-pix_fmt', 'gray',
                 '-fps_mode', 'passthrough', '-frames:v', '101', '-f', 'rawvideo', '-')
    expect('video bytes', len(raw), WIDTH * HEIGHT * 100)
    expected = [None] * 100
    for start, source, length in PICTURE:
        expected[start:start + length] = range(source, source + length)
    for frame, wanted in enumerate(expected):
        row = frame * WIDTH * HEIGHT + 20 * WIDTH
        code = sum(1 << bit for bit in range(8) if raw[row + bit * 40 + 20] > 128)
        expect(f'slate at frame {frame}', code - 1 if code else None, wanted)

    raw = ffmpeg('-i', movie, '-map', '0:a:0', '-t', '5', '-f', 's16le', '-')
    expect('stereo PCM bytes', len(raw), 4 * HZ * 4)
    for channel in range(2):
        positions, high = [], False
        for i, pair in enumerate(struct.iter_unpack('<hh', raw)):
            active = abs(pair[channel]) > 2048
            if active and not high:
                positions.append(i)
            high = active
        wanted = pulses(SOUND, channel)
        label = 'LR'[channel] + ' click'
        expect(f'{label} count', len(positions), len(wanted))
        for i, (actual, target) in enumerate(zip(positions, wanted, strict=True), 1):
            expect(f'{label} {i} sample', actual, target)
    print('Render OK: 100 slates/gaps, 192000 stereo sample frames, 17 clicks per channel.')


def check_xml(path):
    if path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError('XML exceeds 8 MiB')
    result, = crisp([dict(xml=path.read_text(encoding='utf-8'), index=0)])
    expect('sequence count', len(result['names']), 1)
    cuts = result['cuts']
    expect('sequence', (cuts['frameRate'], cuts['globalStart'], cuts['duration']), (25, 3600, 4))
    expect('markers', cuts['markers'], timeline(path.parent)['markers'])
    tracks = [t for t in cuts['tracks'] if t['clips']]
    expect('tracks', [(t['kind'], t['enabled']) for t in tracks],
           [('Video', True), ('Audio', True), ('Audio', False)])
    media = {m['key']: m for m in cuts['media']}
    for track, edits in zip(tracks, (PICTURE, SOUND, [(0, 25, 5)]), strict=True):
        for clip, (start, source, length) in zip(track['clips'], edits, strict=True):
            expect('edit', (clip['startTime'], clip['sourceOffset'], clip['duration']),
                   (start / FPS, source / FPS, length / FPS))
            file = media[clip['mediaKey']]
            if track['kind'] == 'Audio':
                expect('audio source', (file.get('channels'), file.get('sampleRate')), (2, HZ))
            else:
                expect('camera', (file.get('reel'), file.get('sourceStart')), ('R01', 7200))
    links = [[clip.get('linkGroup') for clip in track['clips']] for track in tracks]
    expect('two distinct picture groups', len(set(filter(None, links[0]))), 2)
    expect('audio links', links[1:], [links[0], [None]])
    print('XML OK: clocks, reel, cuts, links, mute, stereo and marker.')
    for warning in cuts['warnings']:
        print(warning)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--generate', type=Path, help='new directory for sources, XML, warnings and reference')
    action.add_argument('--check', type=Path, help='full four-second render')
    parser.add_argument('--xml', type=Path, help='also verify a returned xmeml file')
    args = parser.parse_args()
    if args.generate and args.xml:
        parser.error('--xml requires --check')
    try:
        render, document = generate(args.generate.resolve()) if args.generate else (args.check, args.xml)
        check_render(render.resolve())
        if document:
            check_xml(document.resolve())
    except (KeyError, ValueError, ZeroDivisionError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f'Check failed: {error}\n')
