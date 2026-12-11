//! File selection, hashing and export run off the webview thread.
//! Save can consume a reviewed plan only once.
use crispaudio_aaf::package::{
    portable::{Documents, Queue, Review},
    SourceChanged,
};
use std::{io, sync::OnceLock};

fn jobs() -> &'static Queue {
    static JOBS: OnceLock<Queue> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

async fn run<T: Send + 'static>(
    fallback: &'static str,
    job: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    use io::ErrorKind;
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| fallback.to_string())?
        .map_err(|e| {
            match e.kind() {
                ErrorKind::AlreadyExists => "otio.aafExists",
                ErrorKind::StorageFull => "otio.aafSpace",
                ErrorKind::Interrupted => "otio.aafCancelled",
                _ if e.get_ref().is_some_and(|cause| cause.is::<SourceChanged>()) => {
                    "otio.aafChanged"
                }
                _ => fallback,
            }
            .to_string()
        })
}

#[tauri::command]
pub async fn preview_portable(
    request_id: String,
    documents: Documents,
    selected: Vec<String>,
    output: String,
) -> Result<Review, String> {
    run("otio.portableError", move || {
        jobs().collect(request_id, documents, selected, output.into())
    })
    .await
}

#[tauri::command]
pub async fn preview_relink(
    request_id: String,
    root: String,
    output: String,
) -> Result<Review, String> {
    run("otio.relinkError", move || {
        jobs().relink(request_id, root.into(), output.into())
    })
    .await
}

#[tauri::command]
pub async fn export_portable(token: String) -> Result<(), String> {
    run("otio.portableError", move || jobs().export(&token)).await
}

#[tauri::command]
pub fn cancel_portable(token: String) -> bool {
    jobs().cancel(&token)
}
