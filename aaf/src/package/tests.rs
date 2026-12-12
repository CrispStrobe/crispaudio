use super::*;
use serde_json::{json, Value};

pub(super) struct Fixture {
    dir: tempfile::TempDir,
    input: PathBuf,
    output: PathBuf,
    edit: Value,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("Private #1.wav");
        let output = dir.path().join("Über %2F");
        let frames = 200_000u32;
        let mut f = File::create_new(&input).unwrap();
        // Mono 24-bit with unrelated metadata and an odd-length padded JUNK chunk.
        f.write_all(b"RIFF").unwrap();
        f.write_all(&(36 + 14 + frames * 3).to_le_bytes()).unwrap();
        f.write_all(b"WAVEJUNK\x05\0\0\0hide!\0fmt \x10\0\0\0\x01\0\x01\0")
            .unwrap();
        f.write_all(&8000u32.to_le_bytes()).unwrap();
        f.write_all(&24000u32.to_le_bytes()).unwrap();
        f.write_all(b"\x03\0\x18\0data").unwrap();
        f.write_all(&(frames * 3).to_le_bytes()).unwrap();
        f.write_all(&(0..frames * 3).map(|n| n as u8).collect::<Vec<_>>())
            .unwrap();
        let edit = json!({
           "name":"Interview", "clock":null,
           "sources":[{"name":"Private", "url":pcm::local_url(input.to_str().unwrap()).unwrap(),
             "rate":8000, "channels":1, "frames":frames, "reel":"Day 1",
             "clock":{"frame":100, "num":25, "den":1,"drop":false,"sub":[1,320]}}],
           "tracks":[{"name":"Dialogue", "rate":8000, "length":100,
             "clips":[{"source":0,"name":"First", "start":2, "offset":8002, "length":1},
                      {"source":0,"name":"Last", "start":7, "offset":199998, "length":2}]}]
        });
        Self {
            dir,
            input,
            output,
            edit,
        }
    }

    pub(super) fn plan(&self, handles: u32) -> Result<Plan> {
        preview(
            serde_json::from_value(self.edit.clone())?,
            &[self.input.to_str().unwrap().to_owned()],
            &self.output,
            handles,
        )
    }

    pub(super) fn assert_clean(&self) {
        assert!(!self.output.exists());
        assert_eq!(self.dir.path().read_dir().unwrap().count(), 1);
    }
}

#[test]
fn preview_and_delivery_share_exact_windows_and_fractional_clocks() {
    let f = Fixture::new();
    let originals = fs::read(&f.input).unwrap();
    for handles in [0, 1, 2, 5, 10] {
        let plan = f.plan(handles).unwrap();
        let windows = &plan.report().media;
        assert_eq!(windows[0].head, (handles as u64 * 8000).min(8002));
        assert_eq!(windows[0].tail, handles as u64 * 8000);
        assert_eq!(windows[1].tail, 0);
        assert_eq!(windows[1].head, handles as u64 * 8000);
        f.assert_clean();
    }
    assert!(f.plan(3).is_err());
    let plan = f.plan(1).unwrap();
    assert_eq!(
        plan.preview.copied_wav_bytes,
        44 + 16001 * 3 + 1 + 44 + 8002 * 3
    );
    plan.export().unwrap();
    assert_eq!(fs::read(&f.input).unwrap(), originals);
    let wav = fs::read(f.output.join("media/0001.wav")).unwrap();
    assert_eq!(
        &wav[44..wav.len() - 1],
        &originals[58 + 2 * 3..58 + 16003 * 3]
    );
    assert_eq!(wav.last(), Some(&0));
    assert_eq!(
        &fs::read(f.output.join("media/0002.wav")).unwrap()[44..],
        &originals[58 + 191998 * 3..]
    );
    let path = f.output.join("edit.aaf");
    let edit = import(&path).unwrap();
    let original_url = storage::utf16(&pcm::local_url(f.input.to_str().unwrap()).unwrap());
    assert!(!fs::read(&path)
        .unwrap()
        .windows(original_url.len())
        .any(|w| w == original_url));
    assert_eq!(edit.sources.len(), 2);
    assert_eq!(edit.sources[0].clock.as_ref().unwrap().sub, Some((3, 320)));
    assert_eq!(edit.sources[0].reel, "Day 1");
    assert_eq!(edit.sources[1].frames, 8002);
    assert!(edit.sources[0]
        .url
        .ends_with("/%C3%9Cber%20%252F/media/0001.wav"));
    assert_eq!(edit.tracks[0].length, 100);
    assert_eq!(edit.tracks[0].clips[1].start, 7);
    assert_eq!(edit.tracks[0].clips[1].offset, 8000);
}

