use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use rdev::{Event, EventType, Key};
use tauri::{AppHandle, Emitter, Manager};

use crate::display::{self, DisplayInfo};
use crate::logger;
use crate::settings::SettingsStore;

#[derive(Clone)]
struct LaserConfig {
    enabled: bool,
    keys: Vec<Key>,
    codes: Vec<String>,
    color: String,
    width: f64,
    fade_ms: u64,
}

struct State {
    config: LaserConfig,
    active: bool,
    suspended: bool,
    blocked: bool,
    pressed: HashSet<KeyKey>,
    drawing: bool,
    last_move: Instant,
    displays: Vec<DisplayInfo>,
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
    let mut normalized_codes = Vec::new();
    for code in codes.iter().filter_map(|value| value.as_str()) {
        if let Some(key) = key_for_code(code) {
            if !keys.contains(&key) {
                keys.push(key);
                normalized_codes.push(code.to_string());
            }
        }
    }
    LaserConfig {
        enabled,
        keys,
        codes: normalized_codes,
        color: settings.string(&["laser", "color"], "#ff3b30"),
        width: settings.number(&["laser", "width"], 4.0),
        fade_ms: (settings.number(&["laser", "fadeSeconds"], 1.5) * 1000.0).round() as u64,
    }
}

#[cfg(target_os = "windows")]
fn vk_for_code(code: &str) -> Option<i32> {
    Some(match code {
        "ControlLeft" => 0xA2,
        "ControlRight" => 0xA3,
        "ShiftLeft" => 0xA0,
        "ShiftRight" => 0xA1,
        "AltLeft" => 0xA4,
        "AltRight" => 0xA5,
        "MetaLeft" => 0x5B,
        "MetaRight" => 0x5C,
        "F1" => 0x70,
        "F2" => 0x71,
        "F3" => 0x72,
        "F4" => 0x73,
        "F5" => 0x74,
        "F6" => 0x75,
        "F7" => 0x76,
        "F8" => 0x77,
        "F9" => 0x78,
        "F10" => 0x79,
        "F11" => 0x7A,
        "F12" => 0x7B,
        "Backquote" => 0xC0,
        "Minus" => 0xBD,
        "Equal" => 0xBB,
        "BracketLeft" => 0xDB,
        "BracketRight" => 0xDD,
        "Backslash" => 0xDC,
        "Semicolon" => 0xBA,
        "Quote" => 0xDE,
        "Comma" => 0xBC,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Space" => 0x20,
        "Enter" => 0x0D,
        "Tab" => 0x09,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "Home" => 0x24,
        "End" => 0x23,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        _ => {
            if let Some(letter) = code.strip_prefix("Key") {
                let bytes = letter.as_bytes();
                if bytes.len() == 1 && bytes[0].is_ascii_uppercase() {
                    return Some(bytes[0] as i32);
                }
            } else if let Some(digit) = code.strip_prefix("Digit") {
                let bytes = digit.as_bytes();
                if bytes.len() == 1 && bytes[0].is_ascii_digit() {
                    return Some(bytes[0] as i32);
                }
            }
            return None;
        }
    })
}

#[cfg(target_os = "windows")]
fn chord_physically_down(codes: &[String]) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;

    if codes.is_empty() {
        return false;
    }
    codes.iter().all(|code| {
        let Some(vk) = vk_for_code(code) else {
            return false;
        };
        // High bit set means the key is currently down.
        let state = unsafe { GetAsyncKeyState(vk) };
        (state as u16 & 0x8000) != 0
    })
}

#[cfg(not(target_os = "windows"))]
fn chord_physically_down(_codes: &[String]) -> bool {
    true
}

pub struct LaserService {
    state: Mutex<State>,
    disposed: AtomicBool,
}

