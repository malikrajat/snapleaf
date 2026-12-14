use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::logger;
use crate::settings::SettingsStore;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub id: String,
    pub accelerator: String,
    pub enabled: bool,
    pub registered: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HotkeyAction {
    Capture,
    FullscreenSave,
    QuickCopy,
    Annotate,
}

fn actions() -> &'static Mutex<HashMap<u32, HotkeyAction>> {
    static ACTIONS: OnceLock<Mutex<HashMap<u32, HotkeyAction>>> = OnceLock::new();
    ACTIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn labels() -> HashMap<&'static str, &'static str> {
    HashMap::from([
        ("capture", "Capture region"),
        ("fullscreenSave", "Save full screen"),
        ("quickCopy", "Copy full screen"),
        ("annotate", "Live annotation"),
    ])
}

fn parse_accelerator(value: &str) -> Result<HotKey, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("Choose a shortcut".into());
    }
    if trimmed.eq_ignore_ascii_case("printscreen") {
        return Ok(HotKey::new(None, Code::PrintScreen));
    }
    let mut modifiers = Modifiers::empty();
    let mut code: Option<Code> = None;
    for part in trimmed
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        let lower = part.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" | "controlleft" | "controlright" | "commandorcontrol"
            | "cmdorctrl" => modifiers |= Modifiers::CONTROL,
            "alt" | "option" | "altleft" | "altright" => modifiers |= Modifiers::ALT,
            "shift" | "shiftleft" | "shiftright" => modifiers |= Modifiers::SHIFT,
            "meta" | "super" | "cmd" | "command" | "win" | "windows" | "metaleft" | "metaright" => {
                modifiers |= Modifiers::SUPER
            }
            _ => {
                if code.is_some() {
                    return Err("This shortcut has more than one key".into());
                }
                code = Some(code_for_name(part)?);
            }
        }
    }
    let Some(code) = code else {
        return Err("Choose a key for this shortcut".into());
    };
    Ok(HotKey::new(Some(modifiers), code))
}

fn code_for_name(name: &str) -> Result<Code, String> {
    let lower = name.trim().to_ascii_lowercase();
    if lower == "printscreen" || lower == "prtsc" || lower == "snapshot" {
        return Ok(Code::PrintScreen);
    }
    if let Some(letter) = lower.strip_prefix("key") {
        if letter.len() == 1 {
            if let Some(ch) = letter.chars().next() {
                if ch.is_ascii_alphabetic() {
                    return Ok(match ch.to_ascii_uppercase() {
                        'A' => Code::KeyA,
                        'B' => Code::KeyB,
                        'C' => Code::KeyC,
                        'D' => Code::KeyD,
                        'E' => Code::KeyE,
                        'F' => Code::KeyF,
                        'G' => Code::KeyG,
                        'H' => Code::KeyH,
                        'I' => Code::KeyI,
                        'J' => Code::KeyJ,
                        'K' => Code::KeyK,
                        'L' => Code::KeyL,
                        'M' => Code::KeyM,
                        'N' => Code::KeyN,
                        'O' => Code::KeyO,
                        'P' => Code::KeyP,
                        'Q' => Code::KeyQ,
                        'R' => Code::KeyR,
                        'S' => Code::KeyS,
                        'T' => Code::KeyT,
                        'U' => Code::KeyU,
                        'V' => Code::KeyV,
                        'W' => Code::KeyW,
                        'X' => Code::KeyX,
                        'Y' => Code::KeyY,
                        'Z' => Code::KeyZ,
                        _ => unreachable!(),
                    });
                }
            }
        }
    }
    if lower.len() == 1 && lower.as_bytes()[0].is_ascii_alphabetic() {
        return code_for_name(&format!("Key{}", lower.to_ascii_uppercase()));
    }
    if lower.len() == 1 && lower.as_bytes()[0].is_ascii_digit() {
        return code_for_name(&format!("Digit{lower}"));
    }
    if let Some(digit) = lower.strip_prefix("digit") {
        return Ok(match digit {
            "0" => Code::Digit0,
            "1" => Code::Digit1,
            "2" => Code::Digit2,
            "3" => Code::Digit3,
            "4" => Code::Digit4,
            "5" => Code::Digit5,
            "6" => Code::Digit6,
            "7" => Code::Digit7,
            "8" => Code::Digit8,
            "9" => Code::Digit9,
            _ => return Err("Unsupported key".into()),
        });
    }
    if let Some(number) = lower.strip_prefix('f') {
        if let Ok(number) = number.parse::<u8>() {
            return Ok(match number {
                1 => Code::F1,
                2 => Code::F2,
                3 => Code::F3,
                4 => Code::F4,
                5 => Code::F5,
                6 => Code::F6,
                7 => Code::F7,
                8 => Code::F8,
                9 => Code::F9,
                10 => Code::F10,
                11 => Code::F11,
                12 => Code::F12,
                13 => Code::F13,
                14 => Code::F14,
                15 => Code::F15,
                16 => Code::F16,
                17 => Code::F17,
                18 => Code::F18,
                19 => Code::F19,
                20 => Code::F20,
                21 => Code::F21,
                22 => Code::F22,
                23 => Code::F23,
                24 => Code::F24,
                _ => return Err("Unsupported function key".into()),
            });
        }
    }
    Ok(match lower.as_str() {
        "space" | "spacebar" => Code::Space,
        "enter" | "return" => Code::Enter,
        "tab" => Code::Tab,
        "escape" | "esc" => Code::Escape,
        "backspace" => Code::Backspace,
        "delete" | "del" => Code::Delete,
        "insert" | "ins" => Code::Insert,
        "home" => Code::Home,
        "end" => Code::End,
        "pageup" | "page up" => Code::PageUp,
        "pagedown" | "page down" => Code::PageDown,
        "arrowleft" | "left" => Code::ArrowLeft,
        "arrowright" | "right" => Code::ArrowRight,
        "arrowup" | "up" => Code::ArrowUp,
        "arrowdown" | "down" => Code::ArrowDown,
        "backquote" | "`" | "~" => Code::Backquote,
        "minus" | "-" => Code::Minus,
        "equal" | "=" | "+" => Code::Equal,
        "bracketleft" | "[" => Code::BracketLeft,
        "bracketright" | "]" => Code::BracketRight,
        "backslash" | "\\" => Code::Backslash,
        "semicolon" | ";" => Code::Semicolon,
        "quote" | "'" => Code::Quote,
        "comma" | "," => Code::Comma,
        "period" | "." => Code::Period,
        "slash" | "/" => Code::Slash,
        "capslock" => Code::CapsLock,
        "numlock" => Code::NumLock,
        "scrolllock" => Code::ScrollLock,
        "pause" => Code::Pause,
        _ => return Err(format!("Unsupported key: {name}")),
    })
}

