//! Append regular PCM streams to a bounded CFB v4 graph. cfb owns the
//! directory trees and mini streams. Plan all regular sectors before any
//! long copy so that neither data nor allocation tables can use MS-CFB §2.8's
//! lock sector. This is a fresh-file layout, never an in-place file editor.
use super::*;
use std::io::{Cursor, SeekFrom};

const SECTOR: usize = 4096;
const WORDS: usize = SECTOR / 4;
const INLINE: usize = 109;
const LOCK: usize = (0x7fff_ffff / SECTOR) - 1;
const FREE: u32 = 0xffff_ffff;
const END: u32 = 0xffff_fffe;
const FAT: u32 = 0xffff_fffd;
const DIFAT: u32 = 0xffff_fffc;

fn offset(id: usize) -> u64 {
    (id as u64 + 1) * SECTOR as u64
}

fn word(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}
fn put(b: &mut [u8], at: usize, value: u32) {
    b[at..at + 4].copy_from_slice(&value.to_le_bytes());
}
fn length(entry: &[u8]) -> u64 {
    u64::from_le_bytes(entry[120..128].try_into().unwrap())
}
fn sectors(bytes: u64) -> Result<usize> {
    check(bytes <= MAX_EMBEDDED)?;
    Ok(bytes.div_ceil(SECTOR as u64) as usize)
}
fn indirect(count: usize) -> usize {
    count.saturating_sub(INLINE).div_ceil(WORDS - 1)
}

struct Tables {
    blocks: Vec<u32>,
    fat: Vec<u32>,
    directory: Vec<usize>,
}

fn claim(seen: &mut [bool], id: usize) -> Result<()> {
    check(id < seen.len() && !std::mem::replace(&mut seen[id], true))
}

fn chain(
    fat: &[u32],
    seen: &mut [bool],
    mut id: u32,
    count: usize,
    mut visit: impl FnMut(usize) -> Result<()>,
) -> Result<()> {
    for _ in 0..count {
        let index = id as usize;
        claim(seen, index)?;
        visit(index)?;
        id = fat[index];
    }
    check(id == END)
}

