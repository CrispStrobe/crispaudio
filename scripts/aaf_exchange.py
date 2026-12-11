#!/usr/bin/env python3
"""Offline, linked PCM AAF exchange via Delivery OTIO. Requires pyaaf2==1.7.1.

Only explicitly selected media may be read during export. On import AAF
locators are inert strings. This narrow profile does not invoke a DAW, probe
network paths or call a media decoder. Use known, trusted AAFs with this
experimental tool. Third-party compound file parsing runs in this process.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from dataclasses import dataclass, replace
from fractions import Fraction
from pathlib import Path
from shutil import disk_usage
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

import aaf2

from aaf_pcm import parse_summary, read_pcm, sample_window, trim_pcm


MAX_OTIO = 8 << 20
MAX_AAF = 64 << 20
MAX_SECONDS = 7 * 86400
MAX_SOURCES = 512
MAX_TRACKS = 128
MAX_ITEMS = 10000
NTSC = [Fraction(n, 1001) for n in (24000, 30000, 60000)]
HANDLES = (0, 1, 2, 5, 10)


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def label(value, limit=512):
    require(isinstance(value, str) and '\0' not in value and
            len(value.encode('utf-16-le')) <= 2 * limit, 'Invalid or oversized string')
    return value


def file_url(value):
    url = label(value, 8192)
    parts = urlsplit(url)
    require(url.startswith('file:///') and not parts.path.startswith('//') and
            not parts.query and not parts.fragment and '\\' not in url,
            'Only absolute local file URLs are supported')
    # Path.as_uri escapes five characters left plain by encodeURIComponent.
    # Normalize only those literal path characters, never unquote separators
    # or percent escapes (including a filename that literally contains %2F).
    for character in "!*'()":
        url = url.replace(character, f'%{ord(character):02X}')
    return url


def units(count, what):
    """Tolerate binary64 representation noise. Never silently snap a cut."""
    nearest = round(count)
    require(abs(count - nearest) <= Fraction(1, 20000), f'{what} is off grid')
    return nearest


def rate(value):
    require(type(value) in (int, float) and 1 <= value <= 1_000_000_000, 'Invalid rate')
    for candidate in NTSC:
        if abs(value - candidate) < 1e-9:
            return candidate
    require(int(value) == value, 'Expected an integer or NTSC rate')
    return Fraction(int(value))


@dataclass(frozen=True)
class Clock:
    start: Fraction
    fps: Fraction
    drop: bool

    def check(self):
        require(self.fps in NTSC or self.fps in (24, 25, 30, 50, 60), 'Unsupported timecode rate')
        require(type(self.drop) is bool and (not self.drop or self.fps in NTSC[1:]), 'Invalid DF mode')
        require(0 <= self.start <= MAX_SECONDS, 'Timecode out of range')
        return self


@dataclass(frozen=True)
class Source:
    url: str
    name: str
    rate: int
    channels: int
    bits: int
    frames: int
    clock: Clock | None
    reel: str


@dataclass
class Cut:
    name: str
    source: Source | None
    offset: int
    length: int


@dataclass
class Track:
    name: str
    rate: int
    items: list[Cut]


@dataclass
class Edit:
    name: str
    clock: Clock | None
    tracks: list[Track]


def time(node):
    require(node['OTIO_SCHEMA'] == 'RationalTime.1', 'Expected rational time')
    n = node['value']
    require(type(n) in (int, float) and -1e15 <= n <= 1e15, 'Invalid time value')
    result = Fraction(str(n)) / rate(node['rate'])
    require(0 <= result <= MAX_SECONDS, 'Time outside the seven-day profile')
    return result


def interval(node):
    require(node['OTIO_SCHEMA'] == 'TimeRange.1', 'Expected source range')
    length = time(node['duration'])
    require(length > 0, 'Empty edit')
    return time(node['start_time']), length


def metadata(node):
    return node.get('metadata', {}).get('crispaudio', {})


def selected_source(item, approved, timeline_clock, warnings):
    if item['OTIO_SCHEMA'] == 'Clip.2':
        refs = item['media_references']
        require(len(refs) == 1, 'Multiple media alternatives are unsupported')
        ref = refs[item.get('active_media_reference_key', 'DEFAULT_MEDIA')]
    else:
        ref = item['media_reference']
    require(ref['OTIO_SCHEMA'] == 'ExternalReference.1', 'Relink all active audio before export')
    url = file_url(ref['target_url'])
    require(url in approved, f'Pass --media for this exact file URL: {url}')
    pcm = approved[url]
    meta = metadata(ref)
    require(meta.get('channels', pcm.channels) == pcm.channels and
            meta.get('sample_rate', pcm.rate) == pcm.rate, 'Linked PCM format mismatch')
    start, duration = interval(item['source_range'])
    origin = Fraction(0)
    clock = None
    if ref.get('available_range') is not None:
        available = ref['available_range']
        origin, length = interval(available)
        require(start + duration <= origin + length + Fraction(1, 10**10),
                'Cut exceeds declared available range')
        default = available['start_time']['rate']
        if default > 120:
            default = float(timeline_clock.fps)
        clock = Clock(origin, rate(meta.get('source_rate', default)), meta.get('drop_frame', False)).check()
    offset = units((start - origin) * pcm.rate, 'Source trim')
    count = units(duration * pcm.rate, 'Duration')
    require(offset >= 0 and count > 0 and offset + count <= pcm.frames, 'Cut exceeds linked PCM')
    if metadata(item).get('link_group'):
        warnings.add('Link groups omitted.')
    src = Source(url, label(ref.get('name') or pcm.path.name), pcm.rate, pcm.channels, pcm.bits,
                 pcm.frames, clock, label(meta.get('reel', '')))
    return Cut(label(item.get('name') or src.name), src, offset, count)


def read_otio(path, approved, warnings):
    require(path.is_file() and path.stat().st_size <= MAX_OTIO, 'Missing or oversized OTIO')
    doc = json.loads(path.read_text(encoding='utf-8-sig'))
    stack = doc['tracks']
    require(doc['OTIO_SCHEMA'] == 'Timeline.1' and stack['OTIO_SCHEMA'] == 'Stack.1' and
            not stack.get('effects') and stack.get('enabled', True) is True and
            stack.get('source_range') is None, 'Expected untrimmed OTIO timeline')
    global_start = doc['global_start_time']
    clock = Clock(time(global_start), rate(global_start['rate']), metadata(doc).get('drop_frame', False)).check()
    frames = units(clock.start * clock.fps, 'Sequence timecode')
    clock = replace(clock, start=frames / clock.fps)
    if stack.get('markers'):
        warnings.add('Timeline markers and regions omitted.')
    warnings.add('Dry cuts only. Check the Delivery review for omitted processing, fades and routing.')
    tracks = []
    extent = Fraction(0)
    count = 0
    require(len(stack['children']) <= MAX_TRACKS, 'Too many tracks')
    for track in stack['children']:
        kind = track['kind']
        enabled = track.get('enabled', True)
        require(track['OTIO_SCHEMA'] == 'Track.1' and kind in ('Audio', 'Video') and
                type(enabled) is bool and track.get('source_range') is None and not track.get('effects'),
                'Expected flat audio or picture track')
        if enabled and kind == 'Audio' and 'mix' in metadata(track):
            warnings.add('OTIO track levels and gain automation omitted. Silent passages may become audible.')
        if not enabled or kind == 'Video':
            warnings.add('Picture omitted.' if kind == 'Video' else 'Muted audio tracks omitted.')
        if track.get('markers'):
            warnings.add('Track markers omitted.')
        cursor = Fraction(0)
        items = []
        hz = None
        count += len(track['children'])
        require(count <= MAX_ITEMS, 'Too many items')
        for child in track['children']:
            schema = child['OTIO_SCHEMA']
            require(schema in ('Gap.1', 'Clip.1', 'Clip.2') and not child.get('effects') and
                    child.get('enabled', True) is True, 'Unsupported item, transition, effect or disabled clip')
            _, duration = interval(child['source_range'])
            if enabled and kind == 'Audio' and schema != 'Gap.1':
                if 'audio' in metadata(child):
                    warnings.add('OTIO clip gain and fades omitted. Zero-gain clips will be audible.')
                clip = selected_source(child, approved, clock, warnings)
                if child.get('markers'):
                    warnings.add('Clip markers omitted.')
                hz = hz or clip.source.rate
                require(hz == clip.source.rate, 'Mixed sample rates on one track')
                items.append((cursor, clip))
            cursor += duration
            require(cursor.denominator.bit_length() <= 256, 'Excessive mixed-rate precision')
            require(cursor <= MAX_SECONDS, 'Timeline too long')
        extent = max(extent, cursor)
        if items:
            position = 0
            edits = []
            for start, cut in items:
                at = units(start * hz, 'Record placement')
                require(at >= position, 'Overlapping items')
                if position < at:
                    edits.append(Cut('', None, 0, at - position))
                edits.append(cut)
                position = at + cut.length
            trailing = units(cursor * hz, 'Track end') - position
            require(trailing >= 0, 'Negative trailing silence')
            if trailing:
                edits.append(Cut('', None, 0, trailing))
            tracks.append(Track(label(track.get('name') or 'Audio'), hz, edits))
        elif enabled and kind == 'Audio':
            warnings.add('Empty audio tracks omitted.')
    require(tracks, 'No enabled linked audio clips')
    # Muted tracks and picture can determine the end of the timeline.
    ends = [Fraction(sum(i.length for i in t.items), t.rate) for t in tracks]
    index = ends.index(max(ends))
    if extent > ends[index]:
        track = tracks[index]
        extra = units((extent - ends[index]) * track.rate, 'Trailing silence')
        if extra:
            track.items.append(Cut('', None, 0, extra))
    require(sum(len(t.items) for t in tracks) <= MAX_ITEMS, 'Too many AAF items')
    return Edit(label(doc.get('name') or 'Timeline'), clock, tracks)


def add_timecode(f, mob, clock, duration):
    if clock is None:
        return
    slot = mob.create_timeline_slot(str(clock.fps))
    slot.name = 'TC'
    slot['PhysicalTrackNumber'].value = 1
    slot.segment = f.create.Timecode(round(clock.fps), clock.drop, math.ceil(duration * clock.fps))
    frame = clock.start * clock.fps
    slot.segment.start = math.floor(frame)
    if frame != slot.segment.start:
        # A consolidated source can begin partway into a frame. The AAF
        # timecode slot stores whole frames. Keep the residual for reimport.
        mob.comments['CrispAudio.Subframe'] = str(frame - slot.segment.start)


def linked_master(f, src, summary):
    source = f.create.SourceMob(src.name)
    f.content.mobs.append(source)
    desc = f.create.WAVEDescriptor() if summary[:4] == b'RIFF' else f.create.AIFCDescriptor()
    container = 'RIFFWAVE' if summary[:4] == b'RIFF' else 'AIFFAIFC'
    desc['ContainerFormat'].value = f.dictionary.lookup_containerdef(container)
    desc['SampleRate'].value = src.rate
    desc['Length'].value = src.frames
    desc['Summary'].value = bytearray(summary)
    locator = f.create.NetworkLocator()
    locator['URLString'].value = src.url
    desc['Locator'].append(locator)
    source.descriptor = desc
    sound = source.create_empty_slot(src.rate, 'Sound', 1)
    sound.segment.length = src.frames
    if src.reel:
        source.comments['Tape'] = src.reel
    add_timecode(f, source, src.clock, Fraction(src.frames, src.rate))
    master = f.create.MasterMob(src.name)
    f.content.mobs.append(master)
    master.create_timeline_slot(src.rate, 1).segment = source.create_source_clip(1)
    return master


def write_aaf(path, edit, summaries):
    with aaf2.open(str(path), 'w') as f:
        comp = f.create.CompositionMob(edit.name)
        comp.usage = 'Usage_TopLevel'
        f.content.mobs.append(comp)
        duration = max(Fraction(sum(i.length for i in t.items), t.rate) for t in edit.tracks)
        add_timecode(f, comp, edit.clock, duration)
        masters = {}
        for index, track in enumerate(edit.tracks, 1):
            slot = comp.create_sound_slot(track.rate)
            slot.name = track.name
            slot['PhysicalTrackNumber'].value = index
            sequence = slot.segment
            for cut in track.items:
                if cut.source:
                    src = cut.source
                    if src not in masters:
                        require(len(masters) < MAX_SOURCES, 'Too many sources')
                        masters[src] = linked_master(f, src, summaries[src.url])
                    part = masters[src].create_source_clip(1, cut.offset, cut.length)
                    part['UserComments'].append(f.create.TaggedValue('Clip Name', cut.name))
                else:
                    part = f.create.Filler('Sound', cut.length)
                sequence.components.append(part)
            sequence.length = sum(i.length for i in track.items)
    require(path.stat().st_size <= MAX_AAF, 'Generated AAF exceeds reader limit')


def slots(mob):
    require(len(mob.slots) <= MAX_TRACKS + 1, 'Too many AAF slots')
    result = list(mob.slots)
    require(all(isinstance(s, aaf2.mobslots.TimelineMobSlot) and s.origin == 0 for s in result),
            'Unsupported AAF slot type or nonzero origin')
    require(len(set(s.slot_id for s in result)) == len(result), 'Duplicate slot ID')
    return result


def get_timecode(mob):
    clocks = [s for s in slots(mob) if s.media_kind == 'Timecode']
    if not clocks:
        return None
    require(len(clocks) == 1, 'Multiple timecodes')
    slot = clocks[0]
    fps = Fraction(slot.edit_rate)
    tc = slot.segment
    require(isinstance(tc, aaf2.components.Timecode) and tc.fps == round(fps), 'Invalid timecode slot')
    start = Fraction(tc.start)
    if 'CrispAudio.Subframe' in mob.comments:
        sub = label(mob.comments['CrispAudio.Subframe'], 80)
        require(all(c in '0123456789/' for c in sub), 'Invalid subframe')
        remainder = Fraction(sub)
        require(0 <= remainder < 1, 'Invalid subframe')
        start += remainder
    return Clock(start / fps, fps, tc.drop).check()


def plain_clip(part):
    return isinstance(part, aaf2.components.SourceClip) and not any(
        part.getvalue(key) for key in ('ChannelIDs', 'MonoSourceSlotIDs', 'FadeInLength', 'FadeOutLength')
    )


def sound_slot(mob, slot_id, hz):
    audio = [s for s in slots(mob) if s.media_kind == 'Sound']
    require(len(audio) == 1 and audio[0].slot_id == slot_id and audio[0].edit_rate == hz,
            'Expected one matching interleaved sound slot')
    part = audio[0].segment
    if isinstance(part, aaf2.components.Sequence):
        require(len(part.components) == 1 and part.length == part.components[0].length,
                'Complex source sequence')
        part = part.components[0]
    require(plain_clip(part) and part.media_kind == 'Sound' and part.start == 0,
            'Unsupported source trim, fade or channel mapping')
    return part


def resolve_source(master, slot_id, hz):
    require(isinstance(master, aaf2.mobs.MasterMob), 'Expected a linked master mob')
    require(get_timecode(master) is None, 'Unsupported master timecode')
    link = sound_slot(master, slot_id, hz)
    mob = link.mob
    require(isinstance(mob, aaf2.mobs.SourceMob), 'Expected linked file source mob')
    tail = sound_slot(mob, link.slot_id, hz)
    desc = mob.descriptor
    require(tail.mob_id.int == 0 and tail.slot_id == 0, 'Unsupported source chain')
    frames = desc['Length'].value
    require(desc['SampleRate'].value == hz and 0 < frames <= MAX_SECONDS * hz and
            frames == link.length == tail.length, 'Inconsistent source extent or rate')
    if isinstance(desc, aaf2.essence.PCMDescriptor):
        channels = desc['Channels'].value
        bits = desc['QuantizationBits'].value
        require(desc['AudioSamplingRate'].value == hz and channels in (1, 2) and bits in (16, 24, 32)
                and desc['BlockAlign'].value == channels * bits // 8, 'Unsupported PCM descriptor')
    else:
        require(isinstance(desc, (aaf2.essence.WAVEDescriptor, aaf2.essence.AIFCDescriptor)),
                'Expected linked PCM WAV or AIFF')
        kind, sample_rate, channels, bits = parse_summary(bytes(desc['Summary'].value))
        expect = 'WAVE' if isinstance(desc, aaf2.essence.WAVEDescriptor) else 'AIFF'
        require(kind == expect and sample_rate == hz, 'Invalid file descriptor summary')
    require(len(desc['Locator']) == 1, 'Missing or ambiguous locator')
    url = file_url(desc['Locator'][0]['URLString'].value)
    reel = label(mob.comments['Tape']) if 'Tape' in mob.comments else ''
    return Source(url, label(mob.name or master.name or 'Audio'), hz, channels, bits, frames,
                  get_timecode(mob), reel)


def read_aaf(path, warnings):
    require(path.is_file() and path.stat().st_size <= MAX_AAF, 'Missing or oversized AAF')
    with aaf2.open(str(path), 'r') as f:
        require(not len(f.content.essencedata), 'Embedded essence is unsupported')
        require(len(f.content.mobs) <= 2 * MAX_SOURCES + 1, 'Too many AAF mobs')
        comps = list(f.content.compositionmobs())
        require(len(comps) == 1, 'Expected exactly one composition')
        comp = comps[0]
        tracks, cache = [], {}
        count = 0
        for slot in slots(comp):
            if slot.media_kind == 'Timecode':
                continue
            require(slot.media_kind == 'Sound', 'Expected an audio-only composition')
            hz = int(slot.edit_rate)
            require(8000 <= hz <= 384000 and slot.edit_rate == hz, 'Expected sample-based AAF edits')
            seq = slot.segment
            require(isinstance(seq, aaf2.components.Sequence), 'Expected flat audio sequence')
            count += len(seq.components)
            require(count <= MAX_ITEMS, 'Too many AAF items')
            cuts = []
            for part in seq.components:
                require(part.media_kind == 'Sound' and 0 < part.length <= hz * MAX_SECONDS, 'Invalid audio item')
                if isinstance(part, aaf2.components.Filler):
                    cuts.append(Cut('', None, 0, part.length))
                    continue
                require(plain_clip(part),
                        'Expected cuts and filler only')
                key = (part.mob_id, part.slot_id, hz)
                if key not in cache:
                    require(len(cache) < MAX_SOURCES, 'Too many linked sources')
                    cache[key] = resolve_source(part.mob, part.slot_id, hz)
                src = cache[key]
                require(0 <= part.start <= src.frames - part.length, 'AAF trim outside PCM')
                name = next((tag.value for tag in part['UserComments'] if tag.name == 'Clip Name'), src.name)
                cuts.append(Cut(label(name), src, part.start, part.length))
            require(sum(i.length for i in cuts) == seq.length <= hz * MAX_SECONDS, 'Invalid sequence length')
            tracks.append(Track(label(slot.name or 'Audio'), hz, cuts))
        require(cache and len(tracks) <= MAX_TRACKS, 'Missing cuts or too many audio tracks')
        warnings.add('Confirm linked files, channels and timing before Apply. Locators have not been opened.')
        return Edit(label(comp.name or 'Timeline'), get_timecode(comp), tracks)


def rational(n, hz):
    return dict(OTIO_SCHEMA='RationalTime.1', rate=float(hz), value=float(n))


def otio_range(origin, length, hz):
    return dict(OTIO_SCHEMA='TimeRange.1', start_time=rational(origin, hz), duration=rational(length, hz))


def otio_item(cut, hz):
    src = cut.source
    if src is None:
        return dict(OTIO_SCHEMA='Gap.1', source_range=otio_range(0, cut.length, hz))
    meta = dict(channels=src.channels, sample_rate=hz)
    origin = 0
    if src.clock:
        origin = src.clock.start * hz
        meta.update(source_rate=float(src.clock.fps), drop_frame=src.clock.drop)
    if src.reel:
        meta['reel'] = src.reel
    require(origin + cut.offset <= MAX_SECONDS * hz, 'OTIO source clock exceeds seven days')
    ref = dict(OTIO_SCHEMA='ExternalReference.1', target_url=src.url, name=src.name,
               metadata={'crispaudio': meta}, available_range=otio_range(origin, src.frames, hz))
    return dict(OTIO_SCHEMA='Clip.2', name=cut.name, media_references={'DEFAULT_MEDIA': ref},
                active_media_reference_key='DEFAULT_MEDIA',
                source_range=otio_range(origin + cut.offset, cut.length, hz))


def write_otio(path, edit):
    tracks = [dict(OTIO_SCHEMA='Track.1', kind='Audio', name=t.name,
                   children=[otio_item(c, t.rate) for c in t.items]) for t in edit.tracks]
    doc = dict(OTIO_SCHEMA='Timeline.1', name=edit.name,
               tracks=dict(OTIO_SCHEMA='Stack.1', children=tracks))
    if edit.clock:
        clock = edit.clock
        doc.update(global_start_time=rational(clock.start * clock.fps, clock.fps),
                   metadata={'crispaudio': {'drop_frame': clock.drop}})
    # Clip.2 repeats media metadata. Stop expanding long locators at the
    # same cumulative UTF-8 byte limit as Delivery.
    with path.open('xb') as stream:
        for chunk in json.JSONEncoder(ensure_ascii=False).iterencode(doc):
            stream.write(chunk.encode('utf-8'))
            require(stream.tell() <= MAX_OTIO, 'Returned timeline exceeds Delivery file limit')


def audio_cuts(edit):
    return [c for track in edit.tracks for c in track.items if c.source]


def plan_copies(edit, approved, media_dir, handles, warnings):
    """Redirect only this in-memory edit. Dry runs and copies share one plan."""
    cuts = audio_cuts(edit)
    require(len(cuts) <= MAX_SOURCES, 'Too many individual clips for consolidation')
    copies = []
    for index, cut in enumerate(cuts, 1):
        src = cut.source
        pcm = approved[src.url]
        first, stop, size = sample_window(pcm, cut.offset, cut.length, handles)
        name = f'{index:04}.wav'
        url = file_url((media_dir / name).as_uri())
        copies.append((pcm, cut.offset, cut.length, name, url, size))
        clock = src.clock
        if clock:
            clock = replace(clock, start=clock.start + Fraction(first, src.rate)).check()
        cut.source = replace(src, name=name, url=url, frames=stop - first, clock=clock)
        cut.offset -= first
    warnings.add('Consolidated WAVs include cut audio plus the actual head and tail samples reported.')
    return copies


def describe(cut):
    src = cut.source
    return dict(url=src.url, sampleRate=src.rate, channels=src.channels, bits=src.bits,
                frames=src.frames, start=cut.offset, duration=cut.length,
                head=cut.offset, tail=src.frames - cut.offset - cut.length)


def convert(args):
    target = args.output.absolute()
    require(not os.path.lexists(target), 'Output already exists')
    media_dir = target.with_suffix('.media')
    warnings = set()
    copies = []
    if args.action == 'export':
        require(len(args.media) <= MAX_SOURCES, 'Too many selected files')
        approved = {}
        for path in args.media:
            url = file_url(path.absolute().as_uri())
            require(url not in approved, 'Duplicate --media')
            approved[url] = read_pcm(path)
        edit = read_otio(args.input, approved, warnings)
        if args.handles is not None:
            require(not os.path.lexists(media_dir), 'Output media directory already exists')
            require(media_dir != target, 'Choose an .aaf output name')
            copies = plan_copies(edit, approved, media_dir, args.handles, warnings)
        else:
            warnings.add('Absolute links expose paths and can make entire original recordings accessible.')
        if any(c.source.clock and (c.source.clock.start * c.source.clock.fps) % 1 for c in audio_cuts(edit)):
            warnings.add('Source timecode rounded down to frames. A CrispAudio subframe tag retains the remainder.')
    else:
        edit = read_aaf(args.input, warnings)

    cuts = audio_cuts(edit)
    byte_count = sum(entry[-1] for entry in copies)
    report = dict(output=str(target), tracks=len(edit.tracks), clips=len(cuts), handles=args.handles,
                  media=[describe(c) for c in cuts], warnings=sorted(warnings), copiedWavBytes=byte_count)
    if getattr(args, 'dry_run', False):
        return dict(report, dryRun=True)
    with TemporaryDirectory(prefix='.aaf-', dir=target.parent) as directory:
        work = Path(directory)
        converted = work / 'edit'
        if args.action == 'export':
            require(byte_count < disk_usage(work).free, 'Insufficient space for consolidated WAVs')
            summaries = {url: pcm.summary for url, pcm in approved.items()}
            for pcm, start, length, name, url, size in copies:
                new, _ = trim_pcm(pcm, work / name, start, length, args.handles)
                require(new.path.stat().st_size == size, 'Consolidated WAV size differs from plan')
                summaries[url] = new.summary
            write_aaf(converted, edit, summaries)
            require(read_aaf(converted, set()) == edit, 'AAF readback failed')
        else:
            write_otio(converted, edit)
        # Publish closed files without replacing any existing entry. An
        # interrupted media copy can never leave a partially linked AAF.
        if args.handles is not None:
            media_dir.mkdir()
            published = []
            try:
                for wav in work.glob('*.wav'):
                    dest = media_dir / wav.name
                    os.link(wav, dest)
                    published.append(dest)
                os.link(converted, target)
            except BaseException:
                for dest in published:
                    dest.unlink()
                media_dir.rmdir()
                raise
        else:
            os.link(converted, target)

    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.set_defaults(handles=None)
    subs = parser.add_subparsers(dest='action', required=True)
    export = subs.add_parser('export', help='Delivery OTIO to linked audio AAF')
    read = subs.add_parser('import', help='Linked audio AAF to Delivery OTIO')
    for command in (export, read):
        command.add_argument('input', type=Path)
        command.add_argument('output', type=Path)
    export.add_argument('--media', action='append', required=True, type=Path,
                        help='exact source file, repeat for each distinct active URL')
    export.add_argument('--dry-run', action='store_true',
                        help='review paths, included audio and new WAV bytes without creating files')
    export.add_argument('--handles', type=int, choices=HANDLES,
                        help='consolidate to new WAVs with up to this many seconds each side')
    args = parser.parse_args()
    try:
        print(json.dumps(convert(args)))
    except Exception as error:
        parser.exit(1, f'AAF exchange failed ({type(error).__name__}): {str(error)[:1024]}\n')


if __name__ == '__main__':
    main()
