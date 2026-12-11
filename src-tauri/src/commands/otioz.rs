//! Raw, acknowledged desktop transfers. The save picker grants the destination
//! once. The webview never receives or supplies the staging filename.
use crispaudio_aaf::package::otioz::{Format, Queue, BLOCK};
use std::{io, path::PathBuf};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, Runtime, State, WebviewWindow,
};

pub type Transfers = Queue;
const SAVE: &str = "otio.otiozSaveError";

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| SAVE)?
        .map_err(|error| {
            match error.kind() {
                io::ErrorKind::AlreadyExists => "otio.aafExists",
                io::ErrorKind::StorageFull => "otio.otiozSpace",
                _ => SAVE,
            }
            .to_owned()
        })
}

#[tauri::command]
pub async fn otioz_begin<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    output: String,
    size: u64,
) -> Result<String, String> {
    begin(window, transfers, output, size, Format::Otioz).await
}

#[tauri::command]
pub async fn wav_begin<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    output: String,
    size: u64,
) -> Result<String, String> {
    begin(window, transfers, output, size, Format::Wav).await
}

async fn begin<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    output: String,
    size: u64,
    format: Format,
) -> Result<String, String> {
    let reservation = transfers.reserve(window.label()).map_err(|_| SAVE)?;
    let token = blocking(move || {
        let output = PathBuf::from(output);
        let private = crispaudio_media::export_staging::uses_private_directory(&output);
        reservation.open_as(output, size, private, format)
    })
    .await?;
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
pub async fn otioz_write<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    request: Request<'_>,
) -> Result<(), String> {
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or(SAVE)
    };
    let token = header("x-otioz-token")?.to_owned();
    let invalid = || {
        transfers.cancel(window.label(), &token);
        SAVE
    };
    let kind = header("x-otioz-kind").map_err(|_| invalid())?.to_owned();
    let offset = header("x-otioz-offset")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or_else(invalid)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid().into());
    };
    if bytes.is_empty() || bytes.len() > BLOCK {
        return Err(invalid().into());
    }
    let bytes = bytes.clone();
    let owner = window.label().to_owned();
    let jobs = transfers.inner().clone();
    blocking(move || jobs.write(&owner, &token, &kind, offset, &bytes)).await
}

#[tauri::command]
pub async fn otioz_publish<R: Runtime>(
    window: WebviewWindow<R>,
    transfers: State<'_, Transfers>,
    token: String,
) -> Result<(), String> {
    let jobs = transfers.inner().clone();
    let owner = window.label().to_owned();
    blocking(move || jobs.publish(&owner, &token)).await
}

#[tauri::command]
pub async fn otioz_cancel<R: Runtime>(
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
        cmd: &str,
        body: InvokeBody,
        transfer: Option<(&str, &str, u64)>,
    ) -> Result<Value, Value> {
        let mut request = InvokeRequest {
            cmd: cmd.into(),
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
        if let Some((token, kind, offset)) = transfer {
            request
                .headers
                .insert("x-otioz-token", token.parse().unwrap());
            request
                .headers
                .insert("x-otioz-kind", kind.parse().unwrap());
            request
                .headers
                .insert("x-otioz-offset", offset.to_string().parse().unwrap());
        }
        get_ipc_response(window, request).map(|reply| reply.deserialize::<Value>().unwrap())
    }

    fn desktop() -> tauri::App<MockRuntime> {
        mock_builder()
            .manage(Transfers::default())
            .invoke_handler(tauri::generate_handler![
                super::otioz_begin,
                super::wav_begin,
                super::otioz_write,
                super::otioz_cancel,
                super::otioz_publish
            ])
            .build(mock_context(noop_assets()))
            .unwrap()
    }

    #[test]
    fn raw_upload_is_scoped_to_the_initiating_window_and_revocable() {
        let app = desktop();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let peer = WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let output =
            std::env::temp_dir().join(format!("crispaudio-{}-test.otioz", std::process::id()));
        let value = call(
            &main,
            "otioz_begin",
            InvokeBody::Json(json!({"output":output,"size":512})),
            None,
        )
        .unwrap();
        let token = value.as_str().unwrap();
        let mut header = vec![0; 30];
        header[..5].copy_from_slice(b"PK\x03\x04\x0a");
        header[12] = 33;
        header[18] = 5;
        header[22] = 5;
        header[26] = 11;
        header.extend(b"version.txt");
        let first = Some((token, "header", 0));
        assert!(call(&peer, "otioz_write", InvokeBody::Raw(header.clone()), first).is_err());
        call(&main, "otioz_write", InvokeBody::Raw(header), first).unwrap();
        call(
            &main,
            "otioz_write",
            InvokeBody::Raw(b"1.0.0".to_vec()),
            Some((token, "data", 41)),
        )
        .unwrap();
        call(
            &main,
            "otioz_write",
            InvokeBody::Raw(0x133b6236u32.to_le_bytes().to_vec()),
            Some((token, "crc", 14)),
        )
        .unwrap();
        let args = || InvokeBody::Json(json!({"token": token}));
        call(&main, "otioz_cancel", args(), None).unwrap();
        assert!(call(&main, "otioz_publish", args(), None).is_err());
        assert!(!output.exists());
    }

    #[test]
    fn wav_upload_discards_invalid_transfers_then_publishes_only_once() {
        let app = desktop();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let output =
            std::env::temp_dir().join(format!("crispaudio-{}-mix.wav", std::process::id()));
        let wav = b"RIFF8\0\0\0WAVEfmt \x10\0\0\0\x03\0\x02\0\x80\xbb\0\0\0\xdc\x05\0\x08\0\x20\0fact\x04\0\0\0\x01\0\0\0data\x08\0\0\0\0\0\0?\0\0\0\xbf";
        let open = || {
            call(
                &main,
                "wav_begin",
                InvokeBody::Json(json!({"output":output,"size":wav.len()})),
                None,
            )
            .unwrap()
        };
        let write = |token: &Value, bytes| {
            call(
                &main,
                "otioz_write",
                InvokeBody::Raw(bytes),
                Some((token.as_str().unwrap(), "wav", 0)),
            )
        };
        assert!(write(&open(), vec![]).is_err());
        assert!(write(&open(), vec![0; wav.len()]).is_err());
        let token = open();
        write(&token, wav.to_vec()).unwrap();
        assert!(!output.exists());
        let publish = || {
            call(
                &main,
                "otioz_publish",
                InvokeBody::Json(json!({"token": token})),
                None,
            )
        };
        publish().unwrap();
        assert!(publish().is_err());
        assert_eq!(std::fs::read(&output).unwrap(), wav);
        std::fs::remove_file(output).unwrap();
    }
}