#[test]
fn drop_frame_origin_preserves_sample_residual_without_rounding() {
    let clock = Clock {
        num: 30000,
        den: 1001,
        drop: true,
        frame: 107892,
        sub: Some((5, 8008)),
    };
    let next = clock.advance(8007, 48000).unwrap();
    assert_eq!(next.frame, 107897);
    assert_eq!(next.sub, None);
    assert!(next.drop);
    let mut beyond = next;
    beyond.frame = MAX_SECONDS * 30000 / 1001;
    assert!(beyond.advance(48000, 48000).is_err());
}

#[test]
fn cancel_after_a_pcm_block_discards_all_staging_files() {
    let f = Fixture::new();
    let plan = f.plan(10).unwrap();
    let result = plan.stage(|| {
        // Deterministic mid-copy cancellation, without timing assumptions.
        f.dir.path().read_dir().unwrap().flatten().any(|e| {
            e.path()
                .join("media/0001.wav")
                .metadata()
                .is_ok_and(|meta| meta.len() > 44)
        })
    });
    assert_eq!(result.unwrap_err().kind(), ErrorKind::Interrupted);
    f.assert_clean();
}

#[test]
fn replaced_or_truncated_source_retires_the_review() {
    let f = Fixture::new();
    let plan = f.plan(0).unwrap();
    let new = f.dir.path().join("replaced");
    fs::copy(&f.input, &new).unwrap();
    fs::remove_file(&f.input).unwrap();
    fs::rename(new, &f.input).unwrap();
    let err = plan.export().unwrap_err();
    assert!(err.get_ref().unwrap().is::<SourceChanged>());
    f.assert_clean();
    let plan = f.plan(0).unwrap();
    File::create(&f.input).unwrap();
    assert!(plan.export().is_err());
    f.assert_clean();
}

#[test]
fn racing_destination_even_an_empty_directory_is_never_replaced() {
    let f = Fixture::new();
    let plan = f.plan(0).unwrap();
    let stage = plan.stage(|| false).unwrap();
    fs::create_dir(&f.output).unwrap();
    assert!(plan.publish(stage).is_err());
    assert!(f.output.is_dir());
    assert_eq!(f.output.read_dir().unwrap().count(), 0);
    fs::remove_dir(&f.output).unwrap();
    f.assert_clean();
}

#[cfg(unix)]
#[test]
fn reject_dangling_output_and_source_replaced_with_link() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    symlink(f.dir.path().join("missing"), &f.output).unwrap();
    assert!(matches!(f.plan(0),Err(e) if e.kind()==ErrorKind::AlreadyExists));
    fs::remove_file(&f.output).unwrap();
    let plan = f.plan(0).unwrap();
    let moved = f.dir.path().join("original");
    fs::rename(&f.input, &moved).unwrap();
    symlink(&moved, &f.input).unwrap();
    assert!(plan.export().is_err());
    assert!(f.plan(0).is_err());
    assert!(!f.output.exists());
}

#[test]
fn reviews_are_scoped_one_shot_and_revocable() {
    let f = Fixture::new();
    let queue = Queue::default();
    let review = || {
        let result = queue.review(f.plan(0).unwrap()).unwrap();
        let value = serde_json::to_value(result).unwrap();
        assert_eq!(value["media"][0]["frames"], 1);
        assert_eq!(value["copiedWavBytes"], 98);
        value["token"].as_str().unwrap().to_owned()
    };
    let earlier = review();
    let current = review();
    assert!(!queue.cancel(&earlier));
    assert!(queue.export(&earlier).is_err());
    assert!(queue.cancel(&current));
    assert_eq!(
        queue.export(&current).unwrap_err().kind(),
        ErrorKind::Interrupted
    );
    f.assert_clean();
    let final_review = review();
    queue.export(&final_review).unwrap();
    assert!(!queue.cancel(&final_review));
    assert!(queue.export(&final_review).is_err());
    assert!(f.output.join("edit.aaf").is_file());
}

