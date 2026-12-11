//! Comparison utility for generated offline fixtures. No CrispAudio AAF code is linked.
use craft_aaf::{
    Identity, Report, aaf,
    aaf::turnover::Ratio,
    model::{CClip, CItem, CKind, CTrack, Composition, Document, Source},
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

// Author a separate PCMDescriptor composition without translating any input AAF.
fn author(path: &str, hz: u32, channels: u32) -> Result<Vec<u8>> {
    if !matches!(hz, 44100 | 48000) || !matches!(channels, 1 | 2) {
        return Err("Expected 44.1 or 48 kHz, mono or stereo".into());
    }
    let hz64 = i64::from(hz);
    let samples = |n| Tick::from_units(n, hz64);
    let rate = FrameRate::FPS_29_97;
    let source = Source {
        key: "master".into(),
        name: "Original".into(),
        path: Some(path.into()),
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
        embedded: None,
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
        [action, output, media, hz, channels] if action == "write" => {
            let bytes = author(media, hz.parse()?, channels.parse()?)?;
            fs::File::create_new(output)?.write_all(&bytes)?;
        }
        _ => {
            return Err(
                "Use read INPUT.aaf or write OUTPUT.aaf OFFLINE_WAV_PATH RATE CHANNELS".into(),
            );
        }
    }
    Ok(())
}
