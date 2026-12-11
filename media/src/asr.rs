//! Desktop CrispASR adapter. Runs a user-installed permissively licensed engine;
//! model files stay external. No shell invocation and no estimated word timings.
//! AsrOptions also drives the GUI's transcription bridge: the caller supplies
//! already-decoded PCM, this module writes a temporary WAV and runs the same CLI.
use crate::{audio_mix, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::{Path, PathBuf}, process::Command};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrOptions {
    pub executable: String,
    /// A path, a registry alias (`auto`, `auto:q4_k`) or a GGUF filename.
    pub model: String,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_aligner")]
    pub aligner: String,
    /// CrispASR backend name, e.g. `cohere_v2`, `parakeet` or `whisper`.
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub model_quant: Option<String>,
    /// Arbitrary HuggingFace repo, optionally `OWNER/REPO:FILE`; implies download.
    #[serde(default)]
    pub hf_repo: Option<String>,
    #[serde(default)]
    pub cache_dir: Option<String>,
    #[serde(default = "default_true")]
    pub auto_download: bool,
    #[serde(default = "default_true")]
    pub require_words: bool,
    #[serde(default)]
    pub vad: bool,
    #[serde(default)]
    pub diarize: bool,
    #[serde(default)]
    pub diarize_method: Option<String>,
    #[serde(default)]
    pub diarize_embedder: Option<String>,
    #[serde(default)]
    pub diarize_num_speakers: Option<u32>,
    #[serde(default)]
    pub transcript_mode: Option<String>,
    #[serde(default = "default_threads")]
    pub threads: u32,
}
fn default_language() -> String {
    "de".into()
}
fn default_aligner() -> String {
    "auto".into()
}
fn default_true() -> bool {
    true
}
fn default_threads() -> u32 {
    4
}

impl Default for AsrOptions {
    fn default() -> Self {
        Self {
            executable: String::new(),
            model: "auto".into(),
            language: default_language(),
            aligner: default_aligner(),
            backend: None,
            model_quant: None,
            hf_repo: None,
            cache_dir: None,
            auto_download: true,
            require_words: true,
            vad: false,
            diarize: false,
            diarize_method: None,
            diarize_embedder: None,
            diarize_num_speakers: None,
            transcript_mode: None,
            threads: default_threads(),
        }
    }
}

fn valid_language(value: &str) -> bool {
    !value.is_empty() && value.chars().all(|c| c.is_ascii_alphabetic() || c == '-')
}

fn args(wav: &str, output: &str, options: &AsrOptions) -> Result<Vec<String>> {
    if options.executable.trim().is_empty() || !Path::new(&options.executable).is_file() {
        return Err("Choose the CrispASR executable".into());
    }
    if options.model.trim().is_empty() {
        return Err("Choose an ASR model or `auto`".into());
    }
    if !valid_language(&options.language) {
        return Err("Invalid language code".into());
    }
    if options.aligner != "auto"
        && !options.aligner.starts_with("wav2vec2-aligner-")
        && !Path::new(&options.aligner).is_file()
    {
        return Err("Choose a local forced aligner, or auto".into());
    }
    if options
        .threads
        .checked_sub(1)
        .is_none_or(|threads| threads > 63)
    {
        return Err("ASR threads must be 1–64".into());
    }
    let mut out = vec![
        "-m".into(),
        options.model.clone(),
        "-f".into(),
        wav.into(),
        "-l".into(),
        options.language.clone(),
        "-ojf".into(),
        "-of".into(),
        output.into(),
        "-t".into(),
        options.threads.to_string(),
        "--chunk-seconds".into(),
        "15".into(),
    ];
    if options.auto_download || options.model == "auto" || options.hf_repo.is_some() {
        out.push("--auto-download".into());
    }
    if options.require_words {
        out.push("--require-word-timestamps".into());
    }
    if let Some(backend) = options.backend.as_deref().filter(|v| !v.is_empty()) {
        out.extend(["--backend".into(), backend.into()]);
    }
    if let Some(quant) = options.model_quant.as_deref().filter(|v| !v.is_empty()) {
        out.extend(["--model-quant".into(), quant.into()]);
    }
    if let Some(repo) = options.hf_repo.as_deref().filter(|v| !v.is_empty()) {
        out.extend(["--hf-repo".into(), repo.into()]);
    }
    if let Some(dir) = options.cache_dir.as_deref().filter(|v| !v.is_empty()) {
        out.extend(["--cache-dir".into(), dir.into()]);
    }
    if options.vad {
        out.push("--vad".into());
    }
    if options.diarize {
        let method = options
            .diarize_method
            .as_deref()
            .filter(|v| !v.is_empty())
            .unwrap_or("foxnose");
        out.extend(["--diarize".into(), "--diarize-method".into(), method.into()]);
        if method == "foxnose" {
            out.extend([
                "--diarize-embedder".into(),
                options
                    .diarize_embedder
                    .clone()
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| "auto".into()),
            ]);
        } else if method == "pyannote" {
            out.extend(["--sherpa-segment-model".into(), "auto".into()]);
        }
        if let Some(count) = options.diarize_num_speakers.filter(|n| *n > 0) {
            out.extend(["--diarize-num-speakers".into(), count.to_string()]);
        }
    }
    if let Some(mode) = options.transcript_mode.as_deref().filter(|v| !v.is_empty()) {
        out.extend(["--transcript-mode".into(), mode.into()]);
    }
    if options.aligner != "auto" {
        out.extend([
            "-am".into(),
            options.aligner.clone(),
            "--force-aligner".into(),
        ]);
    }
    Ok(out)
}

