use super::*;

// A seekable prefix and implicit zero sectors. Even on filesystems without
// sparse allocation, test the entire 8 GiB map without writing audio.
struct Sparse(Cursor<Vec<u8>>);
impl Read for Sparse {
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize> {
        let n = self.0.read(bytes)?;
        bytes[n..].fill(0);
        self.0
            .set_position(self.0.position() + (bytes.len() - n) as u64);
        Ok(bytes.len())
    }
}
impl Seek for Sparse {
    fn seek(&mut self, from: SeekFrom) -> Result<u64> {
        self.0.seek(from)
    }
}

fn tagged(count: u32) -> Vec<u8> {
    let mut db =
        cfb::CompoundFile::open(Cursor::new(include_bytes!("../../dictionary.aaf").to_vec()))
            .unwrap();
    for n in (1..=count).rev() {
        let path = format!("/pcm{n}");
        drop(db.create_new_stream(&path).unwrap());
        db.set_state_bits(&path, n).unwrap();
    }
    db.flush().unwrap();
    db.into_inner().into_inner()
}

#[test]
fn capacity_includes_table_sectors_and_every_indirect_boundary() {
    for count in [
        1,
        2,
        INLINE,
        INLINE + 1,
        512,
        INLINE + WORDS - 1,
        INLINE + WORDS,
        2048,
    ] {
        for adjust in [-1i64, 0, 1] {
            let limit = count * WORDS;
            let data = (limit + 1 - 101 - count - indirect(count) - usize::from(limit > LOCK))
                .checked_add_signed(adjust as isize)
                .unwrap();
            let (tables, first, end) = layout(101, 1, data);
            assert_eq!(tables, count + usize::from(adjust > 0));
            assert_eq!(tables, end.div_ceil(WORDS));
            assert_eq!(first, 100 + tables + indirect(tables));
            assert_eq!(end, first + data + usize::from(first + data > LOCK));
        }
    }
}

#[test]
fn exact_lock_boundary_between_two_streams_and_inside_one() {
    for delta in [-1, 0, 1] {
        let mut prefix = tagged(2);
        let base = Tables::read(Cursor::new(&prefix), prefix.len() as u64).unwrap();
        let first = layout(base.fat.len(), base.blocks.len(), LOCK).1;
        let a = (LOCK - first).checked_add_signed(delta).unwrap();
        let bytes = extend(&mut prefix, &[(a * SECTOR) as u64 - 1, 6 * SECTOR as u64]).unwrap();
        let mut file = Sparse(Cursor::new(prefix));
        let tables = Tables::read(&mut file, bytes).unwrap();
        assert_eq!(tables.fat[LOCK], END);
        assert_eq!(
            tables.fat[LOCK - 1],
            if delta == 0 { END } else { (LOCK + 1) as u32 }
        );
        let mut found = vec![];
        for id in tables.directory {
            for entry in block(file.0.get_mut(), id).as_chunks::<128>().0 {
                if entry[66] != 2 || !entry.starts_with(b"p\0c\0m\0") {
                    continue;
                }
                assert_eq!(word(entry, 96), 0);
                found.push((entry[6], word(entry, 116) as usize, length(entry)));
            }
        }
        found.sort_unstable();
        assert_eq!(
            found,
            [
                (b'1', first, (a * SECTOR) as u64 - 1),
                (b'2', first + a + usize::from(delta >= 0), 6 * SECTOR as u64)
            ]
        );
    }
}

