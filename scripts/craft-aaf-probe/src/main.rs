//! Comparison utility for generated offline fixtures. No CrispAudio AAF code is linked.
use craft_aaf::{
    Identity, Report, aaf,
    aaf::turnover::Ratio,
    model::{CClip, CItem, CKind, CTrack, Composition, Document, Source, ticks_to_units},
    time::{FrameRate, Tick},
};
use serde_json::{Value, json};
use std::{env, error::Error, fs, io::Write, path::Path};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn pair(Ratio(n, d): Ratio) -> [i64; 2] {
    [n, d]
}

fn inspect(bytes: &[u8]) -> Result<Value> {
    let edit = aaf::turnover::read(bytes, None)?;
    let mut report = Report::default();
    let generic = aaf::read(bytes, &mut report)?;
    let sources: Vec<_> = edit.sources.iter().map(|s| json!({
        "name": s.name, "url": s.locator, "rate": s.sample_rate, "frames": s.frames,
        "channels": s.channels, "slot": s.reference.source_slot, "kind": format!("{:?}", s.kind),
    })).collect();
    let tracks: Vec<_> = edit.tracks.iter().map(|track| {
        let cuts: Vec<_> = track.cuts.iter().map(|cut| json!({
            "source": cut.source, "start": pair(cut.start), "end": pair(cut.end), "offset": pair(cut.offset),
        })).collect();
        json!({"name": track.name, "cuts": cuts, "duration": pair(track.duration)})
    }).collect();
    // Do not infer a WAVE channel count from this general-purpose reader.
    let defaults: Vec<_> = generic
        .sources
        .iter()
        .map(|s| {
            json!({
                "channels": s.file_channels, "bits": s.bits, "startTC": s.start_tc,
            })
        })
        .collect();
    Ok(json!({
        "name": edit.name, "clock": edit.timecode.map(|(tc, fps, drop)| (pair(tc), pair(fps), drop)),
        "sources": sources, "tracks": tracks, "warnings": edit.warnings,
        "generalReader": defaults, "generalReport": report,
    }))
}

// The turnover reader is for external files. Use the seekable preview for
// embedded fixtures, with a new directory for the independently decoded PCM.
fn preview(input: &str, output: &Path) -> Result<Value> {
    let mut report = Report::default();
    let file = fs::File::open(input)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > (64 << 20) {
        return Err("Expected a fixture up to 64 MiB".into());
    }
    let view = aaf::preview::Preview::open(file, &aaf::ReadOptions::default(), &mut report)?;
    let doc = view.document();
    let [comp] = doc.compositions.as_slice() else {
        return Err("Expected exactly one composition".into());
    };
    if report.has_warnings() || comp.rate != FrameRate::FPS_29_97 {
        return Err(format!("Unexpected composition rate or warnings: {report}").into());
    }
    let units = |t: Tick| -> Result<u64> {
        let (n, exact) = ticks_to_units(t, i64::from(comp.sample_rate), 1);
        if !exact {
            return Err("Cut is off the sample grid".into());
        }
        Ok(n.try_into()?)
    };
    fs::create_dir(output)?;
    let mut sources = Vec::new();
    for (i, source) in doc.sources.iter().enumerate() {
        let pcm = view.pcm(i).ok_or("Expected raw embedded PCM")?;
        let file = fs::File::create_new(output.join(format!("{i}.pcm")))?;
        view.copy_pcm(i, 0, pcm.frames, file)?;
        sources.push(json!({
            "frames": pcm.frames, "stride": pcm.block_align, "channels": source.file_channels,
            "rate": source.sample_rate, "bits": source.bits, "path": source.path,
        }));
    }
    let mut tracks = Vec::new();
    for track in &comp.tracks {
        let mut at = 0;
        let mut cuts = Vec::new();
        for item in &track.items {
            let length = units(item.len())?;
            if let CItem::Clip(clip) = item {
                let offset = units(clip.start)?;
                let file = fs::File::create_new(output.join(format!(
                    "{}-{}.cut",
                    tracks.len(),
                    cuts.len()
                )))?;
                view.copy_pcm(clip.source, offset, length, file)?;
                cuts.push(
                    json!({"source": clip.source, "start": at, "offset": offset, "length": length}),
                );
            }
            at += length;
        }
        tracks.push(json!({"name": track.name, "cuts": cuts, "length": at}));
    }
    Ok(
        json!({"name": comp.name, "startTC": comp.start_tc, "drop": comp.drop,
              "rate": comp.sample_rate, "tracks": tracks, "sources": sources}),
    )
}

