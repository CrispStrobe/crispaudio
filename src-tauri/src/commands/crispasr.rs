//! GUI bridge to the in-process CrispASR audio tasks. PCM travels as raw IPC
//! bytes (planar little-endian f32), never base64/JSON. Jobs are cancellable
//! through cancel_media_job between model chunks.
use crispaudio_media::{self as media, crispasr::Audio};
use serde::Deserialize;
use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::Manager;

/// 20 minutes of 48 kHz stereo f32 is ~461 MB; bound the request body.
const MAX_BODY: usize = 512 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    task: String,
    library: Option<String>,
    #[serde(default)]
    model: String,
    rate: u32,
    channels: usize,
    job_id: Option<String>,
    #[serde(default)]
    vad: media::crispasr::VadOptions,
    #[serde(default)]
    asr: Option<media::asr::AsrOptions>,
    #[serde(default)]
    index: Option<u32>,
    #[serde(default)]
    work_dir: Option<String>,
}

fn header(request: &Request<'_>) -> Result<Header, String> {
    let raw = request
        .headers()
        .get("x-crispasr")
        .and_then(|v| v.to_str().ok())
        .ok_or("Missing CrispASR request header")?;
    serde_json::from_str(raw).map_err(|e| e.to_string())
}

fn audio(request: &Request<'_>, header: &Header) -> Result<Audio, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw PCM".into());
    };
    if bytes.len() > MAX_BODY || bytes.len() % 4 != 0 || header.channels == 0 || header.channels > 2
    {
        return Err("Invalid CrispASR PCM request".into());
    }
    let samples = bytes.len() / 4;
    if samples % header.channels != 0 {
        return Err("PCM length does not match its channel count".into());
    }
    let frames = samples / header.channels;
    let values: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect();
    Ok(Audio {
        rate: header.rate,
        channels: values.chunks_exact(frames).map(<[f32]>::to_vec).collect(),
    })
}

fn path(value: &Option<String>) -> Option<&std::path::Path> {
    value
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(std::path::Path::new)
}

#[tauri::command]
pub async fn crispasr_status(
    library: Option<String>,
) -> Result<media::crispasr::LibraryStatus, String> {
    tauri::async_runtime::spawn_blocking(move || media::crispasr::library_status(path(&library)))
        .await
        .map_err(|e| e.to_string())
}