fn run_command(wav: &str, options: &AsrOptions) -> Result<Value> {
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let prefix = folder.path().join("transcript");
    let result = crate::run_command(Command::new(&options.executable).args(args(
        wav,
        prefix.to_str().ok_or("Invalid transcript path")?,
        options,
    )?))?;
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(4000)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(format!("CrispASR failed: {tail}"));
    }
    let json = prefix.with_extension("json");
    let meta = std::fs::metadata(&json)
        .map_err(|e| format!("CrispASR produced no word-timed JSON: {e}"))?;
    if meta.len() > 64 * 1024 * 1024 {
        return Err("Transcript exceeds 64 MiB".into());
    }
    let bytes = std::fs::read(&json).map_err(|e| e.to_string())?;
    let raw: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let segments = raw
        .get("transcription")
        .and_then(Value::as_array)
        .ok_or("CrispASR returned invalid transcript JSON")?;
    if segments.is_empty() {
        return Err("CrispASR found no speech".into());
    }
    if options.require_words
        && segments.iter().any(|segment| {
            segment["text"]
                .as_str()
                .is_some_and(|text| !text.trim().is_empty())
                && !segment["words"].as_array().is_some_and(|w| !w.is_empty())
        })
    {
        return Err("CrispASR returned text without aligned words".into());
    }
    Ok(raw)
}

fn clock(value: &str) -> Option<f64> {
    let parts: Vec<&str> = value.trim().split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let seconds: f64 = parts[2].replace(',', ".").parse().ok()?;
    Some(parts[0].parse::<f64>().ok()? * 3600.0 + parts[1].parse::<f64>().ok()? * 60.0 + seconds)
}

fn time(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_str().and_then(clock))
}

fn bounds(value: &Value) -> Option<(f64, f64)> {
    if let Some(offsets) = value.get("offsets") {
        if let (Some(from), Some(to)) = (
            offsets.get("from").and_then(time),
            offsets.get("to").and_then(time),
        ) {
            return Some((from / 1000.0, to / 1000.0));
        }
    }
    if let (Some(from), Some(to)) = (
        value
            .get("startTime")
            .and_then(time)
            .or_else(|| value.get("start").and_then(time)),
        value
            .get("endTime")
            .and_then(time)
            .or_else(|| value.get("end").and_then(time)),
    ) {
        return Some((from, to));
    }
    let timestamps = value.get("timestamps")?;
    Some((
        timestamps.get("from").and_then(time)?,
        timestamps.get("to").and_then(time)?,
    ))
}

fn word_bounds(value: &Value) -> Option<(f64, f64)> {
    if let Some(offsets) = value.get("offsets") {
        if let (Some(from), Some(to)) = (
            offsets.get("from").and_then(time),
            offsets.get("to").and_then(time),
        ) {
            return Some((from / 1000.0, to / 1000.0));
        }
    }
    if let (Some(t0), Some(t1)) = (
        value.get("t0").and_then(time),
        value.get("t1").and_then(time),
    ) {
        return Some((t0 / 100.0, t1 / 100.0));
    }
    bounds(value)
}

