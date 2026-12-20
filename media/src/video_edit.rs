//! Non-destructive multi-source picture edits, shared by CLI and desktop.
use crate::{run, strings, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTransform {
    pub rotation: u16,
    pub flip_horizontal: bool,
    pub flip_vertical: bool,
}
impl VideoTransform {
    pub(crate) fn valid(&self) -> bool {
        [0, 90, 180, 270].contains(&self.rotation)
    }
}
fn orientation_filters(value: Option<&VideoTransform>) -> String {
    let Some(t) = value else { return String::new() };
    let mut filters = match t.rotation {
        90 => "transpose=clock,".to_owned(),
        180 => "hflip,vflip,".to_owned(),
        270 => "transpose=cclock,".to_owned(),
        _ => String::new(),
    };
    if t.flip_horizontal {
        filters.push_str("hflip,");
    }
    if t.flip_vertical {
        filters.push_str("vflip,");
    }
    filters
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VideoColor {
    pub enabled: bool,
    pub exposure: f64,
    pub contrast: f64,
    pub saturation: f64,
}
impl VideoColor {
    pub(crate) fn valid(&self) -> bool {
        self.exposure.is_finite()
            && (-2.0..=2.0).contains(&self.exposure)
            && self.contrast.is_finite()
            && (0.0..=2.0).contains(&self.contrast)
            && self.saturation.is_finite()
            && (0.0..=2.0).contains(&self.saturation)
    }
}

/// RGB ordering matches browser brightness → contrast → saturation.
fn color_filters(color: Option<&VideoColor>) -> String {
    let Some(c) = color.filter(|c| c.enabled) else {
        return String::new();
    };
    if c.exposure == 0.0 && c.contrast == 1.0 && c.saturation == 1.0 {
        return String::new();
    }
    let exposure = 2.0_f64.powf(c.exposure);
    let expression = format!("clip(val*{exposure},0,255)");
    let contrast = format!("clip((val-127.5)*{}+127.5,0,255)", c.contrast);
    let s = c.saturation;
    let r = 0.213 * (1.0 - s);
    let g = 0.715 * (1.0 - s);
    let b = 0.072 * (1.0 - s);
    format!(",format=rgb24,lutrgb=r='{expression}':g='{expression}':b='{expression}',lutrgb=r='{contrast}':g='{contrast}':b='{contrast}',colorchannelmixer=rr={}:rg={g}:rb={b}:gr={r}:gg={}:gb={b}:br={r}:bg={g}:bb={},format=yuv420p",r+s,g+s,b+s)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoClip {
    #[serde(default)]
    pub video_track_id: Option<String>,
    #[serde(default)]
    pub composition: Option<PictureComposition>,
    #[serde(default)]
    pub transform: Option<VideoTransform>,
    #[serde(default)]
    pub color_correction: Option<VideoColor>,
    pub id: String,
    #[serde(default)]
    pub source_id: Option<String>,
    pub start_time: f64,
    pub source_offset: f64,
    pub duration: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    pub transition: String,
    #[serde(default)]
    pub transition_duration: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VideoSource {
    pub id: String,
    pub path: String,
}
/// One excerpt from an audio recording, on that recording's clock.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSegment {
    pub source_offset: f64,
    pub duration: f64,
}
/// A timeline mix assembled from source excerpts, used when no edited mix exists.
/// Segments are concatenated in order; optional silence pads title cards.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioCut {
    pub path: String,
    pub segments: Vec<AudioSegment>,
    #[serde(default)]
    pub leading_silence: f64,
    #[serde(default)]
    pub trailing_silence: f64,
    /// Optional EBU R128 target; omitted keeps the source levels unchanged.
    #[serde(default)]
    pub loudness_target: Option<f64>,
    #[serde(default = "default_true_peak")]
    pub true_peak_db: f64,
}
fn default_true_peak() -> f64 {
    -1.5
}
impl AudioCut {
    fn valid(&self) -> bool {
        !self.path.trim().is_empty()
            && !self.segments.is_empty()
            && self.segments.len() <= 256
            && self.leading_silence.is_finite()
            && self.leading_silence >= 0.0
            && self.trailing_silence.is_finite()
            && self.trailing_silence >= 0.0
            && self
                .loudness_target
                .is_none_or(|v| v.is_finite() && (-40.0..=-5.0).contains(&v))
            && self.true_peak_db.is_finite()
            && (-9.0..=0.0).contains(&self.true_peak_db)
            && self.segments.iter().all(|s| {
                s.source_offset.is_finite()
                    && s.source_offset >= 0.0
                    && s.duration.is_finite()
                    && s.duration > 0.0
            })
    }
    /// Total arrangement duration, including title-card silence.
    pub fn duration(&self) -> f64 {
        self.leading_silence
            + self.segments.iter().map(|s| s.duration).sum::<f64>()
            + self.trailing_silence
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoEdit {
    #[serde(default)]
    pub graphics: Vec<crate::graphics::GraphicTrack>,
    #[serde(default)]
    pub captions: Option<crate::graphics::CaptionTrack>,
    #[serde(default)]
    pub tracks: Vec<VideoTrack>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub output_format: Option<String>,
    #[serde(default)]
    pub export_preset: Option<String>,
    /// Source-excerpt mix for CLI cut plans; independent of picture sources.
    #[serde(default)]
    pub audio: Option<AudioCut>,
    pub path: String,
    #[serde(default)]
    pub sources: Vec<VideoSource>,
    #[serde(default)]
    pub frame_rate: Option<f64>,
    #[serde(default)]
    pub duration: Option<f64>,
    pub clips: Vec<VideoClip>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTrack {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub ripple_enabled: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Crop {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PictureKeyframe {
    #[serde(default)]
    pub easing: Option<String>,
    pub time: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PictureComposition {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
    pub crop: Crop,
    /// Scale/centre the cropped region to fill the frame.
    #[serde(default)]
    pub fill_crop: bool,
    #[serde(default)]
    pub keyframes: Vec<PictureKeyframe>,
    #[serde(default)]
    pub keyframe_offset: Option<f64>,
}
impl PictureComposition {
    pub(crate) fn valid(&self) -> bool {
        let valid = |x: f64, y: f64, scale: f64, rotation: f64, opacity: f64| {
            x.is_finite()
                && x.abs() <= 2.0
                && y.is_finite()
                && y.abs() <= 2.0
                && scale.is_finite()
                && (0.05..=4.0).contains(&scale)
                && rotation.is_finite()
                && rotation.abs() <= 180.0
                && opacity.is_finite()
                && (0.0..=1.0).contains(&opacity)
        };
        valid(self.x, self.y, self.scale, self.rotation, self.opacity)
            && [
                self.crop.left,
                self.crop.top,
                self.crop.right,
                self.crop.bottom,
            ]
            .iter()
            .all(|v| v.is_finite() && (0.0..1.0).contains(v))
            && self.crop.left + self.crop.right < 1.0
            && self.crop.top + self.crop.bottom < 1.0
            && self.keyframe_offset.is_none_or(|t| t.is_finite())
            && self.keyframes.len() <= 10000
            && self
                .keyframes
                .iter()
                .map(|p| if p.time == 0.0 { 0 } else { p.time.to_bits() })
                .collect::<std::collections::HashSet<_>>()
                .len()
                == self.keyframes.len()
            && self.keyframes.iter().all(|p| {
                p.time.is_finite()
                    && p.time >= 0.0
                    && p.easing.as_deref().is_none_or(|e| {
                        ["linear", "step", "ease-in", "ease-out", "ease-in-out"].contains(&e)
                    })
                    && valid(p.x, p.y, p.scale, p.rotation, p.opacity)
            })
    }
}
const TRANSITIONS: &[&str] = &[
    "cut",
    "fade",
    "fadeblack",
    "fadewhite",
    "wipeleft",
    "wiperight",
    "wipeup",
    "wipedown",
    "slideleft",
    "slideright",
    "slideup",
    "slidedown",
    "hblur",
    "zoomin",
    "pixelize",
    "whip",
    "glitch",
    "pagepeel",
];

pub fn validate(edit: &VideoEdit, source_duration: f64) -> Result<Vec<VideoClip>> {
    crate::graphics::validate(&edit.graphics, edit.captions.as_ref())?;
    if edit.audio.as_ref().is_some_and(|audio| !audio.valid()) {
        return Err("Invalid audio cut specification".into());
    }
    if edit
        .export_preset
        .as_deref()
        .is_some_and(|v| !matches!(v, "highest" | "prores"))
    {
        return Err("Unsupported export quality".into());
    }
    if edit.export_preset.as_deref() == Some("prores")
        && edit.output_format.as_deref() != Some("mov")
    {
        return Err("ProRes delivery requires MOV".into());
    }
    if [edit.width, edit.height]
        .iter()
        .flatten()
        .any(|v| *v < 16 || *v > 7680 || v % 2 != 0)
    {
        return Err("Invalid composition dimensions".into());
    }
    if !edit.tracks.is_empty() {
        let ids: std::collections::HashSet<_> = edit.tracks.iter().map(|t| t.id.as_str()).collect();
        if edit.tracks.len() > 32
            || ids.len() != edit.tracks.len()
            || !ids.contains("picture")
            || ids.contains("")
            || edit
                .clips
                .iter()
                .any(|c| !ids.contains(c.video_track_id.as_deref().unwrap_or("picture")))
        {
            return Err("Invalid picture tracks".into());
        }
    } else if edit.clips.iter().any(|c| {
        c.video_track_id
            .as_deref()
            .is_some_and(|id| id != "picture")
    }) {
        return Err("Missing picture tracks".into());
    }
    if edit
        .duration
        .is_some_and(|duration| !duration.is_finite() || duration < 0.0)
    {
        return Err("Invalid project duration".into());
    }
    if edit.clips.is_empty() || edit.clips.len() > 256 {
        return Err("Video edit needs 1–256 clips".into());
    }
    let mut clips = edit.clips.clone();
    for c in &clips {
        if ![
            c.start_time,
            c.source_offset,
            c.duration,
            c.fade_in,
            c.fade_out,
            c.transition_duration,
        ]
        .iter()
        .all(|v| v.is_finite())
            || c.transform.as_ref().is_some_and(|t| !t.valid())
            || c.composition.as_ref().is_some_and(|t| !t.valid())
            || c.color_correction
                .as_ref()
                .is_some_and(|color| !color.valid())
            || c.start_time < 0.0
            || c.source_offset < 0.0
            || c.duration < 1.0 / 120.0
            || (c.source_id.is_none() && c.source_offset + c.duration > source_duration + 1e-6)
            || c.source_id
                .as_ref()
                .is_some_and(|id| !edit.sources.iter().any(|s| &s.id == id))
            || c.fade_in < 0.0
            || c.fade_out < 0.0
            || c.fade_in > c.duration
            || c.fade_out > c.duration
            || c.transition_duration < 0.0
            || !TRANSITIONS.contains(&c.transition.as_str())
        {
            return Err("Invalid video clip timing or transition".into());
        }
    }
    clips.sort_by(|a, b| {
        a.video_track_id
            .as_deref()
            .unwrap_or("picture")
            .cmp(b.video_track_id.as_deref().unwrap_or("picture"))
            .then(a.start_time.total_cmp(&b.start_time))
    });
    for i in 1..clips.len() {
        let c = &clips[i];
        let p = &clips[i - 1];
        if c.video_track_id.as_deref().unwrap_or("picture")
            != p.video_track_id.as_deref().unwrap_or("picture")
        {
            continue;
        }
        let overlap = p.start_time + p.duration - c.start_time;
        if overlap > 1e-6
            && (c.transition == "cut"
                || (overlap - c.transition_duration).abs() > 1e-6
                || overlap >= p.duration.min(c.duration)
                || (i > 1
                    && clips[i - 2].video_track_id.as_deref().unwrap_or("picture")
                        == c.video_track_id.as_deref().unwrap_or("picture")
                    && clips[i - 2].start_time + clips[i - 2].duration > c.start_time + 1e-6))
        {
            return Err("Overlapping clips require a transition matching their overlap; triple overlaps are unsupported".into());
        }
    }
    Ok(clips)
}

/// Total edited canvas duration: picture clips, explicit duration, title graphics and captions.
pub fn total_duration(edit: &VideoEdit) -> f64 {
    edit.clips
        .iter()
        .map(|c| c.start_time + c.duration)
        .fold(edit.duration.unwrap_or(0.0), f64::max)
        .max(crate::graphics::duration(
            &edit.graphics,
            edit.captions.as_ref(),
        ))
}

/// Desktop linked-project export: native bounded audio mixing, then the selected
/// picture backend. The full-clock mix is sought exactly once for section exports.
/// No GUI PCM crosses IPC, and the owned mix folder is removed on every exit.
pub fn export_linked_project(
    doc: &serde_json::Value,
    edit: &VideoEdit,
    output: &str,
    start: f64,
    end: f64,
) -> Result<()> {
    if Path::new(output).exists() {
        return Err("Output already exists; choose a new filename".into());
    }
    if doc["format"] != "crispaudio-project"
        || doc["version"] != 3
        || doc["project"]["sampleRate"] != 48000
    {
        return Err("Native project export requires a linked version 3 project at 48 kHz".into());
    }
    let duration = doc["project"]["duration"]
        .as_f64()
        .ok_or("Missing project duration")?;
    if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start || end > duration {
        return Err("Export range must be within the project duration".into());
    }
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mix = folder.path().join("mix.wav").to_string_lossy().into_owned();
    crate::audio_mix::render(doc, &mix)?;
    export_edit(edit, output, Some(&mix), start, end, false)
}

/// Resolve only flat edits after validate() has checked track references
/// and even dimensions. An imported edit can name its one base lane.
/// Match the preview and Apple canvas defaults, while preserving display
/// dimensions for a legacy edit without any explicit canvas or tracks.
fn ffmpeg_canvas(edit: &VideoEdit) -> Result<Option<(u64, u64)>> {
    let flat = match edit.tracks.as_slice() {
        [] => true,
        [lane] => lane.id == "picture" && lane.visible,
        _ => false,
    };
    if !flat
        || !edit.graphics.is_empty()
        || edit.captions.is_some()
        || edit.clips.iter().any(|c| c.composition.is_some())
    {
        return Err("Layered picture export currently requires the Apple MP4/MOV backend".into());
    }
    Ok(
        (!edit.tracks.is_empty() || edit.width.is_some() || edit.height.is_some()).then_some((
            u64::from(edit.width.unwrap_or(1920)),
            u64::from(edit.height.unwrap_or(1080)),
        )),
    )
}

/// Render an AudioCut to a 48 kHz stereo PCM WAV on the arrangement clock.
/// Used by CLI cut plans that assemble picture and sound from the same excerpt list.
pub fn render_audio_cut(audio: &AudioCut, output: &str) -> Result<()> {
    if !audio.valid() {
        return Err("Invalid audio cut specification".into());
    }
    if Path::new(output).exists() {
        return Err("Audio cut output already exists; choose a new filename".into());
    }
    let info = crate::probe(&audio.path)?;
    if info.channels == 0 {
        return Err("Audio cut source has no audio stream".into());
    }
    if audio
        .segments
        .iter()
        .any(|segment| segment.source_offset + segment.duration > info.duration + 1e-6)
    {
        return Err("Audio cut segment exceeds its source recording".into());
    }
    let mut args = crate::strings(&["-hide_banner", "-nostdin", "-v", "error", "-i", &audio.path]);
    let mut input = 1;
    let mut filters = Vec::new();
    if audio.segments.len() > 1 {
        let outputs: String = (0..audio.segments.len())
            .map(|i| format!("[s{i}]"))
            .collect();
        filters.push(format!("[0:a]asplit={}{outputs}", audio.segments.len()));
    }
    let mut parts = Vec::new();
    if audio.leading_silence > 0.0 {
        args.extend(crate::strings(&[
            "-f",
            "lavfi",
            "-i",
            &format!("anullsrc=r=48000:cl=stereo:d={}", audio.leading_silence),
        ]));
        filters.push(format!("[{input}:a]asetpts=PTS-STARTPTS[lead]"));
        parts.push("[lead]".to_owned());
        input += 1;
    }
    for (i, segment) in audio.segments.iter().enumerate() {
        let source = if audio.segments.len() > 1 {
            format!("[s{i}]")
        } else {
            "[0:a]".to_owned()
        };
        filters.push(format!(
            "{source}atrim=start={}:end={},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo[a{i}]",
            segment.source_offset,
            segment.source_offset + segment.duration
        ));
        parts.push(format!("[a{i}]"));
    }
    if audio.trailing_silence > 0.0 {
        args.extend(crate::strings(&[
            "-f",
            "lavfi",
            "-i",
            &format!("anullsrc=r=48000:cl=stereo:d={}", audio.trailing_silence),
        ]));
        filters.push(format!("[{input}:a]asetpts=PTS-STARTPTS[trail]"));
        parts.push("[trail]".to_owned());
    }
    let count = parts.len();
    filters.push(format!("{}concat=n={count}:v=0:a=1[mix]", parts.join("")));
    let duration = audio.duration();
    if let Some(target) = audio.loudness_target {
        // loudnorm can shorten its output by up to one frame. Pad back to the
        // arrangement length; -t adds headroom because FFmpeg counts from PTS.
        filters.push(format!(
            "[mix]loudnorm=I={target}:TP={}:LRA=11,apad=whole_dur={duration}[out]",
            audio.true_peak_db
        ));
    } else {
        filters.push(format!("[mix]apad=whole_dur={duration}[out]"));
    }
    args.extend(crate::strings(&[
        "-filter_complex",
        &filters.join(";"),
        "-map",
        "[out]",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        "-t",
        &(duration + 0.1).to_string(),
        output,
    ]));
    let mut command = std::process::Command::new(crate::tool("ffmpeg"));
    command.args(&args);
    let result = crate::run_command(&mut command)?;
    if !result.status.success() {
        return Err(format!(
            "ffmpeg failed to assemble the audio cut: {}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    let rendered = crate::probe(output)?;
    if (rendered.duration - audio.duration()).abs() > 0.1 {
        return Err("Assembled audio cut has the wrong duration".into());
    }
    Ok(())
}

/// Mix clock is explicit: full-project or already cropped to [start,end].
/// Source camera audio is never silently reused.
pub fn export_edit(
    edit: &VideoEdit,
    output: &str,
    mix: Option<&str>,
    start: f64,
    end: f64,
    mix_is_trimmed: bool,
) -> Result<()> {
    if Path::new(output).exists() {
        return Err("Output already exists; choose a new filename".into());
    }
    let backend = edit
        .backend
        .as_deref()
        .map(crate::apple::Backend::parse)
        .transpose()?
        .unwrap_or(crate::apple::Backend::configured()?);
    if edit
        .frame_rate
        .is_some_and(|fps| !fps.is_finite() || fps < 1.0 || fps > 120.0)
    {
        return Err("Frame rate must be 1–120 fps".into());
    }
    let info = crate::probe_with_backend(&edit.path, backend)?;
    if !info.has_video {
        return Err("Source has no video".into());
    }
    let mut clips = validate(edit, info.duration)?;
    let mut durations = std::collections::HashMap::new();
    for source in &edit.sources {
        if durations.contains_key(&source.id) {
            return Err("Duplicate video source ID".into());
        }
        let source_info = crate::probe_with_backend(&source.path, backend)?;
        if !source_info.has_video {
            return Err("Source has no video".into());
        }
        durations.insert(source.id.clone(), source_info.duration);
    }
    for clip in &clips {
        let duration = clip
            .source_id
            .as_ref()
            .map(|id| durations[id])
            .unwrap_or(info.duration);
        if clip.source_offset + clip.duration > duration + 1e-6 {
            return Err("Clip exceeds its video source".into());
        }
    }
    let total = total_duration(edit);
    if let Some(audio) = &edit.audio {
        let info = crate::probe_with_backend(&audio.path, backend)?;
        if info.channels == 0 {
            return Err("Audio cut source has no audio stream".into());
        }
        if audio
            .segments
            .iter()
            .any(|segment| segment.source_offset + segment.duration > info.duration + 1e-6)
        {
            return Err("Audio cut segment exceeds its source recording".into());
        }
        if (audio.duration() - total).abs() > 0.05 {
            return Err("Audio cut duration must match the edited picture".into());
        }
    }
    if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start || end > total + 1e-6 {
        return Err("Invalid edited video range".into());
    }
    if let Some(path) = mix {
        if crate::probe_with_backend(path, backend)?.duration + 0.01
            < if mix_is_trimmed { end - start } else { end }
        {
            return Err("Mix does not cover the edited video range".into());
        }
    }
    let format =
        edit.output_format
            .as_deref()
            .unwrap_or(if output.to_lowercase().ends_with(".webm") {
                "vp9"
            } else if output.to_lowercase().ends_with(".mov") {
                "mov"
            } else {
                "mp4"
            });
    if !["mp4", "mov", "vp9", "av1"].contains(&format) {
        return Err("Unsupported video output format".into());
    }
    let expected = if ["vp9", "av1"].contains(&format) {
        "webm"
    } else {
        format
    };
    if !Path::new(output)
        .extension()
        .is_some_and(|ext| ext.to_string_lossy().eq_ignore_ascii_case(expected))
    {
        return Err(format!("Output extension must be .{expected}"));
    }

    if ["mp4", "mov"].contains(&format) {
        let mut native = edit.clone();
        native.clips = clips.clone();
        native.duration = Some(total);
        if crate::apple::export(&native, output, mix, start, end, mix_is_trimmed, backend)? {
            return Ok(());
        }
    } else if backend == crate::apple::Backend::Apple {
        return Err(
            "Apple backend does not encode WebM; choose optional FFmpeg for VP9/AV1".into(),
        );
    }
    if edit.export_preset.is_some() {
        return Err("Delivery quality presets require Apple video export".into());
    }
    let canvas = ffmpeg_canvas(edit)?;
    let geometry = run(
        "ffprobe",
        &strings(&[
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,avg_frame_rate:stream_side_data=rotation",
            "-of",
            "json",
            &edit.path,
        ]),
    )?;
    let geometry: serde_json::Value =
        serde_json::from_slice(&geometry).map_err(|e| e.to_string())?;
    let width = geometry["streams"][0]["width"]
        .as_u64()
        .ok_or("Missing video width")?;
    let height = geometry["streams"][0]["height"]
        .as_u64()
        .ok_or("Missing video height")?;
    let stream = &geometry["streams"][0];
    let rate = stream["avg_frame_rate"].as_str().unwrap_or("30/1");
    let ratio: Vec<f64> = rate
        .split('/')
        .filter_map(|v| v.parse::<f64>().ok())
        .collect();
    let mut fps =
        if ratio.len() == 2 && ratio[1] > 0.0 && (1.0..=240.0).contains(&(ratio[0] / ratio[1])) {
            format!("{}/{}", ratio[0], ratio[1])
        } else {
            "30/1".into()
        };
    if let Some(rate) = edit.frame_rate {
        if !rate.is_finite() || !(1.0..=240.0).contains(&rate) {
            return Err("Invalid output frame rate".into());
        }
        fps = rate.to_string();
    }
    let numeric_fps = if let Some((a, b)) = fps.split_once('/') {
        a.parse::<f64>().unwrap() / b.parse::<f64>().unwrap()
    } else {
        fps.parse::<f64>().unwrap()
    };
    let frames = |time: f64| (time * numeric_fps).round();
    let quantize = |time: f64| frames(time) / numeric_fps;
    // Quantize absolute boundaries, not each clip length, so repeated cuts do not drift.
    for clip in &mut clips {
        let stop = quantize(clip.start_time + clip.duration);
        clip.start_time = quantize(clip.start_time);
        clip.duration = stop - clip.start_time;
        clip.transition_duration = quantize(clip.transition_duration);
        if clip.duration < 0.5 / numeric_fps {
            return Err("Video clip shorter than one output frame".into());
        }
    }
    for i in 1..clips.len() {
        let overlap = clips[i - 1].start_time + clips[i - 1].duration - clips[i].start_time;
        if overlap > 1e-6 {
            clips[i].transition_duration = overlap;
        }
    }
    let rotation = stream["side_data_list"]
        .as_array()
        .and_then(|list| list.iter().find_map(|item| item["rotation"].as_f64()))
        .unwrap_or(0.0);
    // Source orientation affects only the implicit canvas. The scale
    // and pad filters fit the displayed picture inside a fixed canvas.
    let (width, height) = if let Some(size) = canvas {
        size
    } else if (rotation.abs() % 180.0 - 90.0).abs() < 1.0 {
        (height, width)
    } else {
        (width, height)
    };
    let mut args = strings(&[
        "-v",
        "error",
        "-nostdin",
        "-n",
        "-filter_complex_threads",
        "1",
    ]);
    let mut nodes = Vec::new();
    let mut pieces: Vec<(String, f64, Option<(String, f64)>)> = Vec::new();
    let mut clock = 0.0;
    let mut input = 0;
    for c in &clips {
        if c.start_time > clock + 1e-6 {
            let gap = c.start_time - clock;
            args.extend(strings(&[
                "-f",
                "lavfi",
                "-i",
                &format!(
                    "color=c=black:s={}x{}:r={fps}:d={gap}",
                    width / 2 * 2,
                    height / 2 * 2
                ),
            ]));
            let label = format!("p{input}");
            nodes.push(format!(
                "[{input}:v]trim=end_frame={},settb=AVTB,format=yuv420p[{label}]",
                frames(gap)
            ));
            pieces.push((label, gap, None));
            input += 1;
        }
        args.extend(strings(&[
            "-threads",
            "1",
            "-ss",
            &c.source_offset.to_string(),
            "-t",
            &c.duration.to_string(),
            "-i",
            &c.source_id
                .as_ref()
                .and_then(|id| edit.sources.iter().find(|s| &s.id == id))
                .map(|s| s.path.as_str())
                .unwrap_or(&edit.path),
        ]));
        let label = format!("p{input}");
        // FFmpeg 7.1 clears the frame rate at setpts. Apply fps afterwards
        // so xfade sees a constant rate. Bound each resampled input to its
        // timeline interval because -t may include a partial source frame.
        let mut filters = format!(
            "[{input}:v]setpts=PTS-STARTPTS,fps={fps},trim=end_frame={}{}",
            frames(c.duration),
            color_filters(c.color_correction.as_ref())
        );
        filters += &format!(",{}scale={}:{}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={}:{}:(ow-iw)/2:(oh-ih)/2,setsar=1,settb=AVTB,format=yuv420p",orientation_filters(c.transform.as_ref()),width/2*2,height/2*2,width/2*2,height/2*2);
        if c.fade_in > 0.0 {
            filters += &format!(",fade=t=in:st=0:d={}", c.fade_in);
        }
        if c.fade_out > 0.0 {
            filters += &format!(
                ",fade=t=out:st={}:d={}",
                c.duration - c.fade_out,
                c.fade_out
            );
        }
        filters += &format!("[{label}]");
        nodes.push(filters);
        let overlap = (clock - c.start_time).max(0.0);
        pieces.push((
            label,
            c.duration,
            if overlap > 1e-6 {
                Some((c.transition.clone(), overlap))
            } else {
                None
            },
        ));
        clock = c.start_time + c.duration;
        input += 1;
    }
    let mut inputs = format!("[{}]", pieces[0].0);
    let mut input_count = 1;
    let mut length = pieces[0].1;
    for (i, (label, duration, transition)) in pieces.iter().enumerate().skip(1) {
        let next = format!("chain{i}");
        if let Some((kind, overlap)) = transition {
            let filter = transition_filter(kind, *overlap, length - overlap);
            nodes.push(format!("{inputs}[{label}]{filter}[{next}]"));
            length += duration - overlap;
        } else {
            inputs.push_str(&format!("[{label}]"));
            input_count += 1;
            length += duration;
            if pieces.get(i + 1).is_some_and(|piece| piece.2.is_none()) {
                continue;
            }
            // Join each run of hard cuts once. concat estimates segment length
            // from PTS intervals, which gives zero for a single-frame segment.
            // These inputs are already on the edit grid, so count their frames.
            nodes.push(format!(
                "{inputs}concat=n={input_count}:v=1:a=0,settb=1/({fps}),setpts=N,fps={fps},settb=AVTB[{next}]"
            ));
            input_count = 1;
        }
        inputs = format!("[{next}]");
    }
    let tail = (quantize(total) - clock).max(0.0);
    nodes.push(format!(
        "{inputs}tpad=stop_mode=add:stop_duration={tail}:color=black,trim=start={start}:end={end},setpts=PTS-STARTPTS,fps={fps}[outv]"
    ));
    if let Some(path) = mix {
        if !mix_is_trimmed {
            args.extend(strings(&["-ss", &start.to_string()]));
        }
        args.extend(strings(&["-i", path]));
    }
    args.extend(strings(&[
        "-filter_complex",
        &nodes.join(";"),
        "-map",
        "[outv]",
    ]));
    if mix.is_some() {
        args.extend(strings(&[
            "-map",
            &format!("{input}:a:0"),
            "-c:a",
            if ["vp9", "av1"].contains(&format) {
                "libopus"
            } else {
                "aac"
            },
            "-b:a",
            "192k",
        ]));
    }
    let output_path = Path::new(output);
    let directory = crate::export_staging::directory(output_path)?;
    let staged = directory.path().join(format!(
        "edited.{}",
        if ["vp9", "av1"].contains(&format) {
            "webm"
        } else {
            format
        }
    ));
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staged)
        .map_err(|e| e.to_string())?;
    // We own only this staging file. Never remove an output another writer made.
    args.retain(|arg| arg != "-n");
    args.push("-y".into());
    if format == "vp9" {
        args.extend(strings(&[
            "-c:v",
            "libvpx-vp9",
            "-threads",
            "2",
            "-row-mt",
            "1",
            "-cpu-used",
            "4",
            "-crf",
            "30",
            "-b:v",
            "0",
        ]));
    } else if format == "av1" {
        args.extend(strings(&[
            "-c:v",
            "libsvtav1",
            "-threads",
            "2",
            "-svtav1-params",
            "lp=2",
            "-preset",
            "8",
            "-crf",
            "30",
        ]));
    } else {
        args.extend(strings(&[
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-movflags",
            "+faststart",
        ]));
    }
    args.extend(strings(&[
        "-pix_fmt",
        "yuv420p",
        "-t",
        &(end - start).to_string(),
        &staged.to_string_lossy(),
    ]));
    let result = run("ffmpeg", &args).and_then(|_| {
        std::fs::hard_link(&staged, output_path)
            .map_err(|e| format!("Cannot publish edited video: {e}"))
    });
    let _ = std::fs::remove_file(&staged);
    result
}

/// Custom effects are distinct from stock pixelization or a simple slide.
fn transition_filter(kind: &str, duration: f64, offset: f64) -> String {
    let sample = |which: &str, x: &str| {
        format!("if(eq(PLANE,0),{which}0({x},Y),if(eq(PLANE,1),{which}1({x},Y),{which}2({x},Y)))")
    };
    let expression = match kind {
        "fadeblack" | "fadewhite" => {
            let luminance = if kind == "fadeblack" { 16 } else { 235 };
            let bg = format!("if(eq(PLANE,0),{luminance},128)");
            format!("if(gt(P,0.5),{bg}+(A-{bg})*(2*P-1),{bg}+(B-{bg})*(1-2*P))")
        }
        "glitch" => {
            let x = "mod(X+W*0.12*sin(floor(Y/12)*9+floor((1-P)*24)*7+PLANE*2)*sin(PI*P)+W,W)";
            format!("if(gt(P,0.5),{},{})", sample("a", x), sample("b", x))
        }
        "whip" => {
            let progress = "((1-P)*(1-P)*(1+2*P))";
            let ax = format!("X+W*{progress}");
            let bx = format!("X-W*(1-{progress})");
            let main = format!("if(lt({ax},W),{},{})", sample("a", &ax), sample("b", &bx));
            // Five displaced samples create directional motion blur.
            let mut terms = vec![main];
            for shift in [-0.04, -0.02, 0.02, 0.04] {
                let ax = format!("X+W*{progress}+W*{shift}*sin(PI*P)");
                let bx = format!("X-W*(1-{progress})+W*{shift}*sin(PI*P)");
                terms.push(format!(
                    "if(lt({ax},W),{},{})",
                    sample("a", &ax),
                    sample("b", &bx)
                ));
            }
            format!("({})/5", terms.join("+"))
        }
        "pagepeel" => {
            let edge = "W*P";
            let band = "W*0.15*sin(PI*P)";
            let reflected = sample("a", &format!("min(W-1,2*{edge}-X)"));
            // Mirrored underside with luminance shading along a curved fold.
            format!("if(gt(X,{edge}),B,if(gt(X,{edge}-{band}),if(eq(PLANE,0),{reflected}*(0.55+0.4*cos((X-{edge}+{band})/max(1,{band})*PI/2)),128),A))")
        }
        _ => return format!("xfade=transition={kind}:duration={duration}:offset={offset}"),
    };
    format!("xfade=transition=custom:duration={duration}:offset={offset}:expr='{expression}'")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn audio_cut_spec_parses_and_matches_the_picture_clock() {
        let edit: VideoEdit = serde_json::from_value(serde_json::json!({
            "path": "source.mp4",
            "duration": 20.0,
            "clips": [{
                "id": "c1", "startTime": 4.0, "sourceOffset": 100.0,
                "duration": 13.0, "transition": "cut", "transitionDuration": 0
            }],
            "graphics": [{
                "id": "g", "name": "Intro", "visible": true, "locked": false,
                "rippleEnabled": true,
                "clips": [{
                    "id": "gc", "type": "image", "name": "Card",
                    "startTime": 0.0, "duration": 4.0, "path": "card.png",
                    "composition": {
                        "x": 0.0, "y": 0.0, "scale": 1.0, "rotation": 0.0,
                        "opacity": 1.0,
                        "crop": {"left":0,"top":0,"right":0,"bottom":0},
                        "keyframes": []
                    }
                }]
            }, {
                "id": "e", "name": "Outro", "visible": true, "locked": false,
                "rippleEnabled": true,
                "clips": [{
                    "id": "ec", "type": "image", "name": "Card",
                    "startTime": 17.0, "duration": 3.0, "path": "end.png",
                    "composition": {
                        "x": 0.0, "y": 0.0, "scale": 1.0, "rotation": 0.0,
                        "opacity": 1.0,
                        "crop": {"left":0,"top":0,"right":0,"bottom":0},
                        "keyframes": []
                    }
                }]
            }],
            "audio": {
                "path": "mix.mp4",
                "segments": [{"sourceOffset": 100.0, "duration": 13.0}],
                "leadingSilence": 4.0,
                "trailingSilence": 3.0,
                "loudnessTarget": -16.0,
                "truePeakDb": -1.5
            }
        }))
        .unwrap();
        assert_eq!(edit.audio.as_ref().unwrap().duration(), 20.0);
        assert!(validate(&edit, 5000.0).is_ok());

        let mut invalid = edit.clone();
        invalid.audio.as_mut().unwrap().segments[0].duration = 0.0;
        assert!(validate(&invalid, 5000.0).is_err());
    }
    #[test]
    #[ignore = "Requires native Apple export and FFmpeg reference decoding"]
    #[cfg(target_os = "macos")]
    fn linked_project_section_keeps_full_clock_audio() {
        use serde_json::json;
        use std::process::Command;
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("picture.mp4");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=128x72:r=25:d=3",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p"
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let audio = folder.path().join("mic.wav");
        let mut wav = hound::WavWriter::create(
            &audio,
            hound::WavSpec {
                channels: 1,
                sample_rate: 48000,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            },
        )
        .unwrap();
        // Silence before the chosen section, a tone throughout it, then silence.
        for i in 0..144000 {
            wav.write_sample(if (48000..96000).contains(&i) {
                (i as f32 * std::f32::consts::TAU * 440.0 / 48000.0).sin() * 0.2
            } else {
                0.0
            })
            .unwrap();
        }
        wav.finalize().unwrap();
        let doc = json!({"format":"crispaudio-project","version":3,"sources":[{"id":"s","path":audio}],"project":{"sampleRate":48000,"duration":3,"masterEffects":[],"tracks":[{"id":"t","volume":1,"pan":0,"muted":false,"solo":false,"effects":[],"segments":[{"sourceId":"s","startTime":0,"sourceOffset":0,"duration":3,"gain":1,"effects":[]}]}]}});
        let edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: Some("apple".into()),
            output_format: Some("mp4".into()),
            export_preset: None,
            audio: None,
            path: source.to_string_lossy().into_owned(),
            sources: vec![],
            frame_rate: Some(25.0),
            duration: Some(3.0),
            clips: vec![clip(0.0, 3.0)],
        };
        let output = folder.path().join("section.mp4");
        export_linked_project(&doc, &edit, output.to_str().unwrap(), 1.0, 2.0).unwrap();
        let decoded = Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args(["-vn", "-ac", "2", "-ar", "48000", "-f", "f32le", "pipe:1"])
            .output()
            .unwrap();
        assert!(decoded.status.success());
        let samples: Vec<f32> = decoded
            .stdout
            .chunks_exact(8)
            .map(|b| f32::from_le_bytes(b[..4].try_into().unwrap()))
            .collect();
        assert!(
            (47000..50000).contains(&samples.len()),
            "section length {}",
            samples.len()
        );
        for range in [4000..8000, 39000..43000] {
            let rms = (samples[range].iter().map(|x| x * x).sum::<f32>() / 4000.0).sqrt();
            // A 0.2-peak sine has 0.2/sqrt(2) RMS. Equal-power mono
            // centre pan contributes another 1/sqrt(2) per stereo channel.
            let expected_rms = 0.2 / 2.0;
            assert!(
                (rms - expected_rms).abs() < 0.01,
                "wrong section audio {rms}"
            );
        }
        assert!(export_linked_project(&doc, &edit, output.to_str().unwrap(), 1.0, 2.0).is_err());
        let missing = folder.path().join("invalid.mp4");
        assert!(export_linked_project(&doc, &edit, missing.to_str().unwrap(), 2.0, 4.0).is_err());
        assert!(!missing.exists());
    }
    fn clip(start: f64, duration: f64) -> VideoClip {
        VideoClip {
            video_track_id: None,
            composition: None,
            color_correction: None,
            transform: None,
            id: "c".into(),
            source_id: None,
            start_time: start,
            source_offset: 0.0,
            duration,
            fade_in: 0.0,
            fade_out: 0.0,
            transition: "cut".into(),
            transition_duration: 0.0,
        }
    }
    #[test]
    fn ffmpeg_respects_flat_canvas_defaults_and_visibility() {
        let mut edit: VideoEdit = serde_json::from_value(serde_json::json!({
            "path":"camera.mov", "clips":[clip(0.0, 2.0)]
        }))
        .unwrap();
        assert_eq!(ffmpeg_canvas(&edit).unwrap(), None);
        edit.height = Some(720);
        assert_eq!(ffmpeg_canvas(&edit).unwrap(), Some((1920, 720)));
        edit.height = None;
        edit.width = Some(640);
        assert_eq!(ffmpeg_canvas(&edit).unwrap(), Some((640, 1080)));
        edit.width = None;
        let base = VideoTrack {
            id: "picture".into(),
            name: "Camera".into(),
            visible: true,
            locked: true,
            ripple_enabled: false,
        };
        edit.tracks.push(base.clone());
        edit.clips[0].video_track_id = Some("picture".into());
        validate(&edit, 2.0).unwrap();
        assert_eq!(ffmpeg_canvas(&edit).unwrap(), Some((1920, 1080)));
        edit.width = Some(360);
        edit.height = Some(640);
        assert_eq!(ffmpeg_canvas(&edit).unwrap(), Some((360, 640)));
        edit.width = Some(361);
        assert!(validate(&edit, 2.0).is_err());
        edit.width = Some(360);
        edit.tracks[0].visible = false;
        assert!(ffmpeg_canvas(&edit).is_err());
        edit.tracks[0].visible = true;
        edit.tracks.push(VideoTrack {
            id: "overlay".into(),
            ..base
        });
        assert!(ffmpeg_canvas(&edit).is_err());
        edit.tracks.remove(0);
        assert!(validate(&edit, 2.0).is_err());
        assert!(ffmpeg_canvas(&edit).is_err());
    }

    #[test]
    fn ambiguous_overlap_and_invalid_fades_are_rejected() {
        let mut edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: None,
            output_format: None,
            export_preset: None,
            audio: None,
            path: "unused".into(),
            sources: vec![],
            frame_rate: None,
            duration: None,
            clips: vec![clip(0.0, 3.0), clip(2.0, 3.0)],
        };
        assert!(validate(&edit, 10.0).is_err());
        edit.clips[1].transition = "fade".into();
        edit.clips[1].transition_duration = 1.0;
        assert!(validate(&edit, 10.0).is_ok());
        edit.clips[1].fade_in = 2.0;
        edit.clips[1].fade_out = 2.0;
        assert!(validate(&edit, 10.0).is_ok()); // overlapping envelopes multiply
        edit.clips[1].fade_out = 4.0;
        assert!(validate(&edit, 10.0).is_err());
    }
    #[test]
    #[ignore = "Requires FFmpeg; run explicitly on desktop"]
    fn overlapping_fades_render_with_multiplicative_opacity() {
        use std::process::Command;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder =
            std::env::temp_dir().join(format!("crispaudio-fades-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let source = folder.join("white.mp4");
        let output = folder.join("faded.mp4");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=white:s=128x72:r=25:d=2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p"
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let mut picture = clip(0.0, 2.0);
        picture.fade_in = 2.0;
        picture.fade_out = 2.0;
        let edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: None,
            output_format: None,
            export_preset: None,
            audio: None,
            path: source.to_string_lossy().into(),
            sources: vec![],
            frame_rate: Some(25.0),
            duration: Some(2.0),
            clips: vec![picture],
        };
        export_edit(&edit, output.to_str().unwrap(), None, 0.0, 2.0, false).unwrap();
        let frame = Command::new("ffmpeg")
            .args(["-v", "error", "-ss", "1", "-i"])
            .arg(&output)
            .args([
                "-frames:v",
                "1",
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(frame.status.success());
        assert_eq!(frame.stdout.len(), 128 * 72);
        let average =
            frame.stdout.iter().map(|v| *v as f64).sum::<f64>() / frame.stdout.len() as f64;
        assert!(
            (55.0..75.0).contains(&average),
            "midpoint should be 25% white, got {average}"
        );
        std::fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    fn colour_settings_are_optional_and_strictly_bounded() {
        let mut picture = clip(0.0, 2.0);
        let mut edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: None,
            output_format: None,
            export_preset: None,
            audio: None,
            path: "unused".into(),
            sources: vec![],
            frame_rate: None,
            duration: None,
            clips: vec![picture.clone()],
        };
        assert!(validate(&edit, 3.0).is_ok());
        picture.color_correction = Some(VideoColor {
            enabled: true,
            exposure: 1.0,
            contrast: 0.75,
            saturation: 0.0,
        });
        edit.clips[0] = picture.clone();
        assert!(validate(&edit, 3.0).is_ok());
        assert!(color_filters(picture.color_correction.as_ref()).contains("colorchannelmixer"));
        edit.clips[0].color_correction.as_mut().unwrap().exposure = 3.0;
        assert!(validate(&edit, 3.0).is_err());
        edit.clips[0].color_correction.as_mut().unwrap().enabled = false;
        assert!(validate(&edit, 3.0).is_err());
    }

    #[test]
    #[ignore = "Requires FFmpeg; run explicitly on desktop"]
    fn colour_export_matches_rgb_reference_and_bypass() {
        use std::process::Command;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder =
            std::env::temp_dir().join(format!("crispaudio-colour-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let source = folder.join("source.mp4");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=0x804020:s=128x72:r=25:d=1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p"
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let pixels = |path: &std::path::Path| {
            let frame = Command::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(path)
                .args([
                    "-frames:v",
                    "1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(frame.status.success());
            assert_eq!(frame.stdout.len(), 128 * 72 * 3);
            let mut rgb = [0.0; 3];
            for pixel in frame.stdout.chunks_exact(3) {
                for channel in 0..3 {
                    rgb[channel] += pixel[channel] as f64 / (128.0 * 72.0);
                }
            }
            rgb
        };
        let original = pixels(&source);
        let mut picture = clip(0.0, 1.0);
        picture.color_correction = Some(VideoColor {
            enabled: true,
            exposure: 1.0,
            contrast: 0.75,
            saturation: 0.0,
        });
        let mut edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: None,
            output_format: None,
            export_preset: None,
            audio: None,
            path: source.to_string_lossy().into(),
            sources: vec![],
            frame_rate: Some(25.0),
            duration: Some(1.0),
            clips: vec![picture],
        };
        let graded = folder.join("graded.mp4");
        export_edit(&edit, graded.to_str().unwrap(), None, 0.0, 1.0, false).unwrap();
        let transformed = original.map(|v| ((v * 2.0).clamp(0.0, 255.0) - 127.5) * 0.75 + 127.5);
        let expected = 0.213 * transformed[0] + 0.715 * transformed[1] + 0.072 * transformed[2];
        let actual = pixels(&graded);
        assert!(
            actual.iter().all(|value| (value - expected).abs() < 8.0),
            "expected {expected}, got {actual:?}"
        );
        edit.clips[0].color_correction.as_mut().unwrap().enabled = false;
        let bypass = folder.join("bypass.mp4");
        export_edit(&edit, bypass.to_str().unwrap(), None, 0.0, 1.0, false).unwrap();
        let bypassed = pixels(&bypass);
        assert!((0..3).all(|channel| (bypassed[channel] - original[channel]).abs() < 5.0));
        std::fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    #[ignore = "Requires FFmpeg; run explicitly on desktop"]
    fn orientation_export_rotates_then_mirrors_and_fits_black_bars() {
        use std::process::Command;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder = std::env::temp_dir().join(format!("crispaudio-orientation-{stamp}"));
        std::fs::create_dir_all(&folder).unwrap();
        let source = folder.join("source.mp4");
        assert!(Command::new("ffmpeg").args(["-v","error","-f","lavfi","-i","color=c=black:s=128x72:r=25:d=1","-vf","drawbox=x=0:y=0:w=64:h=36:color=red:t=fill,drawbox=x=64:y=0:w=64:h=36:color=lime:t=fill,drawbox=x=0:y=36:w=64:h=36:color=blue:t=fill,drawbox=x=64:y=36:w=64:h=36:color=white:t=fill","-c:v","libx264","-pix_fmt","yuv420p"]).arg(&source).status().unwrap().success());
        let mut picture = clip(0.0, 1.0);
        picture.transform = Some(VideoTransform {
            rotation: 90,
            flip_horizontal: true,
            flip_vertical: false,
        });
        let edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: None,
            output_format: None,
            export_preset: None,
            audio: None,
            path: source.to_string_lossy().into(),
            sources: vec![],
            frame_rate: Some(25.0),
            duration: Some(1.0),
            clips: vec![picture],
        };
        let output = folder.join("oriented.mp4");
        export_edit(&edit, output.to_str().unwrap(), None, 0.0, 1.0, false).unwrap();
        let frame = Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args([
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(frame.status.success());
        assert_eq!(frame.stdout.len(), 128 * 72 * 3);
        let pixel = |x: usize, y: usize| {
            let i = (y * 128 + x) * 3;
            [frame.stdout[i], frame.stdout[i + 1], frame.stdout[i + 2]]
        };
        let red = pixel(54, 18);
        assert!(red[0] > 200 && red[1] < 30 && red[2] < 30, "{red:?}");
        let blue = pixel(74, 18);
        assert!(blue[2] > 200 && blue[0] < 30 && blue[1] < 30, "{blue:?}");
        let green = pixel(54, 54);
        assert!(
            green[1] > 200 && green[0] < 30 && green[2] < 30,
            "{green:?}"
        );
        assert!(pixel(74, 54).iter().all(|v| *v > 220));
        assert!(pixel(10, 36).iter().all(|v| *v < 5));
        std::fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    #[ignore = "Requires native Apple backend and FFmpeg reference tools"]
    #[cfg(target_os = "macos")]
    fn apple_gaps_tail_section_audio_and_optional_webm_formats() {
        use std::process::Command;
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("source.mp4");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=128x72:r=25:d=2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p"
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let mix = folder.path().join("mix.wav");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=48000:duration=1.4",
                "-c:a",
                "pcm_s16le"
            ])
            .arg(&mix)
            .status()
            .unwrap()
            .success());
        let mut edit = VideoEdit {
            graphics: vec![],
            captions: None,
            tracks: Vec::new(),
            width: None,
            height: None,
            backend: Some("apple".into()),
            output_format: Some("mov".into()),
            export_preset: None,
            audio: None,
            path: source.to_string_lossy().into_owned(),
            sources: vec![],
            frame_rate: Some(25.0),
            duration: Some(2.4),
            clips: vec![clip(0.0, 0.8), clip(1.2, 0.8)],
        };
        let output = folder.path().join("native.mov");
        export_edit(
            &edit,
            output.to_str().unwrap(),
            Some(mix.to_str().unwrap()),
            1.0,
            2.4,
            true,
        )
        .unwrap();
        let frame_at = |time: &str| {
            let frame = Command::new("ffmpeg")
                .args(["-v", "error", "-ss", time, "-i"])
                .arg(&output)
                .args([
                    "-frames:v",
                    "1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(frame.status.success());
            assert_eq!(frame.stdout.len(), 128 * 72 * 3);
            [
                frame.stdout[1000 * 3],
                frame.stdout[1000 * 3 + 1],
                frame.stdout[1000 * 3 + 2],
            ]
        };
        assert!(frame_at("0.08").iter().all(|v| *v < 5));
        assert!(frame_at("0.5")[0] > 220);
        assert!(frame_at("1.2").iter().all(|v| *v < 5));
        let audio = Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args(["-t", "0.2", "-vn", "-f", "f32le", "pipe:1"])
            .output()
            .unwrap();
        assert!(audio.status.success());
        assert!(
            audio
                .stdout
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes(b.try_into().unwrap()).abs())
                .fold(0.0f32, f32::max)
                > 0.05
        );
        // Two independently decoded sources must blend on the common clock.
        let blue = folder.path().join("blue.mp4");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=128x72:r=25:d=2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p"
            ])
            .arg(&blue)
            .status()
            .unwrap()
            .success());
        let mut dissolve = edit.clone();
        dissolve.clips = vec![clip(0.0, 1.0), clip(0.5, 1.0)];
        dissolve.clips[1].source_id = Some("blue".into());
        dissolve.clips[1].transition = "fade".into();
        dissolve.clips[1].transition_duration = 0.5;
        dissolve.sources = vec![VideoSource {
            id: "blue".into(),
            path: blue.to_string_lossy().into_owned(),
        }];
        dissolve.duration = Some(1.5);
        let blended = folder.path().join("dissolve.mov");
        export_edit(&dissolve, blended.to_str().unwrap(), None, 0.0, 1.5, false).unwrap();
        let frame = Command::new("ffmpeg")
            .args(["-v", "error", "-ss", "0.76", "-i"])
            .arg(&blended)
            .args([
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(frame.status.success());
        let rgb = &frame.stdout[3000..3003];
        assert!(
            (100..=150).contains(&rgb[0]) && rgb[1] < 10 && (110..=155).contains(&rgb[2]),
            "dissolve pixel {rgb:?}"
        );
        // Strict Apple rejects an unsupported effect, without producing a file.
        edit.clips[1].transition = "unknown-effect".into();
        edit.clips[1].start_time = 0.6;
        edit.clips[1].transition_duration = 0.2;
        let rejected = folder.path().join("rejected.mov");
        assert!(export_edit(&edit, rejected.to_str().unwrap(), None, 0.0, 1.4, false).is_err());
        assert!(!rejected.exists());
        edit.clips = vec![clip(0.0, 1.0)];
        edit.duration = Some(1.0);
        edit.backend = Some("ffmpeg".into());
        for format in ["vp9", "av1"] {
            edit.output_format = Some(format.into());
            let output = folder.path().join(format!("{format}.webm"));
            export_edit(
                &edit,
                output.to_str().unwrap(),
                Some(mix.to_str().unwrap()),
                0.0,
                1.0,
                false,
            )
            .unwrap();
            let probe = Command::new("ffprobe")
                .args(["-v", "error", "-show_streams", "-of", "json"])
                .arg(output)
                .output()
                .unwrap();
            assert!(probe.status.success());
            let value: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
            let streams = value["streams"].as_array().unwrap();
            assert!(streams.iter().any(|s| s["codec_name"] == format));
            assert!(streams.iter().any(|s| s["codec_name"] == "opus"));
        }
    }
    #[test]
    #[cfg(target_os = "macos")]
    #[ignore = "Requires Apple media and FFmpeg reference decoding"]
    fn apple_all_transitions_preserve_endpoints_and_render_overlap() {
        use std::process::Command;
        let folder = tempfile::tempdir().unwrap();
        let a = folder.path().join("a.mp4");
        let b = folder.path().join("b.mp4");
        for (path, colour, box_colour) in [(&a, "red", "green"), (&b, "blue", "white")] {
            assert!(Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color=c={colour}:s=128x72:r=25:d=2"),
                    "-vf",
                    &format!("drawbox=x=0:y=0:w=64:h=36:color={box_colour}:t=fill"),
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p"
                ])
                .arg(path)
                .status()
                .unwrap()
                .success());
        }
        let frame = |path: &Path, time: &str| {
            let output = Command::new("ffmpeg")
                .args(["-v", "error", "-ss", time, "-i"])
                .arg(path)
                .args([
                    "-frames:v",
                    "1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(output.status.success());
            assert_eq!(output.stdout.len(), 128 * 72 * 3);
            output.stdout
        };
        let reference_a = frame(&a, "0.2");
        let reference_b = frame(&b, "0.2");
        let error = |a: &[u8], b: &[u8]| {
            a.iter()
                .zip(b)
                .map(|(a, b)| (*a as f64 - *b as f64).abs())
                .sum::<f64>()
                / a.len() as f64
        };
        for kind in TRANSITIONS.iter().copied().filter(|kind| *kind != "cut") {
            let mut first = clip(0.0, 1.6);
            first.id = "a".into();
            let mut second = clip(0.8, 1.6);
            second.id = "b".into();
            second.source_id = Some("b".into());
            second.transition = kind.into();
            second.transition_duration = 0.8;
            let edit = VideoEdit {
                graphics: vec![],
                captions: None,
                tracks: Vec::new(),
                width: None,
                height: None,
                backend: Some("apple".into()),
                output_format: Some("mp4".into()),
                export_preset: None,
                audio: None,
                path: a.to_string_lossy().into_owned(),
                sources: vec![VideoSource {
                    id: "b".into(),
                    path: b.to_string_lossy().into_owned(),
                }],
                frame_rate: Some(25.0),
                duration: Some(2.4),
                clips: vec![first, second],
            };
            let output = folder.path().join(format!("{kind}.mp4"));
            export_edit(&edit, output.to_str().unwrap(), None, 0.0, 2.4, false)
                .unwrap_or_else(|e| panic!("{kind}: {e}"));
            assert!(
                error(&frame(&output, "0.4"), &reference_a) < 4.0,
                "{kind}: outgoing endpoint"
            );
            assert!(
                error(&frame(&output, "2.0"), &reference_b) < 4.0,
                "{kind}: incoming endpoint"
            );
            let middle = frame(&output, "1.2");
            assert!(
                error(&middle, &reference_a) > 10.0,
                "{kind}: effect missing"
            );
            assert!(error(&middle, &reference_b) > 5.0, "{kind}: effect missing");
            if kind == "fadeblack" {
                assert!(middle.iter().all(|v| *v < 8), "dip must reach black");
            }
            if kind == "fadewhite" {
                assert!(middle.iter().all(|v| *v > 245), "dip must reach white");
            }
            // Direction checks use a source-independent lower half of the picture.
            let pixel = |x: usize| &middle[(54 * 128 + x) * 3..(54 * 128 + x) * 3 + 3];
            if kind == "wipeleft" || kind == "slideleft" {
                assert!(
                    pixel(16)[0] > 200 && pixel(112)[2] > 200,
                    "{kind}: wrong direction"
                );
            }
            if kind == "wiperight" || kind == "slideright" {
                assert!(
                    pixel(16)[2] > 200 && pixel(112)[0] > 200,
                    "{kind}: wrong direction"
                );
            }
            let vertical_pixel = |y: usize| &middle[(y * 128 + 112) * 3..(y * 128 + 112) * 3 + 3];
            if kind == "wipeup" || kind == "slideup" {
                assert!(
                    vertical_pixel(18)[0] > 200 && vertical_pixel(54)[2] > 200,
                    "{kind}: wrong direction"
                );
            }
            if kind == "wipedown" || kind == "slidedown" {
                assert!(
                    vertical_pixel(18)[2] > 200 && vertical_pixel(54)[0] > 200,
                    "{kind}: wrong direction"
                );
            }
        }
    }
}
