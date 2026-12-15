use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::display::DisplayInfo;
use crate::logger;
use crate::settings::SettingsStore;

const ROUTES: &[&str] = &[
    "home",
    "settings",
    "gallery",
    "editor",
    "overlay",
    "annotate",
    "laser",
    "annotate-paused",
    "annotate-drag",
    "print",
];

fn window_theme(app: &AppHandle) -> Option<Theme> {
    let settings = app.try_state::<Arc<SettingsStore>>()?;
    match settings.theme().as_str() {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

fn allow_navigation(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let local = matches!(
        url.scheme(),
        "tauri" | "asset" | "ipc" | "data" | "blob" | "chrome-error"
    ) || host == "localhost"
        || host == "127.0.0.1"
        || host == "tauri.localhost"
        || host == "snapleaf.localhost";
    if matches!(url.scheme(), "http" | "https" | "mailto") && !local {
        let _ = open::that(url.as_str());
        return false;
    }
    local || matches!(url.scheme(), "about" | "snapleaf")
}

fn deny_new_window(
    url: tauri::Url,
    _features: tauri::webview::NewWindowFeatures,
) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = open::that(url.as_str());
    }
    tauri::webview::NewWindowResponse::Deny
}

fn route_url(route: &str) -> WebviewUrl {
    let clean = route.trim_start_matches('/');
    let name = clean.split(['?', '#']).next().unwrap_or("home");
    debug_assert!(ROUTES.contains(&name));
    WebviewUrl::App(PathBuf::from(format!("index.html#/{clean}")))
}

pub fn existing(app: &AppHandle, label: &str) -> Option<WebviewWindow> {
    app.get_webview_window(label)
}

fn base_builder<'a>(
    app: &'a AppHandle,
    label: &'a str,
    route: &str,
    title: &str,
    width: f64,
    height: f64,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, route_url(route))
        .title(title)
        .inner_size(width, height)
        .visible(false)
        .resizable(true)
        .decorations(true)
        .shadow(true)
        .theme(window_theme(app))
        .background_color(tauri::window::Color(15, 18, 22, 255))
        .on_navigation(allow_navigation)
        .on_new_window(deny_new_window)
        .center()
}

pub fn show_home(app: &AppHandle, show: bool) -> Result<WebviewWindow, String> {
    if let Some(window) = existing(app, "home") {
        if show {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        return Ok(window);
    }
    let window = base_builder(app, "home", "/home", "Snapleaf", 1180.0, 780.0)
        .min_inner_size(780.0, 580.0)
        .build()
        .map_err(|error| error.to_string())?;
    if show {
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(window)
}

pub fn toggle_home(app: &AppHandle) {
    if let Some(window) = existing(app, "home") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return;
    }
    let _ = show_home(app, true);
}

pub fn show_settings(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = existing(app, "settings") {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(window);
    }
    let window = base_builder(
        app,
        "settings",
        "/settings",
        "Settings — Snapleaf",
        960.0,
        760.0,
    )
    .min_inner_size(780.0, 600.0)
    .build()
    .map_err(|error| error.to_string())?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(window)
}

pub fn show_gallery(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = existing(app, "gallery") {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(window);
    }
    let window = base_builder(
        app,
        "gallery",
        "/gallery",
        "Gallery — Snapleaf",
        1160.0,
        800.0,
    )
    .min_inner_size(820.0, 620.0)
    .build()
    .map_err(|error| error.to_string())?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(window)
}

pub fn show_editor(app: &AppHandle, capture_id: &str) -> Result<WebviewWindow, String> {
    let label = format!("editor-{capture_id}");
    if let Some(window) = existing(app, &label) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(window);
    }
    let route = format!("/editor?captureId={}", urlencoding(capture_id));
    let display = crate::display::primary_display(app);
    let width = (display.work_area.width as f64 * 0.86).clamp(900.0, 1380.0);
    let height = (display.work_area.height as f64 * 0.88).clamp(640.0, 940.0);
    let window = base_builder(
        app,
        &label,
        &route,
        "Edit screenshot — Snapleaf",
        width,
        height,
    )
    .min_inner_size(860.0, 580.0)
    .build()
    .map_err(|error| error.to_string())?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(window)
}

fn urlencoding(value: &str) -> String {
    let mut output = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            output.push(byte as char);
        } else {
            output.push_str(&format!("%{byte:02X}"));
        }
    }
    output
}

pub fn overlay_label(display_id: i64) -> String {
    format!("overlay-{display_id}")
}

pub fn annotate_label(display_id: i64) -> String {
    format!("annotate-{display_id}")
}

fn overlay_builder<'a>(
    app: &'a AppHandle,
    label: &'a str,
    route: String,
    title: &str,
    bounds: &crate::display::Rect,
    focusable: bool,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, route_url(&route))
        .title(title)
        .position(bounds.x as f64, bounds.y as f64)
        .inner_size(bounds.width as f64, bounds.height as f64)
        .visible(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .theme(window_theme(app))
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .on_navigation(allow_navigation)
        .on_new_window(deny_new_window)
        .focusable(focusable)
}

