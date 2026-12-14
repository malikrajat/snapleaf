use std::fs;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::logger;
use crate::paths::paths;
use crate::settings::SettingsStore;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum PrintScreenPreference {
    Snipping,
    Classic,
    Unset,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TakeoverState {
    original: PrintScreenPreference,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemHotkeyState {
    pub supported: bool,
    pub system_owns_print_screen: bool,
    pub takeover: bool,
    pub changed: bool,
}

fn uses_bare_print_screen(settings: &SettingsStore) -> bool {
    let hotkeys = settings.update_hotkeys();
    hotkeys
        .as_object()
        .map(|bindings| {
            bindings.values().any(|binding| {
                binding
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    && binding
                        .get("accelerator")
                        .and_then(Value::as_str)
                        .map(|value| {
                            value
                                .trim()
                                .replace(' ', "")
                                .eq_ignore_ascii_case("printscreen")
                        })
                        .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn read_preference() -> PrintScreenPreference {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let key = match RegKey::predef(HKEY_CURRENT_USER).open_subkey("Control Panel\\Keyboard") {
        Ok(key) => key,
        Err(_) => return PrintScreenPreference::Unset,
    };
    match key.get_value::<u32, _>("PrintScreenKeyForSnippingEnabled") {
        Ok(value) => {
            if value == 0 {
                PrintScreenPreference::Classic
            } else {
                PrintScreenPreference::Snipping
            }
        }
        Err(_) => PrintScreenPreference::Unset,
    }
}

#[cfg(not(target_os = "windows"))]
fn read_preference() -> PrintScreenPreference {
    PrintScreenPreference::Unset
}

#[cfg(target_os = "windows")]
fn write_preference(preference: PrintScreenPreference) -> bool {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let key = match RegKey::predef(HKEY_CURRENT_USER).create_subkey("Control Panel\\Keyboard") {
        Ok((key, _)) => key,
        Err(error) => {
            logger::warn_meta(
                "Could not open the Windows Print Screen setting",
                json!({ "error": error.to_string() }),
            );
            return false;
        }
    };
    let result = match preference {
        PrintScreenPreference::Unset => key.delete_value("PrintScreenKeyForSnippingEnabled"),
        PrintScreenPreference::Snipping => key.set_value("PrintScreenKeyForSnippingEnabled", &1u32),
        PrintScreenPreference::Classic => key.set_value("PrintScreenKeyForSnippingEnabled", &0u32),
    };
    match result {
        Ok(()) => true,
        Err(error) => {
            if preference == PrintScreenPreference::Unset
                && read_preference() == PrintScreenPreference::Unset
            {
                return true;
            }
            logger::warn_meta(
                "Could not update the Windows Print Screen setting",
                json!({ "preference": format!("{preference:?}"), "error": error.to_string() }),
            );
            false
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn write_preference(_preference: PrintScreenPreference) -> bool {
    false
}

fn read_state() -> Option<TakeoverState> {
    let text = fs::read_to_string(&paths().system_hotkeys_file).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_state(state: &TakeoverState) {
    let text = match serde_json::to_string_pretty(state) {
        Ok(text) => text + "\n",
        Err(_) => return,
    };
    if let Err(error) = crate::util::atomic_write(&paths().system_hotkeys_file, text.as_bytes()) {
        logger::warn_meta(
            "Could not remember the Windows Print Screen setting",
            json!({ "error": error.to_string() }),
        );
    }
}

fn clear_state() {
    let _ = fs::remove_file(&paths().system_hotkeys_file);
}

pub fn sync(settings: &SettingsStore) -> SystemHotkeyState {
    if !cfg!(target_os = "windows") || std::env::var("SNAPLEAF_E2E").as_deref() == Ok("1") {
        return SystemHotkeyState {
            supported: cfg!(target_os = "windows"),
            system_owns_print_screen: false,
            takeover: false,
            changed: false,
        };
    }
    let takeover = settings.boolean(&["capture", "takeOverPrintScreen"], true)
        && uses_bare_print_screen(settings);
    let state = read_state();
    let current = read_preference();
    let mut changed = false;
    if takeover {
        // A missing value means Windows 11's Snipping Tool owns the key by default.
        let windows_owns_it =
            current == PrintScreenPreference::Snipping || current == PrintScreenPreference::Unset;
        if windows_owns_it {
            if state.is_none() {
                write_state(&TakeoverState { original: current });
            }
            changed = write_preference(PrintScreenPreference::Classic);
            logger::info_meta(
                "Requested the Windows Print Screen key for Snapleaf",
                json!({ "previous": format!("{current:?}"), "changed": changed }),
            );
        }
    } else if let Some(state) = state {
        let restored = write_preference(state.original);
        if restored {
            clear_state();
            logger::info_meta(
                "Returned the Windows Print Screen key",
                json!({ "restored": format!("{:?}", state.original) }),
            );
        }
    }
    let effective = read_preference();
    let system_owns_print_screen =
        effective == PrintScreenPreference::Snipping || effective == PrintScreenPreference::Unset;
    SystemHotkeyState {
        supported: true,
        system_owns_print_screen,
        takeover,
        changed,
    }
}