pub struct HotkeyManager {
    manager: GlobalHotKeyManager,
    registered: Mutex<Vec<HotKey>>,
    statuses: Mutex<Vec<HotkeyStatus>>,
    suspended: Mutex<bool>,
}

// GlobalHotKeyManager owns a thread-affine hidden window handle on Windows.
// Every mutation goes through the manager's own registration methods, which
// serialize on that thread, so sharing the wrapper is safe for our usage.
unsafe impl Send for HotkeyManager {}
unsafe impl Sync for HotkeyManager {}

impl HotkeyManager {
    pub fn new() -> Result<Arc<Self>, String> {
        let manager = GlobalHotKeyManager::new().map_err(|error| error.to_string())?;
        let service = Arc::new(Self {
            manager,
            registered: Mutex::new(Vec::new()),
            statuses: Mutex::new(Vec::new()),
            suspended: Mutex::new(false),
        });
        Self::start_event_loop();
        Ok(service)
    }

    fn start_event_loop() {
        std::thread::spawn(|| {
            let receiver = GlobalHotKeyEvent::receiver();
            loop {
                if let Ok(event) = receiver.recv() {
                    if event.state == HotKeyState::Pressed {
                        if let Some(action) = actions().lock().get(&event.id).copied() {
                            trigger(action);
                        }
                    }
                }
            }
        });
    }

