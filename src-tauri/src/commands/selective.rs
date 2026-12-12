//! One revocable upload per desktop app, scoped to the initiating window.
use crispaudio_aaf::{
    package::selective::{Format, Portable, Queue, Reservation, WaveSpec, BLOCK},
    Edit,
};
use std::io;
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, Runtime, State, WebviewWindow,
};

pub type Transfers = Queue;
const SAVE: &str = "otio.aafRenderError";

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| SAVE)?
        .map_err(|error| {
            match error.kind() {
                io::ErrorKind::AlreadyExists => "otio.aafExists",
                io::ErrorKind::StorageFull => "otio.aafSpace",
                io::ErrorKind::Interrupted => "otio.aafCancelled",
                _ => SAVE,
            }
            .to_owned()
        })
}

#[tauri::command]
pub async fn begin_selective_aaf<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    edit: Edit,
    originals: Edit,
    history: String,
    output: String,
) -> Result<String, String> {
    begin(window, transfers, move |job| {
        job.open(output.into(), edit, originals, history)
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn begin_selective_portable<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    format: Format,
    timeline: String,
    originals: String,
    history: String,
    waves: Vec<WaveSpec>,
    output: String,
) -> Result<String, String> {
    let documents = Portable {
        format,
        timeline,
        originals,
        history,
        waves,
    };
    begin(window, transfers, move |job| {
        job.open_portable(output.into(), documents)
    })
    .await
}

async fn begin<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    open: impl FnOnce(Reservation) -> io::Result<String> + Send + 'static,
) -> Result<String, String> {
    let job = transfers.reserve(window.label()).map_err(|_| SAVE)?;
    let token = blocking(move || open(job)).await?;
    if window
        .app_handle()
        .get_webview_window(window.label())
        .is_none()
    {
        transfers.cancel(window.label(), &token);
        return Err(SAVE.into());
    }
    Ok(token)
}

#[tauri::command]
pub async fn write_selective_aaf<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    request: Request<'_>,
) -> Result<(), String> {
    let header = |key: &str| request.headers().get(key).and_then(|v| v.to_str().ok());
    let token = header("x-token").ok_or(SAVE)?.to_owned();
    let invalid = || {
        transfers.cancel(window.label(), &token);
        SAVE
    };
    let file = header("x-file")
        .and_then(|s| s.parse::<usize>().ok())
        .ok_or_else(invalid)?;
    let offset = header("x-offset")
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or_else(invalid)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid().into());
    };
    if !(1..=BLOCK).contains(&bytes.len()) {
        return Err(invalid().into());
    }
    let bytes = bytes.clone();
    let owner = window.label().to_owned();
    let jobs = transfers.inner().clone();
    blocking(move || jobs.write(&owner, &token, file, offset, &bytes)).await
}

#[tauri::command]
pub async fn finish_selective_aaf<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    token: String,
) -> Result<(), String> {
    let jobs = transfers.inner().clone();
    let owner = window.label().to_owned();
    blocking(move || jobs.publish(&owner, &token)).await
}

