use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::display::{self, DisplayInfo, Rect};
use crate::library::Library;
use crate::logger;
use crate::settings::SettingsStore;
use crate::util;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveInit {
    pub tool: String,
    pub settings: Value,
    pub display: DisplayInfo,
    pub displays: Vec<DisplayInfo>,
    pub window_bounds: Rect,
    pub toolbar: bool,
    pub fresh: bool,
    pub document: Vec<Value>,
    pub document_bounds: Option<Rect>,
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveState {
    pub active: bool,
    pub paused: bool,
    pub locked: bool,
    pub tool: String,
    pub settings: Value,
    pub toolbar_display_id: Option<i64>,
    pub spotlight: Option<Rect>,
    pub prompt_open: bool,
}

#[derive(Clone)]
struct Document {
    annotations: Vec<Value>,
    bounds: Rect,
    label: String,
}

struct Drag {
    source_display_id: i64,
    grab: (f64, f64),
    size: (f64, f64),
    collapsed: bool,
    stop: Arc<AtomicBool>,
    safety: Instant,
}

struct Inner {
    active: bool,
    paused: bool,
    locked: bool,
    prompt_open: bool,
    tool: String,
    held_tool: Option<String>,
    hovered_toolbar: bool,
    spotlight: Option<Rect>,
    toolbar_display_id: Option<i64>,
    windows: HashMap<i64, WebviewWindow>,
    documents: HashMap<i64, Document>,
    drag: Option<Drag>,
    spotlight_stop: Arc<AtomicBool>,
    toolbar_bounds: Option<Rect>,
    toolbar_collapsed: bool,
}

pub struct LiveService {
    inner: Mutex<Inner>,
    settings: Arc<SettingsStore>,
    library: Arc<Library>,
}

fn display_label(displays: &[DisplayInfo], display: &DisplayInfo) -> String {
    if !display.label.trim().is_empty() {
        return display.label.clone();
    }
    let index = displays
        .iter()
        .position(|item| item.id == display.id)
        .unwrap_or(0);
    format!("Display {}", index + 1)
}

fn same_rect(left: &Rect, right: &Rect) -> bool {
    left.x == right.x
        && left.y == right.y
        && left.width == right.width
        && left.height == right.height
}

impl LiveService {
    pub fn new(settings: Arc<SettingsStore>, library: Arc<Library>) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                active: false,
                paused: false,
                locked: false,
                prompt_open: false,
                tool: "pen".into(),
                held_tool: None,
                hovered_toolbar: false,
                spotlight: None,
                toolbar_display_id: None,
                windows: HashMap::new(),
                documents: HashMap::new(),
                drag: None,
                spotlight_stop: Arc::new(AtomicBool::new(false)),
                toolbar_bounds: None,
                toolbar_collapsed: false,
            }),
            settings,
            library,
        })
    }

    pub fn is_active(&self) -> bool {
        self.inner.lock().active
    }

    pub fn toggle(self: &Arc<Self>, app: &AppHandle) -> bool {
        let (active, paused) = {
            let inner = self.inner.lock();
            (inner.active, inner.paused)
        };
        if active {
            if paused {
                self.resume(app);
                return true;
            }
            let before = active;
            self.request_stop(app);
            return before;
        }
        self.start(app)
    }

    pub fn start(&self, app: &AppHandle) -> bool {
        let settings = self.settings.get();
        if !settings
            .pointer("/annotate/enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true)
        {
            logger::info("Live annotation is turned off in Settings");
            return false;
        }
        let displays = display::all_displays(app);
        if displays.is_empty() {
            return false;
        }
        let cursor = display::cursor_point(app);
        let cursor_display = display::display_at(app, cursor);
        let tool = settings
            .pointer("/annotate/defaultTool")
            .and_then(Value::as_str)
            .unwrap_or("pen")
            .to_string();
        {
            let mut inner = self.inner.lock();
            inner.toolbar_display_id = Some(cursor_display.id);
            inner.tool = tool.clone();
            inner.held_tool = None;
            inner.hovered_toolbar = false;
            inner.prompt_open = false;
            inner.paused = false;
            inner.locked = false;
            inner.spotlight = None;
            inner.spotlight_stop.store(true, Ordering::Relaxed);
            inner.spotlight_stop = Arc::new(AtomicBool::new(false));
            inner.active = true;
            inner.toolbar_bounds = None;
        }
        crate::windowing::hide_annotate_pause(app);
        self.sync_windows(app, &displays);
        self.show_windows(app, true);
        self.send_inits(app, true);
        self.send_state(app);
        self.sync_input(app, true);
        logger::info_meta(
            "Live annotation opened",
            json!({ "tool": tool, "display": cursor_display.label, "displays": displays.len() }),
        );
        true
    }

    pub fn stop(&self, app: &AppHandle) -> bool {
        let behavior = self.settings.string(&["annotate", "closeBehavior"], "hide");
        let active = self.inner.lock().active;
        if !active {
            return false;
        }
        self.finish_stop(app, if behavior == "clear" { "clear" } else { "keep" });
        true
    }

    pub fn request_stop(&self, app: &AppHandle) -> bool {
        let (active, paused, prompt_open) = {
            let inner = self.inner.lock();
            (inner.active, inner.paused, inner.prompt_open)
        };
        if !active || prompt_open {
            return false;
        }
        let behavior = self.settings.string(&["annotate", "closeBehavior"], "hide");
        if paused {
            self.finish_stop(app, if behavior == "clear" { "clear" } else { "keep" });
            return true;
        }
        if behavior == "ask" {
            let label = {
                let inner = self.inner.lock();
                inner.toolbar_display_id.and_then(|display_id| {
                    inner
                        .windows
                        .get(&display_id)
                        .map(|window| window.label().to_string())
                })
            };
            if let Some(label) = label {
                if let Some(window) = app.get_webview_window(&label) {
                    self.inner.lock().prompt_open = true;
                    let _ = window.emit("annotate:close-prompt", Value::Null);
                    self.send_state(app);
                    self.sync_input(app, true);
                    return false;
                }
            }
            self.finish_stop(app, "keep");
            return true;
        }
        self.finish_stop(app, if behavior == "clear" { "clear" } else { "keep" });
        true
    }

    pub fn close_decision(&self, app: &AppHandle, label: &str, decision: &str) {
        let valid = {
            let inner = self.inner.lock();
            inner.active
                && inner.prompt_open
                && inner.windows.values().any(|window| window.label() == label)
        };
        if !valid {
            return;
        }
        if decision == "cancel" {
            self.inner.lock().prompt_open = false;
            self.send_state(app);
            self.sync_input(app, true);
            return;
        }
        if decision != "clear" && decision != "keep" {
            return;
        }
        self.inner.lock().prompt_open = false;
        self.finish_stop(app, decision);
    }

    pub fn pause(&self, app: &AppHandle) -> bool {
        let (active, paused) = {
            let inner = self.inner.lock();
            (inner.active, inner.paused)
        };
        if !active {
            return false;
        }
        if paused {
            return true;
        }
        {
            let mut inner = self.inner.lock();
            inner.paused = true;
            inner.prompt_open = false;
            inner.hovered_toolbar = false;
            inner.held_tool = None;
            inner.spotlight_stop.store(true, Ordering::Relaxed);
            inner.drag = None;
        }
        self.hide_windows(app);
        let toolbar_display = self.inner.lock().toolbar_display_id;
        let _ = crate::windowing::show_annotate_pause(app, toolbar_display);
        self.send_state(app);
        self.sync_input(app, false);
        logger::info("Live annotation paused");
        true
    }

    pub fn resume(self: &Arc<Self>, app: &AppHandle) -> bool {
        let (active, paused) = {
            let inner = self.inner.lock();
            (inner.active, inner.paused)
        };
        if !active || !paused {
            return active;
        }
        {
            let mut inner = self.inner.lock();
            inner.paused = false;
            inner.hovered_toolbar = false;
            inner.spotlight_stop = Arc::new(AtomicBool::new(false));
        }
        crate::windowing::hide_annotate_pause(app);
        let displays = display::all_displays(app);
        self.sync_windows(app, &displays);
        self.show_windows(app, true);
        self.send_inits(app, false);
        self.send_state(app);
        self.sync_input(app, true);
        let spotlight = self.inner.lock().spotlight.clone();
        if spotlight.is_some() {
            self.start_spotlight_refresh(app);
        }
        logger::info("Live annotation resumed");
        true
    }

    pub fn set_paused(self: &Arc<Self>, app: &AppHandle, label: &str, paused: bool) {
        if !self.entry_exists(label) {
            return;
        }
        if paused {
            self.pause(app);
        } else {
            self.resume(app);
        }
    }

    pub fn set_locked(&self, app: &AppHandle, label: &str, locked: bool) {
        if !self.entry_exists(label) {
            return;
        }
        let changed = {
            let mut inner = self.inner.lock();
            let next = locked;
            if inner.locked == next {
                false
            } else {
                inner.locked = next;
                true
            }
        };
        if changed {
            self.send_state(app);
            self.sync_input(app, false);
        }
    }

    pub fn apply(&self, app: &AppHandle, settings: &Value) {
        if !self.inner.lock().active {
            return;
        }
        if !settings
            .pointer("/annotate/enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true)
        {
            self.stop(app);
            return;
        }
        self.send_state(app);
    }

    pub fn refresh_window(&self, app: &AppHandle) {
        let active = self.inner.lock().active;
        if !active {
            return;
        }
        {
            let mut inner = self.inner.lock();
            inner.drag = None;
            inner.spotlight = None;
            inner.spotlight_stop.store(true, Ordering::Relaxed);
            inner.hovered_toolbar = false;
            inner.held_tool = None;
        }
        crate::windowing::hide_annotate_drag(app);
        let displays = display::all_displays(app);
        if displays.is_empty() {
            self.stop(app);
            return;
        }
        self.migrate_documents(&displays);
        self.sync_windows(app, &displays);
        let toolbar_display = self.inner.lock().toolbar_display_id;
        if toolbar_display
            .map(|id| !displays.iter().any(|display| display.id == id))
            .unwrap_or(true)
        {
            let cursor = display::cursor_point(app);
            self.inner.lock().toolbar_display_id = Some(display::display_at(app, cursor).id);
        }
        if !self.inner.lock().paused {
            self.show_windows(app, false);
        } else {
            let toolbar = self.inner.lock().toolbar_display_id;
            let _ = crate::windowing::show_annotate_pause(app, toolbar);
        }
        self.send_inits(app, false);
        self.send_state(app);
        self.sync_input(app, false);
    }

    pub fn get_init(&self, app: &AppHandle, label: &str) -> Option<LiveInit> {
        let _ = app;
        let inner = self.inner.lock();
        if !inner.active || inner.paused {
            return None;
        }
        let (display_id, _) = inner
            .windows
            .iter()
            .find(|(_, window)| window.label() == label)?;
        let display = display::display_by_id(app, *display_id)?;
        Some(build_init(&inner, &self.settings, app, &display, true))
    }

    pub fn select_tool(&self, app: &AppHandle, label: &str, tool: &str) {
        let display_id = {
            let inner = self.inner.lock();
            if !inner.windows.values().any(|window| window.label() == label) {
                return;
            }
            inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
                .map(|(id, _)| *id)
        };
        let valid = matches!(
            tool,
            "pointer"
                | "select"
                | "magnifier"
                | "laser"
                | "pen"
                | "highlighter"
                | "pixelEraser"
                | "eraser"
                | "line"
                | "curve"
                | "curvedArrow"
                | "arrow"
                | "rect"
                | "ellipse"
                | "triangle"
                | "diamond"
                | "text"
                | "note"
                | "step"
                | "emoji"
                | "reaction"
                | "eyedropper"
        );
        if !valid {
            return;
        }
        {
            let mut inner = self.inner.lock();
            inner.tool = tool.to_string();
            inner.held_tool = None;
        }
        self.send_state(app);
        let is_toolbar = display_id == self.inner.lock().toolbar_display_id;
        self.sync_input(app, is_toolbar);
    }

    pub fn move_toolbar(&self, app: &AppHandle, label: &str, display_id: i64) {
        {
            let inner = self.inner.lock();
            let Some((source_display, _)) = inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
            else {
                return;
            };
            if Some(*source_display) != inner.toolbar_display_id || inner.paused {
                return;
            }
            if !inner.windows.contains_key(&display_id) {
                return;
            }
        }
        self.cancel_toolbar_drag(app);
        self.inner.lock().toolbar_display_id = Some(display_id);
        {
            let mut inner = self.inner.lock();
            inner.hovered_toolbar = false;
            inner.held_tool = None;
            inner.toolbar_bounds = None;
        }
        self.send_state(app);
        self.sync_input(app, true);
    }

    pub fn begin_toolbar_drag(&self, app: &AppHandle, label: &str, drag: &Value) -> bool {
        let pointer = point_value(drag.get("pointer"));
        let grab = point_value(drag.get("grab"));
        let size = drag.get("size").and_then(|value| {
            Some((
                value.get("width")?.as_f64()?,
                value.get("height")?.as_f64()?,
            ))
        });
        let (Some(pointer), Some(grab), Some(size)) = (pointer, grab, size) else {
            return false;
        };
        if !(1.0..=10000.0).contains(&size.0) || !(1.0..=10000.0).contains(&size.1) {
            return false;
        }
        let source_display_id = {
            let inner = self.inner.lock();
            if inner.paused || !inner.active {
                return false;
            }
            let Some((display_id, _)) = inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
            else {
                return false;
            };
            if Some(*display_id) != inner.toolbar_display_id {
                return false;
            }
            *display_id
        };
        self.cancel_toolbar_drag(app);
        let stop = Arc::new(AtomicBool::new(false));
        self.inner.lock().drag = Some(Drag {
            source_display_id,
            grab,
            size,
            collapsed: drag
                .get("collapsed")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            stop: stop.clone(),
            safety: Instant::now(),
        });
        let _ = crate::windowing::show_annotate_drag(app);
        crate::windowing::move_annotate_drag(app, (pointer.0 as i32, pointer.1 as i32));
        self.sync_input(app, false);
        let move_app = app.clone();
        let move_stop = stop.clone();
        std::thread::spawn(move || {
            while !move_stop.load(Ordering::Relaxed) {
                let point = display::cursor_point(&move_app);
                crate::windowing::move_annotate_drag(&move_app, point);
                std::thread::sleep(Duration::from_millis(16));
            }
        });
        let app = app.clone();
        let safety_stop = stop.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(30));
            if !safety_stop.load(Ordering::Relaxed) {
                safety_stop.store(true, Ordering::Relaxed);
                if let Some(service) = app.try_state::<Arc<LiveService>>() {
                    let point = display::cursor_point(&app);
                    service.end_toolbar_drag(&app, point);
                }
            }
        });
        true
    }

    pub fn end_toolbar_drag(&self, app: &AppHandle, point: (i32, i32)) {
        let drag = {
            let mut inner = self.inner.lock();
            inner.drag.take()
        };
        let Some(drag) = drag else {
            return;
        };
        drag.stop.store(true, Ordering::Relaxed);
        crate::windowing::hide_annotate_drag(app);
        if !self.inner.lock().active || self.inner.lock().paused {
            return;
        }
        let display = display::display_at(app, point);
        let window = {
            let inner = self.inner.lock();
            inner.windows.get(&display.id).cloned()
        };
        let Some(window) = window else {
            return;
        };
        let work = display.work_area;
        let bounds = display.bounds;
        let left = bounded(
            point.0 as f64 - drag.grab.0 - bounds.x as f64,
            (work.x - bounds.x + 8) as f64,
            (work.x - bounds.x + work.width) as f64 - drag.size.0 - 8.0,
        );
        let top = bounded(
            point.1 as f64 - drag.grab.1 - bounds.y as f64,
            (work.y - bounds.y + 8) as f64,
            (work.y - bounds.y + work.height) as f64 - drag.size.1 - 8.0,
        );
        let mut changed_display = false;
        {
            let mut inner = self.inner.lock();
            if inner.toolbar_display_id != Some(display.id) {
                inner.toolbar_display_id = Some(display.id);
                inner.hovered_toolbar = false;
                inner.held_tool = None;
                changed_display = true;
            }
        }
        if changed_display {
            self.send_state(app);
        }
        let _ = window.emit(
            "annotate:toolbar-drop",
            json!({
                "displayId": display.id,
                "left": left.round() as i64,
                "top": top.round() as i64,
                "collapsed": drag.collapsed
            }),
        );
        self.sync_input(app, true);
        let _ = drag.source_display_id;
    }

    pub fn cancel_toolbar_drag(&self, app: &AppHandle) {
        let drag = {
            let mut inner = self.inner.lock();
            let drag = inner.drag.take();
            drag
        };
        if let Some(drag) = drag {
            drag.stop.store(true, Ordering::Relaxed);
        }
        crate::windowing::hide_annotate_drag(app);
    }

    pub fn set_toolbar_hover(&self, app: &AppHandle, label: &str, hover: bool) {
        let changed = {
            let mut inner = self.inner.lock();
            let Some((display_id, _)) = inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
            else {
                return;
            };
            if Some(*display_id) != inner.toolbar_display_id {
                return;
            }
            if inner.hovered_toolbar == hover {
                false
            } else {
                inner.hovered_toolbar = hover;
                true
            }
        };
        if changed {
            self.sync_input(app, false);
        }
    }

    pub fn set_toolbar_bounds(
        &self,
        app: &AppHandle,
        label: &str,
        bounds: &Value,
        collapsed: bool,
    ) {
        let Some(rect) = rect_value(bounds) else {
            return;
        };
        {
            let mut inner = self.inner.lock();
            let Some((display_id, _)) = inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
            else {
                return;
            };
            if Some(*display_id) != inner.toolbar_display_id {
                return;
            }
            inner.toolbar_bounds = Some(rect);
            inner.toolbar_collapsed = collapsed;
        }
        self.sync_input(app, false);
    }

    fn poll_toolbar_hover(&self, app: &AppHandle) {
        let result = {
            let inner = self.inner.lock();
            if !inner.active || inner.paused || inner.prompt_open {
                None
            } else if inner.tool.is_empty() {
                None
            } else {
                let toolbar_display = inner.toolbar_display_id;
                let bounds = inner.toolbar_bounds.clone();
                let hovered = inner.hovered_toolbar;
                let drawing = inner
                    .held_tool
                    .clone()
                    .unwrap_or_else(|| inner.tool.clone());
                Some((toolbar_display, bounds, hovered, drawing))
            }
        };
        let Some((Some(display_id), Some(bounds), hovered, drawing)) = result else {
            return;
        };
        let Some(display) = display::display_by_id(app, display_id) else {
            return;
        };
        let point = display::cursor_point(app);
        let local_x = point.0 as f64 - display.bounds.x as f64;
        let local_y = point.1 as f64 - display.bounds.y as f64;
        let inside = local_x >= bounds.x as f64
            && local_x <= (bounds.x + bounds.width) as f64
            && local_y >= bounds.y as f64
            && local_y <= (bounds.y + bounds.height) as f64;
        if inside != hovered {
            {
                let mut inner = self.inner.lock();
                inner.hovered_toolbar = inside;
            }
            self.sync_input(app, false);
        }
        let should_ignore = drawing == "pointer" && !inside;
        if let Some(window) = self.inner.lock().windows.get(&display_id).cloned() {
            let _ = window.set_ignore_cursor_events(should_ignore);
        }
    }

    pub fn hold_tool(&self, app: &AppHandle, label: &str, tool: Option<&str>) {
        {
            let inner = self.inner.lock();
            if !inner.windows.values().any(|window| window.label() == label) {
                return;
            }
            if let Some(tool) = tool {
                if !matches!(tool, "pointer" | "laser" | "eraser") {
                    return;
                }
            }
        }
        self.inner.lock().held_tool = tool.map(str::to_string);
        self.sync_input(app, true);
    }

    pub fn set_document(&self, app: &AppHandle, label: &str, display_id: i64, annotations: Value) {
        let mut inner = self.inner.lock();
        let Some((entry_display, _)) = inner
            .windows
            .iter()
            .find(|(_, window)| window.label() == label)
        else {
            return;
        };
        if *entry_display != display_id || !inner.active {
            return;
        }
        let Some(items) = annotations.as_array() else {
            return;
        };
        let Some(display) = display::display_by_id(app, display_id) else {
            return;
        };
        let safe: Vec<Value> = items.iter().rev().take(6000).rev().cloned().collect();
        inner.documents.insert(
            display_id,
            Document {
                annotations: safe,
                bounds: Rect {
                    x: 0,
                    y: 0,
                    width: display.bounds.width,
                    height: display.bounds.height,
                },
                label: display.label,
            },
        );
    }

    pub fn toggle_spotlight(self: &Arc<Self>, app: &AppHandle, label: &str) -> bool {
        {
            let inner = self.inner.lock();
            if !inner.active || !inner.windows.values().any(|window| window.label() == label) {
                return false;
            }
            if inner.spotlight.is_some() {
                drop(inner);
                self.inner.lock().spotlight = None;
                self.inner
                    .lock()
                    .spotlight_stop
                    .store(true, Ordering::Relaxed);
                self.send_state(app);
                return false;
            }
        }
        let display_id = {
            let inner = self.inner.lock();
            inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
                .map(|(id, _)| *id)
        };
        let Some(display_id) = display_id else {
            return false;
        };
        let Some(display) = display::display_by_id(app, display_id) else {
            return false;
        };
        let active_window = active_window_rect(app);
        let spotlight = active_window.unwrap_or_else(|| fallback_spotlight(&display));
        self.inner.lock().spotlight = Some(spotlight);
        self.send_state(app);
        if !self.inner.lock().paused {
            self.start_spotlight_refresh(app);
        }
        true
    }

    pub fn magnifier_frame(
        &self,
        app: &AppHandle,
        label: &str,
        point: Option<(i32, i32)>,
    ) -> Result<Value, String> {
        let (display, bounds) = {
            let inner = self.inner.lock();
            let Some((display_id, _)) = inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
            else {
                return Err("Live annotation is not open".into());
            };
            let display = display::display_by_id(app, *display_id)
                .ok_or_else(|| "Display is no longer available".to_string())?;
            let local_bounds = Rect {
                x: 0,
                y: 0,
                width: display.bounds.width,
                height: display.bounds.height,
            };
            (display, local_bounds)
        };
        let cursor = point.unwrap_or_else(|| display::cursor_point(app));
        let local_x = (cursor.0 - display.bounds.x) as f64;
        let local_y = (cursor.1 - display.bounds.y) as f64;
        let radius = 240.0;
        let left = (local_x - radius).clamp(0.0, bounds.width as f64);
        let top = (local_y - radius).clamp(0.0, bounds.height as f64);
        let width = (radius * 2.0).min(bounds.width as f64 - left).max(1.0);
        let height = (radius * 2.0).min(bounds.height as f64 - top).max(1.0);
        let frame = self.capture_region(
            app,
            &display,
            &crate::capture::SelectionRect {
                x: left,
                y: top,
                width,
                height,
            },
        )?;
        Ok(json!({
            "dataUrl": frame.data_url,
            "display": display,
            "windowBounds": bounds,
            "source": { "x": left, "y": top, "width": width, "height": height }
        }))
    }

    pub fn snapshot_screen(&self, app: &AppHandle, label: &str) -> Result<Value, String> {
        let (display, window, bounds) = {
            let inner = self.inner.lock();
            let Some((display_id, window)) = inner
                .windows
                .iter()
                .find(|(_, window)| window.label() == label)
            else {
                return Err("Live annotation is not open".into());
            };
            let display = display::display_by_id(app, *display_id)
                .ok_or_else(|| "Display is no longer available".to_string())?;
            let display_bounds = display.bounds.clone();
            (display, window.clone(), display_bounds)
        };
        let _ = window.hide();
        std::thread::sleep(Duration::from_millis(180));
        let capture = self.capture_region(
            app,
            &display,
            &crate::capture::SelectionRect {
                x: 0.0,
                y: 0.0,
                width: display.bounds.width as f64,
                height: display.bounds.height as f64,
            },
        );
        let active = self.inner.lock().active;
        let paused = self.inner.lock().paused;
        if active && !paused {
            crate::windowing::show_inactive(&window);
            self.sync_input(app, false);
        }
        let capture = capture?;
        Ok(json!({
            "dataUrl": capture.data_url,
            "display": display,
            "windowBounds": bounds
        }))
    }

    fn capture_region(
        &self,
        app: &AppHandle,
        display: &DisplayInfo,
        region: &crate::capture::SelectionRect,
    ) -> Result<crate::capture::CaptureFrame, String> {
        let monitors =
            xcap::Monitor::all().map_err(|error| format!("Screen capture failed: {error}"))?;
        let expected = Rect {
            x: (display.bounds.x as f64 * display.scale_factor).round() as i32,
            y: (display.bounds.y as f64 * display.scale_factor).round() as i32,
            width: (display.bounds.width as f64 * display.scale_factor).round() as i32,
            height: (display.bounds.height as f64 * display.scale_factor).round() as i32,
        };
        let monitor = monitors
            .iter()
            .find(|monitor| {
                (monitor.x().unwrap_or(0) - expected.x).abs() <= 2
                    && (monitor.y().unwrap_or(0) - expected.y).abs() <= 2
                    && (monitor.width().unwrap_or(0) as i32 - expected.width).abs() <= 2
            })
            .ok_or_else(|| "Display could not be matched to a monitor".to_string())?;
        let scale = display.scale_factor.max(0.1);
        let x = (region.x * scale)
            .round()
            .clamp(0.0, expected.width.saturating_sub(1) as f64) as u32;
        let y = (region.y * scale)
            .round()
            .clamp(0.0, expected.height.saturating_sub(1) as f64) as u32;
        let width = (region.width * scale)
            .round()
            .clamp(1.0, (expected.width - x as i32).max(1) as f64) as u32;
        let height = (region.height * scale)
            .round()
            .clamp(1.0, (expected.height - y as i32).max(1) as f64) as u32;
        let image = monitor
            .capture_region(x, y, width, height)
            .map_err(|error| error.to_string())?;
        let dynamic = image::DynamicImage::ImageRgba8(image);
        let bytes = util::encode_png_fast(&dynamic)?;
        let _ = app;
        Ok(crate::capture::CaptureFrame {
            data_url: util::png_data_url(&bytes),
            width,
            height,
        })
    }

    pub fn save_snapshot(
        &self,
        app: &AppHandle,
        label: &str,
        request: &Value,
    ) -> Result<Value, String> {
        let data_url = request
            .get("dataUrl")
            .and_then(Value::as_str)
            .ok_or_else(|| "Invalid snapshot image".to_string())?;
        if !data_url.starts_with("data:image/png;base64,")
            && !data_url.starts_with("data:image/jpeg;base64,")
        {
            return Err("Invalid snapshot image".into());
        }
        let settings = self.settings.get();
        let destination = settings
            .pointer("/annotate/snapshotDestination")
            .and_then(Value::as_str)
            .unwrap_or("folder");
        let format = settings
            .pointer("/annotate/snapshotFormat")
            .and_then(Value::as_str)
            .unwrap_or("png");
        let quality = self.settings.jpeg_quality();
        let label_text = request
            .get("displayLabel")
            .and_then(Value::as_str)
            .map(|value| value.chars().take(120).collect::<String>());
        let mut path: Option<String> = None;
        let mut gallery_record_id: Option<String> = None;
        let mut canceled = false;
        if destination == "folder" {
            let result = crate::capture::save_data_url_to_folder(
                &self.settings,
                data_url,
                format,
                quality,
                None,
            )?;
            path = result.path;
        } else if destination == "file" || destination == "both" {
            let result = crate::capture::save_data_url_dialog(
                &self.settings,
                data_url,
                format,
                quality,
                None,
                None,
            )?;
            if result.canceled {
                canceled = true;
            } else {
                path = result.path;
            }
        }
        if destination == "gallery" || destination == "both" {
            let record = self
                .library
                .add_capture(data_url, "annotation", label_text)?;
            gallery_record_id = Some(record.id);
            canceled = false;
        }
        let _ = label;
        let _ = app;
        Ok(json!({
            "canceled": canceled,
            "path": path,
            "galleryRecordId": gallery_record_id
        }))
    }

    pub fn copy_snapshot(&self, label: &str, data_url: &str) -> Result<(), String> {
        if !self.entry_exists(label) {
            return Err("Live annotation is not open".into());
        }
        if !data_url.starts_with("data:image/") {
            return Err("Invalid snapshot image".into());
        }
        crate::capture::copy_data_url(&self.settings, data_url, false)
    }

    pub fn send_to_editor(
        &self,
        app: &AppHandle,
        label: &str,
        request: &Value,
    ) -> Result<(), String> {
        if !self.entry_exists(label) {
            return Err("Live annotation is not open".into());
        }
        let data_url = request
            .get("dataUrl")
            .and_then(Value::as_str)
            .ok_or_else(|| "Invalid snapshot image".to_string())?;
        let label_text = request
            .get("displayLabel")
            .and_then(Value::as_str)
            .map(|value| value.chars().take(120).collect::<String>());
        let record = self
            .library
            .add_capture(data_url, "annotation", label_text)?;
        self.stop(app);
        crate::windowing::show_editor(app, &record.id)?;
        Ok(())
    }

    pub fn print_snapshot(
        &self,
        app: &AppHandle,
        label: &str,
        data_url: &str,
    ) -> Result<(), String> {
        if !self.entry_exists(label) {
            return Err("Live annotation is not open".into());
        }
        let should_restore = self.inner.lock().active && !self.inner.lock().paused;
        if should_restore {
            self.hide_windows(app);
        }
        let result = crate::print::print_image(app, data_url);
        if should_restore {
            self.show_windows(app, false);
            self.sync_input(app, false);
        }
        result
    }

    pub fn dispose(&self, app: &AppHandle) {
        {
            let mut inner = self.inner.lock();
            inner.active = false;
            inner.paused = false;
            inner.spotlight_stop.store(true, Ordering::Relaxed);
            inner.windows.clear();
            inner.documents.clear();
            if let Some(drag) = inner.drag.take() {
                drag.stop.store(true, Ordering::Relaxed);
            }
        }
        crate::windowing::hide_annotate_pause(app);
        crate::windowing::hide_annotate_drag(app);
        crate::windowing::release_annotates(app);
    }

    pub fn start_toolbar_poller(self: &Arc<Self>, app: AppHandle) {
        let service = self.clone();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(40));
                if service.inner.lock().active {
                    service.poll_toolbar_hover(&app);
                }
            }
        });
    }

    pub fn start_display_watcher(self: &Arc<Self>, app: AppHandle) {
        let service = self.clone();
        std::thread::spawn(move || {
            let mut signature = String::new();
            loop {
                std::thread::sleep(Duration::from_secs(2));
                let displays = display::all_displays(&app);
                let next = displays
                    .iter()
                    .map(|display| {
                        format!(
                            "{}:{}:{}:{}:{}",
                            display.id,
                            display.bounds.x,
                            display.bounds.y,
                            display.bounds.width,
                            display.bounds.height
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("|");
                if signature.is_empty() {
                    signature = next;
                    continue;
                }
                if next != signature {
                    signature = next;
                    if service.inner.lock().active {
                        service.refresh_window(&app);
                    }
                    if let Some(capture) = app.try_state::<Arc<crate::capture::CaptureService>>() {
                        capture.prewarm(&app);
                    }
                }
            }
        });
    }

    fn finish_stop(&self, app: &AppHandle, decision: &str) {
        {
            let mut inner = self.inner.lock();
            if decision == "clear" {
                inner.documents.clear();
            }
            inner.spotlight_stop.store(true, Ordering::Relaxed);
            if let Some(drag) = inner.drag.take() {
                drag.stop.store(true, Ordering::Relaxed);
            }
            inner.active = false;
            inner.paused = false;
            inner.locked = false;
            inner.prompt_open = false;
            inner.hovered_toolbar = false;
            inner.held_tool = None;
            inner.spotlight = None;
            for window in inner.windows.values() {
                let _ = window.set_ignore_cursor_events(true);
                let _ = window.hide();
                if decision == "clear" {
                    let _ = window.emit("annotate:init", Value::Null);
                }
            }
        }
        crate::windowing::hide_annotate_pause(app);
        crate::windowing::hide_annotate_drag(app);
        self.send_state(app);
        logger::info_meta("Live annotation closed", json!({ "decision": decision }));
    }

    fn entry_exists(&self, label: &str) -> bool {
        self.inner
            .lock()
            .windows
            .values()
            .any(|window| window.label() == label)
    }

    fn migrate_documents(&self, displays: &[DisplayInfo]) {
        let current_ids: std::collections::HashSet<i64> =
            displays.iter().map(|display| display.id).collect();
        let mut inner = self.inner.lock();
        for display in displays {
            if inner.documents.contains_key(&display.id) {
                continue;
            }
            let orphan = inner
                .documents
                .iter()
                .find(|(id, document)| !current_ids.contains(id) && document.label == display.label)
                .map(|(id, document)| (*id, document.clone()));
            if let Some((old_id, document)) = orphan {
                inner.documents.remove(&old_id);
                inner.documents.insert(display.id, document);
            }
        }
    }

    fn sync_windows(&self, app: &AppHandle, displays: &[DisplayInfo]) {
        let wanted: std::collections::HashSet<i64> =
            displays.iter().map(|display| display.id).collect();
        let mut remove = Vec::new();
        {
            let inner = self.inner.lock();
            for (display_id, _) in &inner.windows {
                if !wanted.contains(display_id) {
                    remove.push(*display_id);
                }
            }
        }
        for display_id in remove {
            if let Some(window) = self.inner.lock().windows.remove(&display_id) {
                let _ = window.destroy();
            }
        }
        for display in displays {
            let existing = {
                let inner = self.inner.lock();
                inner.windows.get(&display.id).cloned()
            };
            let window = match existing {
                Some(window) => {
                    crate::windowing::apply_overlay_bounds(&window, display);
                    window
                }
                _ => match crate::windowing::ensure_annotate_window(app, display) {
                    Ok(window) => window,
                    Err(error) => {
                        logger::warn_meta(
                            "Could not create a live annotation layer",
                            json!({ "error": error }),
                        );
                        continue;
                    }
                },
            };
            self.inner.lock().windows.insert(display.id, window);
        }
    }

    fn build_init_for_label(&self, app: &AppHandle, label: &str, fresh: bool) -> Option<LiveInit> {
        let inner = self.inner.lock();
        let (display_id, _) = inner
            .windows
            .iter()
            .find(|(_, window)| window.label() == label)?;
        let display = display::display_by_id(app, *display_id)?;
        Some(build_init(&inner, &self.settings, app, &display, fresh))
    }

    fn send_inits(&self, app: &AppHandle, fresh: bool) {
        let labels: Vec<String> = self
            .inner
            .lock()
            .windows
            .values()
            .map(|window| window.label().to_string())
            .collect();
        for label in labels {
            if let Some(init) = self.build_init_for_label(app, &label, fresh) {
                if let Some(window) = app.get_webview_window(&label) {
                    let _ = window.emit("annotate:init", init);
                }
            }
        }
    }

    fn send_state(&self, app: &AppHandle) {
        let state = self.state();
        for window in self.inner.lock().windows.values() {
            let _ = window.emit("annotate:state", state.clone());
        }
        let _ = app;
    }

    fn state(&self) -> LiveState {
        let inner = self.inner.lock();
        LiveState {
            active: inner.active,
            paused: inner.paused,
            locked: inner.locked,
            tool: inner.tool.clone(),
            settings: self.settings.get(),
            toolbar_display_id: inner.toolbar_display_id,
            spotlight: inner.spotlight.clone(),
            prompt_open: inner.prompt_open,
        }
    }

    fn show_windows(&self, app: &AppHandle, focus: bool) {
        let windows = self
            .inner
            .lock()
            .windows
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for window in windows {
            self.show_window_entry(app, &window, focus);
        }
    }

    fn show_window_entry(&self, app: &AppHandle, window: &WebviewWindow, focus: bool) {
        let inner = self.inner.lock();
        if inner.paused {
            return;
        }
        let display_id = inner
            .windows
            .iter()
            .find(|(_, entry)| entry.label() == window.label())
            .map(|(id, _)| *id);
        let is_toolbar = display_id == inner.toolbar_display_id;
        let effective = if inner.locked {
            "pointer".to_string()
        } else {
            inner
                .held_tool
                .clone()
                .unwrap_or_else(|| inner.tool.clone())
        };
        drop(inner);
        let _ = app;
        let _ = window.set_always_on_top(true);
        if is_toolbar && focus && effective != "pointer" && !self.inner.lock().prompt_open {
            crate::windowing::focus_window(window);
        } else {
            crate::windowing::show_inactive(window);
        }
    }

    fn hide_windows(&self, app: &AppHandle) {
        for window in self.inner.lock().windows.values() {
            let _ = window.set_ignore_cursor_events(true);
            let _ = window.hide();
        }
        let _ = app;
    }

    fn sync_input(&self, app: &AppHandle, focus: bool) {
        let windows: Vec<(i64, WebviewWindow)> = self
            .inner
            .lock()
            .windows
            .iter()
            .map(|(id, window)| (*id, window.clone()))
            .collect();
        for (display_id, window) in windows {
            let (
                active,
                paused,
                prompt_open,
                locked,
                held,
                tool,
                toolbar_display,
                hovered,
                drag_source,
            ) = {
                let inner = self.inner.lock();
                (
                    inner.active,
                    inner.paused,
                    inner.prompt_open,
                    inner.locked,
                    inner.held_tool.clone(),
                    inner.tool.clone(),
                    inner.toolbar_display_id,
                    inner.hovered_toolbar,
                    inner.drag.as_ref().map(|drag| drag.source_display_id),
                )
            };
            let is_toolbar = Some(display_id) == toolbar_display;
            let dragging_toolbar = drag_source == Some(display_id);
            let interactive_toolbar = is_toolbar && (hovered || prompt_open || dragging_toolbar);
            let effective = if locked {
                "pointer".to_string()
            } else {
                held.unwrap_or(tool)
            };
            let ignore = if !active || paused || prompt_open {
                !interactive_toolbar
            } else {
                effective == "pointer" && !interactive_toolbar
            };
            let _ = window.set_ignore_cursor_events(ignore);
            if !ignore && focus && is_toolbar {
                crate::windowing::focus_window(&window);
            }
        }
        let _ = app;
    }

    fn start_spotlight_refresh(self: &Arc<Self>, app: &AppHandle) {
        let token = {
            let mut inner = self.inner.lock();
            inner.spotlight_stop.store(true, Ordering::Relaxed);
            let token = Arc::new(AtomicBool::new(false));
            inner.spotlight_stop = token.clone();
            token
        };
        let service = self.clone();
        let app = app.clone();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(5));
                if token.load(Ordering::Relaxed) {
                    return;
                }
                let (active, paused, prompt_open, has_spotlight) = {
                    let inner = service.inner.lock();
                    (
                        inner.active,
                        inner.paused,
                        inner.prompt_open,
                        inner.spotlight.is_some(),
                    )
                };
                if !active || paused || prompt_open || !has_spotlight {
                    continue;
                }
                if let Some(rect) = active_window_rect(&app) {
                    let changed = {
                        let mut inner = service.inner.lock();
                        let changed = inner
                            .spotlight
                            .as_ref()
                            .map(|old| !same_rect(old, &rect))
                            .unwrap_or(false);
                        if changed {
                            inner.spotlight = Some(rect);
                        }
                        changed
                    };
                    if changed {
                        service.send_state(&app);
                    }
                }
            }
        });
    }
}

