use chrono::Utc;
use parking_lot::Mutex;
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::OnceLock;

use crate::paths::paths;

static LOG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn lock() -> &'static Mutex<()> {
    LOG_LOCK.get_or_init(|| Mutex::new(()))
}

fn safe_json(value: Option<&Value>) -> String {
    value
        .and_then(|value| serde_json::to_string(value).ok())
        .unwrap_or_default()
}

fn write(level: &str, message: &str, meta: Option<Value>) {
    let line = format!(
        "[{}] [{}] {}{}\n",
        Utc::now().to_rfc3339(),
        level,
        message,
        meta.as_ref()
            .map(|value| format!(" {}", safe_json(Some(value))))
            .unwrap_or_default()
    );
    match level {
        "ERROR" => eprintln!("{}", line.trim_end()),
        "WARN" => eprintln!("{}", line.trim_end()),
        _ => println!("{}", line.trim_end()),
    }
    let _guard = lock().lock();
    let file = &paths().log_file;
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(metadata) = fs::metadata(file) {
        if metadata.len() > 2 * 1024 * 1024 {
            let _ = fs::rename(file, file.with_extension("log.1"));
        }
    }
    if let Ok(mut handle) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = handle.write_all(line.as_bytes());
    }
}

pub fn info(message: &str) {
    write("INFO", message, None);
}

pub fn info_meta(message: &str, meta: Value) {
    write("INFO", message, Some(meta));
}

pub fn warn(message: &str) {
    write("WARN", message, None);
}

pub fn warn_meta(message: &str, meta: Value) {
    write("WARN", message, Some(meta));
}

pub fn error(message: &str) {
    write("ERROR", message, None);
}

pub fn error_meta(message: &str, meta: Value) {
    write("ERROR", message, Some(meta));
}

pub fn recent(count: usize) -> Vec<String> {
    let file = &paths().log_file;
    match fs::read_to_string(file) {
        Ok(text) => {
            let lines: Vec<String> = text
                .lines()
                .filter(|line| !line.is_empty())
                .map(str::to_string)
                .collect();
            let start = lines.len().saturating_sub(count.clamp(1, 2000));
            lines[start..].to_vec()
        }
        Err(_) => Vec::new(),
    }
}

pub fn log_file() -> String {
    paths().log_file.display().to_string()
}
