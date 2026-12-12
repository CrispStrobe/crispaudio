use super::*;
use serde_json::{json, Value};

const OWNER: &str = "main";

fn edit() -> Value {
    json!({
        "name":"Recording", "clock":null,
        "sources":[
            {"name":"Print", "url":"media/0002.wav","rate":48000,"channels":2,"frames":3,"reel":"","clock":null},
            {"name":"Original", "url":"media/0001.wav","rate":48000,"channels":1,"frames":10,"reel":"B","clock":null}
        ],
        "tracks":[{"name":"Speech","rate":48000,"length":100,"clips":[
            {"source":0,"name":"Tail","start":1,"length":3,"offset":0},
            {"source":1,"name":"Dry","start":5,"length":2,"offset":7,"gain":0.5}
        ]}]
    })
}

fn originals() -> Value {
    let mut dry = edit();
    dry["sources"][0] = dry["sources"][1].clone();
    dry["sources"][0]["reel"] = json!("A");
    dry["tracks"][0]["clips"][0] =
        json!({"source":0,"name":"Voice","start":1,"length":2,"offset":3,"fadeIn":1});
    dry
}

fn history() -> Value {
    json!({"version":1,"sampleRate":48000,"items":[
        {"mode":"clip","file":"media/0002.wav","start":1,"length":3,"tailFrames":1,
         "inputs":[{"clips":[{"file":"media/0001.wav","startTime":1.0/48000.0,"duration":2.0/48000.0,
             "sourceOffset":3.0/48000.0,"effects":[{"type":"delay"}]}]}]}
    ]})
}

fn wav(n: usize) -> Vec<u8> {
    let mut bytes = b"RIFF".to_vec();
    let (stride, frames) = if n == 1 { (4u32, 10u32) } else { (8, 3) };
    bytes.extend((36 + stride * frames).to_le_bytes());
    bytes.extend(b"WAVEfmt \x10\0\0\0\x01\0");
    bytes.extend(((stride / 4) as u16).to_le_bytes());
    bytes.extend(48000u32.to_le_bytes());
    bytes.extend((48000 * stride).to_le_bytes());
    bytes.extend((stride as u16).to_le_bytes());
    bytes.extend(b"\x20\0data");
    bytes.extend((frames * stride).to_le_bytes());
    bytes.extend((0..stride * frames).map(|i| (i * 13) as u8));
    bytes
}

fn open(q: &Queue, target: &Path, edit: Value, dry: Value, history: String) -> Result<String> {
    q.reserve(OWNER)?.open(
        target.to_owned(),
        serde_json::from_value(edit)?,
        serde_json::from_value(dry)?,
        history,
    )
}

fn begin(q: &Queue, target: &Path) -> String {
    open(q, target, edit(), originals(), history().to_string()).unwrap()
}

fn send(q: &Queue, token: &str) {
    for n in 1..=2 {
        let bytes = wav(n);
        q.write(OWNER, token, n, 0, &bytes[..52]).unwrap();
        q.write(OWNER, token, n, 52, &bytes[52..]).unwrap();
    }
}

#[test]
fn two_edits_share_verified_wavs_keep_original_handles_and_separate_the_tail() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("Über %2F");
    let q = Queue::default();
    let id = begin(&q, &output);
    assert!(q.write("peer", &id, 1, 0, &wav(1)).is_err());
    send(&q, &id);
    assert!(q.publish("peer", &id).is_err());
    q.cancel(OWNER, "wrong");
    assert!(!output.exists());
    q.publish(OWNER, &id).unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    for n in 1..=2 {
        assert_eq!(fs::read(path(&output, n)).unwrap(), wav(n));
    }
    let wet = import(&output.join("Timeline.aaf")).unwrap();
    let dry = import(&output.join("Originals.aaf")).unwrap();
    assert_eq!(wet.tracks[0].clips[0].length, 3);
    assert_eq!(wet.tracks[0].clips[1].gain, 0.5);
    assert_eq!(dry.tracks[0].clips[0].length, 2);
    assert_eq!(dry.tracks[0].clips[0].offset, 3);
    assert_eq!(dry.tracks[0].clips[0].fade_in, 1);
    assert_eq!(dry.sources[0].frames, 10);
    assert_eq!(dry.sources[0].url, dry.sources[1].url);
    assert_eq!(dry.sources[0].url, wet.sources[1].url);
    assert!(wet.sources[0]
        .url
        .ends_with("/%C3%9Cber%20%252F/media/0002.wav"));
    assert_eq!(
        fs::read_to_string(output.join("processing.json")).unwrap(),
        history().to_string()
    );
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
}

