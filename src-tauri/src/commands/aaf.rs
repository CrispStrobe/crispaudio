//! Run compound-file work off the UI thread. AAF locators never become paths.
use crispaudio_aaf::{export, import, Edit};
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