impl Tables {
    // Before giving large external files to the compatibility reader, bound
    // the tables by physical length. Validate the raw markers before cfb
    // can repair them and require exclusive, exact-length regular chains.
    fn read(mut file: impl Read + Seek, bytes: u64) -> Result<Self> {
        check(bytes.is_multiple_of(SECTOR as u64) && bytes >= 3 * SECTOR as u64)?;
        let count = sectors(bytes)? - 1;
        file.rewind()?;
        let mut header = [0; SECTOR];
        file.read_exact(&mut header)?;
        check(
            header[..8] == [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
                && header[26..34] == [4, 0, 0xfe, 0xff, 12, 0, 6, 0]
                && word(&header, 56) == 4096,
        )?;
        let n = word(&header, 44) as usize;
        let dirs = word(&header, 40) as usize;
        let mini = word(&header, 64) as usize;
        let extra = indirect(n);
        check(
            n == count.div_ceil(WORDS)
                && word(&header, 72) as usize == extra
                && dirs > 0
                && dirs.saturating_add(mini) <= MAX_BYTES as usize / SECTOR,
        )?;
        let mut seen = vec![false; count];
        let mut sector = [0; SECTOR];
        let mut read = |id: usize| -> Result<[u8; SECTOR]> {
            file.seek(SeekFrom::Start(offset(id)))?;
            file.read_exact(&mut sector)?;
            Ok(sector)
        };
        if count > LOCK {
            claim(&mut seen, LOCK)?;
            check(read(LOCK)? == [0; SECTOR])?;
        }
        let mut blocks = vec![];
        let mut table_ids = vec![];
        let mut add = |page: &[u8]| -> Result<()> {
            for data in page.as_chunks::<4>().0 {
                let id = word(data, 0);
                if blocks.len() < n {
                    check((id as usize) < count)?;
                    blocks.push(id);
                } else {
                    check(id == FREE)?;
                }
            }
            Ok(())
        };
        add(&header[76..512])?;
        let mut next = word(&header, 68);
        for _ in 0..extra {
            let id = next as usize;
            claim(&mut seen, id)?;
            table_ids.push(id);
            let page = read(id)?;
            add(&page[..SECTOR - 4])?;
            next = word(&page, SECTOR - 4);
        }
        // The pyaaf2 dictionary uses FREE for an absent DIFAT.
        check(next == END || extra == 0 && next == FREE)?;
        let mut fat = Vec::with_capacity(n * WORDS);
        for &id in &blocks {
            claim(&mut seen, id as usize)?;
            let page = read(id as usize)?;
            fat.extend(
                page.as_chunks::<4>()
                    .0
                    .iter()
                    .copied()
                    .map(u32::from_le_bytes),
            );
        }
        check(fat[count..].iter().all(|&v| v == FREE))?;
        fat.truncate(count);
        check(
            blocks.iter().all(|&id| fat[id as usize] == FAT)
                && table_ids.iter().all(|&id| fat[id] == DIFAT)
                && (count <= LOCK || fat[LOCK] == END)
                && !fat.contains(&(LOCK as u32)),
        )?;
        let mut directory = vec![];
        chain(&fat, &mut seen, word(&header, 48), dirs, |id| {
            directory.push(id);
            Ok(())
        })?;
        chain(&fat, &mut seen, word(&header, 60), mini, |_| Ok(()))?;
        for &id in &directory {
            for entry in read(id)?.as_chunks::<128>().0 {
                let size = length(entry);
                let first = word(entry, 116);
                if entry[66] == 5 || entry[66] == 2 && size >= SECTOR as u64 {
                    if entry[66] == 5 {
                        check(size <= MAX_BYTES)?;
                    }
                    chain(&fat, &mut seen, first, sectors(size)?, |_| Ok(()))?;
                } else if entry[66] == 1 {
                    check(first != LOCK as u32)?;
                }
            }
        }
        check(seen.iter().zip(&fat).all(|(&used, &v)| used || v == FREE))?;
        Ok(Self {
            blocks,
            fat,
            directory,
        })
    }
}

pub(super) fn preflight(file: &File, bytes: u64) -> Result<()> {
    if bytes > offset(LOCK) {
        Tables::read(file, bytes)?;
        let mut input = file;
        input.rewind()?;
    }
    Ok(())
}

// All counts below are sector counts, capped at about two million even
// on 32-bit hosts. FAT and DIFAT sectors also consume FAT entries.
fn layout(existing: usize, old_fat: usize, data: usize) -> (usize, usize, usize) {
    let mut n = old_fat;
    loop {
        let start = existing + (n - old_fat) + indirect(n);
        let end = start + data;
        let count = end + usize::from(end > LOCK);
        let needed = count.div_ceil(WORDS);
        if needed == n {
            return (n, start, count);
        }
        n = needed;
    }
}

fn block(bytes: &mut [u8], id: usize) -> &mut [u8] {
    let at = offset(id) as usize;
    &mut bytes[at..at + SECTOR]
}

// Empty streams carry temporary, one-based state bits so directory order
// and repeated names in different storages have no significance. No tag
// survives into the published graph.
fn extend(bytes: &mut Vec<u8>, sizes: &[u64]) -> Result<u64> {
    check(bytes.len() as u64 <= MAX_BYTES && sizes.len() <= 512)?;
    let mut tables = Tables::read(Cursor::new(&*bytes), bytes.len() as u64)?;
    let mut slots = vec![None; sizes.len()];
    for id in tables.directory {
        for (i, entry) in block(bytes, id)
            .as_chunks_mut::<128>()
            .0
            .iter_mut()
            .enumerate()
        {
            if entry[66] != 2 || word(entry, 96) == 0 {
                continue;
            }
            let index = (word(entry, 96) - 1) as usize;
            let slot = slots.get_mut(index).ok_or_else(invalid)?;
            check(length(entry) == 0 && word(entry, 116) == END && slot.is_none())?;
            *slot = Some(offset(id) as usize + i * 128);
            put(entry, 96, 0);
        }
    }
    let mut data = 0;
    let mut total = 0;
    for (&size, slot) in sizes.iter().zip(&slots) {
        check((1..=MAX_PCM).contains(&size) && slot.is_some() == (size >= SECTOR as u64))?;
        total += size;
        check(total <= MAX_PCM)?;
        if slot.is_some() {
            data += sectors(size)?;
        }
    }
    let old = tables.fat.len();
    let (n, start, count) = layout(old, tables.blocks.len(), data);
    let file_len = offset(count);
    check(file_len <= MAX_EMBEDDED && start < LOCK)?;
    bytes.resize(offset(start) as usize, 0xff);
    let difat_start = start - indirect(n);
    tables.blocks.extend((old..difat_start).map(|id| id as u32));
    let mut fat = tables.fat;
    fat.resize(difat_start, FAT);
    fat.resize(start, DIFAT);
    for (slot, &size) in slots.into_iter().zip(sizes) {
        let Some(at) = slot else { continue };
        if fat.len() == LOCK {
            fat.push(END);
        }
        put(bytes, at + 116, fat.len() as u32);
        bytes[at + 120..at + 128].copy_from_slice(&size.to_le_bytes());
        let len = sectors(size)?;
        for i in 0..len {
            if fat.len() == LOCK {
                fat.push(END);
            }
            let next = fat.len() + 1;
            fat.push(if i + 1 == len {
                END
            } else {
                (next + usize::from(next == LOCK)) as u32
            });
        }
    }
    check(fat.len() == count)?;
    fat.resize(n * WORDS, FREE);
    for (&id, words) in tables.blocks.iter().zip(fat.as_chunks::<WORDS>().0) {
        let page = block(bytes, id as usize);
        for (i, &v) in words.iter().enumerate() {
            put(page, 4 * i, v);
        }
    }
    put(bytes, 44, n as u32);
    put(
        bytes,
        68,
        if difat_start < start {
            difat_start as u32
        } else {
            END
        },
    );
    put(bytes, 72, indirect(n) as u32);
    for (i, &id) in tables.blocks.iter().take(INLINE).enumerate() {
        put(bytes, 76 + 4 * i, id);
    }
    for (i, ids) in tables.blocks[n.min(INLINE)..].chunks(WORDS - 1).enumerate() {
        let id = difat_start + i;
        let page = block(bytes, id);
        for (j, &value) in ids.iter().enumerate() {
            put(page, j * 4, value);
        }
        put(
            page,
            SECTOR - 4,
            if id + 1 == start {
                END
            } else {
                (id + 1) as u32
            },
        );
    }
    Ok(file_len)
}

struct Payload<'a, W> {
    file: &'a mut W,
    at: u64,
    left: u64,
}
impl<W: Write> Write for Payload<'_, W> {
    fn write(&mut self, data: &[u8]) -> Result<usize> {
        check(data.len() as u64 <= self.left)?;
        if data.is_empty() {
            return Ok(0);
        }
        if self.at == offset(LOCK) {
            self.file.write_all(&[0; SECTOR])?;
            self.at += SECTOR as u64;
        }
        let len = if self.at < offset(LOCK) {
            (data.len() as u64).min(offset(LOCK) - self.at) as usize
        } else {
            data.len()
        };
        let n = self.file.write(&data[..len])?;
        self.at += n as u64;
        self.left -= n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> Result<()> {
        self.file.flush()
    }
}

