use super::*;
use serde_json::{json, Value};

const SLOT: &str = "/Header-2/Content-3b03/Mobs-1901{0}/Slots-4403{0}/Segment-4803";

fn edit() -> Edit {
    serde_json::from_value(json!({
        "name":"Scene", "clock":null,
        "sources":[{"name":"Mic","url":"file:///Mic.wav","rate":48000,
            "channels":1,"frames":256,"clock":null,"reel":""}],
        "tracks":[{"name":"Track","rate":48000,"length":256,"clips":[
            {"source":0,"name":"Cut","start":0,"offset":2,"length":113}
        ]}]
    }))
    .unwrap()
}

fn encoded(edit: &mut Edit) -> Result<Vec<u8>> {
    // PCM16 mono, 48 kHz, 256 frames.
    let summary =
        b"RIFF\x24\x02\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0\x77\x01\0\x02\0\x10\0";
    edit.prepare_export()?;
    write::encode(edit, &[summary.to_vec()])
}

#[test]
fn dry_input_has_no_optional_fields_or_operation() -> Result<()> {
    let mut dry = edit();
    let bytes = encoded(&mut dry)?;
    let slot = Storage::open(bytes.clone())?.object(SLOT)?;
    slot.expect(0x0f)?;
    let decoded = read::decode(bytes)?;
    assert_eq!(decoded, dry);
    let data = serde_json::to_value(decoded)?;
    let track = &data["tracks"][0];
    for key in ["volume", "gainPoints"] {
        assert!(track.get(key).is_none());
    }
    for key in ["gain", "fadeIn", "fadeOut"] {
        assert!(track["clips"][0].get(key).is_none());
    }
    Ok(())
}

#[test]
fn independent_fader_automation_and_muted_fades() -> Result<()> {
    let mut project = edit();
    let t = &mut project.tracks[0];
    t.volume = 0.0;
    t.gain_points = vec![GainPoint {
        sample: 255,
        value: 4.0,
    }];
    let c = &mut t.clips[0];
    c.gain = 0.0;
    c.fade_in = 112;
    c.fade_out = 1;
    let actual = read::decode(encoded(&mut project)?)?;
    assert_eq!(project, actual);
    let t = &mut project.tracks[0];
    t.volume = std::f64::consts::FRAC_1_SQRT_2;
    t.clips[0].gain = 1.5;
    t.clips[0].fade_in = 1;
    let actual = read::decode(encoded(&mut project)?)?;
    assert_eq!(actual.tracks[0].volume, 70_710_678.0 / 100_000_000.0);
    assert_eq!(project, actual);
    Ok(())
}

#[test]
fn every_valid_pair_of_short_edges_keeps_its_knees() -> Result<()> {
    let mut project = edit();
    let c = &mut project.tracks[0].clips[0];
    c.length = 11;
    for level in [0.0, 0.3, 1.0, 4.0] {
        c.gain = level;
        for l in 0..=c.length {
            for r in 0..=c.length - l {
                c.fade_in = l;
                c.fade_out = r;
                c.validate_gain()?;
                let (level, points) = c.envelope();
                let gain = decode::Processing {
                    channels: Some(1),
                    level,
                    points,
                };
                assert_eq!(gain.clip(c.length)?, (c.gain, l, r));
            }
        }
    }
    Ok(())
}

#[test]
fn reject_invalid_gains_edges_and_unsupported_point_properties() -> Result<()> {
    for level in [-1.0, f64::NAN, 4.000000001, 1e-10] {
        let mut e = edit();
        e.tracks[0].volume = level;
        assert!(e.prepare_export().is_err());
        e.tracks[0].volume = 1.0;
        e.tracks[0].clips[0].gain = level;
        assert!(e.prepare_export().is_err());
        e.tracks[0].clips[0].gain = 1.0;
        e.tracks[0].gain_points.push(GainPoint {
            sample: 0,
            value: level,
        });
        assert!(e.prepare_export().is_err());
    }
    for (left, right) in [(114, 0), (1, 113), (0, u64::MAX)] {
        let mut e = edit();
        e.tracks[0].clips[0].fade_in = left;
        e.tracks[0].clips[0].fade_out = right;
        assert!(e.prepare_export().is_err());
    }
    let mut data: Value = serde_json::to_value(edit())?;
    data["tracks"][0]["gainPoints"] = json!([{"sample":0,"value":1,"curve":"hold"}]);
    assert!(serde_json::from_value::<Edit>(data).is_err());
    Ok(())
}

