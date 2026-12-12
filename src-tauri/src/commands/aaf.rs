//! Run compound-file work off the UI thread. AAF locators never become paths.
use crispaudio_aaf::{export, import, package, Edit};
use std::path::Path;

#[tauri::command]
pub async fn import_linked_aaf(path: String) -> Result<Edit, String> {
    tauri::async_runtime::spawn_blocking(move || import(Path::new(&path)))
        .await
        .map_err(|_| "otio.aafRead".to_string())?
        .map_err(|_| "otio.aafRead".to_string())
}

#[tauri::command]
pub async fn export_linked_aaf(
    edit: Edit,
    selected: Vec<String>,
    output: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || export(edit, &selected, Path::new(&output)))
        .await
        .map_err(|_| "otio.aafWrite".to_string())?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => "otio.aafExists".into(),
            _ => "otio.aafWrite".into(),
        })
}

fn extractions() -> &'static package::ExtractionQueue {
    static QUEUE: std::sync::OnceLock<package::ExtractionQueue> = std::sync::OnceLock::new();
    QUEUE.get_or_init(Default::default)
}

#[tauri::command]
pub fn cancel_aaf_extraction(request_id: String) -> bool {
    extractions().cancel(&request_id)
}

#[tauri::command]
pub async fn extract_aaf(
    path: String,
    output: String,
    request_id: String,
) -> Result<package::LinkedExtraction, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extractions().extract_linked(&request_id, Path::new(&path), Path::new(&output))
    })
    .await
    .map_err(|_| "otio.aafExtractError".to_string())?
    .map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => "otio.aafExists".into(),
        std::io::ErrorKind::StorageFull => "otio.aafSpace".into(),
        std::io::ErrorKind::Interrupted => "otio.aafCancelled".into(),
        _ => "otio.aafExtractError".into(),
    })
}

fn packages() -> &'static package::Queue {
    static QUEUE: std::sync::OnceLock<package::Queue> = std::sync::OnceLock::new();
    QUEUE.get_or_init(Default::default)
}

fn package_error(e: std::io::Error) -> String {
    use std::io::ErrorKind;
    match e.kind() {
        ErrorKind::AlreadyExists => "otio.aafExists",
        ErrorKind::StorageFull => "otio.aafSpace",
        ErrorKind::FileTooLarge => "otio.aafEmbeddedLimit",
        _ if e
            .get_ref()
            .is_some_and(|cause| cause.is::<package::IdentityMismatch>()) =>
        {
            "otio.aafIdentity"
        }
        ErrorKind::Interrupted => "otio.aafCancelled",
        _ if e
            .get_ref()
            .is_some_and(|cause| cause.is::<package::SourceChanged>()) =>
        {
            "otio.aafChanged"
        }
        _ => "otio.aafWrite",
    }
    .into()
}

#[tauri::command]
pub async fn preview_aaf_package(
    edit: Edit,
    selected: Vec<String>,
    output: String,
    handles: u32,
    embedded: Option<bool>,
    channels: Option<package::Channels>,
    identities: Option<Vec<Option<package::OriginalIdentity>>>,
) -> Result<package::Review, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let plan = package::preview_with(
            edit,
            &selected,
            Path::new(&output),
            handles,
            embedded.unwrap_or(false),
            channels.unwrap_or_default(),
        )?;
        let plan = match identities {
            Some(expected) => plan.with_identities(expected)?,
            None => plan,
        };
        packages().review(plan)
    })
    .await
    .map_err(|_| "otio.aafWrite".to_string())?
    .map_err(package_error)
}

#[tauri::command]
pub async fn export_aaf_package(token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || packages().export(&token))
        .await
        .map_err(|_| "otio.aafWrite".to_string())?
        .map_err(package_error)
}

#[tauri::command]
pub fn cancel_aaf_package(token: String) -> bool {
    packages().cancel(&token)
}
