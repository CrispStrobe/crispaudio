//! Non-destructive derived media. The arrangement still renders ordinary sources.
use crate::Result;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub mod picture_assets;

pub(crate) const MAX_PICTURE_SPAN: usize = 3_600;
pub(crate) const MAX_CAMERA_PREFIX: usize = 216_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub offset: f64,
    pub duration: f64,
    pub rate: f64,
    pub reverse: bool,
    pub preserve_pitch: bool,
    pub semitones: f64,
    pub video: bool,
    /// Strict OTIO edit. Check the actual source timestamps before selecting frames by index.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub otio_picture: bool,
    pub frame_rate: f64,
    /// OTIO FreezeFrame holds one source frame for this many output frames.
    /// Omit on all other jobs so their serialized render identities stay unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeze_frames: Option<u32>,
}
impl Settings {
    pub fn validate(&self) -> Result<()> {
        if ![
            self.offset,
            self.duration,
            self.rate,
            self.semitones,
            self.frame_rate,
        ]
        .iter()
        .all(|n| n.is_finite())
            || self.offset < 0.0
            || self.duration <= 0.0
            || (!self.otio_picture
                && (self.freeze_frames.is_some() || !(0.25..=4.0).contains(&self.rate)))
            || !(-24.0..=24.0).contains(&self.semitones)
            || !(1.0..=120.0).contains(&self.frame_rate)
        {
            return Err("Invalid retime settings (rate 0.25..4, pitch -24..24)".into());
        }
        if self.otio_picture {
            self.picture_window()?;
        }
        Ok(())
    }

    fn picture_window(&self) -> Result<(usize, usize, usize)> {
        let fps = self.frame_rate;
        let offset = self.offset * fps;
        let input = self.duration * fps;
        let output = match self.freeze_frames {
            Some(frames) if self.otio_picture && self.rate == 0.0 && input.round() == 1.0 => {
                f64::from(frames)
            }
            None if (0.25..=4.0).contains(&self.rate) => (input.round() / self.rate).round(),
            _ => return Err("Invalid OTIO picture speed or freeze frame".into()),
        };
        if !self.video
            || self.reverse
            || self.preserve_pitch
            || self.semitones != 0.0
            || picture_rate(fps).is_none()
            || !(1.0..=MAX_PICTURE_SPAN as f64).contains(&output)
            || (self.freeze_frames.is_none() && self.rate != input.round() / output)
            || (offset - offset.round()).abs() > 1e-7
            || (input - input.round()).abs() > 1e-7
            || !(1.0..=MAX_PICTURE_SPAN as f64).contains(&input.round())
            || offset.round() + input.round() > MAX_CAMERA_PREFIX as f64
        {
            return Err("Invalid OTIO picture speed window".into());
        }
        Ok((
            offset.round() as usize,
            input.round() as usize,
            output as usize,
        ))
    }
}

/// JSON carries one number. Recover the exact supported clock, never a
/// rounded display rate such as 29.97 or a nearest integer approximation.
pub(crate) fn picture_rate(fps: f64) -> Option<(u32, u32)> {
    [
        (24000, 1001),
        (24, 1),
        (25, 1),
        (30000, 1001),
        (30, 1),
        (50, 1),
        (60000, 1001),
        (60, 1),
    ]
    .into_iter()
    .find(|&(n, d)| fps == f64::from(n) / f64::from(d))
}

/// Compare FFprobe ticks to frame numbers without rounding either clock.
/// A 64-bit timestamp times a 32-bit time base term and at most 60,000
/// fits in u128, even when the input metadata is inconsistent.
fn picture_clock(
    stream: &serde_json::Value,
    (num, den): (u32, u32),
) -> Result<impl Fn(Option<u64>, usize) -> bool> {
    let (n, d) = stream["time_base"]
        .as_str()
        .and_then(|s| s.split_once('/'))
        .and_then(|(n, d)| Some((n.parse::<u32>().ok()?, d.parse::<u32>().ok()?)))
        .filter(|(n, d)| *n != 0 && *d != 0)
        .ok_or("Unknown picture clock")?;
    let ticks = u128::from(n) * u128::from(num);
    let frames = u128::from(d) * u128::from(den);
    Ok(move |value: Option<u64>, i: usize| {
        value.is_some_and(|pts| u128::from(pts) * ticks == i as u128 * frames)
    })
}

