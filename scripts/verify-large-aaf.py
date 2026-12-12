#!/usr/bin/env python3
"""Verify large, generated embedded AAF files. Requires pyaaf2==1.7.1.

Build with cargo build --locked --release --manifest-path aaf/Cargo.toml --example exchange
and cargo build --locked --release --manifest-path scripts/craft-aaf-probe/Cargo.toml
--target-dir media/target-cli/craft-aaf. Pass the exchange and craft probe paths below.
Allow 5 GiB temporary disk space, 9 GiB for --four-gib or --rf64, or 10 GiB for --riff-boundary
with native extraction, on a volume that supports sparse input WAVs.
The --eight-gib fixture needs 9 GiB with --readers-only or 17 GiB with extraction.
The small --smoke case checks the same readers without crossing 2 GiB.
"""
import argparse
from contextlib import contextmanager
from dataclasses import dataclass
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic
import wave

import aaf2

from aaf_exchange import get_timecode, sound_slot
from check_aaf_cfb import audit, require, FREE, LOCK, SECTOR

RATE = 48000
MIB = 1 << 20
CLOCK = dict(num=30000, den=1001, drop=True, frame=107892, sub=None)
NAME = 'Offline • multi-track'
SENTINEL = 0xffffffff


@dataclass(frozen=True)
class Stem:
    name: str
    channels: int
    width: int
    frames: int
    start: int

    @property
    def stride(self):
        return self.channels * self.width

    @property
    def size(self):
        return self.frames * self.stride

    @property
    def duration(self):
        return self.frames - 2 * RATE

    def track(self, index, private=0):
        clip = dict(name=self.name, start=self.start, offset=RATE + private,
                    source=index, length=self.duration)
        return dict(name=self.name, rate=RATE, length=self.start + self.duration + 1, clips=[clip])

    def fixture(self, path):
        # One excluded frame on both sides of the requested one-second handles.
        # Sparse interiors carry unique marks every MiB. Fill the first and last
        # 16 MiB to expose even a small displacement at the physical range lock.
        payload = self.size + 2 * self.stride
        expected = hashlib.sha256()
        with path.open('wb') as file:
            riff_size = payload + 36 + payload % 2
            if riff_size > SENTINEL:
                file.write(struct.pack('<4sI8sIQQQI', b'RF64', SENTINEL, b'WAVEds64', 28,
                                       riff_size + 36, payload, self.frames + 2, 0))
                data_size = SENTINEL
            else:
                file.write(struct.pack('<4sI4s', b'RIFF', riff_size, b'WAVE'))
                data_size = payload
            file.write(struct.pack('<4sIHHIIHH4sI', b'fmt ', 16, 1, self.channels, RATE, RATE * self.stride,
                                   self.stride, self.width * 8, b'data', data_size))
            file.write(b'\x81' * self.stride)
            for offset in range(0, self.size, MIB):
                count = min(MIB, self.size - offset)
                around_lock = self.size > 3 << 30 and abs(offset - (2 << 30)) <= 16 * MIB
                filled = count if around_lock or min(offset, self.size - offset) <= 16 * MIB else 16384
                block = hashlib.shake_128(struct.pack('<IQ', self.stride, offset)).digest(filled)
                file.write(block)
                file.seek(count - filled, 1)
                expected.update(block)
                expected.update(bytes(count - filled))
            file.write(b'\x7f' * self.stride + bytes(payload % 2))
        source = dict(name=path.name, url=path.as_uri(), reel='', rate=RATE, channels=self.channels,
                      frames=self.frames + 2, clock=None)
        return source, expected.hexdigest()


def bounded_child():
    # Restrict the exchange CLI and the independent Craft reader, not Python.
    if sys.platform != 'linux':
        return {}
    import resource

    def limit():
        resource.setrlimit(resource.RLIMIT_AS, (128 * MIB, 128 * MIB))

    return dict(preexec_fn=limit)


def invoke(*command, edit=None, reject=False):
    run = subprocess.run(command, input=json.dumps(edit).encode() if edit else None,
                         capture_output=True, timeout=900, **bounded_child())
    require(run.returncode == (1 if reject else 0), f'{command[1]} failed: {run.stderr!r}')
    if reject:
        # StorageFull (e.g. on --readers-only runs) would be a false positive.
        require(b'InvalidData' in run.stderr, f'unexpected rejection: {run.stderr!r}')
        return
    return json.loads(run.stdout)


