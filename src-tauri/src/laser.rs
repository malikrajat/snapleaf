use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use rdev::{Event, EventType, Key};
use tauri::{AppHandle, Emitter, Manager};

use crate::display;
use crate::logger;
use crate::settings::SettingsStore;

#[derive(Clone)]
struct LaserConfig {
    enabled: bool,
    keys: Vec<Key>,
    color: String,
    width: f64,
    fade_ms: u64,
}

struct State {
    config: LaserConfig,
    started: bool,
    active: bool,
    suspended: bool,
    blocked: bool,
    pressed: HashSet<KeyKey>,
    drawing: bool,
    last_move: Instant,
    hide_generation: u64,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct KeyKey(String);

impl KeyKey {
    fn from(key: Key) -> Self {
        Self(format!("{key:?}"))
    }
}

fn key_for_code(code: &str) -> Option<Key> {
    Some(match code {
        "ControlLeft" => Key::ControlLeft,
        "ControlRight" => Key::ControlRight,
        "ShiftLeft" => Key::ShiftLeft,
        "ShiftRight" => Key::ShiftRight,
        "AltLeft" => Key::Alt,
        "AltRight" => Key::AltGr,
        "MetaLeft" => Key::MetaLeft,
        "MetaRight" => Key::MetaRight,
        "F1" => Key::F1,
        "F2" => Key::F2,
        "F3" => Key::F3,
        "F4" => Key::F4,
        "F5" => Key::F5,
        "F6" => Key::F6,
        "F7" => Key::F7,
        "F8" => Key::F8,
        "F9" => Key::F9,
        "F10" => Key::F10,
        "F11" => Key::F11,
        "F12" => Key::F12,
        "KeyA" => Key::KeyA,
        "KeyB" => Key::KeyB,
        "KeyC" => Key::KeyC,
        "KeyD" => Key::KeyD,
        "KeyE" => Key::KeyE,
        "KeyF" => Key::KeyF,
        "KeyG" => Key::KeyG,
        "KeyH" => Key::KeyH,
        "KeyI" => Key::KeyI,
        "KeyJ" => Key::KeyJ,
        "KeyK" => Key::KeyK,
        "KeyL" => Key::KeyL,
        "KeyM" => Key::KeyM,
        "KeyN" => Key::KeyN,
        "KeyO" => Key::KeyO,
        "KeyP" => Key::KeyP,
        "KeyQ" => Key::KeyQ,
        "KeyR" => Key::KeyR,
        "KeyS" => Key::KeyS,
        "KeyT" => Key::KeyT,
        "KeyU" => Key::KeyU,
        "KeyV" => Key::KeyV,
        "KeyW" => Key::KeyW,
        "KeyX" => Key::KeyX,
        "KeyY" => Key::KeyY,
        "KeyZ" => Key::KeyZ,
        "Digit0" => Key::Num0,
        "Digit1" => Key::Num1,
        "Digit2" => Key::Num2,
        "Digit3" => Key::Num3,
        "Digit4" => Key::Num4,
        "Digit5" => Key::Num5,
        "Digit6" => Key::Num6,
        "Digit7" => Key::Num7,
        "Digit8" => Key::Num8,
        "Digit9" => Key::Num9,
        "Insert" => Key::Insert,
        "Delete" => Key::Delete,
        "Home" => Key::Home,
        "End" => Key::End,
        "PageUp" => Key::PageUp,
        "PageDown" => Key::PageDown,
        "ArrowLeft" => Key::LeftArrow,
        "ArrowUp" => Key::UpArrow,
        "ArrowRight" => Key::RightArrow,
        "ArrowDown" => Key::DownArrow,
        "Space" => Key::Space,
        "Enter" => Key::Return,
        "Tab" => Key::Tab,
        "Backquote" => Key::BackQuote,
        "Minus" => Key::Minus,
        "Equal" => Key::Equal,
        "BracketLeft" => Key::LeftBracket,
        "BracketRight" => Key::RightBracket,
        "Backslash" => Key::BackSlash,
        "Semicolon" => Key::SemiColon,
        "Quote" => Key::Quote,
        "Comma" => Key::Comma,
        "Period" => Key::Dot,
        "Slash" => Key::Slash,
        _ => return None,
    })
}

fn parse_config(settings: &SettingsStore) -> LaserConfig {
    let enabled = settings.boolean(&["laser", "enabled"], true);
    let codes = settings.array(&["laser", "hotkey"]);
    let mut keys = Vec::new();
    for code in codes.iter().filter_map(|value| value.as_str()) {
        if let Some(key) = key_for_code(code) {
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
    }
    LaserConfig {
        enabled,
        keys,
        color: settings.string(&["laser", "color"], "#ff3b30"),
        width: settings.number(&["laser", "width"], 4.0),
        fade_ms: (settings.number(&["laser", "fadeSeconds"], 1.5) * 1000.0).round() as u64,
    }
}

pub struct LaserService {
    state: Mutex<State>,
    generation: AtomicU64,
    disposed: AtomicBool,
    settings: Arc<SettingsStore>,
}

impl LaserService {
    pub fn new(settings: Arc<SettingsStore>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State {
                config: parse_config(&settings),
                started: false,
                active: false,
                suspended: false,
                blocked: false,
                pressed: HashSet::new(),
                drawing: false,
                last_move: Instant::now(),
                hide_generation: 0,
            }),
            generation: AtomicU64::new(0),
            disposed: AtomicBool::new(false),
            settings,
        })
    }

    pub fn start_listener(self: &Arc<Self>) {
        let service = self.clone();
        std::thread::spawn(move || {
            if let Err(error) = rdev::listen(move |event| {
                service.handle_event(event);
            }) {
                logger::warn_meta(
                    "Laser pointer could not start input hooks",
                    serde_json::json!({ "error": format!("{error:?}") }),
                );
            }
        });
    }

    pub fn apply(&self, app: &AppHandle, settings: &SettingsStore) {
        let config = parse_config(settings);
        let enabled = config.enabled && !config.keys.is_empty();
        {
            let mut state = self.state.lock();
            state.config = config;
            if !enabled {
                state.active = false;
                state.pressed.clear();
                state.blocked = false;
                state.drawing = false;
            }
        }
        if !enabled {
            if let Some(window) = self.window(app) {
                let _ = window.emit("laser:event", serde_json::json!({ "type": "clear" }));
                let _ = window.set_ignore_cursor_events(true);
                let _ = window.hide();
            }
            return;
        }
        let displays = display::all_displays(app);
        let bounds = display::virtual_bounds(&displays);
        if let Ok(window) = crate::windowing::ensure_laser(app, &bounds) {
            let config = self.state.lock().config.clone();
            let _ = window.emit(
                "laser:event",
                serde_json::json!({
                    "type": "config",
                    "color": config.color,
                    "width": config.width,
                    "fadeMs": config.fade_ms
                }),
            );
            let _ = window.set_ignore_cursor_events(true);
        }
    }

    pub fn refresh_window(&self, app: &AppHandle) {
        let config = self.state.lock().config.clone();
        if !config.enabled || config.keys.is_empty() {
            return;
        }
        let bounds = display::virtual_bounds(&display::all_displays(app));
        if let Ok(window) = crate::windowing::ensure_laser(app, &bounds) {
            let _ = window.emit("laser:event", serde_json::json!({ "type": "clear" }));
            let _ = window.emit(
                "laser:event",
                serde_json::json!({
                    "type": "config",
                    "color": config.color,
                    "width": config.width,
                    "fadeMs": config.fade_ms
                }),
            );
            if self.state.lock().active {
                let _ = window.set_ignore_cursor_events(false);
                crate::windowing::show_inactive(&window);
            }
        }
    }

    pub fn suspend(&self) {
        let mut state = self.state.lock();
        state.suspended = true;
        state.pressed.clear();
        state.blocked = false;
        state.active = false;
        state.drawing = false;
    }

    pub fn resume(&self) {
        let mut state = self.state.lock();
        state.suspended = false;
        state.pressed.clear();
        state.blocked = false;
    }

    pub fn stop(&self, app: &AppHandle) {
        {
            let mut state = self.state.lock();
            state.active = false;
            state.drawing = false;
            state.pressed.clear();
            state.blocked = false;
        }
        if let Some(window) = self.window(app) {
            let _ = window.emit("laser:event", serde_json::json!({ "type": "clear" }));
            let _ = window.set_ignore_cursor_events(true);
            let _ = window.hide();
        }
    }

    fn window(&self, app: &AppHandle) -> Option<tauri::WebviewWindow> {
        app.get_webview_window("laser")
    }

    fn handle_event(&self, event: Event) {
        if self.disposed.load(Ordering::Relaxed) {
            return;
        }
        let config = {
            let state = self.state.lock();
            if state.suspended || !state.config.enabled || state.config.keys.is_empty() {
                return;
            }
            state.config.clone()
        };
        match event.event_type {
            EventType::KeyPress(key) => self.handle_key(key, true, &config),
            EventType::KeyRelease(key) => self.handle_key(key, false, &config),
            EventType::MouseMove { x, y } => self.handle_move(x, y, &config),
            EventType::ButtonPress(_) | EventType::ButtonRelease(_) => {}
            _ => {}
        }
    }

    fn handle_key(&self, key: Key, down: bool, config: &LaserConfig) {
        let key = KeyKey::from(key);
        let mut state = self.state.lock();
        if down {
            state.pressed.insert(key.clone());
        } else {
            state.pressed.remove(&key);
        }
        let chord_down = config
            .keys
            .iter()
            .all(|key| state.pressed.contains(&KeyKey::from(*key)));
        if down {
            if !chord_down {
                state.blocked = false;
                return;
            }
            if state.active || state.blocked {
                return;
            }
            let Some(app) = crate::runtime::app() else {
                return;
            };
            if let Some(capture) = app.try_state::<Arc<crate::capture::CaptureService>>() {
                if capture.is_capturing() {
                    state.blocked = true;
                    return;
                }
            }
            let Some(window) = self.window(app) else {
                return;
            };
            let generation = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
            state.active = true;
            state.drawing = false;
            state.last_move = Instant::now();
            state.hide_generation = generation;
            let _ = window.emit("laser:event", serde_json::json!({ "type": "clear" }));
            let _ = window.emit(
                "laser:event",
                serde_json::json!({
                    "type": "config",
                    "color": config.color,
                    "width": config.width,
                    "fadeMs": config.fade_ms
                }),
            );
            let _ = window.set_ignore_cursor_events(false);
            crate::windowing::show_inactive(&window);
            return;
        }
        if state.active && !chord_down {
            state.active = false;
            state.drawing = false;
            if let Some(app) = crate::runtime::app() {
                if let Some(window) = self.window(app) {
                    let _ = window.emit("laser:event", serde_json::json!({ "type": "up" }));
                    let _ = window.set_ignore_cursor_events(true);
                }
            }
        }
        if !chord_down {
            state.blocked = false;
        }
    }

    fn handle_move(&self, _x: f64, _y: f64, _config: &LaserConfig) {
        let (active, drawing, last_move, generation) = {
            let state = self.state.lock();
            (
                state.active,
                state.drawing,
                state.last_move,
                state.hide_generation,
            )
        };
        if !active {
            return;
        }
        let Some(app) = crate::runtime::app() else {
            return;
        };
        let Some(window) = self.window(app) else {
            return;
        };
        let point = display::cursor_point(app);
        let bounds = display::virtual_bounds(&display::all_displays(app));
        let local = (point.0 - bounds.x, point.1 - bounds.y);
        let now = Instant::now();
        let mut draw = drawing;
        {
            let mut state = self.state.lock();
            if now.duration_since(last_move) > Duration::from_millis(450) && draw {
                let _ = window.emit("laser:event", serde_json::json!({ "type": "up" }));
                draw = false;
            }
            state.drawing = true;
            state.last_move = now;
        }
        if !draw {
            let _ = window.emit(
                "laser:event",
                serde_json::json!({ "type": "down", "x": local.0, "y": local.1 }),
            );
        } else {
            let _ = window.emit(
                "laser:event",
                serde_json::json!({ "type": "move", "x": local.0, "y": local.1 }),
            );
        }
        let _ = generation;
    }

    pub fn dispose(&self, app: &AppHandle) {
        self.disposed.store(true, Ordering::Relaxed);
        self.stop(app);
    }
}