fn build_init(
    inner: &Inner,
    settings: &SettingsStore,
    app: &AppHandle,
    display: &DisplayInfo,
    fresh: bool,
) -> LiveInit {
    let displays = display::all_displays(app);
    let document = inner.documents.get(&display.id);
    LiveInit {
        tool: inner.tool.clone(),
        settings: settings.get(),
        display: display.clone(),
        displays: displays
            .iter()
            .map(|item| DisplayInfo {
                label: display_label(&displays, item),
                ..item.clone()
            })
            .collect(),
        window_bounds: Rect {
            x: display.bounds.x,
            y: display.bounds.y,
            width: display.bounds.width,
            height: display.bounds.height,
        },
        toolbar: inner.toolbar_display_id == Some(display.id),
        fresh,
        document: document
            .map(|document| document.annotations.clone())
            .unwrap_or_default(),
        document_bounds: document.map(|document| Rect {
            x: 0,
            y: 0,
            width: document.bounds.width,
            height: document.bounds.height,
        }),
        locked: inner.locked,
    }
}

fn point_value(value: Option<&Value>) -> Option<(f64, f64)> {
    let value = value?;
    Some((value.get("x")?.as_f64()?, value.get("y")?.as_f64()?))
}

fn rect_value(value: &Value) -> Option<Rect> {
    Some(Rect {
        x: value.get("x")?.as_f64()?.round() as i32,
        y: value.get("y")?.as_f64()?.round() as i32,
        width: value.get("width")?.as_f64()?.round().max(1.0) as i32,
        height: value.get("height")?.as_f64()?.round().max(1.0) as i32,
    })
}