#[derive(Deserialize)]
struct CameraProbe {
    streams: Vec<serde_json::Value>,
    #[serde(deserialize_with = "read_timestamps")]
    frames: Timestamps,
}

#[derive(Default)]
struct Timestamps {
    count: usize,
    regular: usize,
    step: Option<u64>,
    last_duration: Option<u64>,
}

// FFprobe writes the time base *after* the frame array. Record the length
// of the initial zero-based arithmetic progression, then check its step
// against the stream clock. No frame array or raw JSON buffer is retained.
fn read_timestamps<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> std::result::Result<Timestamps, D::Error> {
    struct Visitor;
    impl<'de> serde::de::Visitor<'de> for Visitor {
        type Value = Timestamps;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("FFprobe frame timestamps")
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> std::result::Result<Timestamps, A::Error> {
            let mut times = Timestamps::default();
            // Inspect one record at a time. A missing or negative PTS can
            // break the cadence but may be outside the requested window.
            while let Some(frame) = seq.next_element::<serde_json::Value>()? {
                let pts = frame["pts"].as_u64();
                let i = times.count;
                if i == 1 {
                    times.step = pts;
                }
                let expected = if i == 0 {
                    Some(0)
                } else {
                    times.step.and_then(|step| step.checked_mul(i as u64))
                };
                if times.regular == i && pts.is_some() && pts == expected {
                    times.regular += 1;
                }
                // Older FFprobe versions use pkt_duration.
                times.last_duration = frame
                    .get("duration")
                    .unwrap_or(&frame["pkt_duration"])
                    .as_u64();
                times.count += 1;
            }
            Ok(times)
        }
    }
    de.deserialize_seq(Visitor)
}

fn check_picture_prefix(doc: &CameraProbe, end: usize, rate: (u32, u32)) -> Result<()> {
    let stream = doc.streams.first().ok_or("Missing picture stream")?;
    let pixels = stream["width"]
        .as_u64()
        .and_then(|w| w.checked_mul(stream["height"].as_u64()?));
    if !matches!(pixels, Some(1..=16_384_000)) {
        return Err("OTIO picture exceeds the 16 MP frame budget".into());
    }
    let on_frame = picture_clock(stream, rate)?;
    let times = &doc.frames;
    // Include the first timestamp after the cut. At EOF check the final
    // duration instead, even if the entire file consists of one frame.
    if end == 0
        || times.regular < end
        || (times.count > end && times.regular == end)
        || (times.count > 1 && !on_frame(times.step, 1))
        || (times.count == end && !on_frame(times.last_duration, 1))
    {
        return Err("Expected a zero-based constant-rate OTIO picture source".into());
    }
    Ok(())
}

fn check_picture_render(doc: &serde_json::Value, count: usize, rate: (u32, u32)) -> Result<()> {
    // MP4 movie duration can round to milliseconds. Check the video track
    // in its own time base, including its exclusive end and frame count.
    if let Some([stream]) = doc["streams"].as_array().map(Vec::as_slice) {
        let on_frame = picture_clock(stream, rate)?;
        if stream["codec_type"] == "video"
            && stream["nb_frames"].as_str().and_then(|s| s.parse().ok()) == Some(count)
            && on_frame(stream["start_pts"].as_u64(), 0)
            && on_frame(stream["duration_ts"].as_u64(), count)
        {
            return Ok(());
        }
    }
    Err(format!(
        "Incomplete OTIO picture render, expected {count} frames at {}/{} fps from PTS zero, got {}",
        rate.0, rate.1, doc["streams"]
    ))
}