#[test]
fn enforce_clip_budget_and_check_available_storage_before_copying() {
    let mut f = Fixture::new();
    let clips: Vec<_> = (0..513)
        .map(|start| {
            json!({
                "source":0, "name":"Word", "start":start, "offset":start, "length":1
            })
        })
        .collect();
    f.edit["tracks"][0]["length"] = json!(513);
    f.edit["tracks"][0]["clips"] = Value::Array(clips);
    assert!(f.plan(0).is_err());
    f.edit["tracks"][0]["clips"].as_array_mut().unwrap().pop();
    let mut plan = f.plan(0).unwrap();
    assert_eq!(plan.report().media.len(), 512);
    plan.preview.copied_wav_bytes = u64::MAX;
    assert_eq!(plan.export().unwrap_err().kind(), ErrorKind::StorageFull);
    f.assert_clean();
}

impl Fixture {
    fn embedded(&self, handles: u32, channels: Channels) -> Result<Plan> {
        preview_with(
            serde_json::from_value(self.edit.clone())?,
            &[self.input.to_str().unwrap().to_owned()],
            &self.output,
            handles,
            true,
            channels,
        )
    }

    fn stereo(&mut self) {
        // Reinterpret the known sequence of 24-bit integers in pairs.
        let mut data = fs::read(&self.input).unwrap();
        data[36..38].copy_from_slice(&2u16.to_le_bytes());
        data[42..46].copy_from_slice(&48000u32.to_le_bytes());
        data[46..48].copy_from_slice(&6u16.to_le_bytes());
        fs::write(&self.input, data).unwrap();
        self.edit["sources"][0]["channels"] = json!(2);
        self.edit["sources"][0]["frames"] = json!(100000);
        self.edit["tracks"][0]["clips"][1]["offset"] = json!(99998);
    }
}

#[test]
fn moved_embedded_split_extracts_both_channels_without_originals() {
    let mut f = Fixture::new();
    f.stereo();
    let original = fs::read(&f.input).unwrap();
    let plan = f.embedded(0, Channels::Split).unwrap();
    f.assert_clean();
    let report = serde_json::to_value(plan.report()).unwrap();
    assert_eq!(report["pcmBytes"], 18);
    assert_eq!(report["copiedWavBytes"], 0);
    assert_eq!(report["media"][1]["channel"], "left");
    assert_eq!(report["media"][2]["channel"], "right");
    plan.export().unwrap();
    fs::remove_file(&f.input).unwrap();
    let aaf = f.dir.path().join("moved.aaf");
    fs::rename(f.output.join("edit.aaf"), &aaf).unwrap();
    fs::remove_dir(&f.output).unwrap();
    assert!(import(&aaf).is_err());
    let raw = fs::read(&aaf).unwrap();
    for text in ["file://", "Private #1.wav", "Locator-2f01"] {
        let needle = storage::utf16(text);
        let prefix = &needle[..needle.len() - 2];
        assert!(!raw.windows(prefix.len()).any(|w| w == prefix));
    }
    let queue = ExtractionQueue::default();
    let request_id = uuid::Uuid::new_v4().to_string();
    let edit = queue.extract(&request_id, &aaf, &f.output).unwrap();
    assert!(!queue.cancel(&request_id));
    assert_eq!(edit.tracks.len(), 2);
    for (i, name) in ["Dialogue L", "Dialogue R"].iter().enumerate() {
        let t = &edit.tracks[i];
        assert_eq!(t.name, *name);
        assert_eq!(t.length, 100);
        assert_eq!(t.clips[1].start, 7);
        for (j, (offset, count)) in [(8002, 1), (99998, 2)].into_iter().enumerate() {
            let n = i * 2 + j;
            assert_eq!(t.clips[j].source, n);
            let path = f.output.join(format!("{:04}.wav", n + 1));
            assert_eq!(
                edit.sources[n].url,
                pcm::local_url(path.to_str().unwrap()).unwrap()
            );
            let wav = fs::read(path).unwrap();
            let expected: Vec<_> = (offset..offset + count)
                .flat_map(|frame| {
                    let at = 58 + frame * 6 + i * 3;
                    original[at..at + 3].iter().copied()
                })
                .collect();
            assert_eq!(wav[44..44 + count * 3], expected);
            assert_eq!(wav.len(), 44 + count * 3 + count % 2);
        }
    }
    assert_eq!(
        extract(&aaf, &f.output).unwrap_err().kind(),
        ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read(&aaf).unwrap(), raw);
}

