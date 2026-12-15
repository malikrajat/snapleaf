#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod capture;
mod commands;
mod display;
mod hotkeys;
mod laser;
mod library;
mod live;
mod logger;
mod notify;
mod ocr;
mod package;
mod paths;
mod print;
mod protocol;
mod recording;
#[cfg(target_os = "windows")]
mod recording_win;
mod runtime;
mod settings;
mod system_hotkeys;
mod tray;
mod updates;
mod util;
mod windowing;

use std::sync::Arc;

use serde_json::json;
use tauri::{Emitter, Manager, RunEvent};

pub fn run() {
    configure_webview_data_folder();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // WM_COPYDATA runs on the event-loop thread. Creating a window from
            // that handler can deadlock WebView2 on Windows, so reuse the same
            // background-window path as the tray.
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = crate::windowing::show_home(&app, true);
            });
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .register_uri_scheme_protocol("snapleaf", protocol::protocol_handler)
        .enable_macos_default_menu(false)
        .setup(|app| {
            let handle = app.handle().clone();
            runtime::set_app(handle.clone());
            std::panic::set_hook(Box::new(|info| {
                logger::error_meta("Unhandled panic", json!({ "panic": info.to_string() }));
            }));

            let settings = settings::SettingsStore::new();
            let library = library::Library::new();
            let capture = capture::CaptureService::new(settings.clone(), library.clone());
            let live = live::LiveService::new(settings.clone(), library.clone());
            let recording = recording::RecordingService::new(settings.clone());
            let laser = laser::LaserService::new(settings.clone());
            let hotkeys = hotkeys::HotkeyManager::new()
                .map_err(|error| format!("Global hotkeys could not start: {error}"))?;
            let updates = updates::UpdateService::new(settings.clone());

            app.manage(settings.clone());
            app.manage(library.clone());
            app.manage(capture.clone());
            app.manage(live.clone());
            app.manage(recording.clone());
            app.manage(laser.clone());
            app.manage(hotkeys.clone());
            app.manage(updates.clone());

            apply_proxy_environment(&settings);

            let app_handle = handle.clone();
            library.on_change(move || {
                let _ = app_handle.emit("library:changed", json!({}));
            });

            let statuses = commands::apply_settings(
                &handle,
                &settings,
                &capture,
                &live,
                &laser,
                &hotkeys,
            );
            if let Err(error) = tray::create(&handle, settings.clone()) {
                logger::warn_meta("Tray icon could not be created", json!({ "error": error }));
            } else {
                tray::refresh(&handle, &settings, &statuses);
            }

            laser.start_listener();
            laser.apply(&handle, &settings);
            live.start_toolbar_poller(handle.clone());
            live.start_display_watcher(handle.clone());

            let hidden_launch = std::env::args().any(|arg| arg == "--hidden");
            let startup_mode = settings.startup_mode();
            let start_hidden = hidden_launch && startup_mode == "tray" && tray::is_ready(&handle);
            if !start_hidden {
                if let Err(error) = crate::windowing::show_home(&handle, true) {
                    logger::error_meta("Home window could not open", json!({ "error": error }));
                }
            }
            capture.prewarm(&handle);

            let auto_check = settings
                .get()
                .pointer("/updates/checkOnLaunch")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true);
            if auto_check {
                let app = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2200));
                    if let Some(updates) = app.try_state::<Arc<updates::UpdateService>>() {
                        let _ = updates.check(&app, false);
                    }
                });
            }

            let system_state = system_hotkeys::sync(&settings);
            if system_state.changed
                && settings.notifications_enabled()
                && settings
                    .get()
                    .pointer("/general/notifications")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(true)
            {
                notify::notify(
                    None,
                    "PrintScreen is now Snapleaf’s key",
                    "Sign out or restart Windows once so PrtSc opens Snapleaf instead of Snipping Tool.",
                );
            }

            if std::env::var("SNAPLEAF_TEST_REGION").as_deref() == Ok("1") {
                let app = handle.clone();
                let capture = capture.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1400));
                    let _ = capture.start_region(&app);
                });
            }

            logger::info_meta(
                "Snapleaf started",
                json!({ "version": updates::APP_VERSION, "runtime": "tauri", "hotkeys": statuses }),
            );
            let _ = app;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let label = window.label().to_string();
                if label == "home" {
                    // The tray keeps the app alive; the window is recreated on demand.
                    logger::info("Home window closed");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::app_quit,
            commands::app_minimize,
            commands::app_maximize,
            commands::app_close,
            commands::app_open_external,
            commands::app_show_item,
            commands::app_open_path,
            commands::app_open_settings,
            commands::app_open_gallery,
            commands::app_choose_directory,
            commands::app_diagnostics,
            commands::app_copy_diagnostics,
            commands::app_log,
            commands::settings_get,
            commands::settings_update,
            commands::settings_reset,
            commands::hotkey_get,
            commands::hotkey_suspend,
            commands::hotkey_resume,
            commands::capture_start_region,
            commands::capture_start_fullscreen,
            commands::capture_get_overlay_init,
            commands::capture_overlay_ready,
            commands::capture_confirm,
            commands::capture_cancel,
            commands::capture_focus,
            commands::capture_set_interactive,
            commands::capture_set_recording_mode,
            commands::capture_frame,
            commands::capture_start_auto_scroll,
            commands::capture_stop_auto_scroll,
            commands::capture_select_display,
            commands::editor_get_capture,
            commands::editor_get_image,
            commands::editor_save,
            commands::editor_copy,
            commands::editor_print,
            commands::editor_close,
            commands::ocr_languages,
            commands::ocr_recognize,
            commands::ocr_copy_text,
            commands::ocr_save_text,
            commands::ocr_language_settings,
            commands::library_list,
            commands::library_delete_capture,
            commands::library_open_capture,
            commands::library_import_image,
            commands::library_open_captures,
            commands::notify_show,
            commands::update_check,
            commands::update_status,
            commands::update_dismiss,
            commands::update_open,
            commands::update_install,
            commands::update_download,
            commands::update_cancel,
            commands::update_progress,
            commands::update_whats_new,
            commands::update_mark_whats_new_seen,
            commands::update_notes,
            commands::annotate_toggle,
            commands::annotate_stop,
            commands::annotate_get_init,
            commands::annotate_select_tool,
            commands::annotate_move_toolbar,
            commands::annotate_begin_toolbar_drag,
            commands::annotate_end_toolbar_drag,
            commands::annotate_resume,
            commands::annotate_set_toolbar_hover,
            commands::annotate_set_toolbar_bounds,
            commands::annotate_hold_tool,
            commands::annotate_set_paused,
            commands::annotate_set_locked,
            commands::annotate_set_document,
            commands::annotate_toggle_spotlight,
            commands::annotate_close_decision,
            commands::annotate_magnifier_frame,
            commands::annotate_snapshot_screen,
            commands::annotate_save_snapshot,
            commands::annotate_send_to_editor,
            commands::annotate_print_snapshot,
            commands::annotate_copy_snapshot,
            commands::recording_permissions,
            commands::recording_request_microphone,
            commands::recording_mark_permission,
            commands::recording_open_privacy,
            commands::recording_begin,
            commands::recording_prepare,
            commands::recording_start,
            commands::recording_pause,
            commands::recording_resume,
            commands::recording_mute,
            commands::recording_switch_microphone,
            commands::recording_finish,
            commands::recording_read,
            commands::recording_save,
            commands::recording_save_gif,
            commands::recording_discard,
            commands::recording_status,
            commands::print_get,
            commands::print_done,
            commands::debug_capture_window
        ]);

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(error) => {
            logger::error_meta(
                "Tauri app could not start",
                json!({ "error": error.to_string() }),
            );
            eprintln!("Snapleaf could not start: {error}");
            return;
        }
    };

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && !runtime::is_quitting() {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            if let Some(live) = app.try_state::<Arc<live::LiveService>>() {
                live.dispose(app);
            }
            if let Some(recording) = app.try_state::<Arc<recording::RecordingService>>() {
                recording.dispose();
            }
            if let Some(laser) = app.try_state::<Arc<laser::LaserService>>() {
                laser.dispose(app);
            }
            if let Some(hotkeys) = app.try_state::<Arc<hotkeys::HotkeyManager>>() {
                hotkeys.dispose();
            }
        }
        _ => {}
    });
}

fn configure_webview_data_folder() {
    let base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir);
    let folder = base.join("Snapleaf").join("WebView2");
    let _ = std::fs::create_dir_all(&folder);
    // WebView2 creates this profile before the first window. An explicit,
    // user-owned path avoids the per-identifier folder creation failure that
    // Windows can report as "Access is denied" on locked-down profiles.
    unsafe {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &folder);
    }
}

fn apply_proxy_environment(settings: &settings::SettingsStore) {
    let (mode, server) = settings.proxy();
    let value = if mode == "manual" && !server.trim().is_empty() {
        Some(format!("--proxy-server={}", server.trim()))
    } else if mode == "none" {
        Some("--no-proxy-server".to_string())
    } else {
        None
    };
    if let Some(value) = value {
        let current = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !current.contains(&value) {
            unsafe {
                std::env::set_var(
                    "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                    if current.trim().is_empty() {
                        value
                    } else {
                        format!("{current} {value}")
                    },
                );
            }
        }
    }
}
