#!/usr/bin/env python3
"""Read only the synthetic output of the pinned Craft probe. Python 3.12, stdlib.

The expected edits and samples come from the fixture recipe. No Craft code
reads the output, and no locator is opened. This is a check on one writer's
Bento encoding, not an importer or a general OMF conformance test.

For the object and slot model see Avid, OMF Interchange Specification 2.1,
Appendix A (MSLT, SCLP, WAVD, WAVE). The fixtures declare version 2.0.
"""
import argparse
from fractions import Fraction
from io import BytesIO
from itertools import product
from pathlib import Path
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory
import wave


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


class Fixture:
    """One big-endian label, single-segment values and a small inline TOC."""

    def __init__(self, raw):
        check(24 <= len(raw) <= 2 << 20, 'fixture size')
        magic, flags, kib, major, minor, start, size = struct.unpack('>8s4HII', raw[-24:])
        check((magic, flags, kib, major, minor) == (b'\xa4CM\xa5Hdr\xd7', 0, 8, 1, 0), 'Bento label')
        check(start + size == len(raw) - 24 and 0 < size <= kib * 1024, 'TOC bounds')
        toc = BytesIO(raw[start:start + size])

        def word():
            return struct.unpack('>I', toc.read(4))[0]

        # Decode records in file order. A value can inherit its object
        # and property from the previous record. Record the byte positions
        # so negative controls can change a single field in the actual file.
        entries, names = {}, {}
        obj = prop = None
        while toc.tell() < size:
            code = toc.read(1)
            if code == b'\x01':
                obj, prop, code = word(), None, toc.read(1)
            if code == b'\x02':
                prop, code = word(), toc.read(1)
            check(obj and prop and code == b'\x03', 'TOC record')
            kind, storage = word(), toc.read(1)[0]
            if storage == 5:
                offset, length = word(), word()
                check(offset + length <= start, 'heap bounds')
            else:
                check(9 <= storage <= 13, 'unsupported storage')
                offset, length = start + toc.tell(), storage - 9
                word()
            check((obj, prop) not in entries, 'duplicate property')
            entries[obj, prop] = (offset, length, kind)
            if prop in (23, 24):
                names[obj] = raw[offset:offset + length].rstrip(b'\0').decode('ascii')

        self.values, self.offsets, self.links = {}, {}, {}
        for (obj, prop), (offset, length, kind) in entries.items():
            data = raw[offset:offset + length]
            if prop == 22:
                self.links[obj] = dict(struct.iter_unpack('>II', data))
            elif prop in names:
                key = (obj, names[prop])
                check(key not in self.values and kind in names, 'property dictionary')
                self.values[key] = data
                self.offsets[key] = offset

    def get(self, obj, name):
        return self.values[obj, 'OMFI:' + name]

    def number(self, obj, name):
        return int.from_bytes(self.get(obj, name), 'big')

    def rate(self, obj, name='MSLT:EditRate'):
        return Fraction(*struct.unpack('>ii', self.get(obj, name)))

    def tag(self, obj):
        return self.get(obj, 'OOBJ:ObjClass').decode('ascii')

    def refs(self, obj, name):
        data = self.get(obj, name)
        count, = struct.unpack_from('>H', data)
        keys = struct.unpack('>' + str(count) + 'I', data[2:])
        return [self.links[obj][key] for key in keys]

    def ref(self, obj, name):
        return self.links[obj][self.number(obj, name)]

    def text(self, obj, name):
        data = self.get(obj, name)
        check(data.endswith(b'\0'), 'string terminator')
        return data[:-1].decode('utf-8')


# A deliberately offline, synthetic media address. Compare the path and URL
# separately. Even a well-formed locator is not permission to read a file.
MEDIA = '/Offline/Mikro Ü%.wav'
URL = 'file:///Offline/Mikro%20%C3%9C%25.wav'
FPS = Fraction(30000, 1001)


def ramp(first, count, channels):
    data = bytearray()
    for sample in range(first + 1, first + count + 1):
        data.extend(sample.to_bytes(3, 'little'))
        if channels == 2:
            data.extend((-sample).to_bytes(3, 'little', signed=True))
    return bytes(data)