#[test]
fn embedded_cancellation_and_source_change_leave_no_artifacts() {
    let f = Fixture::new();
    let plan = f.embedded(10, Channels::Keep).unwrap();
    let result = plan.stage(|| {
        f.dir
            .path()
            .read_dir()
            .unwrap()
            .flatten()
            .any(|e| e.path().join("edit.aaf").is_file())
    });
    assert_eq!(result.unwrap_err().kind(), ErrorKind::Interrupted);
    f.assert_clean();
    let plan = f.embedded(1, Channels::Keep).unwrap();
    File::create(&f.input).unwrap();
    assert!(plan
        .export()
        .unwrap_err()
        .get_ref()
        .unwrap()
        .is::<SourceChanged>());
    f.assert_clean();
}

#[test]
fn split_limits_count_output_lanes_and_cut_windows() {
    let mut f = Fixture::new();
    f.stereo();
    let track = f.edit["tracks"][0].clone();
    f.edit["tracks"] = json!(vec![track.clone(); 65]);
    assert!(f.embedded(0, Channels::Split).is_err());
    assert!(f.embedded(0, Channels::Right).is_ok());
    f.edit["tracks"] = json!(vec![track; 64]);
    assert_eq!(
        f.embedded(0, Channels::Split).unwrap().edit.tracks.len(),
        128
    );
    f.edit["tracks"].as_array_mut().unwrap().truncate(1);
    f.edit["tracks"][0]["length"] = json!(257);
    let cuts: Vec<_> = (0..257)
        .map(|start| json!({"name":"Short","source":0,"start":start,"length":1,"offset":start}))
        .collect();
    f.edit["tracks"][0]["clips"] = json!(cuts);
    assert!(f.embedded(0, Channels::Split).is_err());
    f.edit["tracks"][0]["clips"].as_array_mut().unwrap().pop();
    assert_eq!(
        f.embedded(0, Channels::Split).unwrap().preview.media.len(),
        512
    );
    f.assert_clean();
}

#[test]
fn split_duplicates_processing_and_counts_both_envelopes() {
    let mut f = Fixture::new();
    f.stereo();
    let lane = &mut f.edit["tracks"][0];
    lane["length"] = json!(10_000);
    lane["volume"] = json!(0.5);
    lane["clips"][1]["gain"] = json!(0.0);
    lane["clips"][1]["fadeOut"] = json!(1);
    lane["gainPoints"] = Value::Array(
        (0..10_000)
            .map(|sample| json!({"sample":sample,"value":1}))
            .collect(),
    );
    f.edit["tracks"] = json!(vec![lane.clone(); 3]);
    assert!(f.embedded(0, Channels::Keep).is_ok());
    assert!(f.embedded(0, Channels::Split).is_err());
    f.edit["tracks"].as_array_mut().unwrap().pop();
    let plan = f.embedded(0, Channels::Split).unwrap();
    assert_eq!(plan.edit.tracks.len(), 4);
    for track in &plan.edit.tracks {
        assert_eq!(track.volume, 0.5);
        assert_eq!(track.clips[1].gain, 0.0);
        assert_eq!(track.clips[1].fade_out, 1);
        assert_eq!(track.gain_points.len(), 10_000);
    }
    f.assert_clean();
}