def hash_stream(read, size, expected, reader):
    digest = hashlib.sha256()
    while size:
        block = read(min(size, MIB))
        require(0 < len(block) <= size, f'{reader} short stream')
        digest.update(block)
        size -= len(block)
    require(digest.hexdigest() == expected, f'{reader} PCM hash mismatch')


def check_python(path, stems, hashes):
    with aaf2.open(str(path), 'r') as doc:
        comp, = doc.content.toplevel()
        require(comp.name == NAME and len(doc.content.essencedata) == len(stems), 'pyaaf2 composition')
        tc = get_timecode(comp)
        fps = Fraction(CLOCK['num'], CLOCK['den'])
        require(tc.start == CLOCK['frame'] / fps and tc.fps == fps and tc.drop, 'pyaaf2 clock')
        slots = [slot for slot in comp.slots if slot.media_kind == 'Sound']
        for slot, stem in zip(slots, stems, strict=True):
            lead, cut, tail = slot.segment.components
            require((slot.name, slot.edit_rate, slot.segment.length) ==
                    (stem.name, RATE, stem.start + stem.duration + 1), 'pyaaf2 timeline')
            require((lead.length, cut.length, tail.length, cut.start) ==
                    (stem.start, stem.duration, 1, RATE), 'pyaaf2 handles')
            link = sound_slot(cut.mob, cut.slot_id, RATE)
            mob, desc = link.mob, link.mob.descriptor
            require(link.length == stem.frames and mob.mob_id == mob.essence.mob_id and
                    isinstance(desc, aaf2.essence.PCMDescriptor) and not len(desc['Locator']),
                    'pyaaf2 embedded file mob')
            for key, expected in dict(Length=stem.frames, Channels=stem.channels, BlockAlign=stem.stride,
                                      QuantizationBits=stem.width * 8, AudioSamplingRate=RATE,
                                      SampleRate=RATE, AverageBPS=RATE * stem.stride).items():
                require(desc[key].value == expected, f'pyaaf2 {key}')
            stream = mob.essence.open('r')
            hash_stream(stream.read, stem.size, hashes[stem.size], 'pyaaf2')
            require(not stream.read(1), 'unexpected pyaaf2 trailing byte')


def check_craft(binary, path, stems, hashes):
    with subprocess.Popen([binary, 'stream', path], stdout=subprocess.PIPE, **bounded_child()) as probe:
        try:
            summary = json.loads(probe.stdout.readline(MIB))
            require((summary['name'], summary['rate'], summary['startTC'], summary['drop']) ==
                    (NAME, RATE, CLOCK['frame'], True), 'Craft composition')
            by_id = {}
            for track, stem in zip(summary['tracks'], stems, strict=True):
                cut, = track['cuts']
                require((track['name'], track['length'], cut['start'], cut['offset'], cut['length']) ==
                        (stem.name, stem.start + stem.duration + 1, stem.start, RATE, stem.duration),
                        'Craft timeline or handles')
                by_id[cut['source']] = stem
            require(len(by_id) == len(summary['sources']) == len(stems), 'Craft source count')
            for i, source in enumerate(summary['sources']):
                stem = by_id[i]
                require(source == dict(rate=RATE, channels=stem.channels, bits=stem.width * 8,
                                       stride=stem.stride, frames=stem.frames, path=None),
                        'Craft embedded layout')
                hash_stream(probe.stdout.read, stem.size, hashes[stem.size], 'Craft')
            require(not probe.stdout.read(1) and probe.wait(timeout=30) == 0, 'Craft stream EOF')
        finally:
            if probe.poll() is None:
                probe.kill()


def check_browser(edit, output, edges, ranges):
    import os
    import runpy
    from playwright.sync_api import sync_playwright
    vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda r: r.fulfill(content_type='text/html',
                       body='<!doctype html><input type="file" multiple>'))
            page.goto(url)
            page.set_input_files('input', sorted(output.glob('*.wav'), reverse=True))
            return page.evaluate("""async data => {
              const {reopenExtractedAaf} = await import('/scripts/reopen-extracted-aaf.mjs');
              return reopenExtractedAaf(data);
            }""", dict(edit=edit, edges=edges, ranges=ranges))
        finally:
            browser.close()