#[tauri::command]
pub async fn cancel_selective_aaf<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    token: String,
) -> Result<(), String> {
    let jobs = transfers.inner().clone();
    let owner = window.label().to_owned();
    blocking(move || {
        jobs.cancel(&owner, &token);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use tauri::{
        ipc::CallbackFn,
        test::{
            get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
        },
        webview::InvokeRequest,
        WebviewWindowBuilder,
    };

    fn call(
        window: &WebviewWindow<MockRuntime>,
        command: &str,
        body: InvokeBody,
        block: Option<(&str, &str)>,
    ) -> Result<Value, Value> {
        let mut request = InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body,
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        if let Some((token, file)) = block {
            request.headers.insert("x-token", token.parse().unwrap());
            request.headers.insert("x-file", file.parse().unwrap());
            request.headers.insert("x-offset", "0".parse().unwrap());
        }
        get_ipc_response(window, request).map(|reply| reply.deserialize::<Value>().unwrap())
    }

    #[test]
    fn two_graphs_and_raw_pcm_are_one_window_scoped_transfer() {
        let app = mock_builder()
            .manage(Transfers::default())
            .invoke_handler(tauri::generate_handler![
                super::begin_selective_aaf,
                super::begin_selective_portable,
                super::write_selective_aaf,
                super::finish_selective_aaf,
                super::cancel_selective_aaf
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let peer = WebviewWindowBuilder::new(&app, "peer", Default::default())
            .build()
            .unwrap();
        let output =
            std::env::temp_dir().join(format!("crispaudio-selective-{}", std::process::id()));
        let graph = |file: &str| {
            json!({
                "name":"Test", "clock":null,
                "sources":[{"name":"Source","url":file,"rate":48000,"channels":1,"frames":1,"reel":"","clock":null}],
                "tracks":[{"name":"Speech","rate":48000,"length":1,
                    "clips":[{"name":"Clip","source":0,"start":0,"offset":0,"length":1}]}]
            })
        };
        let history = json!({"version":1,"sampleRate":48000,"items":[
            {"file":"media/0002.wav","mode":"clip","start":0,"length":1,"tailFrames":0,
             "inputs":[{"clips":[{"file":"media/0001.wav","startTime":0,
                "duration":1.0/48000.0,"sourceOffset":0}]}]}
        ]})
        .to_string();
        let begin = || {
            call(
                &main,
                "begin_selective_aaf",
                InvokeBody::Json(json!({
                    "output":output,"edit":graph("media/0002.wav"),
                    "originals":graph("media/0001.wav"),"history":history
                })),
                None,
            )
            .unwrap()
        };
        let args = |token: &Value| InvokeBody::Json(json!({"token":token}));
        let pcm = || {
            InvokeBody::Raw(
            b"RIFF(\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0\xee\x02\0\x04\0\x20\0data\x04\0\0\0\0\0\0\x40".to_vec())
        };
        let first = begin();
        call(&main, "cancel_selective_aaf", args(&first), None).unwrap();
        assert!(call(&main, "finish_selective_aaf", args(&first), None).is_err());
        let invalid = begin();
        assert!(call(
            &main,
            "write_selective_aaf",
            pcm(),
            Some((invalid.as_str().unwrap(), "bad"))
        )
        .is_err());
        let token = begin();
        let id = token.as_str().unwrap();
        assert!(call(&peer, "write_selective_aaf", pcm(), Some((id, "1"))).is_err());
        for file in ["1", "2"] {
            call(&main, "write_selective_aaf", pcm(), Some((id, file))).unwrap();
        }
        assert!(!output.exists());
        call(&main, "finish_selective_aaf", args(&token), None).unwrap();
        assert!(output.join("Timeline.aaf").is_file());
        assert!(output.join("Originals.aaf").is_file());
        assert_eq!(
            std::fs::read_to_string(output.join("processing.json")).unwrap(),
            history
        );
        std::fs::remove_dir_all(&output).unwrap();

        // Portable documents and AAF share a single owner-scoped upload.
        let otio = |file: &str| {
            json!({
                "OTIO_SCHEMA":"Timeline.1",
                "tracks":{"OTIO_SCHEMA":"Stack.1","children":[
                    {"OTIO_SCHEMA":"Track.1","children":[
                        {"OTIO_SCHEMA":"Clip.1","media_reference":{
                            "OTIO_SCHEMA":"ExternalReference.1","target_url":file
                        }}
                    ]}
                ]}
            })
            .to_string()
        };
        let wave = json!({"rate":48000,"channels":1,"frames":1});
        let token = call(
            &main,
            "begin_selective_portable",
            InvokeBody::Json(json!({
                "output":output,"format":"otio","timeline":otio("media/0002.wav"),
                "originals":otio("media/0001.wav"),"history":history,"waves":[wave,wave]
            })),
            None,
        )
        .unwrap();
        let id = token.as_str().unwrap();
        assert!(call(&peer, "finish_selective_aaf", args(&token), None).is_err());
        for file in ["1", "2"] {
            call(&main, "write_selective_aaf", pcm(), Some((id, file))).unwrap();
        }
        call(&main, "finish_selective_aaf", args(&token), None).unwrap();
        assert_eq!(
            std::fs::read_to_string(output.join("Timeline.otio")).unwrap(),
            otio("media/0002.wav")
        );
        assert_eq!(
            std::fs::read_to_string(output.join("Originals.otio")).unwrap(),
            otio("media/0001.wav")
        );
        std::fs::remove_dir_all(output).unwrap();
    }
}