#[test]
fn extraction_rejects_invalid_stream_byte_order_and_index() {
    let f = Fixture::new();
    f.embedded(0, Channels::Keep).unwrap().export().unwrap();
    let aaf = f.output.join("edit.aaf");
    let bytes = load(&aaf).unwrap();
    let folder = f.dir.path().join("extract");
    for issue in ["byte order", "index key", "wrong file"] {
        let mut db = storage::Storage::open(bytes.clone()).unwrap();
        let base = "/Header-2/Content-3b03/EssenceData-1902";
        if issue == "byte order" {
            let mut item = db.object(&format!("{base}{{0}}")).unwrap();
            let mut data = item.get(0x2702, 0x42).unwrap().to_owned();
            data[0] = b'B';
            item.put(0x2702, 0x42, data);
            db.store(item).unwrap();
        } else {
            let name = format!("{base} index");
            let mut index = db.bytes(&name).unwrap();
            index[if issue == "index key" { 13 } else { 23 }] ^= 1;
            db.stream(&name, &index).unwrap();
        }
        fs::write(&aaf, db.finish().unwrap()).unwrap();
        assert!(extract(&aaf, &folder).is_err());
        assert!(!folder.exists());
        assert_eq!(f.dir.path().read_dir().unwrap().count(), 2);
    }
}

#[test]
fn embedded_readback_detects_a_single_changed_sample_and_honours_cancel() {
    let f = Fixture::new();
    let plan = f.embedded(10, Channels::Keep).unwrap();
    let stage = plan.stage(|| false).unwrap();
    let aaf = stage.path().join("edit.aaf");
    let count = std::cell::Cell::new(0);
    let cancelled = || {
        count.set(count.get() + 1);
        count.get() == 3 // in the second PCM block
    };
    assert_eq!(
        plan.verify_embedded(&aaf, &cancelled).unwrap_err().kind(),
        ErrorKind::Interrupted
    );
    {
        // Last byte of the first 24-bit stream. Size and descriptor stay valid.
        let mut db = cfb::open_rw(&aaf).unwrap();
        let mut stream = db
            .open_stream("/Header-2/Content-3b03/EssenceData-1902{0}/Data-2702")
            .unwrap();
        let mut byte = [0];
        stream.seek(SeekFrom::End(-1)).unwrap();
        stream.read_exact(&mut byte).unwrap();
        stream.seek(SeekFrom::End(-1)).unwrap();
        stream.write_all(&[byte[0] ^ 1]).unwrap();
        stream.flush().unwrap();
    }
    assert_eq!(
        plan.verify_embedded(&aaf, &|| false).unwrap_err().kind(),
        ErrorKind::InvalidData
    );
    drop(stage);
    f.assert_clean();
}

#[test]
fn extraction_cancels_during_copy_and_readback_without_publishing() {
    let mut f = Fixture::new();
    // One 600,000-byte stream spans three extraction blocks.
    f.edit["tracks"][0]["length"] = json!(200000);
    f.edit["tracks"][0]["clips"] = json!([
        {"source":0,"name":"Full","start":0,"offset":0,"length":200000}
    ]);
    f.embedded(0, Channels::Keep).unwrap().export().unwrap();
    let path = f.output.join("edit.aaf");
    let output = f.dir.path().join("unpack");
    for verify in [false, true] {
        let cancelled = || {
            f.dir.path().read_dir().unwrap().flatten().any(|e| {
                e.path()
                    .join("0001.wav")
                    .metadata()
                    .is_ok_and(|m| m.len() > 44 && (m.len() == 600044) == verify)
            })
        };
        assert_eq!(
            extract_with_cancel(&path, &output, cancelled)
                .unwrap_err()
                .kind(),
            ErrorKind::Interrupted
        );
        assert!(!output.exists());
        assert_eq!(f.dir.path().read_dir().unwrap().count(), 2);
    }
}

#[test]
fn extraction_rejects_a_changed_container_even_if_the_pcm_is_unchanged() {
    let f = Fixture::new();
    f.embedded(10, Channels::Keep).unwrap().export().unwrap();
    let path = f.output.join("edit.aaf");
    let output = f.dir.path().join("unpack");
    let changed = std::cell::Cell::new(false);
    let result = extract_with_cancel(&path, &output, || {
        if !changed.get()
            && f.dir
                .path()
                .read_dir()
                .unwrap()
                .flatten()
                .any(|e| e.path().join("0001.wav").is_file())
        {
            File::options()
                .append(true)
                .open(&path)
                .unwrap()
                .write_all(&[0])
                .unwrap();
            changed.set(true);
        }
        false
    });
    assert!(changed.get() && result.is_err());
    assert!(!output.exists());
    assert_eq!(f.dir.path().read_dir().unwrap().count(), 2);
}

