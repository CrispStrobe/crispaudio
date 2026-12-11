use super::*;
use std::io::Read;

fn header(wide: bool, frames: u64) -> Vec<u8> {
    let data = frames * 8;
    let mut h = if wide {
        let mut h = b"RF64\xff\xff\xff\xffWAVEds64\x1c\0\0\0".to_vec();
        h.extend((data + 84).to_le_bytes());
        h.extend(data.to_le_bytes());
        h.extend(frames.to_le_bytes());
        h.extend([0; 4]);
        h
    } else {
        let mut h = b"RIFF".to_vec();
        h.extend(((data + 48) as u32).to_le_bytes());
        h.extend(b"WAVE");
        h
    };
    // IEEE Float, 48 kHz stereo, 384000 bytes/s.
    h.extend(b"fmt \x10\0\0\0\x03\0\x02\0\x80\xbb\0\0\0\xdc\x05\0\x08\0\x20\0fact\x04\0\0\0");
    let count = |n| if wide { u32::MAX } else { n as u32 };
    h.extend(count(frames).to_le_bytes());
    h.extend(b"data");
    h.extend(count(data).to_le_bytes());
    h
}

fn begin(q: &Queue, path: &std::path::Path, size: u64) -> Result<String> {
    q.reserve(OWNER)?
        .open_as(path.to_owned(), size, false, Format::Wav)
}

#[test]
fn publishes_float_riff_and_rf64_with_combined_or_separate_headers() {
    for wide in [false, true] {
        let mut data = header(wide, 3);
        let head = data.len();
        for sample in [-2.0f32, 2.0, 0.5, -0.5, 0.0, 0.125] {
            data.extend(sample.to_le_bytes());
        }
        for split in [head, head + 8, data.len()] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("Mix.WAV");
            let q = Queue::default();
            let id = begin(&q, &path, data.len() as u64).unwrap();
            assert!(q.write("peer", &id, "wav", 0, &data).is_err());
            q.write(OWNER, &id, "wav", 0, &data[..split]).unwrap();
            if split < data.len() {
                q.write(OWNER, &id, "wav", split as u64, &data[split..])
                    .unwrap();
            }
            assert!(!path.exists());
            q.publish(OWNER, &id).unwrap();
            assert!(q.publish(OWNER, &id).is_err());
            assert_eq!(fs::read(path).unwrap(), data);
            assert_eq!(dir.path().read_dir().unwrap().count(), 1);
        }
    }
}

#[test]
fn validates_all_header_fields_and_large_frame_counts() {
    for wide in [false, true] {
        let mut h = header(wide, 17);
        let size = h.len() as u64 + 17 * 8;
        validate_wav(&h, 0, size).unwrap();
        assert!(validate_wav(&h, 0, size + 8).is_err());
        for i in 0..h.len() {
            assert!(validate_wav(&h[..i], 0, size).is_err());
            h[i] ^= 1;
            assert!(validate_wav(&h, 0, size).is_err(), "byte {i}");
            h[i] ^= 1;
        }
        let rate = h.len() - 32;
        for hz in [0, 7999, 8000, 192000, 192001] {
            put(&mut h, rate, hz);
            put(&mut h, rate + 4, hz * 8);
            assert_eq!(
                validate_wav(&h, 0, size).is_ok(),
                (8000..=192000).contains(&hz)
            );
        }
    }
    let boundary = (u32::MAX as u64 - 48) / 8;
    for n in [boundary, boundary + 1, 1 << 32, (MAX - 92) / 8] {
        assert_eq!(
            validate_wav(&header(false, n), 0, n * 8 + 56).is_ok(),
            n <= boundary
        );
        validate_wav(&header(true, n), 0, n * 8 + 92).unwrap();
    }
}

