use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::capture::{AutoScrollRequest, CaptureService, OverlayConfirm, SelectionRect};
use crate::display;
use crate::hotkeys::{HotkeyManager, HotkeyStatus};
use crate::laser::LaserService;
use crate::library::Library;
use crate::live::LiveService;
use crate::logger;
use crate::ocr;
use crate::paths::paths;
use crate::recording::{RecordingFinishRequest, RecordingService, RecordingStartRequest};
use crate::settings::SettingsStore;
use crate::updates::{self, UpdateService};
use crate::{notify, print, util};

fn error_text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[tauri::command]
pub fn app_info() -> Value {
    json!({
        "name": "Snapleaf",
        "version": updates::APP_VERSION,
        "electron": "Tauri 2",
        "platform": std::env::consts::OS,
        "userData": paths().user_data.display().to_string(),
        "capturesDir": paths().captures.display().to_string(),
        "logsDir": paths().logs.display().to_string()
    })
}

#[tauri::command]
pub fn app_quit(app: AppHandle) {
    crate::runtime::quit(&app);
}

#[tauri::command]
pub fn app_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
pub fn app_maximize(window: WebviewWindow) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
pub fn app_close(window: WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
pub fn app_open_external(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") && !url.starts_with("mailto:") {
        return Err("Unsupported link".into());
    }
    open::that(url).map_err(error_text)
}

#[tauri::command]
pub fn app_show_item(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("Invalid path".into());
    }
    crate::capture::reveal_in_folder(&path)
}

#[tauri::command]
pub fn app_open_path(path: String) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("Invalid path".into());
    }
    open::that(path).map(|_| String::new()).map_err(error_text)
}

#[tauri::command]
pub async fn app_open_settings(app: AppHandle) {
    let _ = crate::windowing::show_settings(&app);
}

#[tauri::command]
pub async fn app_open_gallery(app: AppHandle) {
    let _ = crate::windowing::show_gallery(&app);
}

#[tauri::command]
pub fn app_choose_directory() -> Option<String> {
    if let Some(path) = util::e2e_path("SNAPLEAF_E2E_DIRECTORY") {
        return Some(path.display().to_string());
    }
    rfd::FileDialog::new()
        .set_title("Choose a folder")
        .pick_folder()
        .map(|path| path.display().to_string())
}

fn diagnostics(app: &AppHandle) -> String {
    let hotkeys = app
        .try_state::<Arc<HotkeyManager>>()
        .map(|manager| manager.get_statuses())
        .unwrap_or_default();
    let lines = logger::recent(300);
    let mut output = vec![
        "Snapleaf diagnostics".to_string(),
        format!("when: {}", chrono::Utc::now().to_rfc3339()),
        format!("version: {}", updates::APP_VERSION),
        format!("runtime: Tauri 2"),
        format!(
            "platform: {} {}",
            std::env::consts::OS,
            std::env::consts::ARCH
        ),
        format!("data folder: {}", paths().user_data.display()),
        format!("captures folder: {}", paths().captures.display()),
        format!("logs folder: {}", paths().logs.display()),
        format!("log file: {}", logger::log_file()),
        String::new(),
        "hotkeys:".to_string(),
    ];
    if hotkeys.is_empty() {
        output.push("  (none reported yet)".into());
    } else {
        for status in hotkeys {
            output.push(format!(
                "  {}: {} · enabled={} · registered={}{}",
                status.id,
                status.accelerator,
                status.enabled,
                status.registered,
                status
                    .error
                    .map(|error| format!(" · {error}"))
                    .unwrap_or_default()
            ));
        }
    }
    output.push(String::new());
    output.push(format!("recent log lines ({}):", lines.len()));
    if lines.is_empty() {
        output.push("(nothing recorded yet)".into());
    } else {
        output.extend(lines);
    }
    output.push(String::new());
    output.join("\n")
}

#[tauri::command]
pub fn app_diagnostics(app: AppHandle) -> String {
    diagnostics(&app)
}