#[test]
fn rf64_switch_uses_padded_size_and_u64_frame_count() {
    let mut wave = Wave {
        sample_rate: 48000,
        bits: 16,
        channels: 1,
        frames: (u32::MAX as u64 - 37) / 2,
    };
    let header = wave.header();
    assert_eq!(header.len(), 44);
    assert_eq!(&header[..4], b"RIFF");
    assert_eq!(&header[4..8], &(u32::MAX - 1).to_le_bytes());
    wave.frames += 1;
    assert_eq!(wave.header().len(), 80);
    wave.frames = 1 << 32;
    let h = wave.header();
    assert_eq!(&h[..20], b"RF64\xff\xff\xff\xffWAVEds64\x1c\0\0\0");
    assert_eq!(&h[20..28], &(MAX_PCM + 72).to_le_bytes());
    assert_eq!(&h[28..36], &MAX_PCM.to_le_bytes());
    assert_eq!(&h[36..44], &(1u64 << 32).to_le_bytes());
    assert_eq!(&h[44..52], b"\0\0\0\0fmt ");
    assert_eq!(&h[72..], b"data\xff\xff\xff\xff");
    wave.bits = 24;
    wave.frames = (1u64 << 32) / 3;
    let h = wave.header();
    assert_eq!(&h[20..28], &((1u64 << 32) + 72).to_le_bytes());
    assert_eq!(&h[28..36], &(u32::MAX as u64).to_le_bytes());
}

#[test]
fn embedded_only_rf64_validates_ds64_and_reselected_audio_before_copy() {
    let f = Fixture::new();
    let src = fs::read(&f.input).unwrap();
    let mut rf = b"RF64\xff\xff\xff\xffWAVEds64\x1c\0\0\0".to_vec();
    for n in [600072u64, 600000, 200000] {
        rf.extend(n.to_le_bytes());
    }
    rf.extend(0u32.to_le_bytes());
    rf.extend(&src[26..54]);
    rf.extend(u32::MAX.to_le_bytes());
    rf.extend(&src[58..]);
    let embed = || f.embedded(0, Channels::Keep);
    for field in [0, 4, 12, 16, 20, 28, 36, 44, 52, 56, 72, 76] {
        rf[field] ^= 1;
        fs::write(&f.input, &rf).unwrap();
        assert!(embed().is_err(), "accepted changed field at {field}");
        rf[field] ^= 1;
    }
    let identity = || {
        Some(OriginalIdentity {
            bits: 24,
            // Python hashlib on the original, full 131072-frame pages.
            sha256: "fdd6de167cdfe76324072172a8e117c143d4c1b20769c48ebced36b7efb87e1e".into(),
        })
    };
    rf[80] ^= 1; // outside both selected windows
    fs::write(&f.input, &rf).unwrap();
    let error = embed()
        .unwrap()
        .with_identities(vec![identity()])
        .unwrap()
        .export()
        .unwrap_err();
    assert!(error.get_ref().unwrap().is::<IdentityMismatch>());
    f.assert_clean();
    rf[80] ^= 1;
    fs::write(&f.input, &rf).unwrap();
    assert!(f.plan(0).is_err());
    assert!(embed().unwrap().with_identities(vec![]).is_err());
    assert!(embed().unwrap().with_identities(vec![None]).is_err());
    let plan = embed().unwrap().with_identities(vec![identity()]).unwrap();
    let calls = std::cell::Cell::new(0);
    let error = plan
        .stage(|| {
            calls.set(calls.get() + 1);
            calls.get() >= 3
        })
        .unwrap_err();
    assert_eq!(error.kind(), ErrorKind::Interrupted);
    f.assert_clean();
    plan.export().unwrap();
    let out = f.dir.path().join("return");
    extract(&f.output.join("edit.aaf"), &out).unwrap();
    let wav = fs::read(out.join("0001.wav")).unwrap();
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[44..47], &rf[80 + 8002 * 3..80 + 8003 * 3]);
    assert_eq!(wav[47], 0);
}