// Author a separate PCMDescriptor composition without translating any input AAF.
fn author(path: Option<&str>, hz: u32, channels: u32) -> Result<Vec<u8>> {
    if !matches!(hz, 44100 | 48000) || !matches!(channels, 1 | 2) {
        return Err("Expected 44.1 or 48 kHz, mono or stereo".into());
    }
    let hz64 = i64::from(hz);
    let samples = |n| Tick::from_units(n, hz64);
    let rate = FrameRate::FPS_29_97;
    let source = Source {
        key: "master".into(),
        name: "Original".into(),
        path: path.map(str::to_owned),
        kind: CKind::Sound,
        channel: None,
        channels,
        file_channels: channels,
        width: 0,
        height: 0,
        frame_rate: rate,
        sample_rate: hz,
        bits: 24,
        length: samples(3 * hz64),
        offset: Tick::ZERO,
        start_tc: None,
        tc_rate: rate,
        embedded: if path.is_none() {
            // Construct the signed ramp independently of the Python fixture.
            let mut data = Vec::new();
            for n in 1..=3 * hz as i32 {
                data.extend_from_slice(&n.to_le_bytes()[..3]);
                if channels == 2 {
                    data.extend_from_slice(&(-n).to_le_bytes()[..3]);
                }
            }
            Some(data)
        } else {
            None
        },
        markers: vec![],
        nested: None,
    };
    let clip = |name: &str, start, length| {
        CItem::Clip(CClip {
            name: name.into(),
            source: 0,
            start: samples(start),
            len: samples(length),
            gain: None,
        })
    };
    let track = CTrack {
        name: "Rückweg".into(),
        number: 1,
        kind: CKind::Sound,
        channels,
        items: vec![
            CItem::Filler(samples(17)),
            clip("First", 1, hz64 + 1),
            CItem::Filler(samples(1)),
            clip("Last", 3 * hz64 - 1, 1),
        ],
    };
    let composition = Composition {
        name: "Rust".into(),
        aaf_mob_id: None,
        rate,
        sample_rate: hz,
        width: 0,
        height: 0,
        start_tc: 107892,
        drop: true,
        tracks: vec![track],
        markers: vec![],
    };
    let doc = Document {
        compositions: vec![composition],
        sources: vec![source],
        nested: vec![],
    };
    let options = aaf::WriteOptions {
        small_sectors: channels == 1,
        identity: Identity {
            company: "CrispAudio",
            product: "AAF comparison",
            version: "1",
            platform: "Test",
            product_id: *b"CrispAudio-probe",
        },
    };
    let mut report = Report::default();
    let data = aaf::write(&doc, &options, &mut report)?;
    if report.has_warnings() {
        return Err(report.to_string().into());
    }
    eprint!("{report}");
    Ok(data)
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [action, input] if action == "read" => {
            let path = Path::new(input);
            if !path.is_file() || path.metadata()?.len() > (64 << 20) {
                return Err("Expected a fixture up to 64 MiB".into());
            }
            println!("{}", inspect(&fs::read(path)?)?);
        }
        [action, input, output] if action == "preview" => {
            println!("{}", preview(input, Path::new(output))?);
        }
        [action, output, media, hz, channels] if action == "write" => {
            let bytes = author(Some(media), hz.parse()?, channels.parse()?)?;
            fs::File::create_new(output)?.write_all(&bytes)?;
        }
        [action, output, hz, channels] if action == "embed" => {
            let bytes = author(None, hz.parse()?, channels.parse()?)?;
            fs::File::create_new(output)?.write_all(&bytes)?;
        }
        _ => {
            return Err(
                "Use read AAF, preview AAF DIR, write AAF OFFLINE_WAV_PATH HZ CHANNELS or embed AAF HZ CHANNELS".into(),
            );
        }
    }
    Ok(())
}