def original_identity(path, stem):
    """Independent project v6 digest of all source frames, including private ones."""
    remaining = (stem.frames + 2) * stem.stride
    group = b''
    with path.open('rb') as source:
        source.seek(80)
        while remaining:
            run = hashlib.sha256(group)
            for _ in range(1024):
                size = min(remaining, 131072 * stem.stride)
                block = source.read(size)
                require(len(block) == size, 'short RF64 input page')
                run.update(hashlib.sha256(block).digest())
                remaining -= size
                if not remaining:
                    break
            group = run.digest()
    return dict(sha256=group.hex(), bits=stem.width * 8)


def check_wave_header(wav, stem):
    # Python's wave reader handles RIFF only. For RF64 verify each field
    # directly, including the 64-bit sizes with and without word padding.
    size = wav.stat().st_size
    if 36 + stem.size + stem.size % 2 <= SENTINEL:
        require(size == 44 + stem.size + stem.size % 2, 'RIFF file length')
        with wave.open(str(wav)) as file:
            require(file.getparams()[:4] == (stem.channels, stem.width, RATE, stem.frames),
                    'extracted WAV layout')
        return 44
    require(size == 80 + stem.size + stem.size % 2, 'RF64 file length')
    with wav.open('rb') as file:
        require(file.read(20) == b'RF64\xff\xff\xff\xffWAVEds64\x1c\0\0\0', 'RF64 header')
        require(struct.unpack('<QQQI', file.read(28)) == (size - 8, stem.size, stem.frames, 0), 'RF64 ds64')
        require(struct.unpack('<4sIHHIIHH', file.read(24)) ==
                (b'fmt ', 16, 1, stem.channels, RATE, RATE * stem.stride, stem.stride, stem.width * 8),
                'RF64 PCM layout')
        require(file.read(8) == b'data\xff\xff\xff\xff', 'RF64 data sentinel')
        return file.tell()


def check_extraction(binary, path, output, stems, hashes, link):
    result = invoke(binary, 'extract-linked' if link else 'extract', path, output)
    edges, ranges = [], {}
    require(result['name'] == NAME and result['clock'] == CLOCK and
            result['tracks'] == [s.track(i) for i, s in enumerate(stems)], 'native extraction edit')
    for i, (src, stem) in enumerate(zip(result['sources'], stems, strict=True), 1):
        wav = output / f'{i:04}.wav'
        require(src['url'] == wav.as_uri() and src['frames'] == stem.frames and
                src['channels'] == stem.channels and src['rate'] == RATE, 'native extraction file')
        offset = check_wave_header(wav, stem)
        ranges[wav.name] = [offset, offset + stem.size]
        with wav.open('rb') as file:
            file.seek(offset)
            hash_stream(file.read, stem.size, hashes[stem.size], 'WAV')
            require(file.read(2) == bytes(stem.size % 2), 'extracted WAV padding or trailing bytes')
            if link:
                pair = []
                for pos in [0, stem.frames - 1]:
                    file.seek(offset + pos * stem.stride)
                    raw, w = file.read(stem.stride), stem.width
                    pair.append([int.from_bytes(raw[j:j+w], 'little', signed=True) / (1 << (8*w - 1))
                                 for j in range(0, stem.stride, w)])
                edges.append(pair)
    if link:
        return check_browser(result, output, edges, ranges)


@contextmanager
def replace(path, offset, new):
    with path.open('r+b') as file:
        file.seek(offset)
        original = file.read(len(new))
        require(original != new and len(original) == len(new), 'ineffective negative control')
        file.seek(offset)
        file.write(new)
        file.flush()
        try:
            yield
        finally:
            file.seek(offset)
            file.write(original)


