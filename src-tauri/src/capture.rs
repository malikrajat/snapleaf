use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::display::{self, DisplayInfo, Rect};
use crate::library::Library;
use crate::logger;
use crate::paths::paths;
use crate::settings::SettingsStore;
use crate::util;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayInit {
    pub session_id: String,
    pub display: DisplayInfo,
    pub displays: Vec<DisplayInfo>,
    pub fullscreen_target_id: Option<i64>,
    pub image_data_url: String,
    pub settings: Value,
    pub last_region: Option<SelectionRect>,
    pub cursor: Point,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayConfirm {
    pub session_id: String,
    pub display_id: i64,
    pub action: String,
    pub width: u32,
    pub height: u32,
    pub data_url: String,
    pub selection: SelectionRect,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureFrame {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoScrollRequest {
    pub display_id: i64,
    pub region: SelectionRect,
}

#[derive(Debug, Clone, Serialize)]
pub struct AutoScrollResult {
    pub started: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SaveResult {
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone)]
struct DisplayCapture {
    display: DisplayInfo,
    data_url: String,
    cursor: Point,
}

struct Session {
    id: String,
    hidden: Vec<WebviewWindow>,
    displays: HashMap<i64, DisplayInfo>,
    overlays: HashMap<i64, WebviewWindow>,
    active_display_id: i64,
    fullscreen_target_id: Option<i64>,
}

struct AutoScroll {
    owner: String,
    display_id: i64,
    region: SelectionRect,
    stop: Arc<AtomicBool>,
}

struct Inner {
    session: Option<Session>,
    pending_inits: HashMap<String, OverlayInit>,
    ready: HashMap<String, mpsc::Sender<()>>,
    busy: bool,
    prewarm_pending: bool,
    auto_scroll: Option<AutoScroll>,
    last_capture_source: &'static str,
    last_release_generation: u64,
}

pub struct CaptureService {
    inner: Mutex<Inner>,
    settings: Arc<SettingsStore>,
    library: Arc<Library>,
    icon_path: PathBuf,
}

fn delay(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn same_display(left: &DisplayInfo, right: &DisplayInfo) -> bool {
    left.id == right.id
}

fn physical_rect(display: &DisplayInfo) -> Rect {
    Rect {
        x: (display.bounds.x as f64 * display.scale_factor).round() as i32,
        y: (display.bounds.y as f64 * display.scale_factor).round() as i32,
        width: (display.bounds.width as f64 * display.scale_factor)
            .round()
            .max(1.0) as i32,
        height: (display.bounds.height as f64 * display.scale_factor)
            .round()
            .max(1.0) as i32,
    }
}

fn monitor_for<'a>(
    display: &DisplayInfo,
    monitors: &'a [xcap::Monitor],
) -> Option<&'a xcap::Monitor> {
    let expected = physical_rect(display);
    monitors
        .iter()
        .find(|monitor| {
            let Ok(x) = monitor.x() else { return false };
            let Ok(y) = monitor.y() else { return false };
            let Ok(width) = monitor.width() else {
                return false;
            };
            let Ok(height) = monitor.height() else {
                return false;
            };
            (x - expected.x).abs() <= 2
                && (y - expected.y).abs() <= 2
                && (width as i32 - expected.width).abs() <= 2
                && (height as i32 - expected.height).abs() <= 2
        })
        .or_else(|| {
            monitors.iter().find(|monitor| {
                monitor
                    .is_primary()
                    .map(|primary| primary == display.primary)
                    .unwrap_or(false)
            })
        })
}

fn capture_monitor(monitor: &xcap::Monitor) -> Result<image::RgbaImage, String> {
    monitor
        .capture_image()
        .map_err(|error| format!("Screen capture failed: {error}"))
}

fn png_data_url(image: &image::RgbaImage) -> Result<String, String> {
    let dynamic = image::DynamicImage::ImageRgba8(image.clone());
    let bytes = util::encode_png_fast(&dynamic)?;
    Ok(util::png_data_url(&bytes))
}

fn capture_display_now(app: &AppHandle, display: &DisplayInfo) -> Result<DisplayCapture, String> {
    let monitors =
        xcap::Monitor::all().map_err(|error| format!("Screen capture failed: {error}"))?;
    let monitor = monitor_for(display, &monitors).ok_or_else(|| {
        format!(
            "Display {} could not be matched to a monitor",
            display.label
        )
    })?;
    let image = capture_monitor(monitor)?;
    let cursor = display::cursor_point(app);
    Ok(DisplayCapture {
        display: display.clone(),
        data_url: png_data_url(&image)?,
        cursor: Point {
            x: cursor.0 - display.bounds.x,
            y: cursor.1 - display.bounds.y,
        },
    })
}

fn crop_region(
    image: &image::RgbaImage,
    display: &DisplayInfo,
    region: &SelectionRect,
) -> Result<image::RgbaImage, String> {
    let physical = physical_rect(display);
    let ratio_x = image.width() as f64 / physical.width.max(1) as f64;
    let ratio_y = image.height() as f64 / physical.height.max(1) as f64;
    let x = ((region.x * ratio_x).round() as i64).clamp(0, image.width().saturating_sub(1) as i64)
        as u32;
    let y = ((region.y * ratio_y).round() as i64).clamp(0, image.height().saturating_sub(1) as i64)
        as u32;
    let width = ((region.width * ratio_x).round() as i64)
        .clamp(1, image.width().saturating_sub(x) as i64) as u32;
    let height = ((region.height * ratio_y).round() as i64)
        .clamp(1, image.height().saturating_sub(y) as i64) as u32;
    Ok(image::imageops::crop_imm(image, x, y, width, height).to_image())
}

impl CaptureService {
    pub fn new(settings: Arc<SettingsStore>, library: Arc<Library>) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                session: None,
                pending_inits: HashMap::new(),
                ready: HashMap::new(),
                busy: false,
                prewarm_pending: false,
                auto_scroll: None,
                last_capture_source: "native",
                last_release_generation: 0,
            }),
            settings,
            library,
            icon_path: crate::paths::resource_file("icon.png")
                .unwrap_or_else(|| paths().resources_dir.join("icon.png")),
        })
    }

    pub fn is_capturing(&self) -> bool {
        let inner = self.inner.lock();
        inner.session.is_some() || inner.busy
    }

    pub fn get_overlay_init(&self, label: &str) -> Option<OverlayInit> {
        self.inner.lock().pending_inits.get(label).cloned()
    }

    pub fn mark_overlay_ready(&self, label: &str) {
        let sender = self.inner.lock().ready.remove(label);
        if let Some(sender) = sender {
            let _ = sender.send(());
        }
    }

    pub fn focus_overlay(&self, app: &AppHandle, label: &str) {
        if let Some(window) = app.get_webview_window(label) {
            crate::windowing::focus_window(&window);
        }
    }

    pub fn set_interactive(&self, app: &AppHandle, label: &str, interactive: bool) {
        if !self.inner.lock().pending_inits.contains_key(label) {
            return;
        }
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.set_ignore_cursor_events(!interactive);
        }
    }

    pub fn set_recording_mode(&self, app: &AppHandle, label: &str, active: bool) {
        let inner = self.inner.lock();
        let Some(session) = inner.session.as_ref() else {
            return;
        };
        let Some(source) = app.get_webview_window(label) else {
            return;
        };
        for window in session.overlays.values() {
            if window.label() == source.label() {
                continue;
            }
            if active {
                crate::windowing::hide_window(window);
            } else {
                let _ = window.show();
            }
        }
    }

    pub fn prewarm(&self, app: &AppHandle) {
        let mut inner = self.inner.lock();
        if inner.session.is_some() || inner.busy {
            inner.prewarm_pending = true;
            return;
        }
        inner.prewarm_pending = false;
        drop(inner);
        let displays = display::all_displays(app);
        for display in &displays {
            let _ = crate::windowing::ensure_overlay(app, display);
        }
        self.schedule_overlay_release(app.clone());
    }

    fn schedule_overlay_release(&self, app: AppHandle) {
        let generation = {
            let mut inner = self.inner.lock();
            inner.last_release_generation += 1;
            inner.last_release_generation
        };
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(120));
            if let Some(service) = app.try_state::<Arc<CaptureService>>() {
                let inner = service.inner.lock();
                if inner.last_release_generation == generation
                    && inner.session.is_none()
                    && !inner.busy
                {
                    drop(inner);
                    crate::windowing::release_overlays(&app);
                }
            }
        });
    }

    pub fn start_region(&self, app: &AppHandle) -> Result<(), String> {
        if self.is_capturing() {
            return Ok(());
        }
        if app
            .try_state::<Arc<crate::recording::RecordingService>>()
            .map(|recording| recording.is_active())
            .unwrap_or(false)
        {
            return Ok(());
        }
        if let Some(live) = app.try_state::<Arc<crate::live::LiveService>>() {
            live.stop(app);
        }
        {
            let mut inner = self.inner.lock();
            if inner.session.is_some() {
                drop(inner);
                self.focus_active(app);
                return Ok(());
            }
            if inner.busy {
                return Ok(());
            }
            inner.busy = true;
        }
        let started = Instant::now();
        let hidden = crate::windowing::hide_for_capture(app);
        delay(80);
        let displays = display::all_displays(app);
        let cursor = display::cursor_point(app);
        let cursor_display = display::display_at(app, cursor);
        let mut captures: Vec<DisplayCapture> = Vec::new();
        for display in &displays {
            match capture_display_now(app, display) {
                Ok(capture) => captures.push(capture),
                Err(error) => {
                    logger::error_meta(
                        "Could not capture a display",
                        json!({ "error": error, "display": display.label }),
                    );
                    crate::windowing::restore_after_capture(&hidden);
                    self.inner.lock().busy = false;
                    show_error("Could not capture the screen", &error);
                    return Err(error);
                }
            }
        }
        if captures.is_empty() {
            crate::windowing::restore_after_capture(&hidden);
            self.inner.lock().busy = false;
            let message = "No display was available to capture.";
            show_error("Could not capture the screen", message);
            return Err(message.into());
        }
        let session_id = format!("cap_{:x}", chrono::Utc::now().timestamp_millis());
        let mut overlays = HashMap::new();
        let mut pending_inits = HashMap::new();
        let mut ready_senders: HashMap<String, (mpsc::Sender<()>, mpsc::Receiver<()>)> =
            HashMap::new();
        let settings = self.settings.get();
        let sorted_displays = displays.clone();
        let active_display_id = if displays
            .iter()
            .any(|display| display.id == cursor_display.id)
        {
            cursor_display.id
        } else {
            captures[0].display.id
        };
        for capture in &captures {
            let window = crate::windowing::ensure_overlay(app, &capture.display)?;
            let label = window.label().to_string();
            let init = OverlayInit {
                session_id: session_id.clone(),
                display: capture.display.clone(),
                displays: sorted_displays.clone(),
                fullscreen_target_id: None,
                image_data_url: capture.data_url.clone(),
                settings: settings.clone(),
                last_region: last_region_for(&self.settings, capture.display.id),
                cursor: capture.cursor.clone(),
            };
            pending_inits.insert(label.clone(), init.clone());
            let (sender, receiver) = mpsc::channel();
            ready_senders.insert(label.clone(), (sender, receiver));
            let _ = window.emit("capture:overlay-push", init);
            overlays.insert(capture.display.id, window);
        }
        {
            let mut inner = self.inner.lock();
            inner.session = Some(Session {
                id: session_id.clone(),
                hidden: hidden.clone(),
                displays: captures
                    .iter()
                    .map(|capture| (capture.display.id, capture.display.clone()))
                    .collect(),
                overlays,
                active_display_id,
                fullscreen_target_id: None,
            });
            inner.pending_inits = pending_inits;
            for (label, (sender, _receiver)) in &ready_senders {
                inner.ready.insert(label.clone(), sender.clone());
            }
        }
        let active_label = crate::windowing::overlay_label(active_display_id);
        if let Some((_sender, receiver)) = ready_senders.get(&active_label) {
            let _ = receiver.recv_timeout(Duration::from_millis(2500));
        }
        let still_active = {
            let inner = self.inner.lock();
            inner
                .session
                .as_ref()
                .map(|session| session.id == session_id)
                .unwrap_or(false)
        };
        if !still_active {
            self.inner.lock().busy = false;
            return Ok(());
        }
        if let Some(window) = app.get_webview_window(&active_label) {
            let _ = window.set_ignore_cursor_events(false);
            crate::windowing::focus_window(&window);
        }
        self.inner.lock().busy = false;
        logger::info_meta(
            "Capture overlay ready",
            json!({
                "captureMs": started.elapsed().as_millis() as u64,
                "source": "xcap"
            }),
        );
        // Other displays join as soon as their image is decoded.
        for (label, (_sender, receiver)) in ready_senders {
            if label == active_label {
                continue;
            }
            let app = app.clone();
            let session_id = session_id.clone();
            std::thread::spawn(move || {
                let _ = receiver.recv_timeout(Duration::from_millis(2500));
                // The user may have confirmed or cancelled while this overlay
                // was still decoding. Never re-show a window from a finished
                // session; hold the lock so teardown cannot race the show.
                let Some(service) = app.try_state::<Arc<CaptureService>>() else {
                    return;
                };
                let Some(window) = app.get_webview_window(&label) else {
                    return;
                };
                let inner = service.inner.lock();
                let still_active = inner
                    .session
                    .as_ref()
                    .map(|session| session.id == session_id)
                    .unwrap_or(false)
                    && inner.pending_inits.contains_key(&label);
                if still_active {
                    crate::windowing::show_inactive(&window);
                }
            });
        }
        Ok(())
    }

    fn focus_active(&self, app: &AppHandle) {
        let display_id = {
            let inner = self.inner.lock();
            inner
                .session
                .as_ref()
                .map(|session| session.active_display_id)
        };
        let Some(display_id) = display_id else {
            return;
        };
        if let Some(window) = app.get_webview_window(&crate::windowing::overlay_label(display_id)) {
            crate::windowing::focus_window(&window);
        }
    }

    pub fn start_fullscreen(&self, app: &AppHandle, action: &str) -> Result<(), String> {
        if self.is_capturing() {
            return Ok(());
        }
        if !["edit", "copy", "save", "print"].contains(&action) {
            return Err("Invalid capture action".into());
        }
        if app
            .try_state::<Arc<crate::recording::RecordingService>>()
            .map(|recording| recording.is_active())
            .unwrap_or(false)
        {
            return Ok(());
        }
        if let Some(live) = app.try_state::<Arc<crate::live::LiveService>>() {
            live.stop(app);
        }
        self.inner.lock().busy = true;
        let hidden = crate::windowing::hide_for_capture(app);
        delay(80);
        let cursor = display::cursor_point(app);
        let display = display::display_at(app, cursor);
        let result = capture_display_now(app, &display);
        crate::windowing::restore_after_capture(&hidden);
        match result {
            Ok(capture) => {
                let selection = SelectionRect {
                    x: 0.0,
                    y: 0.0,
                    width: display.bounds.width as f64,
                    height: display.bounds.height as f64,
                };
                let process = self.process_capture(
                    app,
                    &capture.data_url,
                    &display,
                    action,
                    &selection,
                    "fullscreen",
                    None,
                );
                self.inner.lock().busy = false;
                process
            }
            Err(error) => {
                self.inner.lock().busy = false;
                show_error("Could not capture the screen", &error);
                Err(error)
            }
        }
    }

    pub fn confirm(
        &self,
        app: &AppHandle,
        label: &str,
        payload: OverlayConfirm,
    ) -> Result<(), String> {
        let prepared = {
            let inner = self.inner.lock();
            if let Some(session) = inner.session.as_ref() {
                if session.id != payload.session_id {
                    Err((
                        true,
                        format!(
                            "Capture session has expired (window {label}, got {}, active {})",
                            payload.session_id, session.id
                        ),
                    ))
                } else {
                    let label_matches = inner
                        .pending_inits
                        .get(label)
                        .map(|init| init.display.id == payload.display_id)
                        .unwrap_or(false);
                    let display_matches = inner
                        .pending_inits
                        .values()
                        .any(|init| init.display.id == payload.display_id);
                    if !label_matches && !display_matches {
                        Err((
                            false,
                            format!(
                                "Capture window mismatch (window {label}, payload display {}, pending: {:?})",
                                payload.display_id,
                                inner.pending_inits.keys().collect::<Vec<_>>()
                            ),
                        ))
                    } else if let Some(display) = session.displays.get(&payload.display_id).cloned()
                    {
                        Ok((display, session.hidden.clone()))
                    } else {
                        Err((false, "Unknown display".to_string()))
                    }
                }
            } else {
                Err((true, "Capture session has expired".to_string()))
            }
        };
        let (display, hidden) = match prepared {
            Ok(value) => value,
            Err((stale, error)) => {
                if stale {
                    // A stale overlay must never trap the desktop. Reset every
                    // overlay window so the user is back to normal.
                    self.cancel_session(app);
                }
                return Err(error);
            }
        };
        let result = self.process_capture(
            app,
            &payload.data_url,
            &display,
            &payload.action,
            &payload.selection,
            "region",
            app.get_webview_window(label),
        );
        self.end_session(app, &hidden);
        result
    }

    pub fn cancel(&self, app: &AppHandle, _label: Option<&str>) {
        // Any overlay (even one from an already-finished session) closing must
        // tear down the whole capture and bring every monitor back to normal.
        self.cancel_session(app);
    }

    fn cancel_session(&self, app: &AppHandle) {
        let hidden = {
            let mut inner = self.inner.lock();
            let hidden = inner
                .session
                .take()
                .map(|session| session.hidden)
                .unwrap_or_default();
            inner.pending_inits.clear();
            inner.ready.clear();
            hidden
        };
        self.end_session(app, &hidden);
    }

    fn end_session(&self, app: &AppHandle, hidden: &[WebviewWindow]) {
        self.stop_auto_scroll();
        {
            let mut inner = self.inner.lock();
            inner.session = None;
            inner.pending_inits.clear();
            inner.ready.clear();
        }
        emit_to_overlays(app, "capture:overlay-reset", json!({}));
        crate::windowing::hide_overlays(app);
        crate::windowing::restore_after_capture(hidden);
        if self.inner.lock().prewarm_pending {
            self.prewarm(app);
        }
        self.schedule_overlay_release(app.clone());
    }

    fn process_capture(
        &self,
        app: &AppHandle,
        data_url: &str,
        display: &DisplayInfo,
        action: &str,
        selection: &SelectionRect,
        source: &str,
        parent: Option<WebviewWindow>,
    ) -> Result<(), String> {
        let settings = self.settings.get();
        if source == "region"
            && settings
                .pointer("/capture/keepSelection")
                .and_then(Value::as_bool)
                .unwrap_or(true)
        {
            let region = json!({
                "displayId": display.id,
                "x": selection.x.round() as i64,
                "y": selection.y.round() as i64,
                "width": selection.width.round().max(1.0) as i64,
                "height": selection.height.round().max(1.0) as i64,
            });
            self.settings.set_value(&["capture", "lastRegion"], region);
        }
        match action {
            "edit" => {
                let record =
                    self.library
                        .add_capture(data_url, source, Some(display.label.clone()))?;
                if settings
                    .pointer("/capture/copyImageAfterCapture")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    let _ = copy_data_url(self.settings.as_ref(), data_url, false);
                }
                crate::windowing::show_editor(app, &record.id)?;
                Ok(())
            }
            "copy" => copy_data_url(self.settings.as_ref(), data_url, true),
            "save" => {
                let format = self.settings.save_format();
                let result = save_data_url_dialog(
                    self.settings.as_ref(),
                    data_url,
                    &format,
                    self.settings.jpeg_quality(),
                    None,
                    parent.as_ref(),
                )?;
                if let Some(path) = result.path {
                    self.notify("Screenshot saved", &path, Some(PathBuf::from(&path)));
                    if settings
                        .pointer("/save/openFolderAfterSave")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                    {
                        let _ = reveal_in_folder(&path);
                    }
                }
                Ok(())
            }
            "print" => crate::print::print_image(app, data_url),
            _ => Err("Invalid capture action".into()),
        }
    }

    pub fn capture_region_frame(
        &self,
        app: &AppHandle,
        label: &str,
        display_id: i64,
        region: &SelectionRect,
    ) -> Result<CaptureFrame, String> {
        {
            let inner = self.inner.lock();
            let Some(init) = inner.pending_inits.get(label) else {
                return Err("Capture session has expired".into());
            };
            if init.display.id != display_id {
                return Err("Capture window mismatch".into());
            }
        }
        let display =
            display::display_by_id(app, display_id).ok_or_else(|| "Unknown display".to_string())?;
        let monitors =
            xcap::Monitor::all().map_err(|error| format!("Screen capture failed: {error}"))?;
        let monitor = monitor_for(&display, &monitors)
            .ok_or_else(|| "Display could not be matched to a monitor".to_string())?;
        let physical = physical_rect(&display);
        let scale = display.scale_factor.max(0.1);
        let x = (region.x * scale)
            .round()
            .clamp(0.0, physical.width.saturating_sub(1) as f64) as u32;
        let y = (region.y * scale)
            .round()
            .clamp(0.0, physical.height.saturating_sub(1) as f64) as u32;
        let width = (region.width * scale)
            .round()
            .clamp(1.0, (physical.width - x as i32).max(1) as f64) as u32;
        let height = (region.height * scale)
            .round()
            .clamp(1.0, (physical.height - y as i32).max(1) as f64) as u32;
        let image = monitor
            .capture_region(x, y, width, height)
            .map_err(|error| format!("Screen capture failed: {error}"))?;
        Ok(CaptureFrame {
            data_url: png_data_url(&image)?,
            width: image.width(),
            height: image.height(),
        })
    }

    pub fn capture_display_data_url(
        &self,
        app: &AppHandle,
        display_id: i64,
    ) -> Result<(String, DisplayInfo), String> {
        let display = display::display_by_id(app, display_id)
            .unwrap_or_else(|| display::display_at(app, display::cursor_point(app)));
        let capture = capture_display_now(app, &display)?;
        Ok((capture.data_url, capture.display))
    }

    pub fn select_display(
        &self,
        app: &AppHandle,
        label: &str,
        display_id: i64,
        fullscreen: bool,
    ) -> Result<(), String> {
        let session_id = {
            let mut inner = self.inner.lock();
            if !inner.pending_inits.contains_key(label) {
                return Err("Capture window mismatch".into());
            }
            let Some(session) = inner.session.as_mut() else {
                return Err("Capture session has expired".into());
            };
            session.active_display_id = display_id;
            session.fullscreen_target_id = if fullscreen { Some(display_id) } else { None };
            session.id.clone()
        };
        emit_to_overlays(
            app,
            "capture:overlay-select",
            json!({ "displayId": display_id, "fullscreen": fullscreen }),
        );
        if let Some(window) = app.get_webview_window(&crate::windowing::overlay_label(display_id)) {
            let _ = window.set_ignore_cursor_events(false);
            crate::windowing::focus_window(&window);
        }
        let _ = session_id;
        Ok(())
    }

    pub fn start_auto_scroll(
        &self,
        app: &AppHandle,
        label: &str,
        request: AutoScrollRequest,
    ) -> Result<AutoScrollResult, String> {
        #[cfg(not(target_os = "windows"))]
        {
            let _ = app;
            let _ = label;
            let _ = request;
            return Ok(AutoScrollResult {
                started: false,
                message: Some("Automatic scrolling is available on Windows only.".into()),
            });
        }
        #[cfg(target_os = "windows")]
        {
            let display = {
                let inner = self.inner.lock();
                let init = inner
                    .pending_inits
                    .get(label)
                    .ok_or_else(|| "Capture session has expired".to_string())?;
                if request.display_id != init.display.id {
                    return Err("Capture window mismatch".into());
                }
                init.display.clone()
            };
            if request.region.width < 8.0 || request.region.height < 8.0 {
                return Ok(AutoScrollResult {
                    started: false,
                    message: Some("Choose a wider area before starting Auto-scroll.".into()),
                });
            }
            let cursor = display::cursor_point(app);
            if !point_in_region(cursor, &display, &request.region) {
                return Ok(AutoScrollResult {
                    started: false,
                    message: Some(
                        "Move the pointer inside the selected area, then press Auto-scroll again."
                            .into(),
                    ),
                });
            }
            self.stop_auto_scroll();
            let stop = Arc::new(AtomicBool::new(false));
            self.inner.lock().auto_scroll = Some(AutoScroll {
                owner: label.to_string(),
                display_id: display.id,
                region: request.region.clone(),
                stop: stop.clone(),
            });
            let app = app.clone();
            let owner = label.to_string();
            let display = display.clone();
            let region = request.region.clone();
            std::thread::spawn(move || {
                let mut next_wheel = Instant::now();
                loop {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    let now = Instant::now();
                    if now >= next_wheel {
                        send_wheel();
                        next_wheel = now + Duration::from_millis(520);
                    }
                    let cursor = display::cursor_point(&app);
                    if !point_in_region(cursor, &display, &region) {
                        if let Some(window) = app.get_webview_window(&owner) {
                            let _ = window.emit(
                                "capture:auto-scroll-ended",
                                json!({ "reason": "Auto-scroll stopped because the pointer left the selected area." }),
                            );
                        }
                        stop.store(true, Ordering::Relaxed);
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(180));
                }
            });
            Ok(AutoScrollResult {
                started: true,
                message: None,
            })
        }
    }

    pub fn stop_auto_scroll(&self) {
        if let Some(auto) = self.inner.lock().auto_scroll.take() {
            auto.stop.store(true, Ordering::Relaxed);
        }
    }

    pub fn dismiss(self: &Arc<Self>, app: &AppHandle) {
        self.cancel_session(app);
    }

    pub fn notify(&self, title: &str, body: &str, reveal: Option<PathBuf>) {
        if !self.settings.notifications_enabled() {
            return;
        }
        let title = title.to_string();
        let body = body.to_string();
        crate::notify::notify(Some(&self.icon_path), &title, &body);
        let _ = reveal;
    }
}