fn bounded(value: f64, min: f64, max: f64) -> f64 {
    value.max(min).min(max.max(min))
}

fn fallback_spotlight(display: &DisplayInfo) -> Rect {
    let width = (display.work_area.width as f64 * 0.62).round().max(320.0) as i32;
    let height = (display.work_area.height as f64 * 0.62).round().max(240.0) as i32;
    Rect {
        x: display.work_area.x + (display.work_area.width - width) / 2,
        y: display.work_area.y + (display.work_area.height - height) / 2,
        width,
        height,
    }
}

#[cfg(target_os = "windows")]
fn active_window_rect(app: &AppHandle) -> Option<Rect> {
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    };
    use windows::core::BOOL;
    unsafe extern "system" fn callback(window: HWND, data: LPARAM) -> BOOL {
        unsafe {
            let (skip_pid, found) = &mut *(data.0 as *mut (u32, Option<RECT>));
            let mut pid = 0u32;
            GetWindowThreadProcessId(window, Some(&mut pid));
            if pid == 0 || pid == *skip_pid {
                return BOOL(1);
            }
            if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
                return BOOL(1);
            }
            let mut rect = RECT::default();
            if GetWindowRect(window, &mut rect).is_err() {
                return BOOL(1);
            }
            if rect.right - rect.left < 80 || rect.bottom - rect.top < 60 {
                return BOOL(1);
            }
            *found = Some(rect);
            BOOL(0)
        }
    }
    let mut data = (std::process::id(), None::<RECT>);
    unsafe {
        let _ = EnumWindows(Some(callback), LPARAM(&mut data as *mut _ as isize));
    }
    let rect = data.1?;
    let displays = display::all_displays(app);
    let center = ((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    let display = displays
        .iter()
        .find(|display| {
            let physical_x = (display.bounds.x as f64 * display.scale_factor) as i32;
            let physical_y = (display.bounds.y as f64 * display.scale_factor) as i32;
            let physical_w = (display.bounds.width as f64 * display.scale_factor) as i32;
            let physical_h = (display.bounds.height as f64 * display.scale_factor) as i32;
            center.0 >= physical_x
                && center.0 < physical_x + physical_w
                && center.1 >= physical_y
                && center.1 < physical_y + physical_h
        })
        .or_else(|| displays.iter().find(|display| display.primary))?;
    let physical_x = (display.bounds.x as f64 * display.scale_factor) as i32;
    let physical_y = (display.bounds.y as f64 * display.scale_factor) as i32;
    Some(Rect {
        x: display.bounds.x
            + ((rect.left - physical_x) as f64 / display.scale_factor).round() as i32,
        y: display.bounds.y
            + ((rect.top - physical_y) as f64 / display.scale_factor).round() as i32,
        width: ((rect.right - rect.left) as f64 / display.scale_factor)
            .round()
            .max(1.0) as i32,
        height: ((rect.bottom - rect.top) as f64 / display.scale_factor)
            .round()
            .max(1.0) as i32,
    })
}

#[cfg(not(target_os = "windows"))]
fn active_window_rect(_app: &AppHandle) -> Option<Rect> {
    None
}