#[test]
fn maximum_allocation_and_corrupt_external_references() {
    let mut prefix = tagged(4);
    let len = extend(&mut prefix, &[2 << 30; 4]).unwrap();
    assert!(len > MAX_PCM && len < MAX_EMBEDDED);
    let mut file = Sparse(Cursor::new(prefix));
    let tables = Tables::read(&mut file, len).unwrap();
    assert_eq!(indirect(tables.blocks.len()), 2);
    let fat_pos = |id| offset(tables.blocks[id / WORDS] as usize) as usize + 4 * (id % WORDS);
    let difat = offset(word(file.0.get_ref(), 68) as usize) as usize;
    for (pos, bad) in [
        (40, u32::MAX),
        (44, u32::MAX),
        (48, LOCK as u32),
        (60, LOCK as u32),
        (64, u32::MAX),
        (68, LOCK as u32),
        (72, 1),
        (76, LOCK as u32),
        (difat, LOCK as u32),
        (difat + SECTOR - 4, word(file.0.get_ref(), 68)),
        (fat_pos(LOCK), FREE),
        (fat_pos(LOCK - 1), LOCK as u32),
        (fat_pos(LOCK + 1), (LOCK + 1) as u32),
        (fat_pos(LOCK + 2), END),
    ] {
        let old = word(file.0.get_ref(), pos);
        assert_ne!(old, bad);
        put(file.0.get_mut(), pos, bad);
        assert!(Tables::read(&mut file, len).is_err(), "field {pos}");
        put(file.0.get_mut(), pos, old);
    }
    assert!(Tables::read(&mut file, len - 1).is_err());
    assert!(Tables::read(&mut file, len - SECTOR as u64).is_err());
    assert!(Tables::read(&mut file, len).is_ok());
}

#[test]
fn lock_skip_handles_a_split_block_and_overrun() {
    assert_eq!(offset(LOCK), (2 << 30) - 4096);
    let mut bytes = vec![];
    let mut sink = Payload {
        file: &mut bytes,
        at: offset(LOCK) - 3,
        left: 7,
    };
    sink.write_all(b"abcdefg").unwrap();
    assert!(sink.write_all(b"x").is_err());
    assert_eq!(sink.at, (2 << 30) + 4);
    assert_eq!(sink.left, 0);
    assert_eq!(&bytes[..3], b"abc");
    assert_eq!(&bytes[3..3 + SECTOR], &[0; SECTOR]);
    assert_eq!(&bytes[3 + SECTOR..], b"defg");
}

#[test]
fn riff_padding_space_budget_and_short_streams() {
    let max = u32::MAX as u64 - 37;
    assert!(riff_payload(max) && riff_payload(max - 1));
    assert!(!riff_payload(max + 1) && !riff_payload(u64::MAX));
    for size in [4095, 4096, 4097] {
        let write = |available, n| {
            let mut file = tempfile::tempfile().unwrap();
            append(
                &mut file,
                available,
                include_bytes!("../../dictionary.aaf").to_vec(),
                &["/essence".into()],
                &[size],
                |_, out| out.write_all(&vec![1; n]),
            )
        };
        assert_eq!(
            write(size, size as usize).unwrap_err().kind(),
            io::ErrorKind::StorageFull
        );
        assert!(write(MAX_EMBEDDED, size as usize - 1).is_err());
        assert!(write(MAX_EMBEDDED, size as usize + 1).is_err());
        write(MAX_EMBEDDED, size as usize).unwrap();
    }
}

#[test]
fn single_eight_gib_stream_keeps_the_high_directory_word_and_total_cap() {
    let mut prefix = tagged(1);
    let bytes = extend(&mut prefix, &[MAX_PCM]).unwrap();
    let mut file = Sparse(Cursor::new(prefix));
    let tables = Tables::read(&mut file, bytes).unwrap();
    let mut large = vec![];
    for id in tables.directory {
        for entry in block(file.0.get_mut(), id).as_chunks::<128>().0 {
            if entry[66] == 2 && length(entry) > u64::from(u32::MAX) {
                large.push(length(entry));
            }
        }
    }
    assert_eq!(large, [MAX_PCM]);
    assert!(extend(&mut tagged(1), &[MAX_PCM + 1]).is_err());
    assert!(extend(&mut tagged(2), &[MAX_PCM - 4095, 4096]).is_err());
}
