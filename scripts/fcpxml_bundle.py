#!/usr/bin/env python3
"""Package a reviewed CrispAudio FCPXML 1.10 export. Python 3.12, no extra packages."""

import argparse
from contextlib import ExitStack
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
from urllib.parse import unquote
from xml.etree import ElementTree as ET

MAX_BYTES = 8 * 1024 * 1024
HEADER = b'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n'
EXTENSIONS = set('wav aif aiff m4a aac mp3 ogg opus caf flac mov mp4 m4v mkv avi mpg mpeg ogv webm'.split())

# Accept the flat writer's vocabulary only. No external XML resources, bookmarks,
# additional locators, proxy representations or embedded libraries.
PROFILE = {
    'fcpxml': ('resources project', 'version'),
    'resources': ('format asset', ''),
    'format': ('', 'id frameDuration width height'),
    'asset': ('media-rep metadata', 'id name start duration format hasVideo videoSources hasAudio audioSources audioRate audioChannels'),
    'media-rep': ('', 'kind src'),
    'metadata': ('md', ''),
    'md': ('', 'key value'),
    'project': ('sequence', 'name'),
    'sequence': ('spine', 'format duration tcStart tcFormat audioLayout audioRate'),
    'spine': ('gap asset-clip', ''),
    'gap': ('asset-clip caption marker', 'name offset start duration'),
    'asset-clip': ('asset-clip caption marker', 'ref name lane enabled srcEnable videoRole audioRole audioStart audioDuration offset start duration tcFormat'),
    'caption': ('text', 'lane offset duration role'),
    'text': ('', ''),
    'marker': ('', 'start duration value'),
}


def check(node, depth=0):
    tags, attrs = PROFILE[node.tag]
    if node.tag == 'caption':
        if depth != 5 or len(node) != 1 or not {'lane', 'offset', 'duration'} <= node.attrib.keys():
            raise ValueError('Expected one caption block on a primary clip or gap')
        role = node.get('role')
        if role is not None and (len(role.encode('utf-16-le')) > 1024
                                 or re.fullmatch(r'[\s\ufeff]*', role) or re.search(r'[\x00-\x1f\x7f]', role)):
            raise ValueError('Invalid caption role')
    if node.tag == 'text':
        if not (node.text or '').strip() or len(node.text.encode('utf-16-le')) > 8000:
            raise ValueError('Expected 1 to 4000 caption characters')
    elif (node.text or '').strip():
        raise ValueError('Unexpected FCPXML text')
    if depth > 6 or set(node.attrib).difference(attrs.split()):
        raise ValueError('Unsupported FCPXML content')
    for child in node:
        if child.tag not in tags.split() or (child.tail or '').strip():
            raise ValueError('Unsupported FCPXML element')
        check(child, depth + 1)


def local_url(url):
    # Never turn a manifest URL into a path to open.
    if len(url) > 8192 or not re.fullmatch(r"file:///(?!/)[A-Za-z0-9._~!'()*/:%-]+", url):
        raise ValueError('Expected an absolute local file URL')
    if re.search(r'%(?:2f|5c|00|(?![0-9a-f]{2}))', url, re.I):
        raise ValueError('Invalid URL escape')
    parts = unquote(url[8:], errors='strict').split('/')
    if any(p in ('', '.', '..') or '\\' in p for p in parts):
        raise ValueError('Ambiguous media path')
    if PurePosixPath(parts[-1]).suffix.lower()[1:] not in EXTENSIONS:
        raise ValueError('Unsupported media extension')
    return url