#[tauri::command]
pub fn app_copy_diagnostics(app: AppHandle) -> Result<String, String> {
    let report = diagnostics(&app);
    let mut clipboard = arboard::Clipboard::new().map_err(error_text)?;
    clipboard.set_text(report.clone()).map_err(error_text)?;
    Ok(report)
}

#[tauri::command]
pub fn app_log(level: String, message: String, meta: Option<Value>) {
    let text = message.chars().take(2000).collect::<String>();
    let detail = meta.unwrap_or(Value::Null);
    match level.as_str() {
        "error" => logger::error_meta(&format!("renderer: {text}"), detail),
        "warn" => logger::warn_meta(&format!("renderer: {text}"), detail),
        _ => logger::info_meta(&format!("renderer: {text}"), detail),
    }
}

#[tauri::command]
pub fn settings_get(settings: State<'_, Arc<SettingsStore>>) -> Value {
    settings.get()
}

#[tauri::command]
pub fn hotkey_get(hotkeys: State<'_, Arc<HotkeyManager>>) -> Vec<HotkeyStatus> {
    hotkeys.get_statuses()
}

#[tauri::command]
pub fn hotkey_suspend(hotkeys: State<'_, Arc<HotkeyManager>>, laser: State<'_, Arc<LaserService>>) {
    laser.suspend();
    hotkeys.suspend();
}

#[tauri::command]
pub fn hotkey_resume(
    app: AppHandle,
    settings: State<'_, Arc<SettingsStore>>,
    hotkeys: State<'_, Arc<HotkeyManager>>,
    laser: State<'_, Arc<LaserService>>,
) -> Vec<HotkeyStatus> {
    laser.resume();
    let state = crate::system_hotkeys::sync(&settings);
    let statuses = hotkeys.resume(
        &app,
        &settings,
        state.system_owns_print_screen,
        state.takeover,
    );
    crate::tray::refresh(&app, &settings, &statuses);
    let _ = app.emit("hotkey:status", statuses.clone());
    statuses
}

pub fn apply_settings(
    app: &AppHandle,
    settings: &SettingsStore,
    capture: &CaptureService,
    live: &LiveService,
    laser: &LaserService,
    hotkeys: &HotkeyManager,
) -> Vec<HotkeyStatus> {
    let _ = capture;
    apply_theme(app, settings);
    crate::apply_proxy_environment(settings);
    apply_autostart(app, settings);
    laser.apply(app, settings);
    live.apply(app, &settings.get());
    let state = crate::system_hotkeys::sync(settings);
    let statuses = hotkeys.apply(
        app,
        settings,
        state.system_owns_print_screen,
        state.takeover,
    );
    crate::tray::refresh(app, settings, &statuses);
    let _ = app.emit("hotkey:status", statuses.clone());
    statuses
}

fn apply_theme(app: &AppHandle, settings: &SettingsStore) {
    use tauri::Theme;
    let theme = match settings.theme().as_str() {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };
    for window in app.webview_windows().into_values() {
        let _ = window.set_theme(theme);
    }
}

fn apply_autostart(app: &AppHandle, settings: &SettingsStore) {
    let enabled = settings.startup_mode() != "off";

    #[cfg(target_os = "windows")]
    {
        // Electron wrote the login item under the app id used by the old
        // installer. Keep that value name so an existing installation is
        // updated in place instead of creating a second login item.
        if cfg!(debug_assertions) || std::env::var("SNAPLEAF_E2E").as_deref() == Ok("1") {
            return;
        }
        use winreg::RegKey;
        use winreg::enums::HKEY_CURRENT_USER;
        let Ok(hkcu) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            winreg::enums::KEY_SET_VALUE,
        ) else {
            return;
        };
        // The Tauri autostart plugin used the product name. It is not the
        // identity Electron used, so remove it if an older build created it.
        let _ = hkcu.delete_value("Snapleaf");
        let value_name = "tools.snapleaf.app";
        if enabled {
            // An MSIX install path changes with every Store update; use the
            // stable AppExecutionAlias when the app has package identity.
            if let Some(exe) =
                crate::package::stable_launch_path().or_else(|| std::env::current_exe().ok())
            {
                let command = format!("\"{}\" --hidden", exe.display());
                let _ = hkcu.set_value(value_name, &command.as_str());
            }
        } else {
            let _ = hkcu.delete_value(value_name);
        }
        let _ = app;
        return;
    }

    #[cfg(not(target_os = "windows"))]
    {
        use tauri_plugin_autostart::ManagerExt;
        let manager = app.autolaunch();
        let currently = manager.is_enabled().unwrap_or(false);
        if enabled && !currently {
            let _ = manager.enable();
        } else if !enabled && currently {
            let _ = manager.disable();
        }
    }
}