pub fn ensure_overlay(app: &AppHandle, display: &DisplayInfo) -> Result<WebviewWindow, String> {
    let label = overlay_label(display.id);
    if let Some(window) = existing(app, &label) {
        apply_overlay_bounds(&window, display);
        return Ok(window);
    }
    let route = format!("/overlay?display={}", display.id);
    let window = overlay_builder(
        app,
        &label,
        route,
        "Snapleaf capture",
        &display.bounds,
        true,
    )
    .build()
    .map_err(|error| error.to_string())?;
    apply_overlay_bounds(&window, display);
    let _ = window.set_ignore_cursor_events(false);
    Ok(window)
}

pub fn apply_overlay_bounds(window: &WebviewWindow, display: &DisplayInfo) {
    let scale = display.scale_factor.max(0.1);
    let x = (display.bounds.x as f64 * scale).round() as i32;
    let y = (display.bounds.y as f64 * scale).round() as i32;
    let width = (display.bounds.width as f64 * scale).round().max(1.0) as u32;
    let height = (display.bounds.height as f64 * scale).round().max(1.0) as u32;
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = window.set_size(tauri::PhysicalSize::new(width, height));
}

pub fn ensure_annotate_window(
    app: &AppHandle,
    display: &DisplayInfo,
) -> Result<WebviewWindow, String> {
    let label = annotate_label(display.id);
    if let Some(window) = existing(app, &label) {
        apply_overlay_bounds(&window, display);
        return Ok(window);
    }
    let route = format!("/annotate?display={}", display.id);
    let window = overlay_builder(
        app,
        &label,
        route,
        "Snapleaf live annotation",
        &display.bounds,
        true,
    )
    .build()
    .map_err(|error| error.to_string())?;
    apply_overlay_bounds(&window, display);
    let _ = window.set_ignore_cursor_events(true);
    Ok(window)
}

pub fn ensure_laser(
    app: &AppHandle,
    bounds: &crate::display::Rect,
) -> Result<WebviewWindow, String> {
    let label = "laser";
    let displays = crate::display::all_displays(app);
    let physical = displays
        .iter()
        .map(|display| {
            let scale = display.scale_factor.max(0.1);
            (
                (display.bounds.x as f64 * scale).round() as i32,
                (display.bounds.y as f64 * scale).round() as i32,
                (display.bounds.width as f64 * scale).round() as i32,
                (display.bounds.height as f64 * scale).round() as i32,
            )
        })
        .collect::<Vec<_>>();
    let left = physical.iter().map(|item| item.0).min().unwrap_or(bounds.x);
    let top = physical.iter().map(|item| item.1).min().unwrap_or(bounds.y);
    let right = physical
        .iter()
        .map(|item| item.0 + item.2)
        .max()
        .unwrap_or(bounds.x + bounds.width);
    let bottom = physical
        .iter()
        .map(|item| item.1 + item.3)
        .max()
        .unwrap_or(bounds.y + bounds.height);
    let width = (right - left).max(1) as u32;
    let height = (bottom - top).max(1) as u32;
    if let Some(window) = existing(app, label) {
        let _ = window.set_position(tauri::PhysicalPosition::new(left, top));
        let _ = window.set_size(tauri::PhysicalSize::new(width, height));
        return Ok(window);
    }
    let window = overlay_builder(app, label, "/laser".into(), "Snapleaf laser", bounds, false)
        .build()
        .map_err(|error| error.to_string())?;
    let _ = window.set_position(tauri::PhysicalPosition::new(left, top));
    let _ = window.set_size(tauri::PhysicalSize::new(width, height));
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_always_on_top(true);
    Ok(window)
}