def negatives(binary, path, layout, hashes):
    controls = []
    if layout['rangeLockSid'] is not None:
        with path.open('rb') as file:
            header = file.read(SECTOR)
        # LOCK - 1 belongs to the same FAT sector as LOCK. It must skip
        # directly to LOCK + 1 in this fixture, never into the reserved space.
        controls = [
            (layout['lockFatOffset'], struct.pack('<I', FREE), 'range-lock FAT', 'range-lock'),
            (layout['lockFatOffset'] - 4, struct.pack('<I', LOCK), 'incoming lock pointer', 'incoming range-lock'),
            ((LOCK + 1) * SECTOR, b'\x01', 'range-lock contents', 'range-lock'),
            (80, header[76:80], 'duplicate FAT reference', 'repeated FAT'),
            (68, struct.pack('<I', FREE), 'missing DIFAT extension', 'sector outside file'),
        ]
    for offset, data, name, reason in controls:
        with replace(path, offset, data):
            try:
                audit(path, hashes, hash_pcm=False)
            except AssertionError as error:
                require(reason in str(error), f'unrelated allocation failure: {error}')
            else:
                raise AssertionError(f'accepted {name} corruption')
            output = path.parent / 'invalid'
            before = set(path.parent.iterdir())
            invoke(binary, 'extract', path, output, reject=True)
            require(before == set(path.parent.iterdir()), 'published or leaked invalid extraction')
    # A PCM edit is legitimate for an AAF reader. The independent digest must
    # still catch it even if the descriptor and every allocation remain valid.
    sid = layout['firstPcmSid'][min(hashes)]
    with replace(path, (sid + 1) * SECTOR, b'\x11\x22\x33\x44'):
        try:
            audit(path, hashes)
        except AssertionError as error:
            require('raw PCM hash mismatch' in str(error), 'unrelated PCM failure')
        else:
            raise AssertionError('missed modified audio')
    return [name for _, _, name, _ in controls] + ['PCM substitution']


