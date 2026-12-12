#[cfg(all(feature = "native-validation", target_os = "macos"))]
mod folder_validation;
#[cfg(target_os = "macos")]
mod native_audio_clock;
#[cfg(all(feature = "native-validation", target_os = "macos"))]
mod native_validation;
#[cfg(all(feature = "native-validation", target_os = "macos"))]
mod native_validation_loopback;
#[cfg(all(feature = "native-validation", target_os = "macos"))]
mod resource_validation;
#[cfg(all(feature = "native-validation", target_os = "macos"))]
pub use native_validation::run as run_native_validation;
#[cfg(all(feature = "native-runtime-qa", debug_assertions, target_os = "macos"))]
mod native_runtime_qa;
#[cfg(all(feature = "native-runtime-qa", debug_assertions, target_os = "macos"))]
pub use native_runtime_qa::run as run_native_runtime_qa;
mod commands;
mod native_menu;

use commands::{audio_export, media, native_files, project};
use tauri::Manager;

// One context expansion also embeds the Mac Info.plist exactly once.
pub(crate) fn app_context() -> tauri::Context<tauri::Wry> {
    let context = tauri::generate_context!();
    #[cfg(all(debug_assertions, target_os = "macos"))]
    let context = {
        let mut context = context;
        if context.config().identifier == "com.crispstrobe.crispaudio.native-preview" {
            // tauri-utils' config token generator emits Vec<u8> for this [u8;16]
            // field. Set it after context generation, before any window opens.
            for window in &mut context.config_mut().app.windows {
                window.data_store_identifier = Some(*b"CrispAudioQA0001");
            }
        }
        context
    };
    context
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The preview preparer verifies the EMBEDDED config before allowing a window
    // to open. This read-only debug command constructs no app/audio/file owners.
    #[cfg(all(debug_assertions, target_os = "macos"))]
    if std::env::args().any(|arg| arg == "--print-native-preview-identity") {
        let context = app_context();
        let config =
            serde_json::to_value(context.config()).expect("Cannot read embedded app config");
        println!(
            "{}",
            serde_json::json!({"identifier":config["identifier"],"productName":config["productName"],"version":config["version"],"dataStoreIdentifier":config["app"]["windows"][0]["dataStoreIdentifier"],"fileAssociations":config["bundle"]["fileAssociations"]})
        );
        return;
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_crispaudio_native::init())
        .manage(native_files::OpenedFiles::default())
        .manage(commands::midi::MidiState::default())
        .manage(commands::plugins::PluginStreams::default())
        .on_window_event(handle_window_event)
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            #[cfg(target_os = "macos")]
            {
                let data = app.path().app_data_dir()?;
                match crispaudio_media::security_scope::restore_resources(
                    &data.join("resource-bookmarks.json"),
                ) {
                    Ok(unavailable) if !unavailable.is_empty() => log::warn!(
                        "{} selected resources unavailable; reselect them",
                        unavailable.len()
                    ),
                    Err(error) => log::warn!("Could not restore selected resource access: {error}"),
                    _ => {}
                }
                let file = data.join("plugin-folders.json");
                match crispaudio_media::security_scope::restore(&file) {
                    Ok(unavailable) if !unavailable.is_empty() => log::warn!(
                        "{} saved plug-in folders unavailable; reselect them",
                        unavailable.len()
                    ),
                    Err(error) => log::warn!("Could not restore plug-in folder access: {error}"),
                    _ => {}
                }
                native_menu::install(app.handle(), &native_menu::MenuContext::default())?;
            }
            Ok(())
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(commands::native_playback::NativePlayback::default())
        .manage(commands::native_recording::NativeRecording::default())
        .manage(commands::recording_conversions::ConversionFiles::default())
        .manage(crispaudio_media::native_snapshot::Snapshots::default());
    #[cfg(desktop)]
    let builder = builder
        .manage(commands::otioz::Transfers::default())
        .manage(commands::selective::Transfers::default())
        .on_page_load(|webview, page| {
            // Reloading drops the uploader and its token without destroying
            // the window. Discard only this webview's unfinished save.
            if matches!(page.event(), tauri::webview::PageLoadEvent::Started) {
                webview
                    .state::<commands::otioz::Transfers>()
                    .close_owner(webview.label());
                webview
                    .state::<commands::selective::Transfers>()
                    .close_owner(webview.label());
            }
        });
    #[cfg(desktop)]
    let builder = builder.on_menu_event(|app, event| {
        use tauri::Emitter;
        if let Some(action) = event.id().as_ref().strip_prefix("ca-") {
            let _ = app.emit("crispaudio-menu", action);
        }
    });
    let app = builder
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")]
            commands::native_snapshot::native_snapshot_begin,
            #[cfg(target_os = "macos")]
            commands::native_snapshot::native_snapshot_write,
            #[cfg(target_os = "macos")]
            commands::native_snapshot::native_snapshot_seal,
            #[cfg(target_os = "macos")]
            commands::native_snapshot::native_snapshot_close,
            #[cfg(target_os = "macos")]
            commands::native_snapshot::native_snapshot_status,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_start,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_status,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_pause,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_update,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_reset_loudness,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_volume,
            #[cfg(target_os = "macos")]
            commands::native_playback::native_playback_close,
            #[cfg(target_os = "macos")]
            commands::native_recording::native_recording_start,
            #[cfg(target_os = "macos")]
            commands::native_recording::native_recording_status,
            #[cfg(target_os = "macos")]
            commands::native_recording::native_recording_cue,
            #[cfg(target_os = "macos")]
            commands::native_recording::native_recording_mix,
            #[cfg(target_os = "macos")]
            commands::native_recording::recovery_jobs::native_recording_discover,
            #[cfg(target_os = "macos")]
            commands::native_recording::recovery_jobs::native_recording_recovery_start,
            #[cfg(target_os = "macos")]
            commands::native_recording::recovery_jobs::native_recording_recovery_status,
            #[cfg(target_os = "macos")]
            commands::native_recording::recovery_jobs::native_recording_recovery_close,
            #[cfg(target_os = "macos")]
            commands::native_recording::recovery_jobs::native_recording_discovery_close,
            #[cfg(target_os = "macos")]
            commands::native_recording::native_recording_close,
            #[cfg(target_os = "macos")]
            commands::native_recording::native_recording_inputs,
            native_menu::configure_native_menu,
            commands::midi::list_midi_inputs,
            commands::midi::connect_midi_input,
            commands::midi::disconnect_midi_input,
            commands::audio_output::list_audio_outputs,
            commands::audio_output::select_audio_output,
            audio_export::export_wav,
            audio_export::export_wav_binary,
            project::save_project,
            project::persist_cached_media,
            #[cfg(desktop)]
            commands::aaf::import_linked_aaf,
            #[cfg(desktop)]
            commands::aaf::extract_aaf,
            #[cfg(desktop)]
            commands::aaf::cancel_aaf_extraction,
            #[cfg(desktop)]
            commands::aaf::export_linked_aaf,
            #[cfg(desktop)]
            commands::aaf::preview_aaf_package,
            #[cfg(desktop)]
            commands::aaf::export_aaf_package,
            #[cfg(desktop)]
            commands::aaf::cancel_aaf_package,
            #[cfg(desktop)]
            commands::selective::begin_selective_aaf,
            #[cfg(desktop)]
            commands::selective::begin_selective_portable,
            #[cfg(desktop)]
            commands::selective::write_selective_aaf,
            #[cfg(desktop)]
            commands::selective::finish_selective_aaf,
            #[cfg(desktop)]
            commands::selective::cancel_selective_aaf,
            #[cfg(desktop)]
            commands::portable::preview_portable,
            #[cfg(desktop)]
            commands::portable::preview_relink,
            #[cfg(desktop)]
            commands::portable::export_portable,
            #[cfg(desktop)]
            commands::portable::cancel_portable,
            #[cfg(desktop)]
            commands::otioz::otioz_begin,
            #[cfg(desktop)]
            commands::otioz::wav_begin,
            #[cfg(desktop)]
            commands::otioz::otioz_write,
            #[cfg(desktop)]
            commands::otioz::otioz_publish,
            #[cfg(desktop)]
            commands::otioz::otioz_cancel,
            commands::delivery::review_project_media,
            commands::delivery::resolve_project_media,
            commands::delivery::collect_project_media,
            commands::delivery::publish_delivery_stage,
            commands::delivery::annotate_delivery_wav,
            commands::resources::remember_resources,
            commands::resources::resource_folder_writable,
            commands::resources::native_export_requires_folder,
            commands::resources::relocate_resource_paths,
            commands::plugins::remember_plugin_folder,
            commands::plugins::audio_unit_plugin,
            commands::plugins::plugin_stream_open,
            commands::plugins::plugin_stream_process,
            commands::plugins::plugin_stream_process_binary,
            commands::plugins::plugin_stream_snapshot,
            commands::plugins::plugin_stream_close,
            project::load_project,
            native_files::take_opened_files,
            native_files::read_opened_file,
            native_files::stage_share_file,
            native_files::persist_recording,
            #[cfg(target_os = "macos")]
            commands::recording_conversions::recording_conversion_begin,
            #[cfg(target_os = "macos")]
            commands::recording_conversions::recording_conversion_write,
            #[cfg(target_os = "macos")]
            commands::recording_conversions::recording_conversion_protect,
            #[cfg(target_os = "macos")]
            commands::recording_conversions::recording_conversion_finish,
            commands::crispasr::crispasr_status,
            commands::crispasr::crispasr_process,
            commands::crispasr::crispasr_analyze,
            commands::crispasr::crispasr_asr_chunk,
            commands::crispasr::crispasr_asr_finish,
            commands::crispasr::crispasr_asr_cancel,
            commands::crispasr::crispasr_transcribe_path,
            commands::graphics::prepare_graphic,
            commands::titles::title_templates,
            commands::titles::title_install,
            media::desktop_media_available,
            media::probe_media,
            media::cancel_media_job,
            media::measure_loudness,
            media::prepare_media_asset,
            media::retime_media_asset,
            media::otio_picture_assets,
            media::analyze_media,
            media::align_media,
            media::export_media,
            media::export_video_edit,
            media::export_linked_project_video,
            media::export_linked_project_wav,
            media::export_linked_project_flac,
            media::export_linked_project_aac,
            media::prepare_video_preview,
            media::estimate_track_sync,
        ])
        .build(app_context())
        .expect("error while building tauri application");

    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            shutdown_resources(app);
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = &event {
            let paths = urls
                .iter()
                .filter_map(|url| url.to_file_path().ok())
                .collect();
            native_files::handle_opened(app, &app.state::<native_files::OpenedFiles>(), paths);
        }
        let _ = (app, event);
    });
}