/// Stable CrispAudio transcript shape. The raw CrispASR object is retained for
/// provenance, while `segments` feeds the GUI importer and CLI consumers.
fn normalize(raw: &Value, offset: f64, options: &AsrOptions) -> Value {
    let segments: Vec<Value> = raw["transcription"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|segment| {
            let (start, end) = bounds(segment)?;
            let text = segment["text"].as_str().unwrap_or("").trim().to_owned();
            let speaker = segment["speaker"]
                .as_str()
                .or_else(|| segment["speaker_label"].as_str())
                .or_else(|| segment["speaker_id"].as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let words: Vec<Value> = segment["words"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|word| {
                    let (word_start, word_end) = word_bounds(word)?;
                    let text = word["text"]
                        .as_str()
                        .or_else(|| word["word"].as_str())?
                        .trim();
                    if text.is_empty() {
                        return None;
                    }
                    Some(serde_json::json!({
                        "word": text,
                        "startTime": word_start,
                        "endTime": word_end,
                        "confidence": word.get("p").and_then(Value::as_f64),
                    }))
                })
                .collect();
            let mut out = serde_json::json!({
                "startTime": start,
                "endTime": end,
                "text": text,
                "words": words,
            });
            if let Some(speaker) = speaker {
                out["speaker"] = Value::String(speaker.to_owned());
            }
            Some(out)
        })
        .collect();
    serde_json::json!({
        "format": "crispaudio-transcript",
        "version": 1,
        "language": options.language,
        "backend": options.backend,
        "model": options.model,
        "crispaudioOffset": offset,
        "segments": segments,
        "crispasr": raw,
    })
}

pub fn transcribe_wav(wav: &str, options: &AsrOptions) -> Result<Value> {
    let raw = run_command(wav, options)?;
    Ok(normalize(&raw, 0.0, options))
}

/// Transcribe already-decoded PCM. The GUI sends raw planar f32, so no media
/// file or project needs to exist on disk.
pub fn transcribe_audio(audio: &crate::crispasr::Audio, options: &AsrOptions) -> Result<Value> {
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wav = folder.path().join("speech.wav");
    crate::crispasr::write_audio(&wav, audio)?;
    transcribe_wav(wav.to_str().ok_or("Invalid temporary path")?, options)
}

/// Concatenate chunk WAVs (already on one clock) and transcribe them. The GUI
/// writes bounded chunks so a long recording never crosses one IPC request.
pub fn transcribe_paths(paths: &[PathBuf], options: &AsrOptions) -> Result<Value> {
    if paths.is_empty() {
        return Err("No ASR audio chunks".into());
    }
    if paths.len() == 1 {
        return transcribe_wav(paths[0].to_str().ok_or("Invalid ASR path")?, options);
    }
    for path in paths {
        if !path.is_file() {
            return Err(format!("Missing ASR chunk {}", path.display()));
        }
    }
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let list = folder.path().join("chunks.txt");
    let mut text = String::new();
    for path in paths {
        text.push_str(&format!("file '{}'\n", path.to_string_lossy().replace('\'', "'\\''")));
    }
    std::fs::write(&list, text).map_err(|e| e.to_string())?;
    let wav = folder.path().join("speech.wav");
    let mut command = Command::new(crate::tool("ffmpeg"));
    command.args([
        "-v",
        "error",
        "-nostdin",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        list.to_str().ok_or("Invalid concat path")?,
        "-c:a",
        "pcm_s16le",
        "-y",
        wav.to_str().ok_or("Invalid temporary path")?,
    ]);
    let result = crate::run_command(&mut command)?;
    if !result.status.success() {
        return Err(format!(
            "FFmpeg could not join ASR chunks: {}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    transcribe_wav(wav.to_str().unwrap(), options)
}

/// Extract a range from any media file to 16 kHz mono PCM WAV.
fn extract_audio(input: &str, output: &str, start: Option<f64>, end: Option<f64>) -> Result<()> {
    let info = crate::probe(input)?;
    let a = start.unwrap_or(0.0);
    let b = end.unwrap_or(info.duration);
    if !a.is_finite() || !b.is_finite() || a < 0.0 || b <= a || b > info.duration + 1e-6 {
        return Err("Invalid transcription range".into());
    }
    let mut command = Command::new(crate::tool("ffmpeg"));
    command.args([
        "-v",
        "error",
        "-nostdin",
        "-ss",
        &a.to_string(),
        "-t",
        &(b - a).to_string(),
        "-i",
        input,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-y",
        output,
    ]);
    let result = crate::run_command(&mut command)?;
    if !result.status.success() {
        return Err(format!(
            "FFmpeg could not decode the transcription input: {}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    Ok(())
}

fn to_speech_wav(input: &str, output: &str) -> Result<()> {
    let mut command = Command::new(crate::tool("ffmpeg"));
    command.args([
        "-v",
        "error",
        "-nostdin",
        "-i",
        input,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-y",
        output,
    ]);
    let result = crate::run_command(&mut command)?;
    if !result.status.success() {
        return Err(format!(
            "FFmpeg could not prepare the ASR input: {}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    Ok(())
}

/// Transcribe a media file or a .crispaudio project. Ranges are on the input
/// clock; returned word times stay on that same clock via `crispaudioOffset`.
pub fn transcribe_file(
    input: &str,
    output: &str,
    options: &AsrOptions,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<Value> {
    if Path::new(output).exists() {
        return Err("Output already exists; choose a new filename".into());
    }
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wav = folder.path().join("speech.wav");
    let wav = wav.to_str().ok_or("Invalid temporary path")?;
    let offset = start.unwrap_or(0.0);
    if input.ends_with(".crispaudio") {
        let mut document: Value =
            serde_json::from_slice(&std::fs::read(input).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        if start.is_some() || end.is_some() {
            let a = start.unwrap_or(0.0);
            let b = end.unwrap_or(
                document["project"]["duration"]
                    .as_f64()
                    .ok_or("Missing project duration")?,
            );
            document["renderRange"] = serde_json::json!({"start": a, "end": b});
        }
        let mix = folder.path().join("mix.wav");
        audio_mix::render_pcm(&document, mix.to_str().ok_or("Invalid temporary path")?, 16)?;
        to_speech_wav(mix.to_str().unwrap(), wav)?;
    } else {
        extract_audio(input, wav, start, end)?;
    }
    let raw = run_command(wav, options)?;
    let normalized = normalize(&raw, offset, options);
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|e| e.to_string())?;
    file.write_all(
        serde_json::to_string_pretty(&normalized)
            .unwrap()
            .as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    Ok(normalized)
}

/// Transcribe a media file without publishing a transcript file (GUI path).
pub fn transcribe_media(
    input: &str,
    options: &AsrOptions,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<Value> {
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let output = folder.path().join("transcript.json");
    transcribe_file(
        input,
        output.to_str().ok_or("Invalid temporary path")?,
        options,
        start,
        end,
    )
}

pub fn transcribe(document: &Value, options: &AsrOptions) -> Result<Value> {
    if cfg!(any(target_os = "ios", target_os = "android")) {
        return Err("CrispASR desktop integration is unavailable on mobile".into());
    }
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wav = folder.path().join("speech.wav");
    audio_mix::render_pcm(document, wav.to_str().ok_or("Invalid temporary path")?, 16)?;
    let speech = folder.path().join("speech16.wav");
    to_speech_wav(wav.to_str().unwrap(), speech.to_str().unwrap())?;
    let raw = run_command(speech.to_str().unwrap(), options)?;
    let offset = document["renderRange"]["start"].as_f64().unwrap_or(0.0);
    Ok(normalize(&raw, offset, options))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn asr_args_include_download_diarization_and_native_words() {
        let options = AsrOptions {
            executable: "/bin/echo".into(),
            model: "cohere-transcribe-2-nano-q4_k.gguf".into(),
            backend: Some("cohere_v2".into()),
            hf_repo: Some("cstr/cohere-transcribe-2.0-nano-GGUF".into()),
            cache_dir: Some("/Volumes/PortableSSD/models".into()),
            diarize: true,
            diarize_method: Some("foxnose".into()),
            ..AsrOptions::default()
        };
        let args = args("/tmp/in.wav", "/tmp/out", &options).unwrap();
        for expected in [
            "cohere_v2",
            "--auto-download",
            "--hf-repo",
            "--diarize-method",
            "foxnose",
            "--diarize-embedder",
            "--require-word-timestamps",
        ] {
            assert!(args.iter().any(|arg| arg == expected), "missing {expected}");
        }
    }
    #[test]
    fn transcript_normalization_keeps_words_and_speakers() {
        let raw = serde_json::json!({"transcription":[{
            "offsets":{"from":1000,"to":2000},
            "text":"Hallo Welt",
            "speaker":"S1",
            "words":[
                {"text":"Hallo","offsets":{"from":1000,"to":1400}},
                {"text":"Welt","offsets":{"from":1500,"to":2000}}
            ]
        }]});
        let out = normalize(&raw, 4.0, &AsrOptions::default());
        assert_eq!(out["crispaudioOffset"], 4.0);
        assert_eq!(out["segments"][0]["speaker"], "S1");
        assert_eq!(out["segments"][0]["words"][1]["startTime"], 1.5);
    }
}