#[test]
fn rejects_aliased_metadata_paths_and_inconsistent_render_history_before_upload() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("output");
    let q = Queue::default();
    let reject = |wet, dry, history| {
        assert!(open(&q, &target, wet, dry, history).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    };
    for url in [
        "../0001.wav",
        "file:///secret",
        "media/0000.wav",
        "media/2.wav",
        "media/0003.wav",
        "media/0001.wav",
    ] {
        let mut wet = edit();
        wet["sources"][0]["url"] = json!(url);
        let mut h = history();
        h["items"][0]["file"] = json!(url);
        reject(wet, originals(), h.to_string());
    }
    let mut dry = originals();
    dry["sources"][1]["frames"] = json!(11);
    reject(edit(), dry, history().to_string());
    let mut wet = edit();
    wet["tracks"][0]["clips"][0]["gain"] = json!(0.75);
    reject(wet, originals(), history().to_string());
    for (key, value) in [
        ("mode", json!("mix")),
        ("start", json!(2)),
        ("length", json!(4)),
        ("tailFrames", json!(0)),
        ("tailFrames", json!(2)),
        ("tailFrames", json!(3)),
        ("tailFrames", json!(4)),
        ("file", json!("media/0001.wav")),
        ("inputs", json!([])),
        ("inputs", json!([{"clips":[{"file":"media/0002.wav"}]}])),
    ] {
        let mut h = history();
        h["items"][0][key] = value;
        reject(edit(), originals(), h.to_string());
    }
    // Both wet metadata records agree, and the tail still begins at frame 3.
    // The print nevertheless starts one frame before its dry input.
    let mut wet = edit();
    wet["tracks"][0]["clips"][0]["start"] = json!(0);
    let mut h = history();
    h["items"][0]["start"] = json!(0);
    h["items"][0]["tailFrames"] = json!(0);
    reject(wet, originals(), h.to_string());
    let mut h = history();
    h["items"][0]["inputs"][0]["clips"][0]["sourceOffset"] = json!(4.0 / 48000.0);
    reject(edit(), originals(), h.to_string());
    let mut dry = originals();
    dry["tracks"][0]["clips"]
        .as_array_mut()
        .unwrap()
        .push(json!({"source":1,"name":"unused","start":15,"length":1,"offset":1}));
    reject(edit(), dry, history().to_string());
    let mut h = history();
    h["items"] = json!([h["items"][0], h["items"][0]]);
    reject(edit(), originals(), h.to_string());
    reject(edit(), originals(), "{}".into());
    reject(edit(), originals(), " ".repeat(MAX_HISTORY + 1));
}

