"""Independent raw-sector checks for the generated v4 fixtures in verify-large-aaf.py."""
from array import array
import hashlib
import struct
import sys

SECTOR = 4096
WORDS = SECTOR // 4
LOCK = (2 << 30) // SECTOR - 2  # Header has no SID. Last sector before 2 GiB.
FREE, END, FAT, DIFAT = 0xffffffff, 0xfffffffe, 0xfffffffd, 0xfffffffc


def require(ok, message):
    if not ok:
        raise AssertionError(message)


def audit(path, expected, *, hash_pcm=True):
    """Check the entire regular FAT, including the stores backing the mini streams.

    Only generated files are accepted. Identify raw Data-2702 streams by size and
    digest, independently of directory order and of either AAF reader's Mob graph.
    """
    total, extra = divmod(path.stat().st_size, SECTOR)
    count = total - 1
    require(extra == 0 and 0 < count < (9 << 30) // SECTOR, 'fixture extent')
    with path.open('rb') as file:
        def sector(sid):
            require(0 <= sid < count, 'sector outside file')
            file.seek((sid + 1) * SECTOR)
            data = file.read(SECTOR)
            require(len(data) == SECTOR, 'short sector')
            return data

        header = file.read(SECTOR)
        require(header[:8] == bytes.fromhex('d0cf11e0a1b11ae1') and
                struct.unpack_from('<4H', header, 26) == (4, 0xfffe, 12, 6), 'CFB v4 header')
        ndir, nfat, directory, _, cutoff, mini, nmini, ext, nextents = struct.unpack_from('<9I', header, 40)
        require(0 < ndir <= 16384 and 0 < nfat <= 2304 and cutoff == 4096, 'CFB table bounds')
        require(nextents == (max(0, nfat - 109) + WORDS - 2) // (WORDS - 1), 'DIFAT count')
        # Decode both the 109 inline references and 1023 per extension sector.
        fat_ids = list(struct.unpack_from('<109I', header, 76))
        difat_ids = []
        for _ in range(nextents):
            difat_ids.append(ext)
            refs = struct.unpack('<1024I', sector(ext))
            fat_ids.extend(refs[:-1])
            ext = refs[-1]
        require(ext in ((FREE, END) if not nextents else (END,)), 'DIFAT terminator')
        require(all(x == FREE for x in fat_ids[nfat:]), 'DIFAT padding')
        fat_ids = fat_ids[:nfat]
        require(len(set(fat_ids + difat_ids)) == nfat + nextents, 'repeated FAT or DIFAT sector')
        fat = array('I')
        for sid in fat_ids:
            fat.frombytes(sector(sid))
        if sys.byteorder == 'big':
            fat.byteswap()
        require(len(fat) >= count and all(x == FREE for x in fat[count:]), 'FAT extent')
        used = bytearray(count)

        def claim(sid):
            require(0 <= sid < count and not used[sid], 'overlapping or invalid CFB chain')
            used[sid] = 1

        for ids, marker in ((fat_ids, FAT), (difat_ids, DIFAT)):
            for sid in ids:
                claim(sid)
                require(fat[sid] == marker, 'incorrect allocation marker')
        if count > LOCK:
            claim(LOCK)
            require(fat[LOCK] == END and sector(LOCK) == bytes(SECTOR), 'invalid range-lock sector')
            require(LOCK not in fat, 'incoming range-lock reference')

        def chain(start, length):
            sid = start
            require(0 < length <= count, 'invalid chain length')
            for _ in range(length):
                claim(sid)
                yield sid
                sid = fat[sid]
            require(sid == END, 'incorrect chain length')

        if nmini:
            for _ in chain(mini, nmini):
                pass
        streams = []
        for sid in chain(directory, ndir):
            block = sector(sid)
            for pos in range(0, SECTOR, 128):
                size, kind = struct.unpack_from('<HB', block, pos + 64)
                if kind not in (2, 5):  # stream or root mini-stream storage
                    continue
                start, length = struct.unpack_from('<IQ', block, pos + 116)
                if not length or (kind == 2 and length < cutoff):
                    continue
                require(2 <= size <= 64 and size % 2 == 0, 'bad directory entry')
                name = block[pos:pos + size - 2].decode('utf-16-le')
                streams.append((name, start, length))

        observed = {}
        for name, start, length in streams:
            pcm = name == 'Data-2702'
            digest = hashlib.sha256()
            remaining = length
            for sid in chain(start, (length + SECTOR - 1) // SECTOR):
                if pcm and hash_pcm:
                    digest.update(sector(sid)[:remaining])
                    remaining -= SECTOR
            if pcm:
                require(length in expected and length not in observed, 'unexpected essence size')
                if hash_pcm:
                    require(digest.hexdigest() == expected[length], 'raw PCM hash mismatch')
                observed[length] = start
        require(observed.keys() == expected.keys(), 'missing essence')
        require(all(used[i] or fat[i] == FREE for i in range(count)), 'unaccounted CFB allocation')
        return dict(sectors=count, fatSectors=nfat, difatSectors=nextents, directorySectors=ndir,
                    rangeLockSid=LOCK if count > LOCK else None,
                    # Mutations in the scratch fixture use independently resolved physical offsets.
                    lockFatOffset=(fat_ids[LOCK // WORDS] + 1) * SECTOR + 4 * (LOCK % WORDS)
                    if count > LOCK else None, firstPcmSid=observed)