/// A plain setpts/fps chain can collapse several frames to one timestamp.
/// For example at 2× a 1/25 source time base would select 1,3,5,… instead of
/// 0,2,4,… . Require a zero-based CFR prefix, then address decoded frames.
fn otio_picture(path: &str, stage: &Path, settings: &Settings) -> Result<()> {
    let (offset, input, output_frames) = settings.picture_window()?;
    let rate @ (num, den) = picture_rate(settings.frame_rate).ok_or("Unknown picture rate")?;
    let fps = format!("{num}/{den}");
    let end = offset + input;
    let backend = crate::apple::Backend::configured()?;
    if backend == crate::apple::Backend::Apple
        || (cfg!(target_os = "macos") && backend != crate::apple::Backend::Ffmpeg)
    {
        return Err("OTIO picture speed requires the optional FFmpeg backend".into());
    }
    let doc = crate::run_with_stdout(
        "ffprobe",
        &crate::strings(&[
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-read_intervals",
            &format!("%+#{}", end + 32),
            "-show_entries",
            "stream=time_base,width,height:frame=pts,duration,pkt_duration:frame_side_data=",
            "-of",
            "json",
            path,
        ]),
        |pipe| {
            serde_json::from_reader(std::io::BufReader::new(pipe))
                .map_err(|e| format!("Invalid picture probe: {e}"))
        },
    )?;
    check_picture_prefix(&doc, end, rate)?;
    // Source frame i starts on output frame ceil(i * output / input).
    // Keep this ratio exact until the fps filter. Rounding starts up makes
    // frame j show floor(j * input / output), even on a coarse AVI clock.
    // One extra timestamp closes the last hold at EOF, including a single
    // input frame. For a freeze that frame fills the entire output window.
    // The encoder stops before the sentinel can be displayed.
    // Set one second to num * input ticks. Adjacent source frames
    // are then output_frames * den ticks apart, even for NTSC rates.
    let ticks = num as usize * input;
    let step = output_frames * den as usize;
    let filter = format!(
        "trim=start_frame={offset}:end_frame={end},tpad=stop_mode=clone:stop=1,\
         settb=expr=1/{ticks},setpts=N*{step},fps=fps={fps}:round=up"
    );
    crate::run(
        "ffmpeg",
        &crate::strings(&[
            "-v",
            "error",
            "-xerror",
            "-nostdin",
            "-n",
            "-threads",
            "2",
            "-i",
            path,
            "-map",
            "0:v:0",
            "-an",
            "-vf",
            &filter,
            // The filter has already chosen every frame and its exact PTS.
            // Avoid a second conversion at the muxer and use an integral
            // number of ticks per frame for both track and edit list.
            "-fps_mode",
            "passthrough",
            "-video_track_timescale",
            &num.to_string(),
            "-movie_timescale",
            &num.to_string(),
            "-bf",
            "0",
            "-frames:v",
            &output_frames.to_string(),
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-pix_fmt",
            "yuv420p",
            &stage.to_string_lossy(),
        ]),
    )?;
    let bytes = crate::run(
        "ffprobe",
        &crate::strings(&[
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,time_base,start_pts,duration_ts,nb_frames",
            "-of",
            "json",
            &stage.to_string_lossy(),
        ]),
    )?;
    let doc = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    check_picture_render(&doc, output_frames, rate)
}
/// Stereo-linked WSOLA: a single correlation-selected splice preserves channel phase.
/// A bounded 21 ms window / 5 ms hop is suited to voiceovers, not archival mastering.
fn stretch(input: &[[f32; 2]], length: usize) -> Result<Vec<[f32; 2]>> {
    if input.len() == length {
        return Ok(input.to_vec());
    }
    let mut output = vec![[0.0; 2]; length];
    if input.is_empty() || length == 0 {
        return Ok(output);
    }
    let window = 1024usize.min(input.len());
    let hop = (window / 4).max(1);
    let search = 256usize.min(window / 2);
    let mut weight = vec![0f32; length];
    let ratio = input.len() as f64 / length as f64;
    let mut previous = 0usize;
    for target in (0..length).step_by(hop) {
        if crate::jobs::cancelled() {
            return Err("Operation cancelled".into());
        }
        let expected =
            ((target as f64 * ratio).round() as usize).min(input.len().saturating_sub(window));
        let mut chosen = expected;
        if target > 0 && window > hop {
            let low = expected
                .saturating_sub(search)
                .max(previous.saturating_sub(hop));
            let high = (expected + search).min(input.len().saturating_sub(window));
            let mut best = f64::NEG_INFINITY;
            for candidate in (low..=high).step_by(4) {
                let mut dot = 0.0;
                let mut a = 0.0;
                let mut b = 0.0;
                for i in (0..window - hop).step_by(4) {
                    if target + i >= length {
                        break;
                    }
                    let w = weight[target + i];
                    if w <= 1e-8 {
                        continue;
                    }
                    for ch in 0..2 {
                        let x = (output[target + i][ch] / w) as f64;
                        let y = input[candidate + i][ch] as f64;
                        dot += x * y;
                        a += x * x;
                        b += y * y;
                    }
                }
                let score = if a * b > 1e-16 {
                    dot / (a * b).sqrt()
                } else {
                    0.0
                } - 1e-7 * (candidate.abs_diff(expected) as f64);
                if score > best {
                    best = score;
                    chosen = candidate;
                }
            }
        }
        previous = chosen;
        for i in 0..window {
            if target + i >= length {
                break;
            }
            let w = (std::f64::consts::PI * (i as f64 + 0.5) / window as f64)
                .sin()
                .powi(2) as f32;
            for ch in 0..2 {
                output[target + i][ch] += input[chosen + i][ch] * w;
            }
            weight[target + i] += w;
        }
    }
    for (frame, w) in output.iter_mut().zip(weight) {
        if w > 0.0 {
            frame[0] /= w;
            frame[1] /= w;
        }
    }
    Ok(output)
}
pub fn process(input: &[[f32; 2]], settings: &Settings) -> Result<Vec<[f32; 2]>> {
    settings.validate()?;
    if settings.freeze_frames.is_some() {
        return Err("Cannot freeze audio".into());
    }
    if input.is_empty() {
        return Err("Empty retime input".into());
    }
    let length = (input.len() as f64 / settings.rate).round() as usize;
    if length.saturating_mul(8) > 256 * 1024 * 1024 {
        return Err("Retimed audio exceeds the 256 MiB buffer budget".into());
    }
    let pitch = 2f64.powf(settings.semitones / 12.0);
    let step = if settings.preserve_pitch {
        pitch
    } else {
        settings.rate * pitch
    };
    let samples = (input.len() as f64 / step).round() as usize;
    if samples.saturating_mul(8) > 256 * 1024 * 1024 {
        return Err("Pitch intermediate exceeds the 256 MiB buffer budget".into());
    }
    let mut resampled = Vec::with_capacity(samples);
    for i in 0..samples {
        let p = i as f64 * step;
        let a = (p.floor() as usize).min(input.len().saturating_sub(1));
        let b = (a + 1).min(input.len().saturating_sub(1));
        let f = (p - p.floor()) as f32;
        let at = |n: usize| {
            if settings.reverse {
                input[input.len() - 1 - n]
            } else {
                input[n]
            }
        };
        let x = at(a);
        let y = at(b);
        resampled.push([x[0] + (y[0] - x[0]) * f, x[1] + (y[1] - x[1]) * f]);
    }
    stretch(&resampled, length)
}
/// Publication is no-clobber; failed/cancelled processing owns only its staging file.
pub fn derive(path: &str, output: &str, settings: &Settings) -> Result<()> {
    settings.validate()?;
    if Path::new(output).exists() {
        return Err("Output already exists".into());
    }
    let parent = Path::new(output)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let directory = tempfile::tempdir_in(parent).map_err(|e| e.to_string())?;
    let stage = directory.path().join(if settings.video {
        "retimed.mp4"
    } else {
        "retimed.wav"
    });
    let info = crate::probe(path)?;
    if !settings.video && !(1..=2).contains(&info.channels) {
        return Err("Retiming supports mono/stereo sources".into());
    }
    if settings.offset + settings.duration > info.duration + 1.0 / 48000.0 {
        return Err("Retime interval exceeds source".into());
    }
    if settings.otio_picture {
        otio_picture(path, &stage, settings)?;
    } else if settings.video {
        let args = vec![
            "retime-video".into(),
            path.into(),
            stage.to_string_lossy().into_owned(),
            serde_json::to_string(settings).map_err(|e| e.to_string())?,
        ];
        if crate::apple::attempt(crate::apple::Backend::configured()?, &args, None)?.is_none() {
            let speed = format!(
                "setpts=(PTS-STARTPTS)/{},fps={}",
                settings.rate, settings.frame_rate
            );
            let filter = if settings.reverse {
                format!("reverse,{speed}")
            } else {
                speed
            };
            crate::run(
                "ffmpeg",
                &vec![
                    "-v".into(),
                    "error".into(),
                    "-nostdin".into(),
                    "-n".into(),
                    "-ss".into(),
                    settings.offset.to_string(),
                    "-t".into(),
                    settings.duration.to_string(),
                    "-i".into(),
                    path.into(),
                    "-an".into(),
                    "-vf".into(),
                    filter,
                    "-c:v".into(),
                    "libx264".into(),
                    "-threads".into(),
                    "2".into(),
                    "-pix_fmt".into(),
                    "yuv420p".into(),
                    stage.to_string_lossy().into_owned(),
                ],
            )?;
        }
    } else {
        let decoded = directory.path().join("decoded.wav");
        if !crate::apple::prepare("audio-f32", path, &decoded.to_string_lossy())? {
            crate::run(
                "ffmpeg",
                &vec![
                    "-v".into(),
                    "error".into(),
                    "-nostdin".into(),
                    "-n".into(),
                    "-i".into(),
                    path.into(),
                    "-vn".into(),
                    "-ar".into(),
                    "48000".into(),
                    "-ac".into(),
                    "2".into(),
                    "-c:a".into(),
                    "pcm_f32le".into(),
                    decoded.to_string_lossy().into_owned(),
                ],
            )?;
        }
        let mut reader = hound::WavReader::open(decoded).map_err(|e| e.to_string())?;
        let count = (settings.duration * 48000.0).round() as usize;
        if count.saturating_mul(8) > 256 * 1024 * 1024 {
            return Err("Retime input exceeds the 256 MiB buffer budget".into());
        }
        reader
            .seek((settings.offset * 48000.0).round() as u32)
            .map_err(|e| e.to_string())?;
        let mut samples = reader.samples::<f32>();
        let mut input = Vec::with_capacity(count);
        for _ in 0..count {
            let left = samples
                .next()
                .transpose()
                .map_err(|e| e.to_string())?
                .unwrap_or(0.0);
            let right = samples
                .next()
                .transpose()
                .map_err(|e| e.to_string())?
                .unwrap_or(0.0);
            if !left.is_finite() || !right.is_finite() {
                return Err("Non-finite source samples".into());
            }
            input.push([left, right]);
        }
        let output = process(&input, settings)?;
        let mut writer = hound::WavWriter::create(
            &stage,
            hound::WavSpec {
                channels: if info.channels == 1 { 1 } else { 2 },
                sample_rate: 48000,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            },
        )
        .map_err(|e| e.to_string())?;
        for frame in output {
            writer.write_sample(frame[0]).map_err(|e| e.to_string())?;
            if info.channels != 1 {
                writer.write_sample(frame[1]).map_err(|e| e.to_string())?;
            }
        }
        writer.finalize().map_err(|e| e.to_string())?;
    }
    if crate::jobs::cancelled() {
        return Err("Operation cancelled".into());
    }
    std::fs::hard_link(stage, output).map_err(|e| format!("Cannot publish retimed source: {e}"))?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn settings() -> Settings {
        Settings {
            offset: 0.0,
            duration: 1.0,
            rate: 1.0,
            reverse: false,
            preserve_pitch: true,
            semitones: 0.0,
            video: false,
            otio_picture: false,
            frame_rate: 25.0,
            freeze_frames: None,
        }
    }
    #[test]
    fn picture_windows_require_exact_source_and_output_frames() {
        let mut s = settings();
        // Ordinary retime jobs must retain their existing serialized cache key.
        assert!(serde_json::to_value(&s)
            .unwrap()
            .get("otioPicture")
            .is_none());
        s.otio_picture = true;
        s.video = true;
        s.preserve_pitch = false;
        s.rate = 3.0;
        s.offset = 215_976.0 / s.frame_rate;
        s.duration = 24.0 / s.frame_rate;
        s.validate().unwrap();
        assert_eq!(s.picture_window().unwrap(), (215_976, 24, 8));
        for duration in [23.0, 23.5, 25.0, 27.0] {
            s.duration = duration / s.frame_rate;
            assert!(s.validate().is_err());
        }
        s.duration = 24.0 / s.frame_rate;
        for (rate, frames) in [(0.25, 96), (0.5, 48), (0.75, 32), (1.5, 16), (2.4, 10)] {
            s.rate = rate;
            s.validate().unwrap();
            assert_eq!(s.picture_window().unwrap(), (215_976, 24, frames));
        }
        for rate in [0.24, 1.25, 1.500000001, 2.5, 4.01] {
            s.rate = rate;
            assert!(s.validate().is_err());
        }
        s.offset = 0.0;
        s.rate = 2.0;
        s.duration = 3600.0 / s.frame_rate;
        s.validate().unwrap();
        s.duration = 3602.0 / s.frame_rate;
        assert!(s.validate().is_err());
        s.rate = 0.25;
        s.duration = 900.0 / s.frame_rate;
        assert_eq!(s.picture_window().unwrap(), (0, 900, 3600));
        s.duration = 901.0 / s.frame_rate;
        assert!(s.validate().is_err());
        s.duration = 24.0 / s.frame_rate;
        s.rate = 2.0;
        s.offset = 0.5 / s.frame_rate;
        assert!(s.validate().is_err());
        s.offset = 0.0;
        s.reverse = true;
        assert!(s.validate().is_err());
    }

    #[test]
    fn freeze_holds_exactly_one_camera_frame_with_a_bounded_count() {
        let fps = 30000.0 / 1001.0;
        let hold = Settings {
            video: true,
            otio_picture: true,
            preserve_pitch: false,
            frame_rate: fps,
            rate: 0.0,
            offset: 215_999.0 / fps,
            duration: 1.0 / fps,
            freeze_frames: Some(3600),
            ..settings()
        };
        let mut value = serde_json::to_value(&hold).unwrap();
        assert_eq!(value["freezeFrames"], 3600);
        let parsed: Settings = serde_json::from_value(value.clone()).unwrap();
        parsed.validate().unwrap();
        assert_eq!(parsed.picture_window().unwrap(), (215_999, 1, 3600));
        assert!(process(&[[0.0, 0.0]], &parsed).is_err());
        value["freezeFrames"] = serde_json::json!(1.5);
        assert!(serde_json::from_value::<Settings>(value).is_err());
        let mut invalid = hold.clone();
        for count in [None, Some(0), Some(3601)] {
            invalid.freeze_frames = count;
            assert!(invalid.validate().is_err());
        }
        invalid = hold.clone();
        invalid.offset = 0.0;
        for duration in [0.5, 1.5, 2.0] {
            invalid.duration = duration / fps;
            assert!(invalid.validate().is_err());
        }
        for (video, otio_picture, rate) in [
            (false, true, 0.0),
            (true, false, 0.0),
            (true, false, 1.0),
            (true, true, 0.25),
        ] {
            let invalid = Settings {
                video,
                otio_picture,
                rate,
                freeze_frames: Some(4),
                ..hold.clone()
            };
            assert!(invalid.validate().is_err());
        }
    }

    #[test]
    fn exact_picture_clocks_survive_settings_json() {
        for (num, den) in [
            (24000, 1001),
            (24, 1),
            (25, 1),
            (30000, 1001),
            (30, 1),
            (50, 1),
            (60000, 1001),
            (60, 1),
        ] {
            let fps = f64::from(num) / f64::from(den);
            let s = Settings {
                video: true,
                otio_picture: true,
                preserve_pitch: false,
                frame_rate: fps,
                rate: 1.5,
                offset: 215_976.0 / fps,
                duration: 24.0 / fps,
                ..settings()
            };
            let text = serde_json::to_string(&s).unwrap();
            assert!(!text.contains("freezeFrames"));
            let parsed: Settings = serde_json::from_str(&text).unwrap();
            assert_eq!(picture_rate(parsed.frame_rate), Some((num, den)));
            assert_eq!(parsed.picture_window().unwrap(), (215_976, 24, 16));
        }
        for fps in [23.976, 29.97, 59.94, 48.0, 120.0] {
            assert!(picture_rate(fps).is_none());
        }
    }

    #[test]
    fn verify_camera_prefix_through_the_exclusive_end() {
        use serde_json::json;
        let rate = (30000, 1001);
        let check = |doc: &serde_json::Value, end, rate| {
            let bytes = serde_json::to_vec(doc).unwrap();
            let probe = serde_json::from_reader(bytes.as_slice()).unwrap();
            check_picture_prefix(&probe, end, rate)
        };
        let mut doc = json!({
            "streams": [{"width":64, "height":64, "time_base":"1/30000"}],
            "frames": [{"pts":0}, {"pts":1001}, {"pts":2002, "duration":1001}]
        });
        check(&doc, 1, rate).unwrap();
        check(&doc, 3, rate).unwrap();
        assert!(check(&doc, 1, (30, 1)).is_err());
        assert!(check(&doc, 4, rate).is_err());
        // The extra decoder lookahead is outside the checked prefix.
        for bad in [json!(2003), json!(-1), json!(null)] {
            doc["frames"][2]["pts"] = bad;
            check(&doc, 1, rate).unwrap();
            assert!(check(&doc, 2, rate).is_err());
        }
        doc["frames"][2]["pts"] = json!(2002);
        doc["frames"][1]["pts"] = json!(1000);
        assert!(check(&doc, 3, rate).is_err());
        doc["frames"] = json!([{"pts":0, "pkt_duration":1001}]);
        check(&doc, 1, rate).unwrap();
        assert!(check(&doc, 1, (30, 1)).is_err());
        doc["frames"][0]["pts"] = json!(u64::MAX);
        assert!(check(&doc, 1, rate).is_err());
    }

    #[test]
    fn require_exact_silent_mp4_track_length() {
        use serde_json::json;
        let rate = (60000, 1001);
        let mut doc = json!({"streams": [{"codec_type":"video", "time_base":"1/60000",
            "start_pts":0, "duration_ts":3603600, "nb_frames":"3600"}]});
        check_picture_render(&doc, 3600, rate).unwrap();
        assert!(check_picture_render(&doc, 3600, (60, 1)).is_err());
        doc["streams"][0]["duration_ts"] = json!(3603599);
        assert!(check_picture_render(&doc, 3600, rate).is_err());
        doc["streams"][0]["duration_ts"] = json!(3603600);
        doc["streams"][0]["nb_frames"] = json!("3599");
        assert!(check_picture_render(&doc, 3600, rate).is_err());
        doc["streams"][0]["nb_frames"] = json!("3600");
        doc["streams"]
            .as_array_mut()
            .unwrap()
            .push(json!({"codec_type":"audio"}));
        assert!(check_picture_render(&doc, 3600, rate).is_err());
    }

    fn frequency(samples: &[[f32; 2]]) -> f64 {
        let a = 4800;
        let b = samples.len() - 4800;
        let crossings = samples[a..b]
            .windows(2)
            .filter(|p| p[0][0] <= 0.0 && p[1][0] > 0.0)
            .count();
        crossings as f64 * 48000.0 / (b - a) as f64
    }
    #[test]
    fn duration_pitch_and_stereo_phase() {
        let source: Vec<_> = (0..48000)
            .map(|i| {
                let x = (i as f64 * std::f64::consts::TAU * 440.0 / 48000.0).sin() as f32;
                [x, -x]
            })
            .collect();
        let mut s = settings();
        s.rate = 2.0;
        let stretched = process(&source, &s).unwrap();
        assert_eq!(stretched.len(), 24000);
        assert!((frequency(&stretched) - 440.0).abs() < 4.0);
        assert!(stretched.iter().all(|p| (p[0] + p[1]).abs() < 1e-6));
        s.preserve_pitch = false;
        let fast = process(&source, &s).unwrap();
        assert!((frequency(&fast) - 880.0).abs() < 4.0);
        s.rate = 1.0;
        s.preserve_pitch = true;
        s.semitones = 12.0;
        let pitched = process(&source, &s).unwrap();
        assert_eq!(pitched.len(), 48000);
        assert!((frequency(&pitched) - 880.0).abs() < 4.0);
    }
    #[test]
    fn identity_reverse_and_bounds() {
        let input = vec![[0.1, 0.2], [0.3, 0.4], [0.5, 0.6]];
        let mut s = settings();
        assert_eq!(process(&input, &s).unwrap(), input);
        s.reverse = true;
        assert_eq!(
            process(&input, &s).unwrap(),
            input.into_iter().rev().collect::<Vec<_>>()
        );
        s.rate = 0.0;
        assert!(s.validate().is_err());
    }
}
