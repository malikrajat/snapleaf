use std::sync::Arc;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime};

use crate::hotkeys::HotkeyStatus;
use crate::settings::SettingsStore;

fn in_background<F>(app: &AppHandle, task: F)
where
    F: FnOnce(AppHandle) + Send + 'static,
{
    let app = app.clone();
    std::thread::spawn(move || task(app));
}

fn capture(app: &AppHandle) {
    in_background(app, |app| {
        if let Some(service) = app.try_state::<Arc<crate::capture::CaptureService>>() {
            let _ = service.start_region(&app);
        }
    });
}

fn capture_fullscreen(app: &AppHandle, action: &str) {
    let action = action.to_string();
    in_background(app, move |app| {
        if let Some(service) = app.try_state::<Arc<crate::capture::CaptureService>>() {
            let recording = app
                .try_state::<Arc<crate::recording::RecordingService>>()
                .map(|recording| recording.is_active())
                .unwrap_or(false);
            if recording {
                return;
            }
            let _ = service.start_fullscreen(&app, &action);
        }
    });
}

fn open_about(app: &AppHandle) {
    let _ = app;
    let _ = rfd::MessageDialog::new()
        .set_title("About Snapleaf")
        .set_description(format!(
            "Snapleaf {}\n\nAn original, local-first screenshot studio. No account, no analytics. Lightshot is a trademark of its owner; Snapleaf is not affiliated with Skillbrains.",
            crate::updates::APP_VERSION
        ))
        .set_level(rfd::MessageLevel::Info)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

fn build_menu<R: Runtime>(
    app: &AppHandle<R>,
    settings: &SettingsStore,
    statuses: &[HotkeyStatus],
) -> tauri::Result<Menu<R>> {
    let capture_binding = settings
        .get()
        .pointer("/hotkeys/capture/accelerator")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("PrintScreen")
        .replace("CommandOrControl", "Ctrl")
        .replace("Control", "Ctrl");
    let capture_status = statuses.iter().find(|status| status.id == "capture");
    let hotkey = if capture_status
        .map(|status| !status.registered)
        .unwrap_or(false)
    {
        "hotkey not set".to_string()
    } else {
        capture_binding
    };
    let annotate_enabled = settings.annotations_enabled();
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "capture", "Take screenshot", true, None::<&str>)?,
            &MenuItem::with_id(app, "fullscreen", "Capture full screen", true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                "save-fullscreen",
                "Save full screen now",
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                "annotate",
                "Annotate the live screen",
                annotate_enabled,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                "pause-annotate",
                "Pause live annotation",
                annotate_enabled,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                "resume-annotate",
                "Resume live annotation",
                annotate_enabled,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "gallery", "Gallery", true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                "captures-folder",
                "Open captures folder",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?,
            &MenuItem::with_id(app, "help", "Help & settings", true, None::<&str>)?,
            &MenuItem::with_id(app, "about", "About Snapleaf", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit Snapleaf", true, None::<&str>)?,
        ],
    )?;
    let _ = hotkey;
    Ok(menu)
}

pub fn create(
    app: &AppHandle,
    settings: Arc<SettingsStore>,
) -> Result<tauri::tray::TrayIcon, String> {
    let menu = build_menu(app, &settings, &[]).map_err(|error| error.to_string())?;
    let single_click = settings.boolean(&["general", "singleClickTray"], true);
    let mut builder = TrayIconBuilder::with_id("snapleaf-tray")
        .tooltip("Snapleaf")
        .menu(&menu)
        .show_menu_on_left_click(!single_click)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "capture" => capture(app),
            "fullscreen" => capture_fullscreen(app, "edit"),
            "save-fullscreen" => capture_fullscreen(app, "save"),
            "annotate" => in_background(app, |app| {
                if let Some(live) = app.try_state::<Arc<crate::live::LiveService>>() {
                    Arc::clone(&live).toggle(&app);
                }
            }),
            "pause-annotate" => {
                if let Some(live) = app.try_state::<Arc<crate::live::LiveService>>() {
                    live.pause(app);
                }
            }
            "resume-annotate" => in_background(app, |app| {
                if let Some(live) = app.try_state::<Arc<crate::live::LiveService>>() {
                    Arc::clone(&live).resume(&app);
                }
            }),
            "gallery" => in_background(app, |app| {
                let _ = crate::windowing::show_gallery(&app);
            }),
            "captures-folder" => {
                let _ = open::that(&crate::paths::paths().captures);
            }
            "settings" | "help" => in_background(app, |app| {
                let _ = crate::windowing::show_settings(&app);
            }),
            "about" => in_background(app, |app| open_about(&app)),
            "quit" => crate::runtime::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => {
                    if let Some(settings) = app.try_state::<Arc<SettingsStore>>() {
                        if settings.boolean(&["general", "singleClickTray"], true) {
                            in_background(app, |app| crate::windowing::toggle_home(&app));
                        }
                    }
                }
                TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => capture(app),
                _ => {}
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).map_err(|error| error.to_string())
}

pub fn refresh(app: &AppHandle, settings: &SettingsStore, statuses: &[HotkeyStatus]) {
    let Some(tray) = app.tray_by_id("snapleaf-tray") else {
        return;
    };
    let single_click = settings.boolean(&["general", "singleClickTray"], true);
    let _ = tray.set_show_menu_on_left_click(!single_click);
    let capture_enabled = settings
        .get()
        .pointer("/hotkeys/capture/enabled")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let capture_registered = statuses
        .iter()
        .find(|status| status.id == "capture")
        .map(|status| status.registered)
        .unwrap_or(true);
    let capture = settings
        .get()
        .pointer("/hotkeys/capture/accelerator")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("PrintScreen")
        .replace("CommandOrControl", "Ctrl")
        .replace("Control", "Ctrl");
    let hotkey = if capture_enabled && capture_registered {
        capture
    } else {
        "hotkey not set".into()
    };
    let _ = tray.set_tooltip(Some(format!("Snapleaf — press {hotkey} to capture")));
    if let Ok(menu) = build_menu(app, settings, statuses) {
        let _ = tray.set_menu(Some(menu));
    }
}

pub fn is_ready(app: &AppHandle) -> bool {
    app.tray_by_id("snapleaf-tray").is_some()
}