#[tauri::command]
pub fn settings_update(
    app: AppHandle,
    settings: State<'_, Arc<SettingsStore>>,
    capture: State<'_, Arc<CaptureService>>,
    live: State<'_, Arc<LiveService>>,
    laser: State<'_, Arc<LaserService>>,
    hotkeys: State<'_, Arc<HotkeyManager>>,
    value: Value,
) -> Result<Value, String> {
    let next = settings.update(value);
    apply_settings(&app, &settings, &capture, &live, &laser, &hotkeys);
    let _ = app.emit("settings:changed", next.clone());
    Ok(next)
}

#[tauri::command]
pub fn settings_reset(
    app: AppHandle,
    settings: State<'_, Arc<SettingsStore>>,
    capture: State<'_, Arc<CaptureService>>,
    live: State<'_, Arc<LiveService>>,
    laser: State<'_, Arc<LaserService>>,
    hotkeys: State<'_, Arc<HotkeyManager>>,
) -> Result<Value, String> {
    let next = settings.reset();
    apply_settings(&app, &settings, &capture, &live, &laser, &hotkeys);
    let _ = app.emit("settings:changed", next.clone());
    Ok(next)
}

#[tauri::command]
pub async fn capture_start_region(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    live: State<'_, Arc<LiveService>>,
) -> Result<(), String> {
    live.stop(&app);
    capture.start_region(&app)
}

#[tauri::command]
pub async fn capture_start_fullscreen(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    live: State<'_, Arc<LiveService>>,
    action: String,
) -> Result<(), String> {
    live.stop(&app);
    capture.start_fullscreen(&app, &action)
}

#[tauri::command]
pub fn capture_get_overlay_init(
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
) -> Option<crate::capture::OverlayInit> {
    capture.get_overlay_init(window.label())
}

#[tauri::command]
pub fn capture_overlay_ready(capture: State<'_, Arc<CaptureService>>, window: WebviewWindow) {
    capture.mark_overlay_ready(window.label());
}

#[tauri::command]
pub async fn capture_confirm(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
    payload: OverlayConfirm,
) -> Result<(), String> {
    capture.confirm(&app, window.label(), payload)
}

#[tauri::command]
pub fn capture_cancel(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
) {
    capture.cancel(&app, Some(window.label()));
}

#[tauri::command]
pub fn capture_focus(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
) {
    capture.focus_overlay(&app, window.label());
}

#[tauri::command]
pub fn capture_set_interactive(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
    interactive: bool,
) {
    capture.set_interactive(&app, window.label(), interactive);
}

#[tauri::command]
pub fn capture_set_recording_mode(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
    active: bool,
) {
    capture.set_recording_mode(&app, window.label(), active);
}

#[tauri::command]
pub fn capture_frame(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
    request: Value,
) -> Result<crate::capture::CaptureFrame, String> {
    let display_id = request
        .get("displayId")
        .and_then(Value::as_i64)
        .ok_or_else(|| "Invalid display".to_string())?;
    let region = request
        .get("region")
        .and_then(|value| serde_json::from_value::<SelectionRect>(value.clone()).ok())
        .ok_or_else(|| "Invalid frame region".to_string())?;
    capture.capture_region_frame(&app, window.label(), display_id, &region)
}

