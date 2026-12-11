use super::*;
use std::fs;

const OWNER: &str = "main";
type Part = (&'static str, u64, Vec<u8>);

fn put(bytes: &mut [u8], at: usize, n: u32) {
    bytes[at..at + 4].copy_from_slice(&n.to_le_bytes());
}

// Independent ZIP32 fixture. CRCs from Python zlib, including a one-frame
// mono PCM16 WAV. Split each payload so patches exercise the seek back.
fn fixture() -> (Vec<u8>, Vec<Part>) {
    let wav = b"RIFF&\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0w\x01\0\x02\0\x10\0data\x02\0\0\0\0@";
    let entries = [
        ("version.txt", b"1.0.0".as_slice(), 0x133b6236u32),
        (
            "content.otio",
            br#"{"OTIO_SCHEMA":"Timeline.1"}"#,
            0x77323099,
        ),
        ("media/0001.wav", wav, 0x9be6c021),
    ];
    let (mut zip, mut index, mut parts) = (vec![], vec![], vec![]);
    for (name, payload, crc) in entries {
        let start = zip.len() as u64;
        let mut local = vec![0; 30];
        put(&mut local, 0, 0x04034b50);
        local[4] = 10;
        local[12] = 33;
        put(&mut local, 18, payload.len() as u32);
        put(&mut local, 22, payload.len() as u32);
        local[26] = name.len() as u8;
        local.extend(name.as_bytes());
        parts.push(("header", start, local.clone()));
        put(&mut local, 14, crc);
        zip.extend(&local);
        for chunk in [&payload[..1], &payload[1..]] {
            parts.push(("data", zip.len() as u64, chunk.to_vec()));
            zip.extend(chunk);
        }
        parts.push(("crc", start + 14, crc.to_le_bytes().to_vec()));
        let mut central = [0; 46];
        put(&mut central, 0, 0x02014b50);
        central[4] = 10;
        central[6..32].copy_from_slice(&local[4..30]);
        central[38] = 32;
        put(&mut central, 42, start as u32);
        index.extend(central);
        index.extend(name.as_bytes());
    }
    let mut end = [0; 22];
    put(&mut end, 0, 0x06054b50);
    end[8] = 3;
    end[10] = 3;
    put(&mut end, 12, index.len() as u32);
    put(&mut end, 16, zip.len() as u32);
    index.extend(end);
    parts.push(("index", zip.len() as u64, index.clone()));
    zip.extend(index);
    (zip, parts)
}

fn send(queue: &Queue, token: &str, parts: &[Part]) -> Result<()> {
    for (kind, offset, data) in parts {
        queue.write(OWNER, token, kind, *offset, data)?;
    }
    Ok(())
}

#[test]
fn only_publish_exposes_the_complete_archive_once() {
    let (zip, parts) = fixture();
    for private in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Über #1.OTIOZ");
        let q = Queue::default();
        let id = q
            .begin(OWNER, path.clone(), zip.len() as u64, private)
            .unwrap();
        assert_eq!(
            dir.path().read_dir().unwrap().count(),
            usize::from(!private)
        );
        assert!(q.begin("other", path.clone(), 123, private).is_err());
        assert!(q.write("other", &id, "header", 0, &[1]).is_err());
        q.cancel("other", &id);
        q.close_owner("other");
        q.cancel(OWNER, "wrong");
        send(&q, &id, &parts).unwrap();
        assert!(q.publish("other", &id).is_err());
        assert!(q.publish(OWNER, "wrong").is_err());
        assert!(!path.exists());
        q.publish(OWNER, &id).unwrap();
        assert!(q.publish(OWNER, &id).is_err());
        assert_eq!(fs::read(path).unwrap(), zip);
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }
}

#[test]
fn destination_created_during_transfer_wins_without_overwrite() {
    let (zip, parts) = fixture();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("edit.otioz");
    let q = Queue::default();
    let begin = || q.begin(OWNER, path.clone(), zip.len() as u64, false);
    let id = begin().unwrap();
    send(&q, &id, &parts).unwrap();
    fs::write(&path, b"another edit").unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    assert!(begin().is_err());
    assert_eq!(fs::read(&path).unwrap(), b"another edit");
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
}