/// Audio-producing tasks. Response: u32 stem count, then per stem
/// u32 name length, UTF-8 name, u32 channels, u32 frames, planar f32 PCM.
#[tauri::command]
pub async fn crispasr_process(request: Request<'_>) -> Result<Response, String> {
    let header = header(&request)?;
    let input = audio(&request, &header)?;
    tauri::async_runtime::spawn_blocking(move || {
        media::jobs::run(header.job_id.clone(), || {
            let library = path(&header.library);
            let model = std::path::Path::new(&header.model);
            let stems: Vec<(String, Audio)> = match header.task.as_str() {
                "separate" => media::crispasr::separate(library, model, &input)?
                    .into_iter()
                    .map(|s| (s.name, s.audio))
                    .collect(),
                "speech" => vec![(
                    "speech".into(),
                    media::crispasr::regenerate_speech(library, model, &input)?,
                )],
                _ => return Err("Unknown CrispASR audio task".into()),
            };
            let mut out = Vec::new();
            out.extend((stems.len() as u32).to_le_bytes());
            for (name, audio) in stems {
                out.extend((name.len() as u32).to_le_bytes());
                out.extend(name.as_bytes());
                out.extend((audio.channels.len() as u32).to_le_bytes());
                out.extend((audio.frames() as u32).to_le_bytes());
                for channel in &audio.channels {
                    for value in channel {
                        out.extend(value.to_le_bytes());
                    }
                }
            }
            Ok(Response::new(out))
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn asr_job_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 64
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Invalid ASR job id".into());
    }
    Ok(())
}

fn asr_folder(
    app: &tauri::AppHandle,
    job_id: &str,
    work_dir: Option<&str>,
) -> Result<PathBuf, String> {
    asr_job_id(job_id)?;
    let base = match work_dir.filter(|path| !path.is_empty()) {
        Some(path) => {
            let path = PathBuf::from(path);
            if !path.is_dir() {
                return Err("ASR work folder must already exist".into());
            }
            path.join("crispaudio-asr")
        }
        None => app
            .path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("asr"),
    };
    let folder = base.join(job_id);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    Ok(folder)
}

/// Append one bounded PCM chunk to a disk-backed ASR session. The GUI sends
/// chunks so even a multi-hour recording never crosses one IPC request.
#[tauri::command]
pub async fn crispasr_asr_chunk(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<(), String> {
    let header = header(&request)?;
    let input = audio(&request, &header)?;
    let job_id = header.job_id.ok_or("Missing ASR job id")?;
    let index = header.index.ok_or("Missing ASR chunk index")?;
    let folder = asr_folder(&app, &job_id, header.work_dir.as_deref())?;
    let path = folder.join(format!("chunk-{index:05}.wav"));
    media::crispasr::write_audio(&path, &input)
}

/// Join the chunk WAVs and run CrispASR. Runs as a cancellable media job.
#[tauri::command]
pub async fn crispasr_asr_finish(
    app: tauri::AppHandle,
    job_id: String,
    asr: media::asr::AsrOptions,
    chunks: u32,
    rate: u32,
    work_dir: Option<String>,
) -> Result<serde_json::Value, String> {
    let _ = rate;
    if chunks == 0 || chunks > 10_000 {
        return Err("Invalid ASR chunk count".into());
    }
    let folder = asr_folder(&app, &job_id, work_dir.as_deref())?;
    let paths: Vec<PathBuf> = (0..chunks)
        .map(|index| folder.join(format!("chunk-{index:05}.wav")))
        .collect();
    if let Some(missing) = paths.iter().find(|path| !path.is_file()) {
        return Err(format!("Missing ASR chunk {}", missing.display()));
    }
    let cleanup = folder.clone();
    let job = job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        media::jobs::run(Some(job), || media::asr::transcribe_paths(&paths, &asr))
    })
    .await
    .map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(cleanup);
    result
}

#[tauri::command]
pub async fn crispasr_asr_cancel(
    app: tauri::AppHandle,
    job_id: String,
    work_dir: Option<String>,
) -> Result<(), String> {
    let folder = asr_folder(&app, &job_id, work_dir.as_deref())?;
    let _ = std::fs::remove_dir_all(folder);
    Ok(())
}

/// Analysis tasks returning JSON: speech regions/pauses or a beat grid.
#[tauri::command]
pub async fn crispasr_analyze(request: Request<'_>) -> Result<serde_json::Value, String> {
    let header = header(&request)?;
    let input = audio(&request, &header)?;
    tauri::async_runtime::spawn_blocking(move || {
        media::jobs::run(header.job_id.clone(), || {
            let library = path(&header.library);
            let model = std::path::Path::new(&header.model);
            match header.task.as_str() {
                "regions" => {
                    let regions =
                        media::crispasr::speech_regions(library, model, &input, &header.vad)?;
                    Ok(serde_json::json!({"regions":regions}))
                }
                "beats" => serde_json::to_value(media::crispasr::beats(library, model, &input)?)
                    .map_err(|e| e.to_string()),
                "transcribe" => {
                    let options = header.asr.ok_or("Missing ASR options")?;
                    media::asr::transcribe_audio(&input, &options)
                }
                _ => Err("Unknown CrispASR analysis task".into()),
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Transcribe a linked media file directly, for file-backed long sources.
#[tauri::command]
pub async fn crispasr_transcribe_path(
    path: String,
    start: Option<f64>,
    end: Option<f64>,
    asr: media::asr::AsrOptions,
    job_id: Option<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        media::jobs::run(job_id, || media::asr::transcribe_media(&path, &asr, start, end))
    })
    .await
    .map_err(|e| e.to_string())?
}