#[tauri::command]
pub fn capture_start_auto_scroll(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
    request: AutoScrollRequest,
) -> Result<crate::capture::AutoScrollResult, String> {
    capture.start_auto_scroll(&app, window.label(), request)
}

#[tauri::command]
pub fn capture_stop_auto_scroll(capture: State<'_, Arc<CaptureService>>) {
    capture.stop_auto_scroll();
}

#[tauri::command]
pub fn capture_select_display(
    app: AppHandle,
    capture: State<'_, Arc<CaptureService>>,
    window: WebviewWindow,
    display_id: i64,
    fullscreen: Option<bool>,
) -> Result<(), String> {
    capture.select_display(&app, window.label(), display_id, fullscreen.unwrap_or(true))
}

#[tauri::command]
pub fn editor_get_capture(
    library: State<'_, Arc<Library>>,
    id: String,
) -> Option<crate::library::CaptureRecord> {
    library.get_capture(&id)
}

#[tauri::command]
pub fn editor_get_image(library: State<'_, Arc<Library>>, id: String) -> Result<String, String> {
    let record = library
        .get_capture(&id)
        .ok_or_else(|| "Screenshot not found".to_string())?;
    let bytes = std::fs::read(&record.path).map_err(error_text)?;
    let ext = PathBuf::from(&record.filename)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let mime = if ext == "jpg" || ext == "jpeg" {
        "image/jpeg"
    } else if ext == "webp" {
        "image/webp"
    } else if ext == "gif" {
        "image/gif"
    } else if ext == "bmp" {
        "image/bmp"
    } else {
        "image/png"
    };
    Ok(util::image_data_url(mime, &bytes))
}

#[tauri::command]
pub fn editor_save(
    settings: State<'_, Arc<SettingsStore>>,
    window: WebviewWindow,
    request: Value,
) -> Result<crate::capture::SaveResult, String> {
    let data_url = request
        .get("dataUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "Invalid image payload".to_string())?;
    let format = request
        .get("format")
        .and_then(Value::as_str)
        .filter(|value| *value == "png" || *value == "jpeg")
        .ok_or_else(|| "Invalid image format".to_string())?;
    let quality = request
        .get("quality")
        .and_then(Value::as_u64)
        .unwrap_or(90)
        .clamp(30, 100) as u8;
    let suggested = request.get("suggestedName").and_then(Value::as_str);
    crate::capture::save_data_url_dialog(
        &settings,
        data_url,
        format,
        quality,
        suggested,
        Some(&window),
    )
}

#[tauri::command]
pub fn editor_copy(
    settings: State<'_, Arc<SettingsStore>>,
    data_url: String,
) -> Result<(), String> {
    crate::capture::copy_data_url(&settings, &data_url, true)
}

#[tauri::command]
pub async fn editor_print(app: AppHandle, data_url: String) -> Result<(), String> {
    print::print_image(&app, &data_url)
}

#[tauri::command]
pub fn editor_close(window: WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
pub fn ocr_languages() -> crate::ocr::OcrLanguageReport {
    ocr::languages()
}

#[tauri::command]
pub fn ocr_recognize(request: Value) -> Result<crate::ocr::OcrRecognizeResult, String> {
    let data_url = request
        .get("dataUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "Invalid OCR request".to_string())?;
    let language = request.get("language").and_then(Value::as_str);
    ocr::recognize(data_url, language)
}

#[tauri::command]
pub fn ocr_copy_text(text: String) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("No text to copy".into());
    }
    ocr::copy_text(&text)
}

#[tauri::command]
pub fn ocr_save_text(
    settings: State<'_, Arc<SettingsStore>>,
    window: WebviewWindow,
    request: Value,
) -> Result<crate::ocr::OcrSaveResult, String> {
    let text = request
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| "No text to save".to_string())?;
    let suggested = request.get("suggestedName").and_then(Value::as_str);
    let directory = settings.save_directory();
    ocr::save_text(
        text,
        suggested,
        &directory,
        &settings.filename_pattern(),
        Some(&window),
    )
}

#[tauri::command]
pub fn ocr_language_settings() -> bool {
    ocr::open_language_settings()
}