    pub fn apply(
        &self,
        app: &AppHandle,
        settings: &SettingsStore,
        system_owns_print_screen: bool,
        takeover: bool,
    ) -> Vec<HotkeyStatus> {
        if *self.suspended.lock() {
            return self.get_statuses();
        }
        let _ = app;
        self.unregister_all();
        actions().lock().clear();
        let bindings = settings.update_hotkeys();
        let labels = labels();
        let mut used: HashMap<String, String> = HashMap::new();
        let mut statuses = Vec::new();
        for id in ["capture", "fullscreenSave", "quickCopy", "annotate"] {
            let binding = bindings.get(id).cloned().unwrap_or_else(|| json!({}));
            let enabled = binding
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let accelerator = binding
                .get("accelerator")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if !enabled {
                statuses.push(HotkeyStatus {
                    id: id.into(),
                    accelerator,
                    enabled: false,
                    registered: false,
                    error: None,
                });
                continue;
            }
            if accelerator.is_empty() {
                statuses.push(HotkeyStatus {
                    id: id.into(),
                    accelerator,
                    enabled: true,
                    registered: false,
                    error: Some("Choose a shortcut".into()),
                });
                continue;
            }
            let normalized = accelerator.to_ascii_lowercase().replace(' ', "");
            if normalized == "printscreen" && system_owns_print_screen {
                used.insert(normalized, id.to_string());
                statuses.push(HotkeyStatus {
                    id: id.into(),
                    accelerator,
                    enabled: true,
                    registered: false,
                    error: Some(if takeover {
                        "Windows still owns PrintScreen. Sign out or restart once after enabling the takeover.".into()
                    } else {
                        "Windows is using PrintScreen for Snipping Tool. Enable “Take over Print Screen” or choose another shortcut.".into()
                    }),
                });
                continue;
            }
            if let Some(other) = used.get(&normalized) {
                statuses.push(HotkeyStatus {
                    id: id.into(),
                    accelerator,
                    enabled: true,
                    registered: false,
                    error: Some(format!(
                        "Also assigned to {}",
                        labels.get(other.as_str()).copied().unwrap_or(other)
                    )),
                });
                continue;
            }
            match parse_accelerator(&accelerator) {
                Ok(hotkey) => {
                    if let Err(error) = self.manager.register(hotkey) {
                        statuses.push(HotkeyStatus {
                            id: id.into(),
                            accelerator,
                            enabled: true,
                            registered: false,
                            error: Some(format!("This shortcut could not be registered: {error}")),
                        });
                    } else {
                        let action = match id {
                            "capture" => HotkeyAction::Capture,
                            "fullscreenSave" => HotkeyAction::FullscreenSave,
                            "quickCopy" => HotkeyAction::QuickCopy,
                            _ => HotkeyAction::Annotate,
                        };
                        actions().lock().insert(hotkey.id(), action);
                        self.registered.lock().push(hotkey);
                        used.insert(normalized, id.to_string());
                        statuses.push(HotkeyStatus {
                            id: id.into(),
                            accelerator,
                            enabled: true,
                            registered: true,
                            error: None,
                        });
                    }
                }
                Err(error) => statuses.push(HotkeyStatus {
                    id: id.into(),
                    accelerator,
                    enabled: true,
                    registered: false,
                    error: Some(error),
                }),
            }
        }
        for status in &statuses {
            if status.enabled && !status.registered {
                logger::warn_meta(
                    "Hotkey was not registered",
                    serde_json::to_value(status).unwrap_or(Value::Null),
                );
            }
        }
        *self.statuses.lock() = statuses.clone();
        statuses
    }

    pub fn get_statuses(&self) -> Vec<HotkeyStatus> {
        self.statuses.lock().clone()
    }

    pub fn suspend(&self) {
        *self.suspended.lock() = true;
        self.unregister_all();
        actions().lock().clear();
    }

    fn unregister_all(&self) {
        let registered = self.registered.lock().clone();
        if !registered.is_empty() {
            let _ = self.manager.unregister_all(&registered);
        }
        self.registered.lock().clear();
    }

    pub fn resume(
        &self,
        app: &AppHandle,
        settings: &SettingsStore,
        system_owns_print_screen: bool,
        takeover: bool,
    ) -> Vec<HotkeyStatus> {
        *self.suspended.lock() = false;
        self.apply(app, settings, system_owns_print_screen, takeover)
    }

    pub fn dispose(&self) {
        self.unregister_all();
    }
}

fn trigger(action: HotkeyAction) {
    let Some(app) = crate::runtime::app().cloned() else {
        return;
    };
    let Some(capture) = app.try_state::<Arc<crate::capture::CaptureService>>() else {
        return;
    };
    let recording_active = app
        .try_state::<Arc<crate::recording::RecordingService>>()
        .map(|recording| recording.is_active())
        .unwrap_or(false);
    match action {
        HotkeyAction::Capture => {
            let _ = capture.start_region(&app);
        }
        HotkeyAction::FullscreenSave | HotkeyAction::QuickCopy => {
            if recording_active {
                logger::info("Ignored screenshot shortcut while recording");
                return;
            }
            let action = if matches!(action, HotkeyAction::FullscreenSave) {
                "save"
            } else {
                "copy"
            };
            let _ = capture.start_fullscreen(&app, action);
        }
        HotkeyAction::Annotate => {
            if let Some(live) = app.try_state::<Arc<crate::live::LiveService>>() {
                if capture.is_capturing() {
                    return;
                }
                live.toggle(&app);
            }
        }
    }
}
