//! Installed title-template packages for the GUI picker.
use crispaudio_media as media;

#[tauri::command]
pub fn title_templates() -> Result<Vec<media::titles::TitleTemplate>, String> {
    Ok(media::titles::all_templates())
}

#[tauri::command]
pub fn title_install(input: String) -> Result<String, String> {
    media::titles::install(&input)
}
