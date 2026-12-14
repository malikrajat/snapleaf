use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub user_data: PathBuf,
    pub captures: PathBuf,
    pub recordings: PathBuf,
    pub logs: PathBuf,
    pub uploads: PathBuf,
    pub settings_file: PathBuf,
    pub library_file: PathBuf,
    pub system_hotkeys_file: PathBuf,
    pub update_state_file: PathBuf,
    pub default_save_dir: PathBuf,
    pub default_recording_dir: PathBuf,
    pub log_file: PathBuf,
    pub resources_dir: PathBuf,
}

static PATHS: OnceLock<AppPaths> = OnceLock::new();

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn user_data_dir() -> PathBuf {
    if let Ok(override_dir) = env::var("SNAPLEAF_USER_DATA") {
        if !override_dir.trim().is_empty() {
            return PathBuf::from(override_dir);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return PathBuf::from(appdata).join("Snapleaf");
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        return home_dir()
            .join("Library")
            .join("Application Support")
            .join("Snapleaf");
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Ok(xdg) = env::var("XDG_CONFIG_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("Snapleaf");
            }
        }
        return home_dir().join(".config").join("Snapleaf");
    }
    #[allow(unreachable_code)]
    home_dir().join(".snapleaf")
}

fn pictures_dir() -> PathBuf {
    dirs::picture_dir().unwrap_or_else(|| home_dir().join("Pictures"))
}

fn videos_dir() -> PathBuf {
    dirs::video_dir().unwrap_or_else(|| home_dir().join("Videos"))
}

fn resources_dir() -> PathBuf {
    if let Ok(dir) = env::var("SNAPLEAF_RESOURCES_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            let candidate = parent.join("resources");
            if candidate.exists() {
                return candidate;
            }
        }
    }
    // Development and `cargo test` runs read the repository resources.
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or(Path::new("."))
        .join("resources")
}

fn build_paths() -> AppPaths {
    let user_data = user_data_dir();
    let captures = user_data.join("captures");
    let recordings = user_data.join("recordings");
    let logs = user_data.join("logs");
    let uploads = user_data.join("uploads");
    for dir in [&user_data, &captures, &recordings, &logs, &uploads] {
        let _ = fs::create_dir_all(dir);
    }
    AppPaths {
        settings_file: user_data.join("settings.json"),
        library_file: user_data.join("library.json"),
        system_hotkeys_file: user_data.join("system-hotkeys.json"),
        update_state_file: user_data.join("update-state.json"),
        log_file: logs.join("snapleaf.log"),
        default_save_dir: pictures_dir().join("Snapleaf"),
        default_recording_dir: videos_dir().join("Snapleaf"),
        resources_dir: resources_dir(),
        user_data,
        captures,
        recordings,
        logs,
        uploads,
    }
}

pub fn paths() -> &'static AppPaths {
    PATHS.get_or_init(build_paths)
}

pub fn user_data() -> &'static Path {
    &paths().user_data
}

pub fn ensure_parent(path: &Path) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
}

/// Locate a file shipped with the app in development and in every bundle layout.
pub fn resource_file(name: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = env::var("SNAPLEAF_RESOURCES_DIR") {
        if !dir.trim().is_empty() {
            candidates.push(PathBuf::from(dir));
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.to_path_buf());
            candidates.push(parent.join("resources"));
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest.clone());
    if let Some(parent) = manifest.parent() {
        candidates.push(parent.join("resources"));
        candidates.push(parent.to_path_buf());
    }
    for directory in candidates {
        let path = directory.join(name);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}