#[tauri::command]
pub fn library_list(library: State<'_, Arc<Library>>) -> crate::library::GalleryData {
    library.list()
}

#[tauri::command]
pub fn library_delete_capture(library: State<'_, Arc<Library>>, id: String) -> bool {
    library.delete_capture(&id)
}

#[tauri::command]
pub async fn library_open_capture(
    app: AppHandle,
    library: State<'_, Arc<Library>>,
    id: String,
) -> Result<(), String> {
    let record = library
        .get_capture(&id)
        .ok_or_else(|| "Screenshot not found".to_string())?;
    crate::windowing::show_editor(&app, &record.id).map(|_| ())
}

#[tauri::command]
pub async fn library_import_image(
    app: AppHandle,
    library: State<'_, Arc<Library>>,
) -> Result<Option<crate::library::CaptureRecord>, String> {
    let Some(source) = rfd::FileDialog::new()
        .set_title("Open an image")
        .add_filter("Images", &["png", "jpg", "jpeg", "webp", "bmp", "gif"])
        .add_filter("All files", &["*"])
        .pick_file()
    else {
        return Ok(None);
    };
    let record = library.import_image(&source)?;
    crate::windowing::show_editor(&app, &record.id)?;
    Ok(Some(record))
}

#[tauri::command]
pub fn library_open_captures() -> Result<(), String> {
    open::that(&paths().captures).map_err(error_text)
}

#[tauri::command]
pub fn notify_show(settings: State<'_, Arc<SettingsStore>>, title: String, body: String) {
    if !settings.notifications_enabled() {
        return;
    }
    notify::notify(
        None,
        &title.chars().take(120).collect::<String>(),
        &body.chars().take(600).collect::<String>(),
    );
}

#[tauri::command]
pub fn update_check(
    app: AppHandle,
    updates: State<'_, Arc<UpdateService>>,
    manual: Option<bool>,
) -> Result<Value, String> {
    serde_json::to_value(updates.check(&app, manual.unwrap_or(false))?).map_err(error_text)
}

#[tauri::command]
pub fn update_status(updates: State<'_, Arc<UpdateService>>) -> Result<Value, String> {
    serde_json::to_value(updates.status()).map_err(error_text)
}

#[tauri::command]
pub fn update_dismiss(
    app: AppHandle,
    updates: State<'_, Arc<UpdateService>>,
    kind: String,
) -> Result<Value, String> {
    if kind != "later" && kind != "skip" {
        return Err("Invalid update dismissal".into());
    }
    serde_json::to_value(updates.dismiss(&app, &kind)).map_err(error_text)
}

#[tauri::command]
pub fn update_open(updates: State<'_, Arc<UpdateService>>) {
    updates.open();
}

#[tauri::command]
pub fn update_install(
    app: AppHandle,
    updates: State<'_, Arc<UpdateService>>,
) -> Result<Value, String> {
    serde_json::to_value(updates.install(&app)).map_err(error_text)
}

#[tauri::command]
pub fn update_download(
    app: AppHandle,
    updates: State<'_, Arc<UpdateService>>,
) -> Result<Value, String> {
    serde_json::to_value(updates.download(&app)).map_err(error_text)
}

#[tauri::command]
pub fn update_cancel(
    app: AppHandle,
    updates: State<'_, Arc<UpdateService>>,
) -> Result<Value, String> {
    serde_json::to_value(updates.cancel(&app)).map_err(error_text)
}

#[tauri::command]
pub fn update_progress(updates: State<'_, Arc<UpdateService>>) -> Result<Value, String> {
    serde_json::to_value(updates.progress()).map_err(error_text)
}

#[tauri::command]
pub fn update_whats_new(updates: State<'_, Arc<UpdateService>>) -> Option<Value> {
    updates
        .whats_new()
        .and_then(|info| serde_json::to_value(info).ok())
}

#[tauri::command]
pub fn update_mark_whats_new_seen(updates: State<'_, Arc<UpdateService>>) {
    updates.mark_whats_new_seen();
}