def read_export(path):
    if path.suffix.lower() != '.fcpxml' or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError('Select a regular .fcpxml file')
    with path.open('rb') as source:
        raw = source.read(MAX_BYTES + 1)
    body = raw[len(HEADER):]
    # A plain caption adds exactly four tags. Keep the original budget
    # for the rest of the edit and check the parsed cue count as well.
    cues = body.count(b'<caption ')
    if (len(raw) > MAX_BYTES or not raw.startswith(HEADER) or b'<!' in body or b'<?' in body
            or cues > 10000 or body.count(b'<') > 40000 + 4 * cues or body.count(b'=') > 200000):
        raise ValueError('Expected a bounded CrispAudio FCPXML export')
    root = ET.fromstring(body.decode('utf-8'))
    if (root.tag != 'fcpxml' or root.get('version') != '1.10' or [e.tag for e in root] != ['resources', 'project']
            or len(root[1]) != 1 or len(root[1][0]) != 1):
        raise ValueError('Expected a single FCPXML 1.10 project')
    check(root)
    captions = root.findall('.//caption')
    if len(captions) != cues:
        raise ValueError('Unexpected caption markup')
    if len({cue.get('role') for cue in captions}) > 1:
        raise ValueError('Expected a single reviewed caption role')
    assets = root.findall('resources/asset')
    ids = {a.get('id') for a in assets}
    if (not 1 <= len(assets) <= 512 or len(ids) != len(assets) or not all(ids)
            or ids != {e.get('ref') for e in root.iter('asset-clip')}):
        raise ValueError('Missing, duplicated or unused assets')
    for asset in assets:
        reps = asset.findall('media-rep')
        if len(reps) != 1 or reps[0].get('kind') != 'original-media':
            raise ValueError('Expected one original per asset')
        local_url(reps[0].get('src', ''))
    return raw, root


def plan(root, selected, target):
    allowed = {}
    for path in selected:
        path = path.absolute()
        url = local_url(path.as_uri())
        if url in allowed or url.startswith('file:///__CrispAudio_Offline__/'):
            raise ValueError('Select each supported local source once')
        allowed[url] = path
        # projectCuts encodes each path component with encodeURIComponent.
        for char in "!*'()":
            url = url.replace(f'%{ord(char):02X}', char)
        allowed[url] = path

    copies = {}
    for rep in root.iter('media-rep'):
        path = allowed.get(rep.get('src'))
        if path is None:
            raise ValueError('Explicitly select every original or use --linked')
        if path not in copies:
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode):
                raise ValueError('Media must be regular files, not links')
            name = f'original-{len(copies) + 1:04d}{path.suffix.lower()}'
            copies[path] = (target / 'Media' / name, info)
        rep.set('src', local_url(copies[path][0].as_uri()))
    if len(copies) != len(selected):
        raise ValueError('Remove unused selections')
    return copies


def package(source, output, selected=None):
    if output.suffix.lower() != '.fcpxmld':
        raise ValueError('Select a new .fcpxmld directory')
    target = output.parent.resolve(strict=True) / output.name
    raw, root = read_export(source)
    copies = {}
    if selected is not None:
        copies = plan(root, selected, target)
        # Literal CR in element content would normalize to LF on reimport.
        raw = HEADER + ET.tostring(root, encoding='utf-8').replace(b'\r', b'&#13;') + b'\n'
        size = sum(info.st_size for _, info in copies.values())
        print(f'Copying {size} bytes of full recordings, including unused takes and discarded audio.', file=sys.stderr)
        if len(raw) > MAX_BYTES or size + len(raw) > shutil.disk_usage(target.parent).free:
            raise ValueError('Oversized manifest or insufficient space')

    # Reserve the new directory exclusively. Roll back only files created here.
    with ExitStack() as rollback:
        target.mkdir(mode=0o700)
        rollback.callback(target.rmdir)
        if copies:
            folder = target / 'Media'
            folder.mkdir()
            rollback.callback(folder.rmdir)
        for path, (dest, info) in copies.items():
            with path.open('rb') as src, dest.open('xb') as out:
                rollback.callback(dest.unlink)
                if not os.path.samestat(info, os.fstat(src.fileno())):
                    raise ValueError('Source changed before copy')
                remaining = info.st_size
                while remaining:
                    chunk = src.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError('Source became shorter during copy')
                    out.write(chunk)
                    remaining -= len(chunk)
                if src.read(1) or os.fstat(src.fileno()).st_mtime_ns != info.st_mtime_ns:
                    raise ValueError('Source changed during copy')
        manifest = target / 'Info.fcpxml'
        with manifest.open('xb') as out:
            rollback.callback(manifest.unlink)
            out.write(raw)
        rollback.pop_all()
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--linked', action='store_true', help='Keep external paths without opening the media')
    mode.add_argument('--media', action='append', type=Path, help='Copy a whole original, including discarded material. Repeat for each file.')
    args = parser.parse_args()
    try:
        print(package(args.input, args.output, args.media))
    except (ValueError, OSError, ET.ParseError) as error:
        parser.error(str(error))