#[test]
fn cancelled_or_truncated_transfers_leave_no_stage() {
    let (zip, parts) = fixture();
    let dir = tempfile::tempdir().unwrap();
    let q = Queue::default();
    let path = dir.path().join("edit.otioz");
    for count in 0..=parts.len() {
        let id = q
            .begin(OWNER, path.clone(), zip.len() as u64, false)
            .unwrap();
        send(&q, &id, &parts[..count]).unwrap();
        match count {
            1 => q.close_owner(OWNER),
            2 => q.shutdown(),
            n if n == 10 || n == parts.len() => q.cancel(OWNER, &id),
            _ => assert!(q.publish(OWNER, &id).is_err()),
        }
        assert!(q.publish(OWNER, &id).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

#[test]
fn navigation_revokes_pending_open_without_disturbing_the_next_save() {
    let (zip, parts) = fixture();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("edit.otioz");
    let q = Queue::default();
    // A blocking task dropped before it starts also releases its slot.
    drop(q.reserve(OWNER).unwrap());
    let pending = q.reserve(OWNER).unwrap();
    q.close_owner("peer");
    assert!(q.reserve("peer").is_err());
    q.close_owner(OWNER);
    let next = q.reserve(OWNER).unwrap();
    assert!(pending.open(path.clone(), zip.len() as u64, false).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let token = next.open(path.clone(), zip.len() as u64, false).unwrap();
    send(&q, &token, &parts).unwrap();
    q.publish(OWNER, &token).unwrap();
    assert_eq!(fs::read(path).unwrap(), zip);
}

#[test]
fn cancelled_in_flight_write_cannot_replace_the_next_job() {
    let (zip, parts) = fixture();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("edit.otioz");
    let q = Queue::default();
    let begin = || {
        q.begin(OWNER, path.clone(), zip.len() as u64, false)
            .unwrap()
    };
    let old = begin();
    // Pause exactly between taking the stage and returning it after disk I/O.
    let mut stage = q.0.lock().unwrap().as_mut().unwrap().stage.take().unwrap();
    assert!(send(&q, &old, &parts[..1]).is_err());
    q.cancel(OWNER, &old);
    let new = begin();
    assert_ne!(new, old);
    stage.write("header", 0, &parts[0].2).unwrap();
    assert!(q.restore(OWNER, &old, Ok(stage)).is_err());
    assert!(q.publish(OWNER, &old).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    send(&q, &new, &parts).unwrap();
    q.publish(OWNER, &new).unwrap();
    assert_eq!(fs::read(path).unwrap(), zip);
}

#[test]
fn validates_destination_archive_and_block_limits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("edit.otioz");
    let q = Queue::default();
    for invalid in [
        PathBuf::from("edit.otioz"),
        path.with_extension("zip"),
        dir.path().join("absent/edit.otioz"),
    ] {
        assert!(q.begin(OWNER, invalid, 1024, false).is_err());
    }
    for size in [0, (64 << 20) + 1, u64::MAX] {
        assert!(q.begin(OWNER, path.clone(), size, false).is_err());
    }
    for size in [0, (1 << 20) + 1] {
        let id = q.begin(OWNER, path.clone(), 64 << 20, false).unwrap();
        let (_, mut parts) = fixture();
        // Leave ample space in this member so only the transfer cap is hit.
        put(&mut parts[8].2, 18, 3 << 20);
        put(&mut parts[8].2, 22, 3 << 20);
        send(&q, &id, &parts[..9]).unwrap();
        let at = parts[9].1;
        q.write(OWNER, &id, "data", at, &vec![0; 1 << 20]).unwrap();
        assert!(q
            .write(OWNER, &id, "data", at + (1 << 20), &vec![0; size])
            .is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

#[test]
fn rejects_bad_offsets_local_headers_payload_crcs_and_directory_records() {
    let (zip, parts) = fixture();
    let dir = tempfile::tempdir().unwrap();
    let q = Queue::default();
    let reject = |writes: &[Part], size: u64| {
        let id = q
            .begin(OWNER, dir.path().join("edit.otioz"), size, false)
            .unwrap();
        assert!(send(&q, &id, writes).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        assert!(q.publish(OWNER, &id).is_err());
    };
    let size = zip.len() as u64;
    reject(&parts, size - 1);
    reject(&parts, size + 1);
    for i in 0..parts.len() {
        let mut bad = parts.clone();
        bad[i].1 += 1;
        reject(&bad, size);
    }
    let last = parts.len() - 1;
    let end = parts[last].2.len() - 22;
    let central = [
        0,
        16,
        32,
        42,
        46,
        end,
        end + 8,
        end + 12,
        end + 16,
        end + 20,
    ];
    for (i, offsets) in [
        (0, &[0, 4, 6, 8, 14, 18, 22, 26, 28, 30][..]),
        (10, &[0]), // WAV data
        (11, &[0]), // CRC patch
        (last, &central),
    ] {
        for &at in offsets {
            let mut bad = parts.clone();
            bad[i].2[at] ^= 1;
            reject(&bad, size);
        }
    }
    let mut missing = parts.clone();
    missing.remove(10);
    reject(&missing, size);
    let mut extra = parts.clone();
    extra.push(parts[last].clone());
    reject(&extra, size);
    let mut short = parts;
    short[last].2.pop();
    reject(&short, size - 1);
}

fn wide_header(mut header: Vec<u8>, size: u64) -> Vec<u8> {
    header[4] = 45;
    header[18..26].fill(0xff);
    header[28] = 20;
    header.extend([1, 0, 16, 0]);
    header.extend(size.to_le_bytes());
    header.extend(size.to_le_bytes());
    header
}

#[test]
fn zip64_rejects_bad_fields_oversize_and_overflow_before_accepting_data() {
    let (_, parts) = fixture();
    let header = wide_header(parts[0].2.clone(), 5);
    assert_eq!(local_size(&header, 0).unwrap(), 5);
    for i in 0..header.len() {
        assert!(local_size(&header[..i], 0).is_err());
    }
    for i in [4, 18, 22, 28, 41, 43, 45, 49, 53, 57] {
        let mut bad = header.clone();
        bad[i] ^= 1;
        assert!(local_size(&bad, 0).is_err());
    }
    let dir = tempfile::tempdir().unwrap();
    let queue = Queue::default();
    for size in [0, 1 << 32, u64::MAX] {
        let output = dir.path().join("wide.otioz");
        let token = queue.begin(OWNER, output, 1024, false).unwrap();
        let bad = wide_header(parts[0].2.clone(), size);
        assert!(queue.write(OWNER, &token, "header", 0, &bad).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

#[test]
fn zip64_checks_size_only_offset_only_and_combined_fields_above_four_gib() {
    // Synthesize the metadata after CRC acknowledgement. Never raise the
    // queue limit, create large files or allocate the declared payloads.
    let (_, parts) = fixture();
    let mut entries = vec![];
    let mut index = vec![];
    let mut offset = 0u64;
    for n in 0..5 {
        let mut local = parts[4 * n.min(2)].2.clone();
        if n >= 2 {
            local[39] = b'1' + (n - 2) as u8;
        }
        if matches!(n, 2 | 4) {
            local = wide_header(local, (1 << 32) + 4);
        }
        let length = local_size(&local, n).unwrap();
        let mut central = [0; 46];
        put(&mut central, 0, 0x02014b50);
        central[4] = if n < 2 { 10 } else { 45 };
        central[6..32].copy_from_slice(&local[4..30]);
        central[6] = central[4];
        central[30] = [0, 0, 20, 12, 28][n];
        central[38] = 32;
        put(&mut central, 42, u32::try_from(offset).unwrap_or(u32::MAX));
        index.extend(central);
        index.extend(&local[30..30 + local[26] as usize]);
        if n >= 2 {
            index.extend([1, 0, central[30] - 4, 0]);
            if n != 3 {
                index.extend(length.to_le_bytes().repeat(2));
            }
            if n != 2 {
                index.extend(offset.to_le_bytes());
            }
        }
        let end = offset + local.len() as u64 + length;
        entries.push(Member {
            start: offset,
            end,
            header: local,
            crc: 0,
        });
        offset = end;
    }
    let size = index.len() as u64;
    let mut tail = [0; 98];
    put(&mut tail, 0, 0x06064b50);
    tail[4] = 44;
    tail[12] = 45;
    tail[14] = 45;
    tail[24] = 5;
    tail[32] = 5;
    tail[40..48].copy_from_slice(&size.to_le_bytes());
    tail[48..56].copy_from_slice(&offset.to_le_bytes());
    put(&mut tail, 56, 0x07064b50);
    tail[64..72].copy_from_slice(&(offset + size).to_le_bytes());
    tail[72] = 1;
    put(&mut tail, 76, 0x06054b50);
    tail[84] = 5;
    tail[86] = 5;
    put(&mut tail, 88, size as u32);
    put(&mut tail, 92, u32::MAX);
    index.extend(tail);
    verify_index(&entries, offset, &index).unwrap();
    for i in 0..index.len() {
        index[i] ^= 1;
        assert!(verify_index(&entries, offset, &index).is_err(), "byte {i}");
        index[i] ^= 1;
    }
}