// Shared by production and the isolated real-runtime qualification executable.
fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if matches!(event, tauri::WindowEvent::Destroyed) {
        #[cfg(target_os = "macos")]
        {
            commands::native_audio_lifecycle::close_owner(
                window.label(),
                &window.state::<crispaudio_media::native_snapshot::Snapshots>(),
                &window.state::<commands::native_recording::NativeRecording>(),
                &window.state::<commands::native_playback::NativePlayback>(),
            );
            // Audio owners close before potentially blocking file cleanup.
            window
                .state::<commands::recording_conversions::ConversionFiles>()
                .close_owner(window.label());
        }
        #[cfg(desktop)]
        if let Some(transfers) = window.try_state::<commands::otioz::Transfers>() {
            transfers.close_owner(window.label());
        }
        #[cfg(desktop)]
        if let Some(transfers) = window.try_state::<commands::selective::Transfers>() {
            transfers.close_owner(window.label());
        }
        window
            .state::<commands::plugins::PluginStreams>()
            .close_owner(window.label());
    }
}

fn shutdown_resources(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        commands::native_audio_lifecycle::shutdown(
            &app.state::<crispaudio_media::native_snapshot::Snapshots>(),
            &app.state::<commands::native_recording::NativeRecording>(),
            &app.state::<commands::native_playback::NativePlayback>(),
        );
        // Audio owners close before potentially blocking file cleanup.
        app.state::<commands::recording_conversions::ConversionFiles>()
            .shutdown();
    }
    #[cfg(desktop)]
    if let Some(transfers) = app.try_state::<commands::otioz::Transfers>() {
        transfers.shutdown();
    }
    #[cfg(desktop)]
    if let Some(transfers) = app.try_state::<commands::selective::Transfers>() {
        transfers.shutdown();
    }
    app.state::<commands::plugins::PluginStreams>().shutdown();
}