pub(super) fn append(
    file: &mut File,
    available: u64,
    graph: Vec<u8>,
    paths: &[String],
    sizes: &[u64],
    mut fill: impl FnMut(usize, &mut dyn Write) -> Result<()>,
) -> Result<()> {
    check(paths.len() == sizes.len())?;
    let mut db = cfb::CompoundFile::open(Cursor::new(graph))?;
    for (i, (path, &size)) in paths.iter().zip(sizes).enumerate() {
        let mut stream = db.create_new_stream(path)?;
        if size < SECTOR as u64 {
            let mut small = [0; SECTOR];
            let mut out = &mut small[..size as usize];
            fill(i, &mut out)?;
            check(out.is_empty())?;
            stream.write_all(&small[..size as usize])?;
            stream.flush()?;
        } else {
            drop(stream);
            db.set_state_bits(path, i as u32 + 1)?;
        }
    }
    db.flush()?;
    let mut bytes = db.into_inner().into_inner();
    let expected = extend(&mut bytes, sizes)?;
    if expected > available {
        return Err(io::ErrorKind::StorageFull.into());
    }
    file.write_all(&bytes)?;
    let mut at = bytes.len() as u64;
    drop(bytes);
    for (i, &size) in sizes.iter().enumerate() {
        if size < SECTOR as u64 {
            continue;
        }
        let mut stream = Payload {
            file,
            at,
            left: size,
        };
        fill(i, &mut stream)?;
        check(stream.left == 0)?;
        let pad = (SECTOR - (size % SECTOR as u64) as usize) % SECTOR;
        at = stream.at + pad as u64;
        file.write_all(&[0; SECTOR][..pad])?;
    }
    check(at == expected && file.metadata()?.len() == expected)?;
    file.sync_all()
}

#[cfg(test)]
mod tests;