fn point_in_region(point: (i32, i32), display: &DisplayInfo, region: &SelectionRect) -> bool {
    let left = display.bounds.x as f64 + region.x;
    let top = display.bounds.y as f64 + region.y;
    let right = left + region.width;
    let bottom = top + region.height;
    point.0 as f64 >= left
        && point.0 as f64 <= right
        && point.1 as f64 >= top
        && point.1 as f64 <= bottom
}

fn last_region_for(settings: &SettingsStore, display_id: i64) -> Option<SelectionRect> {
    if !settings.boolean(&["capture", "keepSelection"], true) {
        return None;
    }
    let region = settings.capture_last_region()?;
    if region.get("displayId").and_then(Value::as_i64) != Some(display_id) {
        return None;
    }
    Some(SelectionRect {
        x: region.get("x")?.as_f64()?,
        y: region.get("y")?.as_f64()?,
        width: region.get("width")?.as_f64()?,
        height: region.get("height")?.as_f64()?,
    })
}

fn emit_to_overlays(app: &AppHandle, event: &str, payload: Value) {
    for window in app.webview_windows().into_values() {
        if window.label().starts_with("overlay-") {
            let _ = window.emit(event, payload.clone());
        }
    }
}

pub fn copy_data_url(
    settings: &SettingsStore,
    data_url: &str,
    announce: bool,
) -> Result<(), String> {
    let payload = util::parse_data_url(data_url)?;
    let image = util::decode_image(&payload.bytes)?;
    let rgba = image.to_rgba8();
    let width = rgba.width() as usize;
    let height = rgba.height() as usize;
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| format!("Could not open the clipboard: {error}"))?;
    clipboard
        .set_image(arboard::ImageData {
            width,
            height,
            bytes: std::borrow::Cow::Owned(rgba.into_raw()),
        })
        .map_err(|error| format!("Could not copy the image: {error}"))?;
    if announce && settings.notifications_enabled() {
        let icon = crate::paths::resource_file("icon.png")
            .unwrap_or_else(|| paths().resources_dir.join("icon.png"));
        crate::notify::notify(
            Some(&icon),
            "Screenshot copied",
            "The image is on your clipboard.",
        );
    }
    Ok(())
}