impl LaserService {
    pub fn new(settings: Arc<SettingsStore>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State {
                config: parse_config(&settings),
                active: false,
                suspended: false,
                blocked: false,
                pressed: HashSet::new(),
                drawing: false,
                last_move: Instant::now(),
                displays: Vec::new(),
            }),
            disposed: AtomicBool::new(false),
        })
    }

    pub fn start_listener(self: &Arc<Self>) {
        // The rdev callback runs inside a Windows low-level input hook. Do only
        // the minimum work there (forward the event) so the hook always returns
        // immediately; window, display and event work happens on a worker
        // thread instead of freezing or dropping input on slow systems.
        let service = self.clone();
        std::thread::spawn(move || {
            let (sender, receiver) = std::sync::mpsc::channel::<Event>();
            std::thread::spawn(move || {
                if let Err(error) = rdev::listen(move |event| {
                    let _ = sender.send(event);
                }) {
                    logger::warn_meta(
                        "Laser pointer could not start input hooks",
                        serde_json::json!({ "error": format!("{error:?}") }),
                    );
                }
            });
            for event in receiver {
                if service.disposed.load(Ordering::Relaxed) {
                    break;
                }
                service.handle_event(event);
            }
        });

        // Safety net for a missed key-up event (for example if Windows removes
        // the input hook while a key is held): hide and release the overlay as
        // soon as the configured chord is no longer physically down. This keeps
        // the desktop usable and never leaves a blocking transparent layer.
        let watchdog = self.clone();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(80));
                if watchdog.disposed.load(Ordering::Relaxed) {
                    return;
                }
                let (active, suspended, codes) = {
                    let state = watchdog.state.lock();
                    (state.active, state.suspended, state.config.codes.clone())
                };
                if active && !suspended && !chord_physically_down(&codes) {
                    watchdog.deactivate(true);
                }
            }
        });
    }

    pub fn apply(&self, app: &AppHandle, settings: &SettingsStore) {
        let config = parse_config(settings);
        let enabled = config.enabled && !config.keys.is_empty();
        let displays = display::all_displays(app);
        {
            let mut state = self.state.lock();
            state.config = config;
            state.displays = displays.clone();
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
                crate::windowing::hide_window(&window);
            }
            return;
        }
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

    pub fn suspend(&self) {
        {
            let mut state = self.state.lock();
            state.suspended = true;
            state.pressed.clear();
            state.blocked = false;
            state.active = false;
            state.drawing = false;
        }
        if let Some(app) = crate::runtime::app() {
            if let Some(window) = self.window(app) {
                let _ = window.emit("laser:event", serde_json::json!({ "type": "clear" }));
                let _ = window.set_ignore_cursor_events(true);
                crate::windowing::hide_window(&window);
            }
        }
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
            crate::windowing::hide_window(&window);
        }
    }

    fn window(&self, app: &AppHandle) -> Option<tauri::WebviewWindow> {
        app.get_webview_window("laser")
    }

    fn deactivate(&self, clear_pressed: bool) {
        let was_active = {
            let mut state = self.state.lock();
            if !state.active {
                return;
            }
            state.active = false;
            state.drawing = false;
            if clear_pressed {
                state.pressed.clear();
            }
            true
        };
        if !was_active {
            return;
        }
        if let Some(app) = crate::runtime::app() {
            if let Some(window) = self.window(app) {
                let _ = window.emit("laser:event", serde_json::json!({ "type": "clear" }));
                let _ = window.set_ignore_cursor_events(true);
                crate::windowing::hide_window(&window);
            }
        }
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
        let (chord_down, should_activate) = {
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
            let should_activate = down && chord_down && !state.active && !state.blocked;
            if down && !chord_down {
                state.blocked = false;
            }
            if !chord_down {
                state.blocked = false;
            }
            (chord_down, should_activate)
        };

        if down {
            if !should_activate {
                return;
            }
            let Some(app) = crate::runtime::app() else {
                return;
            };
            if let Some(capture) = app.try_state::<Arc<crate::capture::CaptureService>>() {
                if capture.is_capturing() {
                    self.state.lock().blocked = true;
                    return;
                }
            }

            let displays = display::all_displays(app);
            let bounds = display::virtual_bounds(&displays);
            let cursor = display::cursor_point(app);
            let start = (cursor.0 - bounds.x, cursor.1 - bounds.y);
            let Some(window) = self.window(app) else {
                return;
            };
            {
                let mut state = self.state.lock();
                if state.active || state.suspended {
                    return;
                }
                state.active = true;
                state.drawing = true;
                state.last_move = Instant::now();
                state.displays = displays;
            }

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
            // The laser is drawn from the global mouse hook, so this window
            // never needs pointer input. Keeping it click-through at all times
            // means it can never trap the desktop or block other apps.
            let _ = window.set_ignore_cursor_events(true);
            // Update tao/WebView2 visibility state as well as showing the
            // topmost inactive window, otherwise the webview may stay
            // "hidden" and never composite the laser canvas.
            let _ = window.show();
            crate::windowing::show_inactive(&window);
            let _ = window.emit(
                "laser:event",
                serde_json::json!({ "type": "down", "x": start.0, "y": start.1 }),
            );
            return;
        }

        if !chord_down {
            self.deactivate(false);
        }
    }

    fn handle_move(&self, x: f64, y: f64, _config: &LaserConfig) {
        let (active, drawing, displays) = {
            let state = self.state.lock();
            (state.active, state.drawing, state.displays.clone())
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
        #[cfg(target_os = "windows")]
        let point = display::dip_point(&displays, (x.round() as i32, y.round() as i32));
        #[cfg(not(target_os = "windows"))]
        let point = {
            let _ = (x, y);
            display::cursor_point(app)
        };
        let bounds = display::virtual_bounds(&displays);
        let local = (point.0 - bounds.x, point.1 - bounds.y);
        let now = Instant::now();
        let mut draw = drawing;
        let keep_drawing = {
            let mut state = self.state.lock();
            if !state.active {
                return;
            }
            if now.duration_since(state.last_move) > Duration::from_millis(450) && draw {
                let _ = window.emit("laser:event", serde_json::json!({ "type": "up" }));
                draw = false;
            }
            state.drawing = true;
            state.last_move = now;
            true
        };
        if !keep_drawing {
            return;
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
    }

    pub fn dispose(&self, app: &AppHandle) {
        self.disposed.store(true, Ordering::Relaxed);
        self.stop(app);
    }
}