def verify(raw, hz, channels, embedded):
    """Follow the object graph from HEAD. No fixed object numbers or byte offsets."""
    f = Fixture(raw)
    head, = [obj for (obj, key), value in f.values.items() if key == 'OMFI:OOBJ:ObjClass' and value == b'HEAD']
    check(f.get(head, 'HEAD:Version') == b'\x02\x00' and f.get(head, 'HEAD:ByteOrder') == b'MM', 'OMF version')
    comp, = f.refs(head, 'HEAD:PrimaryMobs')
    mobs = f.refs(head, 'HEAD:Mobs')
    by_uid = {f.get(obj, 'MOBJ:MobID'): obj for obj in mobs}
    check(comp in mobs and f.tag(comp) == 'CMOB' and len(by_uid) == len(mobs) == 3
          and all(len(uid) == 12 and uid != bytes(12) for uid in by_uid), 'mob IDs')
    check(f.text(comp, 'MOBJ:Name') == 'Rust', 'composition name')
    tc_slot, sound = f.refs(comp, 'MOBJ:Slots')
    clock = f.ref(tc_slot, 'MSLT:Segment')
    check(f.tag(clock) == 'TCCP' and f.rate(tc_slot) == FPS and f.number(clock, 'TCCP:FPS') == 30
          and f.number(clock, 'TCCP:Start') == 107892 and f.number(clock, 'TCCP:Drop') == 1, 'timecode')
    # The timecode slot alone is rounded to a whole frame. Independently
    # compare the audio slot in samples, including both one-sample events.
    check(f.number(clock, 'CPNT:Length') == round(Fraction(hz + 20, hz) * FPS), 'timecode duration')

    def sound_slot(slot):
        desc = f.ref(slot, 'MSLT:TrackDesc')
        check(f.tag(slot) == 'MSLT' and f.rate(slot) == hz and f.tag(desc) == 'TRKD'
              and f.number(desc, 'TRKD:Origin') == 0, 'sound slot')
        seg = f.ref(slot, 'MSLT:Segment')
        check(f.get(f.ref(seg, 'CPNT:DataKind'), 'DDEF:DataKindID') == b'omfi:data:Sound\0', 'sound kind')
        return desc, seg

    track, seq = sound_slot(sound)
    check(f.tag(seq) == 'SEQU' and f.text(track, 'TRKD:TrackName') == 'Rückweg', 'track')
    parts = f.refs(seq, 'SEQU:Components')
    check([f.tag(p) for p in parts] == ['FILL', 'SCLP', 'FILL', 'SCLP'], 'sequence')
    lengths = [f.number(p, 'CPNT:Length') for p in parts]
    check(lengths == [17, hz + 1, 1, 1] and sum(lengths) == f.number(seq, 'CPNT:Length'), 'sample lengths')
    _, first, _, last = parts
    windows = [(f.number(p, 'SCLP:StartTime'), f.number(p, 'CPNT:Length')) for p in (first, last)]
    check(windows == [(1, hz + 1), (3 * hz - 1, 1)], 'source sample offsets')

    def follow(clip, tag):
        mob = by_uid.get(f.get(clip, 'SCLP:SourceID'))
        check(mob is not None and f.tag(mob) == tag, 'source ID')
        slot, = f.refs(mob, 'MOBJ:Slots')
        desc, seg = sound_slot(slot)
        check(f.number(clip, 'SCLP:SourceTrackID') == f.number(desc, 'TRKD:TrackID') == 1, 'source track')
        check(f.tag(seg) == 'SCLP' and f.number(seg, 'SCLP:StartTime') == 0
              and f.number(seg, 'CPNT:Length') == 3 * hz, 'source extent')
        return mob, seg

    master = follow(first, 'MMOB')
    check(follow(last, 'MMOB') == master, 'shared master')
    file_mob, end = follow(master[1], 'SMOB')
    check(f.get(end, 'SCLP:SourceID') == bytes(12) and not f.number(end, 'SCLP:SourceTrackID'), 'file origin')
    desc = f.ref(file_mob, 'SMOB:MediaDescription')
    check(f.tag(desc) == 'WAVD' and f.rate(desc, 'MDFL:SampleRate') == hz
          and f.number(desc, 'MDFL:Length') == 3 * hz and f.number(desc, 'MDFL:IsOMFI') == int(embedded),
          'file descriptor')
    summary = f.get(desc, 'WAVD:Summary')
    with wave.open(BytesIO(summary)) as wav:
        check(wav.getparams()[:4] == (channels, 3, hz, 3 * hz), 'WAV summary')

    # Mutate the serialized values, then parse again from byte zero.
    controls = {
        'source sample offsets': (f.offsets[first, 'OMFI:SCLP:StartTime'] + 3, 3),  # 1 -> 2
        'source ID': (f.offsets[last, 'OMFI:SCLP:SourceID'], 1),
        'sample lengths': (f.offsets[parts[2], 'OMFI:CPNT:Length'] + 3, 1),
        'TOC bounds': (len(raw) - 1, 1),
    }
    media = f.refs(head, 'HEAD:MediaData')
    byte_count = 0
    if embedded:
        media_id, = media
        check(f.tag(media_id) == 'WAVE' and f.get(media_id, 'MDAT:MobID') == f.get(file_mob, 'MOBJ:MobID'),
              'media ID')
        data = f.get(media_id, 'WAVE:Data')
        check(data.startswith(summary) and len(data) == len(summary) + 3 * hz * channels * 3, 'embedded WAVE')
        with wave.open(BytesIO(data)) as wav:
            pcm = wav.readframes(3 * hz)
            check(pcm == ramp(0, 3 * hz, channels), 'PCM bytes')
            byte_count = len(pcm)
            for start, length in windows:
                wav.setpos(start)
                check(wav.readframes(length) == ramp(start, length, channels), 'cut PCM')
        controls['media ID'] = (f.offsets[media_id, 'OMFI:MDAT:MobID'], 1)
        # The head sample is outside both edits.
        controls['PCM bytes'] = (f.offsets[media_id, 'OMFI:WAVE:Data'] + len(summary), 1)
    else:
        check(not media, 'unexpected embedded data')
        path, url = f.refs(desc, 'MDES:Locator')
        check(f.tag(path) == 'UNXL' and f.text(path, 'UNXL:PathName') == MEDIA, 'media path')
        check(f.tag(url) == 'NETL' and f.text(url, 'NETL:URLString') == URL, 'media URL')
        controls['media URL'] = (f.offsets[url, 'OMFI:NETL:URLString'], 1)
    return controls, byte_count