#[tauri::command]
pub fn update_notes(
    updates: State<'_, Arc<UpdateService>>,
    version: String,
) -> Result<Value, String> {
    serde_json::to_value(updates.notes(&version)).map_err(error_text)
}

#[tauri::command]
pub async fn annotate_toggle(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    capture: State<'_, Arc<CaptureService>>,
) -> Result<bool, String> {
    if capture.is_capturing() {
        return Ok(false);
    }
    Ok(Arc::clone(&live).toggle(&app))
}

#[tauri::command]
pub fn annotate_stop(app: AppHandle, live: State<'_, Arc<LiveService>>) -> bool {
    live.request_stop(&app)
}

#[tauri::command]
pub fn annotate_get_init(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
) -> Option<crate::live::LiveInit> {
    live.get_init(&app, window.label())
}

#[tauri::command]
pub fn annotate_select_tool(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    tool: String,
) {
    live.select_tool(&app, window.label(), &tool);
}

#[tauri::command]
pub fn annotate_move_toolbar(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    display_id: i64,
) {
    live.move_toolbar(&app, window.label(), display_id);
}

#[tauri::command]
pub async fn annotate_begin_toolbar_drag(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    drag: Value,
) -> Result<bool, String> {
    Ok(live.begin_toolbar_drag(&app, window.label(), &drag))
}

#[tauri::command]
pub fn annotate_end_toolbar_drag(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    _window: WebviewWindow,
    drag: Value,
) {
    let point = drag
        .get("pointer")
        .and_then(|pointer| Some((pointer.get("x")?.as_f64()?, pointer.get("y")?.as_f64()?)))
        .map(|(x, y)| (x.round() as i32, y.round() as i32))
        .unwrap_or_else(|| display::cursor_point(&app));
    live.end_toolbar_drag(&app, point);
}

#[tauri::command]
pub async fn annotate_resume(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
) -> Result<bool, String> {
    Ok(Arc::clone(&live).resume(&app))
}

#[tauri::command]
pub fn annotate_set_toolbar_hover(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    hover: bool,
) {
    live.set_toolbar_hover(&app, window.label(), hover);
}

#[tauri::command]
pub fn annotate_set_toolbar_bounds(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    bounds: Value,
    collapsed: bool,
) {
    live.set_toolbar_bounds(&app, window.label(), &bounds, collapsed);
}

#[tauri::command]
pub fn annotate_hold_tool(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    tool: Option<String>,
) {
    live.hold_tool(&app, window.label(), tool.as_deref());
}

#[tauri::command]
pub async fn annotate_set_paused(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    paused: bool,
) -> Result<(), String> {
    Arc::clone(&live).set_paused(&app, window.label(), paused);
    Ok(())
}

#[tauri::command]
pub fn annotate_set_locked(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    locked: bool,
) {
    live.set_locked(&app, window.label(), locked);
}

#[tauri::command]
pub fn annotate_set_document(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    display_id: i64,
    annotations: Value,
) {
    live.set_document(&app, window.label(), display_id, annotations);
}

#[tauri::command]
pub fn annotate_toggle_spotlight(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
) -> bool {
    Arc::clone(&live).toggle_spotlight(&app, window.label())
}

#[tauri::command]
pub fn annotate_close_decision(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    decision: String,
) {
    live.close_decision(&app, window.label(), &decision);
}

#[tauri::command]
pub fn annotate_magnifier_frame(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    point: Option<Value>,
) -> Result<Value, String> {
    let point = point.and_then(|value| {
        Some((
            value.get("x")?.as_i64()? as i32,
            value.get("y")?.as_i64()? as i32,
        ))
    });
    live.magnifier_frame(&app, window.label(), point)
}

#[tauri::command]
pub fn annotate_snapshot_screen(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
) -> Result<Value, String> {
    live.snapshot_screen(&app, window.label())
}

#[tauri::command]
pub fn annotate_save_snapshot(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    request: Value,
) -> Result<Value, String> {
    live.save_snapshot(&app, window.label(), &request)
}