#[test]
fn normalized_control_times_use_reduced_exact_rationals() -> Result<()> {
    let mut e = edit();
    let length = 24 * 3600 * 48000;
    e.tracks[0].length = length;
    for sample in [0, length / 2, length] {
        e.tracks[0]
            .gain_points
            .push(GainPoint { sample, value: 1.0 });
    }
    assert_eq!(read::decode(encoded(&mut e)?)?, e);
    for bad in [0, 1, length / 2 + 1, length, length + 1] {
        e.tracks[0].gain_points[1].sample = bad;
        assert!(e.validate().is_err());
    }
    Ok(())
}

#[test]
fn track_levels_require_consistent_channels() -> Result<()> {
    let mut data = serde_json::to_value(edit())?;
    let mut source = data["sources"][0].clone();
    source["channels"] = json!(2);
    data["sources"].as_array_mut().unwrap().push(source);
    let lane = &mut data["tracks"][0];
    lane["clips"]
        .as_array_mut()
        .unwrap()
        .push(json!({"source":1,"name":"Stereo","start":113,"length":113,"offset":1,"gain":0.5}));
    let mut mixed: Edit = serde_json::from_value(data)?;
    mixed.validate()?;
    mixed.tracks[0].volume = 0.0;
    assert!(mixed.validate().is_err());
    Ok(())
}

#[test]
fn reject_invalid_operation_references_and_mismatched_channels() -> Result<()> {
    let mut e = edit();
    e.tracks[0].volume = 0.0;
    let bytes = encoded(&mut e)?;
    for (index, op) in [(4, STEREO), (4, LINEAR), (2, MONO), (255, MONO)] {
        let mut db = Storage::open(bytes.clone())?;
        let mut group = db.object(SLOT)?;
        group.put(0x0b01, 2, write::weak(index, op));
        db.store(group)?;
        assert!(read::decode(db.finish()?).is_err());
    }
    Ok(())
}

#[test]
fn sdk_set_and_standard_vector_require_one_valid_amplitude() -> Result<()> {
    let mut e = edit();
    e.tracks[0].volume = 0.75;
    let mut db = Storage::open(encoded(&mut e)?)?;
    let mut group = db.object(SLOT)?;
    let base = group.link(0x0b03, 0x32, "Parameters");
    db.index(&base, 1, None)?;
    db.store(group)?;
    assert_eq!(read::decode(db.finish()?)?, e);
    let mut db = Storage::open(encoded(&mut e)?)?;
    db.strong_index(&base, 1, Some((0x1b01, &[MONO])))?;
    assert!(read::decode(db.finish()?).is_err());
    Ok(())
}

#[test]
fn reject_oversized_or_misordered_automation_lanes() -> Result<()> {
    let mut e = edit();
    let lane = &mut e.tracks[0];
    lane.length = 10_000;
    lane.gain_points = (0..=10_000)
        .map(|sample| GainPoint { sample, value: 1.0 })
        .collect();
    assert!(lane.validate_mix(&e.sources).is_err());
    lane.gain_points.pop();
    lane.validate_mix(&e.sources)?;
    lane.gain_points.swap(1, 2);
    assert!(lane.validate_mix(&e.sources).is_err());
    lane.gain_points.swap(1, 2);
    for _ in 1..6 {
        let mut next = edit().tracks.remove(0);
        next.length = 10_000;
        next.gain_points = e.tracks[0].gain_points.clone();
        e.tracks.push(next);
    }
    assert!(e.validate().is_err());
    e.tracks.pop();
    e.validate()
}

#[test]
fn reject_wrong_type_byte_order_and_zero_denominator() -> Result<()> {
    let mut e = edit();
    e.tracks[0].volume = 0.5;
    let bytes = encoded(&mut e)?;
    for (offset, value) in [(0, b'B'), (1, 1), (21, 0), (24, 128)] {
        let mut db = Storage::open(bytes.clone())?;
        let mut parameter = db.object(&format!("{SLOT}/Parameters-b03{{0}}"))?;
        let mut data = parameter.data(0x4d01)?.to_vec();
        data[offset] = value;
        parameter.set(0x4d01, data);
        db.store(parameter)?;
        assert!(read::decode(db.finish()?).is_err());
    }
    Ok(())
}

#[test]
fn only_dry_filler_tracks_can_lack_a_source_layout() -> Result<()> {
    let mut e = edit();
    let mut blank = edit().tracks.remove(0);
    blank.clips.clear();
    e.tracks.push(blank);
    assert_eq!(read::decode(encoded(&mut e)?)?, e);
    e.tracks[1].volume = 0.0;
    assert!(e.prepare_export().is_err());
    e.tracks[1].volume = 1.0;
    e.tracks[1].gain_points.push(GainPoint {
        sample: 0,
        value: 0.0,
    });
    assert!(e.prepare_export().is_err());
    Ok(())
}