pub fn save_data_url_to_folder(
    settings: &SettingsStore,
    data_url: &str,
    format: &str,
    quality: u8,
    suggested_name: Option<&str>,
) -> Result<SaveResult, String> {
    let directory = settings.save_directory();
    let path = crate::library::save_image_to_folder(
        data_url,
        format,
        quality,
        suggested_name,
        &directory,
        &settings.filename_pattern(),
        settings.optimize_png(),
    )?;
    logger::info_meta(
        "Image saved to folder",
        json!({ "path": path.display().to_string() }),
    );
    Ok(SaveResult {
        canceled: false,
        path: Some(path.display().to_string()),
    })
}

pub fn save_data_url_dialog(
    settings: &SettingsStore,
    data_url: &str,
    format: &str,
    quality: u8,
    suggested_name: Option<&str>,
    parent: Option<&WebviewWindow>,
) -> Result<SaveResult, String> {
    let payload = util::parse_data_url(data_url)?;
    let image = util::decode_image(&payload.bytes)?;
    let bytes = if format == "jpeg" {
        util::encode_jpeg(&image, quality)?
    } else if settings.optimize_png() {
        util::encode_png(&image)?
    } else {
        payload.bytes
    };
    let directory = settings.save_directory();
    let _ = std::fs::create_dir_all(&directory);
    let base = util::sanitize_filename(
        suggested_name.unwrap_or(&util::format_filename(&settings.filename_pattern())),
    );
    let extension = util::extension_for(format);
    let candidate = util::unique_path(&directory, &base, extension);
    if let Some(target) = util::e2e_path("SNAPLEAF_E2E_SAVE_PATH") {
        std::fs::write(&target, &bytes)
            .map_err(|error| format!("Could not write the screenshot: {error}"))?;
        return Ok(SaveResult {
            canceled: false,
            path: Some(target.display().to_string()),
        });
    }
    let mut dialog = rfd::FileDialog::new()
        .set_title("Save screenshot")
        .set_directory(&directory)
        .set_file_name(format!("{base}.{extension}"))
        .add_filter(
            if format == "jpeg" {
                "JPEG image"
            } else {
                "PNG image"
            },
            &[if extension == "jpg" { "jpg" } else { "png" }, extension],
        );
    if let Some(parent) = parent {
        dialog = dialog.set_parent(parent);
    }
    let Some(target) = dialog.save_file() else {
        return Ok(SaveResult {
            canceled: true,
            path: None,
        });
    };
    std::fs::write(&target, &bytes)
        .map_err(|error| format!("Could not write the screenshot: {error}"))?;
    logger::info_meta(
        "Screenshot saved",
        json!({ "path": target.display().to_string(), "bytes": bytes.len() }),
    );
    let _ = candidate;
    Ok(SaveResult {
        canceled: false,
        path: Some(target.display().to_string()),
    })
}

fn show_error(message: &str, detail: &str) {
    let _ = rfd::MessageDialog::new()
        .set_title("Snapleaf")
        .set_description(format!("{message}\n\n{detail}"))
        .set_level(rfd::MessageLevel::Error)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

pub fn reveal_in_folder(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{path}"))
            .spawn()
            .map_err(|error| error.to_string())?;
        let _ = status;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", path])
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let parent = std::path::Path::new(path)
            .parent()
            .map(|value| value.display().to_string())
            .unwrap_or_else(|| path.to_string());
        open::that(parent).map_err(|error| error.to_string())
    }
}

#[cfg(target_os = "windows")]
fn send_wheel() {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput,
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: (-120i32) as u32,
                dwFlags: MOUSEEVENTF_WHEEL,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        let _ = SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(not(target_os = "windows"))]
fn send_wheel() {}
