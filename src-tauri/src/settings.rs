use parking_lot::RwLock;
use serde_json::{Map, Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use crate::logger;
use crate::paths::paths;
use crate::util::atomic_write;

const DEFAULTS: &str = include_str!("../defaults/settings.json");

fn defaults_value() -> Value {
    serde_json::from_str(DEFAULTS).unwrap_or_else(|_| json!({}))
}

fn deep_merge(base: &mut Value, overlay: &Value) {
    match (base, overlay) {
        (Value::Object(base_map), Value::Object(overlay_map)) => {
            for (key, value) in overlay_map {
                match base_map.get_mut(key) {
                    Some(existing) => deep_merge(existing, value),
                    None => {
                        base_map.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        (base_slot, overlay_value) => {
            *base_slot = overlay_value.clone();
        }
    }
}

fn complete(mut value: Value) -> Value {
    let mut defaults = defaults_value();
    deep_merge(&mut defaults, &value);
    let default_dirs = (
        paths().default_save_dir.display().to_string(),
        paths().default_recording_dir.display().to_string(),
    );
    if let Some(object) = defaults.as_object_mut() {
        for (top, key) in [("save", "directory"), ("recording", "directory")] {
            if let Some(section) = object.get_mut(top).and_then(Value::as_object_mut) {
                let empty = section
                    .get(key)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .map(str::is_empty)
                    .unwrap_or(true);
                if empty {
                    let fallback = if top == "save" {
                        &default_dirs.0
                    } else {
                        &default_dirs.1
                    };
                    section.insert(key.to_string(), Value::String(fallback.clone()));
                }
            }
        }
    }
    value = defaults;
    value
}

pub struct SettingsStore {
    current: RwLock<Value>,
}

impl SettingsStore {
    pub fn new() -> Arc<Self> {
        let file = &paths().settings_file;
        let raw = fs::read_to_string(file).ok();
        let settings = match raw {
            Some(text) => match serde_json::from_str::<Value>(&text) {
                Ok(value) => complete(value),
                Err(error) => {
                    logger::warn_meta(
                        "Could not read settings; using defaults",
                        json!({ "error": error.to_string() }),
                    );
                    complete(defaults_value())
                }
            },
            None => complete(defaults_value()),
        };
        let store = Self {
            current: RwLock::new(settings.clone()),
        };
        store.persist(&settings);
        Arc::new(store)
    }

    pub fn get(&self) -> Value {
        self.current.read().clone()
    }

    pub fn update(&self, raw: Value) -> Value {
        let next = complete(raw);
        *self.current.write() = next.clone();
        self.persist(&next);
        next
    }

    pub fn reset(&self) -> Value {
        let next = complete(defaults_value());
        *self.current.write() = next.clone();
        self.persist(&next);
        next
    }

    fn persist(&self, settings: &Value) {
        let text = match serde_json::to_string_pretty(settings) {
            Ok(text) => text + "\n",
            Err(error) => {
                logger::error_meta(
                    "Could not serialise settings",
                    json!({ "error": error.to_string() }),
                );
                return;
            }
        };
        if let Err(error) = atomic_write(&paths().settings_file, text.as_bytes()) {
            logger::error_meta(
                "Could not persist settings",
                json!({ "error": error.to_string() }),
            );
        }
    }

    pub fn value(&self, path: &[&str]) -> Option<Value> {
        let settings = self.current.read();
        let mut current = settings.get(path.first()?)?;
        for key in &path[1..] {
            current = current.get(*key)?;
        }
        Some(current.clone())
    }

    pub fn string(&self, path: &[&str], fallback: &str) -> String {
        self.value(path)
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_else(|| fallback.to_string())
    }

    pub fn boolean(&self, path: &[&str], fallback: bool) -> bool {
        self.value(path)
            .and_then(|value| value.as_bool())
            .unwrap_or(fallback)
    }

    pub fn number(&self, path: &[&str], fallback: f64) -> f64 {
        self.value(path)
            .and_then(|value| value.as_f64())
            .unwrap_or(fallback)
    }

    pub fn array(&self, path: &[&str]) -> Vec<Value> {
        self.value(path)
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default()
    }

    pub fn save_directory(&self) -> PathBuf {
        PathBuf::from(self.string(
            &["save", "directory"],
            &paths().default_save_dir.display().to_string(),
        ))
    }

    pub fn recording_directory(&self) -> PathBuf {
        PathBuf::from(self.string(
            &["recording", "directory"],
            &paths().default_recording_dir.display().to_string(),
        ))
    }

    pub fn filename_pattern(&self) -> String {
        self.string(
            &["save", "filenamePattern"],
            "Snapleaf_{yyyy}-{MM}-{dd}_{HH}-{mm}-{ss}",
        )
    }

    pub fn save_format(&self) -> String {
        self.string(&["save", "format"], "png")
    }

    pub fn jpeg_quality(&self) -> u8 {
        self.number(&["save", "jpegQuality"], 90.0)
            .round()
            .clamp(30.0, 100.0) as u8
    }

    pub fn optimize_png(&self) -> bool {
        self.boolean(&["save", "optimizePng"], true)
    }

    pub fn notifications_enabled(&self) -> bool {
        self.boolean(&["general", "notifications"], true)
    }

    pub fn recording_format(&self) -> String {
        self.string(&["recording", "format"], "mp4")
    }

    pub fn recording_quality(&self) -> String {
        self.string(&["recording", "quality"], "source")
    }

    pub fn recording_fps(&self) -> u32 {
        if self.number(&["recording", "fps"], 30.0) >= 60.0 {
            60
        } else {
            30
        }
    }

    pub fn recording_audio_source(&self) -> String {
        self.string(&["recording", "audioSource"], "microphone")
    }

    pub fn recording_mic_id(&self) -> String {
        self.string(&["recording", "micDeviceId"], "")
    }

    pub fn recording_mic_label(&self) -> String {
        self.string(&["recording", "micDeviceLabel"], "")
    }

    pub fn capture_last_region(&self) -> Option<Value> {
        self.value(&["capture", "lastRegion"])
            .filter(|value| !value.is_null())
    }

    pub fn update_hotkeys(&self) -> Value {
        self.value(&["hotkeys"]).unwrap_or_else(|| json!({}))
    }

    pub fn proxy(&self) -> (String, String) {
        (
            self.string(&["proxy", "mode"], "system"),
            self.string(&["proxy", "server"], ""),
        )
    }

    pub fn theme(&self) -> String {
        self.string(&["general", "theme"], "system")
    }

    pub fn startup_mode(&self) -> String {
        self.string(&["general", "startup"], "tray")
    }

    pub fn annotations_enabled(&self) -> bool {
        self.boolean(&["annotate", "enabled"], true)
    }

    pub fn annotate_settings(&self) -> Value {
        self.get()
            .get("annotate")
            .cloned()
            .unwrap_or_else(|| json!({}))
    }

    pub fn updates(&self) -> Map<String, Value> {
        self.value(&["updates"])
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default()
    }

    pub fn set_value(&self, path: &[&str], value: Value) -> Value {
        let mut settings = self.get();
        if path.is_empty() {
            return self.get();
        }
        let mut cursor = &mut settings;
        for key in &path[..path.len() - 1] {
            if !cursor.is_object() {
                *cursor = Value::Object(Map::new());
            }
            cursor = cursor
                .as_object_mut()
                .expect("object")
                .entry((*key).to_string())
                .or_insert_with(|| Value::Object(Map::new()));
        }
        if let Some(object) = cursor.as_object_mut() {
            object.insert(path[path.len() - 1].to_string(), value);
        }
        self.update(settings)
    }
}
