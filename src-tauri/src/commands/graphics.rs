//! Convert title-card artwork to PNGs through the shared media helper.
use crispaudio_media as media;
use tauri::Manager;

#[tauri::command]
pub async fn prepare_graphic(
    app: tauri::AppHandle,
    input: String,
    width: u32,
    height: u32,
    all_pages: bool,
    page: u32,
) -> Result<Vec<String>, String> {
    let folder = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("graphics");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        media::graphic_assets::prepare(
            &input,
            &folder.to_string_lossy(),
            width,
            height,
            all_pages,
            page,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