#[test]
fn checks_absolute_render_boundaries_at_another_rate_and_the_latest_strip_input() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("output");
    let q = Queue::default();
    let mut wet = edit();
    wet["sources"].as_array_mut().unwrap().truncate(1);
    wet["tracks"][0]["clips"]
        .as_array_mut()
        .unwrap()
        .truncate(1);

    // [1, 2) at 32 kHz maps to [2, 3) at 48 kHz. Rounding a one-frame
    // duration separately would incorrectly move the end to frame 4.
    let mut dry = originals();
    dry["sources"].as_array_mut().unwrap().truncate(1);
    dry["sources"][0]["rate"] = json!(32000);
    dry["tracks"][0]["rate"] = json!(32000);
    dry["tracks"][0]["clips"] = json!([
        {"source":0,"name":"Voice","start":1,"length":1,"offset":3}
    ]);
    wet["tracks"][0]["clips"][0]["start"] = json!(2);
    let mut h = history();
    h["items"][0]["start"] = json!(2);
    h["items"][0]["tailFrames"] = json!(2);
    h["items"][0]["inputs"][0]["clips"][0] = json!({
        "file":"media/0001.wav","startTime":1.0/32000.0,
        "duration":1.0/32000.0,"sourceOffset":3.0/32000.0
    });
    let id = open(&q, &target, wet.clone(), dry, h.to_string()).unwrap();
    q.cancel(OWNER, &id);

    wet["sources"][0]["frames"] = json!(8);
    wet["tracks"][0]["clips"][0]["start"] = json!(0);
    wet["tracks"][0]["clips"][0]["length"] = json!(8);
    let early = history()["items"][0]["inputs"][0]["clips"][0].clone();
    let late = json!({"file":"media/0001.wav","startTime":5.0/48000.0,
                     "duration":2.0/48000.0,"sourceOffset":7.0/48000.0});
    for mode in ["track", "group"] {
        let mut h = history();
        let item = &mut h["items"][0];
        item["mode"] = json!(mode);
        item["start"] = json!(0);
        item["length"] = json!(8);
        item["inputs"] = if mode == "track" {
            json!([{"clips":[late, early]}])
        } else {
            json!([{"clips":[late]}, {"clips":[]}, {"clips":[early]}])
        };
        let id = open(&q, &target, wet.clone(), originals(), h.to_string()).unwrap();
        q.cancel(OWNER, &id);
        // Frame 3 is the earlier cut's end. The tail starts at 7.
        h["items"][0]["tailFrames"] = json!(5);
        assert!(open(&q, &target, wet.clone(), originals(), h.to_string()).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

#[test]
fn refuses_single_riff_and_total_media_overflow_without_allocating_payloads() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("output");
    let q = Queue::default();
    for (count, frames) in [(1, 1u64 << 30), (17, (1u64 << 30) - 20)] {
        let mut dry = originals();
        let mut wet = edit();
        wet["sources"][1]["frames"] = json!(frames);
        let src = wet["sources"][1].clone();
        dry["sources"] = json!([]);
        dry["tracks"][0]["clips"] = json!([]);
        for i in 0..count {
            let mut source = src.clone();
            let n = if i == 0 { 1 } else { i + 2 };
            source["url"] = json!(format!("media/{n:04}.wav"));
            dry["sources"].as_array_mut().unwrap().push(source);
            dry["tracks"][0]["clips"]
                .as_array_mut()
                .unwrap()
                .push(json!({"source":i,"name":"clip","start":i,"length":1,"offset":0}));
        }
        assert_eq!(
            open(&q, &target, wet, dry, history().to_string())
                .unwrap_err()
                .kind(),
            ErrorKind::FileTooLarge
        );
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

#[test]
fn invalid_blocks_incomplete_writes_and_tampering_discard_the_stage() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("output");
    let q = Queue::default();
    let clean = || assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let mut wrong = wav(1);
    wrong[20] = 3; // Float32
    for (n, offset, bytes) in [
        (1, 0, wrong),
        (2, 0, wav(2)),
        (0, 0, wav(1)),
        (1, 1, wav(1)),
        (1, 0, vec![]),
        (1, 0, wav(1)[..45].to_vec()),
        (1, 0, vec![0; BLOCK + 1]),
    ] {
        let id = begin(&q, &target);
        assert!(q.write(OWNER, &id, n, offset, &bytes).is_err());
        assert!(q.publish(OWNER, &id).is_err());
        clean();
    }
    let id = begin(&q, &target);
    q.write(OWNER, &id, 1, 0, &wav(1)).unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    clean();

    let id = begin(&q, &target);
    send(&q, &id);
    let stage = q.take(OWNER, &id).unwrap();
    let mut bytes = wav(1);
    bytes[45] ^= 1;
    fs::write(path(stage.dir.path(), 1), bytes).unwrap();
    q.restore(OWNER, &id, Ok(stage)).unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    clean();
}

#[test]
fn cancellation_during_verification_cannot_publish_or_revoke_a_new_upload() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("output");
    let q = Queue::default();
    for mode in ["cancel", "close", "shutdown"] {
        let id = begin(&q, &target);
        send(&q, &id);
        let mut next = String::new();
        let err = q
            .finish(
                OWNER,
                &id,
                |stage, cancelled| {
                    assert!(!cancelled());
                    match mode {
                        "cancel" => q.cancel(OWNER, &id),
                        "close" => q.close_owner(OWNER),
                        _ => q.shutdown(),
                    }
                    next = begin(&q, &target);
                    assert!(cancelled());
                    stage.verify(cancelled)
                },
                Stage::publish,
            )
            .unwrap_err();
        assert_eq!(err.kind(), ErrorKind::Interrupted);
        q.write(OWNER, &next, 1, 0, &wav(1)).unwrap();
        q.cancel(OWNER, &next);
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

#[test]
fn concurrent_destination_keeps_its_contents_and_retry_succeeds() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("output");
    let q = Queue::default();
    let id = begin(&q, &target);
    send(&q, &id);
    fs::create_dir(&target).unwrap();
    fs::write(target.join("keep"), b"existing").unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    assert_eq!(fs::read(target.join("keep")).unwrap(), b"existing");
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    let next = dir.path().join("new");
    let id = begin(&q, &next);
    send(&q, &id);
    q.publish(OWNER, &id).unwrap();
    assert!(next.join("Timeline.aaf").is_file());
}

fn portable_request(format: &str) -> Value {
    let doc = |file: &str| {
        let url = format!("file:///__CrispAudio_Package__/{file}");
        match format {
            "fcpxml" => format!(
                r#"<fcpxml><resources><asset id="r1" name="{url}"><media-rep kind="original-media" src="{url}"/></asset></resources><project><sequence><spine><asset-clip ref="r1"/></spine></sequence></project></fcpxml>"#
            ),
            "xmeml" => format!(
                r#"<!DOCTYPE xmeml><xmeml version="5"><sequence><name>A &amp; B</name><file id="f"><name>{url}</name><pathurl>{url}</pathurl></file><file id="f"/></sequence></xmeml>"#
            ),
            _ => {
                let reference = json!({"OTIO_SCHEMA":"ExternalReference.1","target_url":file});
                let item = if file.ends_with("2.wav") {
                    json!({"OTIO_SCHEMA":"Clip.1","media_reference":reference})
                } else {
                    json!({"OTIO_SCHEMA":"Clip.2","media_references":{"DEFAULT_MEDIA":reference},
                           "active_media_reference_key":"DEFAULT_MEDIA"})
                };
                json!({"OTIO_SCHEMA":"Timeline.1","tracks":{"OTIO_SCHEMA":"Stack.1",
                    "children":[{"OTIO_SCHEMA":"Track.1","children":[item]}]}})
                .to_string()
            }
        }
    };
    json!({
        "format":format,"timeline":doc("media/0002.wav"),"originals":doc("media/0001.wav"),
        "history":history().to_string(),
        "waves":[{"rate":48000,"channels":1,"frames":10},{"rate":48000,"channels":2,"frames":3}]
    })
}

fn open_text(q: &Queue, path: &Path, request: Value) -> Result<String> {
    q.reserve(OWNER)?
        .open_portable(path.to_path_buf(), serde_json::from_value(request)?)
}

#[test]
fn portable_binds_only_xml_locators_and_preserves_relative_otio_in_both_schemas() {
    let dir = tempfile::tempdir().unwrap();
    let q = Queue::default();
    for (format, ext) in [("otio", "otio"), ("xmeml", "xml"), ("fcpxml", "fcpxml")] {
        let target = dir.path().join(format!("Ä & %2F #{format}"));
        let request = portable_request(format);
        let token = open_text(&q, &target, request.clone()).unwrap();
        // One reservation for all formats, including linked AAF.
        assert!(q.reserve(OWNER).is_err());
        send(&q, &token);
        assert!(!target.exists());
        q.publish(OWNER, &token).unwrap();
        assert_eq!(
            fs::read_to_string(target.join("processing.json")).unwrap(),
            request["history"]
        );
        for (name, n) in [("Originals", 1), ("Timeline", 2)] {
            assert_eq!(fs::read(path(&target, n)).unwrap(), wav(n));
            let text = fs::read_to_string(target.join(format!("{name}.{ext}"))).unwrap();
            if format == "otio" {
                assert_eq!(text, request[name.to_ascii_lowercase()]);
                continue;
            }
            let url = pcm::local_url(path(&target, n).to_str().unwrap()).unwrap();
            assert!(url.ends_with(&format!(
                "%C3%84%20%26%20%252F%20%23{format}/media/{n:04}.wav"
            )));
            // A label which happens to match a placeholder stays literal.
            assert_eq!(text.matches("__CrispAudio_Package__").count(), 1);
            if format == "xmeml" {
                assert!(text.contains(&format!("<pathurl>{url}</pathurl>")));
                assert!(text.contains("A &amp; B"));
            } else {
                assert!(text.contains(&format!(r#" src="{url}""#)));
            }
        }
    }
}

#[test]
fn portable_rejects_foreign_locators_inconsistent_waves_and_invalid_history_before_staging() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Refuse");
    let q = Queue::default();
    let reject = |request| {
        assert!(open_text(&q, &target, request).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    };
    for format in ["xmeml", "fcpxml", "otio"] {
        let request = portable_request(format);
        for url in [
            "../0002.wav",
            "file:///home/private",
            "media/0000.wav",
            "media/0003.wav",
            "media/0001.wav",
        ] {
            let mut r = request.clone();
            r["timeline"] = json!(request["timeline"]
                .as_str()
                .unwrap()
                .replace("media/0002.wav", url));
            reject(r);
        }
        for (field, value) in [
            ("rate", json!(44100)),
            ("channels", json!(3)),
            ("frames", json!(u64::MAX)),
        ] {
            let mut r = request.clone();
            r["waves"][1][field] = value;
            reject(r);
        }
        let mut r = request.clone();
        r["waves"]
            .as_array_mut()
            .unwrap()
            .push(request["waves"][0].clone());
        reject(r);
        for (key, value) in [
            ("mode", json!("mix")),
            ("start", json!(2)),
            ("length", json!(2)),
            ("tailFrames", json!(0)),
            ("inputs", json!([])),
        ] {
            let mut h = history();
            h["items"][0][key] = value;
            let mut r = request.clone();
            r["history"] = json!(h.to_string());
            reject(r);
        }
        let mut h = history();
        h["items"][0]["inputs"][0]["clips"][0]["sourceOffset"] = json!(9.0 / 48000.0);
        let mut r = request.clone();
        r["history"] = json!(h.to_string());
        reject(r);
    }
    let request = portable_request("xmeml");
    for (from, to) in [
        ("<pathurl>", "<pathurl>file:///etc/"),
        ("</pathurl>", "</pathurl><pathurl>other</pathurl>"),
        ("</pathurl>", "<name>other</name></pathurl>"),
        (r#"<file id="f"/>"#, r#"<file id="other"/>"#),
        (
            "<!DOCTYPE xmeml>",
            r#"<!DOCTYPE xmeml SYSTEM "file:///other">"#,
        ),
    ] {
        let mut r = request.clone();
        r["timeline"] = json!(request["timeline"].as_str().unwrap().replace(from, to));
        reject(r);
    }
}

#[test]
fn only_xmeml_may_pad_a_tail_and_every_padding_sample_must_be_zero() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Padded");
    let q = Queue::default();
    let padded = |format: &str| {
        let mut r = portable_request(format);
        let mut h = history();
        h["items"][0]["paddingFrames"] = json!(2);
        r["history"] = json!(h.to_string());
        r["waves"][1]["frames"] = json!(5);
        r
    };
    for format in ["otio", "fcpxml"] {
        assert!(open_text(&q, &target, padded(format)).is_err());
    }
    let mut bytes = wav(2);
    bytes[4..8].copy_from_slice(&76u32.to_le_bytes());
    bytes[40..44].copy_from_slice(&40u32.to_le_bytes());
    bytes.extend([0; 16]);
    // End of payload and first silent frame share a block.
    for index in [68, 75, 76, 83] {
        let token = open_text(&q, &target, padded("xmeml")).unwrap();
        q.write(OWNER, &token, 1, 0, &wav(1)).unwrap();
        bytes[index] = 1;
        assert!(q
            .write(OWNER, &token, 2, 0, &bytes[..76])
            .and_then(|_| q.write(OWNER, &token, 2, 76, &bytes[76..]))
            .is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        bytes[index] = 0;
    }
    let token = open_text(&q, &target, padded("xmeml")).unwrap();
    q.write(OWNER, &token, 1, 0, &wav(1)).unwrap();
    q.write(OWNER, &token, 2, 0, &bytes[..76]).unwrap();
    q.write(OWNER, &token, 2, 76, &bytes[76..]).unwrap();
    q.publish(OWNER, &token).unwrap();
    assert_eq!(fs::read(path(&target, 2)).unwrap(), bytes);
}

#[test]
fn portable_cancel_tamper_and_racing_destination_never_publish_partial_files() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Set");
    let q = Queue::default();
    let upload = || {
        let token = open_text(&q, &target, portable_request("otio")).unwrap();
        send(&q, &token);
        token
    };
    let id = upload();
    q.cancel(OWNER, &id);
    assert!(q.publish(OWNER, &id).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let id = upload();
    let stage = q.take(OWNER, &id).unwrap();
    let mut bytes = wav(2);
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(path(stage.dir.path(), 2), bytes).unwrap();
    q.restore(OWNER, &id, Ok(stage)).unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let id = upload();
    fs::create_dir(&target).unwrap();
    fs::write(target.join("keep"), b"existing").unwrap();
    assert!(q.publish(OWNER, &id).is_err());
    assert_eq!(fs::read(target.join("keep")).unwrap(), b"existing");
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
}

#[test]
fn automation_only_xml_shares_one_recording_and_requires_actual_keys() {
    let dir = tempfile::tempdir().unwrap();
    let q = Queue::default();
    for (format, keyed) in [
        ("fcpxml", r#"<adjust-volume><param name="amount"><keyframeAnimation><keyframe time="0s" value="-6dB"/><keyframe time="1s" value="0dB"/></keyframeAnimation></param></adjust-volume>"#),
        ("xmeml", "<parameter><keyframe><when>0</when><value>0.5</value></keyframe><keyframe><when>25</when><value>1</value></keyframe></parameter>"),
    ] {
        let target = dir.path().join(format);
        let mut r = portable_request(format);
        r["waves"].as_array_mut().unwrap().pop();
        r["history"] = json!({"version":1,"sampleRate":48000,"items":[],
            "gainAutomation":[{"track":1,"keyframes":2,"physicalKeys":2}]}).to_string().into();
        r["timeline"] = r["originals"].clone();
        assert!(open_text(&q, &target, r.clone()).is_err());
        let text = r["originals"].as_str().unwrap().replace("</sequence>", &format!("{keyed}</sequence>"));
        r["timeline"] = json!(text);
        let mut missing = r.clone();
        missing["history"] = json!({"version":1,"sampleRate":48000,"items":[]}).to_string().into();
        assert!(open_text(&q, &target, missing).is_err());
        let mut wrong_count = r.clone();
        wrong_count["history"] = json!({"version":1,"sampleRate":48000,"items":[],
            "gainAutomation":[{"track":1,"keyframes":2,"physicalKeys":4}]}).to_string().into();
        assert!(open_text(&q, &target, wrong_count).is_err());
        let mut dry_keys = r.clone();
        dry_keys["originals"] = r["timeline"].clone();
        assert!(open_text(&q, &target, dry_keys).is_err());
        let token = open_text(&q, &target, r).unwrap();
        q.write(OWNER, &token, 1, 0, &wav(1)).unwrap();
        q.publish(OWNER, &token).unwrap();
        assert_eq!(fs::read(path(&target, 1)).unwrap(), wav(1));
        assert!(!path(&target, 2).exists());
    }
}