#[test]
fn failed_or_revoked_mix_never_publishes_or_leaves_a_stage() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mix.wav");
    let empty = || assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let q = Queue::default();
    let h = header(true, 1);
    let at = h.len() as u64;
    let start = || begin(&q, &path, at + 8).unwrap();
    assert!(begin(&q, &path, MAX + 1).is_err());
    assert!(begin(&q, &path.with_extension("otioz"), at + 8).is_err());
    assert!(q.begin(OWNER, path.clone(), at + 8, false).is_err());
    let id = q
        .begin(OWNER, path.with_extension("otioz"), at + 8, false)
        .unwrap();
    assert!(q.write(OWNER, &id, "wav", 0, &h).is_err());
    empty();
    for (kind, pos, block) in [
        ("header", at, fixture().1[0].2.clone()),
        ("wav", at + 1, vec![0; 8]),
        ("wav", at, vec![0; 4]),
        ("wav", at, vec![0; 16]),
        ("wav", at, f32::NAN.to_le_bytes().repeat(2)),
        ("wav", at, f32::INFINITY.to_le_bytes().repeat(2)),
    ] {
        let id = start();
        q.write(OWNER, &id, "wav", 0, &h).unwrap();
        assert!(q.write(OWNER, &id, kind, pos, &block).is_err());
        assert!(q.publish(OWNER, &id).is_err());
        empty();
    }
    for partial in [true, false] {
        for action in ["cancel", "close", "shutdown", "invalid"] {
            let id = start();
            q.write(OWNER, &id, "wav", 0, &h).unwrap();
            if !partial {
                q.write(OWNER, &id, "wav", at, &[0; 8]).unwrap();
            }
            match action {
                "cancel" => q.cancel(OWNER, &id),
                "close" => q.close_owner(OWNER),
                "shutdown" => q.shutdown(),
                _ if !partial => assert!(q.write(OWNER, &id, "wav", at, &[0; 8]).is_err()),
                _ => (),
            }
            assert!(q.publish(OWNER, &id).is_err());
            empty();
        }
    }
    let id = start();
    q.write(OWNER, &id, "wav", 0, &h).unwrap();
    q.write(OWNER, &id, "wav", at, &[0; 8]).unwrap();
    fs::write(&path, b"another recording").unwrap();
    assert_eq!(
        q.publish(OWNER, &id).unwrap_err().kind(),
        ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read(path).unwrap(), b"another recording");
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
}

#[test]
fn cancelling_during_the_last_sync_keeps_the_next_job_intact() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mix.wav");
    let q = Queue::default();
    let mut wav = header(false, 1);
    wav.extend([0; 8]);
    let start = || begin(&q, &path, wav.len() as u64).unwrap();
    let old = start();
    let mut stage = q.0.lock().unwrap().as_mut().unwrap().stage.take().unwrap();
    // Pause the final write after sync, before the result reaches the queue.
    stage.write("wav", 0, &wav).unwrap();
    q.cancel(OWNER, &old);
    let current = start();
    assert!(q.restore(OWNER, &old, Ok(stage)).is_err());
    assert!(q.publish(OWNER, &old).is_err());
    assert!(!path.exists());
    q.write(OWNER, &current, "wav", 0, &wav).unwrap();
    q.publish(OWNER, &current).unwrap();
    assert_eq!(fs::read(path).unwrap(), wav);
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
}

#[test]
#[ignore = "writes and reads a real 4 GiB + 100 byte RF64 file"]
fn publishes_four_gib_rf64() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mix.wav");
    let q = Queue::default();
    let pcm = 1u64 << 32;
    let h = header(true, pcm / 8 + 1);
    let size = pcm + 100;
    let id = begin(&q, &path, size).unwrap();
    q.write(OWNER, &id, "wav", 0, &h).unwrap();
    let mut block = vec![0; BLOCK];
    let mut at = h.len() as u64;
    let blocks = pcm / BLOCK as u64;
    for i in 0..blocks {
        block[..4].copy_from_slice(&(i as f32).to_le_bytes());
        q.write(OWNER, &id, "wav", at, &block).unwrap();
        at += BLOCK as u64;
    }
    let tail = b"\0\0\0?\0\0\0\xbf";
    q.write(OWNER, &id, "wav", at, tail).unwrap();
    assert!(!path.exists());
    q.publish(OWNER, &id).unwrap();
    let mut file = File::open(path).unwrap();
    assert_eq!(file.metadata().unwrap().len(), size);
    file.read_exact(&mut block[..h.len()]).unwrap();
    assert_eq!(&block[..h.len()], h);
    for i in 0..blocks {
        file.read_exact(&mut block).unwrap();
        assert_eq!(block[..4], (i as f32).to_le_bytes());
        assert!(block[4..].iter().all(|&b| b == 0));
    }
    file.read_exact(&mut block[..8]).unwrap();
    assert_eq!(&block[..8], tail);
}