#[tauri::command]
pub fn annotate_send_to_editor(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    request: Value,
) -> Result<(), String> {
    live.send_to_editor(&app, window.label(), &request)
}

#[tauri::command]
pub async fn annotate_print_snapshot(
    app: AppHandle,
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    data_url: String,
) -> Result<(), String> {
    live.print_snapshot(&app, window.label(), &data_url)
}

#[tauri::command]
pub fn annotate_copy_snapshot(
    live: State<'_, Arc<LiveService>>,
    window: WebviewWindow,
    data_url: String,
) -> Result<(), String> {
    live.copy_snapshot(window.label(), &data_url)
}

#[tauri::command]
pub fn recording_permissions(
    recording: State<'_, Arc<RecordingService>>,
) -> crate::recording::RecordingPermissionReport {
    recording.permissions()
}

#[tauri::command]
pub fn recording_request_microphone(recording: State<'_, Arc<RecordingService>>) -> String {
    recording.request_microphone_access()
}

#[tauri::command]
pub fn recording_mark_permission(
    recording: State<'_, Arc<RecordingService>>,
    kind: String,
    granted: bool,
) -> Result<(), String> {
    if kind != "microphone" && kind != "screen" {
        return Err("Invalid permission".into());
    }
    recording.mark_permission(&kind, granted);
    Ok(())
}

#[tauri::command]
pub fn recording_open_privacy(recording: State<'_, Arc<RecordingService>>, kind: String) -> bool {
    recording.open_privacy_settings(&kind)
}

#[tauri::command]
pub fn recording_begin(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
    request: RecordingStartRequest,
) -> Result<crate::recording::RecordingStarted, String> {
    recording.begin(window.label(), request)
}

#[tauri::command]
pub fn recording_prepare(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
) -> Result<Value, String> {
    recording.prepare(window.label())
}

#[tauri::command]
pub fn recording_start(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
) -> Result<(), String> {
    recording.start(window.label())
}

#[tauri::command]
pub fn recording_pause(recording: State<'_, Arc<RecordingService>>, window: WebviewWindow) -> bool {
    recording.pause(window.label())
}

#[tauri::command]
pub fn recording_resume(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
) -> bool {
    recording.resume(window.label())
}

#[tauri::command]
pub fn recording_mute(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
    muted: bool,
) {
    recording.set_muted(window.label(), muted);
}

#[tauri::command]
pub fn recording_switch_microphone(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
    label: String,
) -> Result<(), String> {
    recording.switch_microphone(window.label(), &label)
}

#[tauri::command]
pub fn recording_finish(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
    request: RecordingFinishRequest,
) -> Result<crate::recording::RecordingResult, String> {
    recording.finish(window.label(), &request)
}

#[tauri::command]
pub fn recording_read(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
) -> Result<crate::recording::RecordingFileData, String> {
    recording.read(window.label())
}

#[tauri::command]
pub fn recording_save(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
) -> Result<crate::recording::SaveResult, String> {
    recording.save(window.label(), Some(&window))
}

#[tauri::command]
pub fn recording_save_gif(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
    data: Vec<u8>,
) -> Result<crate::recording::SaveResult, String> {
    recording.save_gif(window.label(), Some(&window), &data)
}

#[tauri::command]
pub fn recording_discard(
    recording: State<'_, Arc<RecordingService>>,
    window: WebviewWindow,
) -> Result<(), String> {
    recording.discard(Some(window.label()))
}

#[tauri::command]
pub fn recording_status(recording: State<'_, Arc<RecordingService>>) -> Value {
    recording.status()
}

#[tauri::command]
pub fn print_get(token: String) -> Option<String> {
    print::take_job(&token)
}

#[tauri::command]
pub fn print_done(token: String) -> Option<String> {
    print::finish_job(&token)
}

#[tauri::command]
pub fn debug_capture_window(window: WebviewWindow, path: String) -> Result<(), String> {
    let _ = window;
    let target = PathBuf::from(path);
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    Err("Window capture is handled by the Tauri test harness on this build".into())
}