pub fn show_inactive(window: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos,
        };
        if let Ok(handle) = window.hwnd() {
            unsafe {
                let _ = SetWindowPos(
                    windows::Win32::Foundation::HWND(handle.0),
                    Some(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window.show();
    }
}

pub fn focus_window(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Hide a window even when it was shown through a native Win32 call.
///
/// [`show_inactive`] uses `SetWindowPos(SWP_SHOWWINDOW)` so an inactive overlay
/// does not steal focus. That bypasses tao's cached visibility flag, which
/// turns a later `window.hide()` into a no-op and leaves the overlay stuck on
/// screen. Issue a native `ShowWindow(SW_HIDE)` as well so both paths agree.
pub fn hide_window(window: &WebviewWindow) {
    let _ = window.hide();
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{SW_HIDE, ShowWindow};
        if let Ok(handle) = window.hwnd() {
            unsafe {
                let _ = ShowWindow(HWND(handle.0), SW_HIDE);
            }
        }
    }
}

pub fn show_annotate_pause(
    app: &AppHandle,
    display_id: Option<i64>,
) -> Result<WebviewWindow, String> {
    let display = display_id
        .and_then(|id| crate::display::display_by_id(app, id))
        .unwrap_or_else(|| crate::display::display_at(app, crate::display::cursor_point(app)));
    let width = (display.work_area.width - 24).clamp(320, 460);
    let height = 104;
    let bounds = crate::display::Rect {
        x: display.work_area.x + (display.work_area.width - width) / 2,
        y: display.work_area.y + 24,
        width,
        height,
    };
    if let Some(window) = existing(app, "annotate-pause") {
        let _ = window.set_position(tauri::LogicalPosition::new(
            bounds.x as f64,
            bounds.y as f64,
        ));
        let _ = window.set_size(tauri::LogicalSize::new(
            bounds.width as f64,
            bounds.height as f64,
        ));
        focus_window(&window);
        return Ok(window);
    }
    let window = overlay_builder(
        app,
        "annotate-pause",
        "/annotate-paused".into(),
        "Snapleaf annotation paused",
        &bounds,
        true,
    )
    .build()
    .map_err(|error| error.to_string())?;
    focus_window(&window);
    Ok(window)
}

pub fn hide_annotate_pause(app: &AppHandle) {
    if let Some(window) = existing(app, "annotate-pause") {
        let _ = window.destroy();
    }
}

pub fn show_annotate_drag(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = existing(app, "annotate-drag") {
        show_inactive(&window);
        return Ok(window);
    }
    let bounds = crate::display::Rect {
        x: 0,
        y: 0,
        width: 188,
        height: 42,
    };
    let window = overlay_builder(
        app,
        "annotate-drag",
        "/annotate-drag".into(),
        "Snapleaf annotation drag",
        &bounds,
        false,
    )
    .transparent(true)
    .build()
    .map_err(|error| error.to_string())?;
    let _ = window.set_ignore_cursor_events(true);
    show_inactive(&window);
    Ok(window)
}

pub fn move_annotate_drag(app: &AppHandle, point: (i32, i32)) {
    let Some(window) = existing(app, "annotate-drag") else {
        return;
    };
    let display = crate::display::display_at(app, point);
    let work = display.work_area;
    let width = 188;
    let height = 42;
    let x = (point.0 - width / 2).clamp(work.x + 8, work.x + work.width - width - 8);
    let y = (point.1 - height / 2).clamp(work.y + 8, work.y + work.height - height - 8);
    let _ = window.set_position(tauri::LogicalPosition::new(x as f64, y as f64));
}

pub fn hide_annotate_drag(app: &AppHandle) {
    if let Some(window) = existing(app, "annotate-drag") {
        let _ = window.destroy();
    }
}

pub fn show_print(app: &AppHandle, token: &str) -> Result<WebviewWindow, String> {
    let label = format!("print-{token}");
    let route = format!("/print?token={token}");
    let window = WebviewWindowBuilder::new(app, &label, route_url(&route))
        .title("Print screenshot")
        .inner_size(1000.0, 800.0)
        .visible(false)
        .theme(window_theme(app))
        .on_navigation(allow_navigation)
        .on_new_window(deny_new_window)
        .center()
        .build()
        .map_err(|error| error.to_string())?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(window)
}

pub fn normal_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .filter(|window| {
            let label = window.label();
            label == "home"
                || label == "settings"
                || label == "gallery"
                || label.starts_with("editor-")
                || label.starts_with("print-")
        })
        .collect()
}

fn is_window_visible(window: &WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
        if let Ok(handle) = window.hwnd() {
            return unsafe { IsWindowVisible(HWND(handle.0)).as_bool() };
        }
    }
    window.is_visible().unwrap_or(false)
}

pub fn hide_for_capture(app: &AppHandle) -> Vec<WebviewWindow> {
    if let Some(laser) = existing(app, "laser") {
        let _ = laser.emit("laser:event", serde_json::json!({ "type": "clear" }));
        let _ = laser.set_ignore_cursor_events(true);
        let _ = laser.hide();
    }
    let mut hidden = Vec::new();
    for window in normal_windows(app) {
        let was_visible = is_window_visible(&window);
        // Hide unconditionally: Windows can still composite a window whose
        // Tauri visibility cache says false, and capturing our own window is
        // never correct.
        let _ = window.hide();
        for _ in 0..20 {
            if !is_window_visible(&window) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if was_visible {
            hidden.push(window);
        }
    }
    hidden
}

pub fn restore_after_capture(windows: &[WebviewWindow]) {
    for window in windows {
        let _ = window.show();
    }
}

pub fn hide_overlays(app: &AppHandle) {
    for window in app.webview_windows().into_values() {
        if window.label().starts_with("overlay-") {
            let _ = window.set_ignore_cursor_events(false);
            hide_window(&window);
        }
    }
}

pub fn release_annotates(app: &AppHandle) {
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|label| {
            label.starts_with("annotate-")
                && *label != "annotate-pause"
                && *label != "annotate-drag"
        })
        .cloned()
        .collect();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    }
}

pub fn release_overlays(app: &AppHandle) {
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|label| label.starts_with("overlay-"))
        .cloned()
        .collect();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    }
}

pub fn close_all(app: &AppHandle) {
    for window in app.webview_windows().into_values() {
        let _ = window.destroy();
    }
}

pub fn log_window_error(context: &str, error: impl std::fmt::Display) {
    logger::warn_meta(context, serde_json::json!({ "error": error.to_string() }));
}