def write_wave(path, pcm, hz, channels):
    with path.open('xb') as target, wave.open(target, 'wb') as wav:
        wav.setparams((channels, 3, hz, 0, 'NONE', ''))
        wav.writeframes(pcm)
    with wave.open(str(path)) as wav:
        check(wav.getparams()[:4] == (channels, 3, hz, len(pcm) // (3 * channels)), 'fixture WAV')
        check(wav.readframes(wav.getnframes()) == pcm, 'fixture WAV payload')


def audition(folder, hz, channels):
    """Generate originals and an independent expected edit for a DAW trial."""
    original = ramp(0, 3 * hz, channels)
    stride = channels * 3
    expected = (bytes(17 * stride) + original[stride:(hz + 2) * stride]
                + bytes(stride) + original[-stride:])
    write_wave(folder / 'Mikro Ü%.wav', original, hz, channels)
    write_wave(folder / 'Reference.wav', expected, hz, channels)


def run(probe, destination):
    cases = controls = checked_bytes = 0
    with TemporaryDirectory() as temp:
        for hz, channels, embedded in product((44100, 48000), (1, 2), (False, True)):
            folder = Path(temp) / f'{hz}-{channels}ch'
            if not embedded:
                folder.mkdir()
                audition(folder, hz, channels)
            output = folder / ('Embedded.omf' if embedded else 'Linked.omf')
            request = ['omf-embed', output] if embedded else ['omf-write', output, MEDIA]
            subprocess.run([probe, *request, str(hz), str(channels)], check=True, timeout=30)
            raw = output.read_bytes()
            checks, byte_count = verify(raw, hz, channels, embedded)
            cases += 1
            checked_bytes += byte_count
            for reason, (offset, mask) in checks.items():
                changed = bytearray(raw)
                changed[offset] ^= mask
                try:
                    verify(bytes(changed), hz, channels, embedded)
                except ValueError as error:
                    if str(error) != reason:
                        raise
                    controls += 1
                else:
                    raise AssertionError('Undetected change to ' + reason)
        if destination:
            # Only copy successful, unmodified synthetic fixtures into a new directory.
            shutil.copytree(temp, destination)
    print(f'OMF 2 Craft fixtures: {cases} passed, {checked_bytes:,} embedded PCM bytes checked, '
          f'{controls} deliberate changes detected. '
          'Audio edits match samples. Timecode duration rounded to 30 frames.')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('probe', type=Path, help='built crispaudio-craft-qualification executable')
    cli.add_argument('--output', type=Path, help='keep the verified fixture set in a new directory')
    args = cli.parse_args()
    run(args.probe.resolve(), args.output)