def run(args, folder):
    stereo = (12 * MIB if args.smoke else 2 << 30) // 8 + 511
    mono = (2 << 30) // 3 + 5 if args.four_gib else 480001
    if args.riff_boundary:
        # The biggest whole stereo 32-bit RIFF payload leaves 40 bytes.
        # Exclude two private frames. A second stem forces a DIFAT chain.
        stereo = ((4 << 30) - 40) // 8 - 2
        mono = (512 * MIB) // 3 + 5
    stems = [Stem('Stereo', 2, 4, stereo, (1 << 31) + 17), Stem('Mono', 1, 3, mono, 11)]
    if args.rf64:
        # Crossing 4 GiB within one stream. The odd last frame needs padding in
        # both RF64 files but the embedded EssenceData must exclude that byte.
        stems = [Stem('Mono', 1, 3, (4 << 30) // 3 + 8192, 11)]
        require(stems[0].size > (4 << 30) and stems[0].size % 2 == 1, 'incorrect RF64 payload')
    if args.eight_gib:
        # Exact aggregate cap with all three integer depths. Each input and
        # each possible extraction remains an ordinary, independently valid RIFF.
        stereo = (3 << 30) // 8 + 511
        mono = (3 << 30) // 3 + 4
        remaining = (8 << 30) - stereo * 8 - mono * 3
        stems = [Stem('Stereo', 2, 4, stereo, (1 << 31) + 17), Stem('Mono', 1, 3, mono, 11),
                 Stem('Room', 1, 2, remaining // 2, 21)]
        require(sum(stem.size for stem in stems) == 8 << 30, 'incorrect aggregate cap')
    inputs, hashes = [], {}
    edit = dict(name=NAME, clock=CLOCK, sources=[], tracks=[])
    for i, stem in enumerate(stems):
        path = folder / f'private-{i}.wav'
        source, hashes[stem.size] = stem.fixture(path)
        inputs.append(path)
        edit['sources'].append(source)
        edit['tracks'].append(stem.track(i, private=1))
    target = folder / 'Take'
    command = (target, '1', 'keep', *reversed(inputs))
    if args.rf64:
        # Check the high word of each size. The input frame count must
        # include the private frames excluded from the embedded essence.
        for offset, bad in [(24, bytes(4)), (32, bytes(4)), (36, struct.pack('<Q', stems[0].frames))]:
            with replace(inputs[0], offset, bad):
                invoke(args.native, 'preview-embed', *command, edit=edit, reject=True)
                require(not target.exists(), 'published an invalid RF64 preview')
        identity = original_identity(inputs[0], stems[0])
        request = dict(edit=edit, selected=[str(inputs[0])], identities=[identity],
                       embedded=True, handles=1, output=str(target))
        command = (target,)
        # Only the private leading sample changes. A hash restricted to the
        # copied edit would miss it. Preview succeeds, Save must refuse.
        with replace(inputs[0], 80, b'\x82'):
            invoke(args.native, 'preview-verified', *command, edit=request)
            before = set(folder.iterdir())
            invoke(args.native, 'embed-verified', *command, edit=request, reject=True)
            require(before == set(folder.iterdir()), 'leaked output after identity mismatch')
        preview = invoke(args.native, 'preview-verified', *command, edit=request)
    else:
        request = edit
        preview = invoke(args.native, 'preview-embed', *command, edit=edit)
    require(preview['pcmBytes'] == sum(hashes) and not target.exists(), 'preview bytes')
    start = monotonic()
    mode = 'embed-verified' if args.rf64 else 'embed'
    require(invoke(args.native, mode, *command, edit=request) == preview, 'preview changed')
    seconds = dict(writeAndVerify=round(monotonic() - start, 3))
    for source in inputs:
        source.unlink()
    moved = (target / 'edit.aaf').rename(folder / 'Offline.aaf')
    report = dict(aafBytes=moved.stat().st_size, pcmBytes=sum(hashes), sha256BySize=hashes,
                  addressSpaceMiB=128 if sys.platform == 'linux' else None, seconds=seconds)
    start = monotonic()
    layout = report['cfb'] = audit(moved, hashes)
    seconds['cfb'] = round(monotonic() - start, 3)
    if not args.smoke:
        require(layout['rangeLockSid'] == LOCK and layout['difatSectors'] >= 1 and
                layout['firstPcmSid'][stems[0].size] < LOCK and
                (args.rf64 or layout['firstPcmSid'][stems[1].size] > LOCK),
                'fixture does not straddle the range lock')
    if args.riff_boundary:
        require(layout['difatSectors'] == 2, 'fixture does not exercise chained DIFAT sectors')
    for name, check in [('pyaaf2', lambda: check_python(moved, stems, hashes)),
                        ('craft', lambda: check_craft(args.craft, moved, stems, hashes))]:
        start = monotonic()
        check()
        seconds[name] = round(monotonic() - start, 3)
    report['negativeControls'] = negatives(args.native, moved, layout, hashes)
    if args.rf64:
        report['originalIdentity'] = identity
        report['negativeControls'] += ['RF64 RIFF size', 'RF64 data size', 'RF64 frame count', 'private sample']
    if not args.readers_only:
        start = monotonic()
        with TemporaryDirectory(dir=args.extract_temp_dir or folder) as staging:
            output = Path(staging).resolve() / 'Reopened'
            browser = check_extraction(args.native, moved, output, stems, hashes, args.link)
            if args.link:
                report['browser'] = browser
        seconds['extractAndHash'] = round(monotonic() - start, 3)
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('native', type=Path, help='Path to the native exchange example')
    parser.add_argument('--craft', type=Path, required=True, help='Path to crispaudio-craft-qualification')
    parser.add_argument('--temp-dir', type=Path, help='Existing parent for the private temporary directory')
    sizes = parser.add_mutually_exclusive_group()
    sizes.add_argument('--smoke', action='store_true', help='Use a small fixture without a range lock')
    sizes.add_argument('--four-gib', action='store_true', help='Make both stems longer than 2 GiB')
    sizes.add_argument('--eight-gib', action='store_true', help='Fill the 8 GiB aggregate cap with three streams')
    sizes.add_argument('--riff-boundary', action='store_true', help='Largest stereo RIFF input and two DIFAT pages')
    sizes.add_argument('--rf64', action='store_true', help='One odd mono PCM24 recording over 4 GiB')
    extraction = parser.add_mutually_exclusive_group()
    extraction.add_argument('--readers-only', action='store_true', help='Skip the second full disk copy to WAV')
    extraction.add_argument('--extract-temp-dir', type=Path, help='Existing parent on a second volume for WAVs')
    parser.add_argument('--link', action='store_true', help='Apply and reopen linked WAVs in Chromium (npm ci + Playwright)')
    options = parser.parse_args()
    if options.link and options.readers_only:
        parser.error('--link requires extraction')
    with TemporaryDirectory(dir=options.temp_dir) as tmp:
        print(json.dumps(run(options, Path(tmp).resolve()), indent=2))
