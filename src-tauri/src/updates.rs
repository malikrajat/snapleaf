use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use crate::logger;
use crate::paths::paths;
use crate::settings::SettingsStore;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const DEFAULT_UPDATE_FEED: &str =
    "https://api.github.com/repos/malikrajat/snapleaf/releases/latest";
const USER_AGENT: &str = concat!("Snapleaf/", env!("CARGO_PKG_VERSION"), " (Windows)");
const CACHE_MS: u64 = 6 * 60 * 60 * 1000;
const REMIND_MS: u64 = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_SECS: u64 = 10;
const UPDATE_FOLDER: &str = "snapleaf-update";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub name: String,
    pub url: String,
    pub size: Option<u64>,
    pub sha256: Option<String>,
    pub platform: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    #[serde(default)]
    pub current_version: String,
    pub title: String,
    pub download_url: String,
    pub release_url: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub prerelease: bool,
    pub assets: Vec<UpdateAsset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: String,
    pub current_version: String,
    pub checked_at: u64,
    pub platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<UpdateInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release: Option<UpdateInfo>,
    pub install_asset: Option<UpdateAsset>,
    pub download_asset: Option<UpdateAsset>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub state: String,
    pub received: u64,
    pub total: u64,
    pub percent: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhatsNewInfo {
    pub version: String,
    pub previous_version: Option<String>,
    pub notes: String,
    pub published_at: Option<String>,
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNotesInfo {
    pub version: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct UpdateState {
    #[serde(default = "one")]
    version: u32,
    #[serde(default)]
    feed_url: Option<String>,
    #[serde(default)]
    checked_at: u64,
    #[serde(default)]
    release: Option<UpdateInfo>,
    #[serde(default)]
    announced_version: Option<String>,
    #[serde(default)]
    last_seen_version: Option<String>,
}

fn one() -> u32 {
    1
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "unknown"
    }
}

fn arch_name() -> &'static str {
    std::env::consts::ARCH
}

fn load_state() -> UpdateState {
    let file = &paths().update_state_file;
    match fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => UpdateState {
            version: 1,
            ..Default::default()
        },
    }
}

fn save_state(change: UpdateState) -> UpdateState {
    let mut next = change;
    next.version = 1;
    if let Ok(text) = serde_json::to_string_pretty(&next) {
        let _ =
            crate::util::atomic_write(&paths().update_state_file, format!("{text}\n").as_bytes());
    }
    next
}

fn parse_version(value: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let raw = value.trim().trim_start_matches(['v', 'V']);
    let without_build = raw.split('+').next().unwrap_or(raw);
    let (release, prerelease) = match without_build.split_once('-') {
        Some((release, pre)) => (release, Some(pre.to_string())),
        None => (without_build, None),
    };
    let mut parts = release.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().unwrap_or(0);
    let patch = parts.next().unwrap_or("0").parse::<u64>().unwrap_or(0);
    Some((major, minor, patch, prerelease))
}

fn compare_versions(left: &str, right: &str) -> Option<i32> {
    let left = parse_version(left)?;
    let right = parse_version(right)?;
    for index in 0..3 {
        let a = [left.0, left.1, left.2][index];
        let b = [right.0, right.1, right.2][index];
        if a != b {
            return Some(if a < b { -1 } else { 1 });
        }
    }
    match (&left.3, &right.3) {
        (None, None) => Some(0),
        (None, Some(_)) => Some(1),
        (Some(_), None) => Some(-1),
        (Some(a), Some(b)) => {
            let aa: Vec<&str> = a.split('.').collect();
            let bb: Vec<&str> = b.split('.').collect();
            for index in 0..aa.len().max(bb.len()) {
                match (aa.get(index), bb.get(index)) {
                    (None, None) => return Some(0),
                    (None, Some(_)) => return Some(-1),
                    (Some(_), None) => return Some(1),
                    (Some(a), Some(b)) if a == b => continue,
                    (Some(a), Some(b)) => {
                        let an = a.parse::<u64>().ok();
                        let bn = b.parse::<u64>().ok();
                        return Some(match (an, bn) {
                            (Some(an), Some(bn)) => {
                                if an < bn {
                                    -1
                                } else {
                                    1
                                }
                            }
                            _ => {
                                if a < b {
                                    -1
                                } else {
                                    1
                                }
                            }
                        });
                    }
                }
            }
            Some(0)
        }
    }
}

fn normalize_version(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    parse_version(text).map(|_| text.trim().trim_start_matches(['v', 'V']).to_string())
}

fn infer_platform(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".exe")
        || lower.ends_with(".msi")
        || lower.contains("windows")
        || lower.contains("win64")
        || lower.contains("win32")
    {
        "windows".into()
    } else if lower.ends_with(".dmg")
        || lower.ends_with(".pkg")
        || lower.contains("macos")
        || lower.contains("darwin")
        || lower.contains("universal")
    {
        "macos".into()
    } else if lower.ends_with(".deb")
        || lower.ends_with(".rpm")
        || lower.ends_with(".appimage")
        || lower.contains("linux")
    {
        "linux".into()
    } else {
        "unknown".into()
    }
}

fn infer_kind(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with("setup.exe")
        || lower.ends_with(".msi")
        || lower.ends_with("installer.exe")
        || lower.ends_with(".dmg")
        || lower.ends_with(".pkg")
        || lower.ends_with(".deb")
        || lower.ends_with(".rpm")
        || lower.ends_with(".appimage")
    {
        "installer".into()
    } else if lower.ends_with(".zip") || lower.ends_with(".7z") || lower.ends_with(".tar.gz") {
        "portable".into()
    } else if lower.ends_with(".exe") {
        "portable".into()
    } else {
        "other".into()
    }
}

fn file_name_from_url(url: &str) -> Option<String> {
    let path = url.split('?').next()?.rsplit('/').next()?;
    let decoded = crate::protocol::percent_decode(path);
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

fn normalized_sha(value: Option<&Value>) -> Option<String> {
    let text = value?
        .as_str()?
        .trim()
        .trim_start_matches("sha256:")
        .trim_start_matches("sha256=");
    if text.len() == 64 && text.chars().all(|ch| ch.is_ascii_hexdigit()) {
        Some(text.to_ascii_lowercase())
    } else {
        None
    }
}

fn parse_assets(value: Option<&Value>) -> Vec<UpdateAsset> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let object = item.as_object()?;
            let url = object
                .get("url")
                .or_else(|| object.get("downloadUrl"))
                .or_else(|| object.get("download_url"))
                .or_else(|| object.get("browser_download_url"))
                .and_then(Value::as_str)?;
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return None;
            }
            let name = object
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| file_name_from_url(url))
                .unwrap_or_else(|| format!("Snapleaf-{}", uuid::Uuid::new_v4().simple()));
            let platform = object
                .get("platform")
                .or_else(|| object.get("os"))
                .or_else(|| object.get("target"))
                .and_then(Value::as_str)
                .map(|value| match value.to_ascii_lowercase().as_str() {
                    "windows" | "win" | "win32" | "win64" => "windows".to_string(),
                    "macos" | "mac" | "darwin" | "osx" => "macos".to_string(),
                    "linux" | "unix" => "linux".to_string(),
                    _ => "unknown".to_string(),
                })
                .unwrap_or_else(|| infer_platform(&name));
            let platform = if platform == "unknown" {
                infer_platform(&name)
            } else {
                platform
            };
            let kind = object
                .get("kind")
                .or_else(|| object.get("type"))
                .and_then(Value::as_str)
                .filter(|value| ["installer", "portable", "other"].contains(value))
                .map(str::to_string)
                .unwrap_or_else(|| infer_kind(&name));
            Some(UpdateAsset {
                name,
                url: url.to_string(),
                size: object
                    .get("size")
                    .or_else(|| object.get("bytes"))
                    .and_then(Value::as_u64),
                sha256: normalized_sha(object.get("sha256"))
                    .or_else(|| normalized_sha(object.get("sha256sum")))
                    .or_else(|| normalized_sha(object.get("digest")))
                    .or_else(|| normalized_sha(object.get("checksum"))),
                platform,
                kind,
            })
        })
        .collect()
}

fn parse_release(value: &Value) -> Option<UpdateInfo> {
    let object = value.as_object()?;
    if object
        .get("draft")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return None;
    }
    let version = object
        .get("version")
        .and_then(normalize_version)
        .or_else(|| object.get("tag_name").and_then(normalize_version))
        .or_else(|| object.get("tag").and_then(normalize_version))
        .or_else(|| object.get("name").and_then(normalize_version))?;
    let mut assets = parse_assets(object.get("assets").or_else(|| object.get("files")));
    let release_url = [
        "releaseUrl",
        "html_url",
        "url",
        "downloadUrl",
        "download_url",
    ]
    .iter()
    .find_map(|key| object.get(*key).and_then(Value::as_str))
    .filter(|value| value.starts_with("http"))
    .map(str::to_string)
    .or_else(|| assets.first().map(|asset| asset.url.clone()))?;
    let download_url = ["downloadUrl", "download_url"]
        .iter()
        .find_map(|key| object.get(*key).and_then(Value::as_str))
        .filter(|value| value.starts_with("http"))
        .map(str::to_string)
        .or_else(|| assets.first().map(|asset| asset.url.clone()))
        .unwrap_or_else(|| release_url.clone());
    if assets.is_empty() {
        let name =
            file_name_from_url(&download_url).unwrap_or_else(|| format!("Snapleaf-{version}"));
        let platform = infer_platform(&name);
        let kind = infer_kind(&name);
        assets.push(UpdateAsset {
            name,
            url: download_url.clone(),
            size: object.get("size").and_then(Value::as_u64),
            sha256: normalized_sha(object.get("sha256")),
            platform,
            kind,
        });
    }
    Some(UpdateInfo {
        version,
        current_version: APP_VERSION.to_string(),
        title: object
            .get("title")
            .or_else(|| object.get("name"))
            .or_else(|| object.get("tag_name"))
            .and_then(Value::as_str)
            .map(|value| value.chars().take(200).collect())
            .unwrap_or_else(|| {
                format!(
                    "Snapleaf {}",
                    object
                        .get("tag_name")
                        .and_then(Value::as_str)
                        .unwrap_or(APP_VERSION)
                )
            }),
        download_url,
        release_url,
        notes: object
            .get("notes")
            .or_else(|| object.get("releaseNotes"))
            .or_else(|| object.get("body"))
            .or_else(|| object.get("summary"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(4000)
            .collect(),
        published_at: object
            .get("publishedAt")
            .or_else(|| object.get("published_at"))
            .or_else(|| object.get("date"))
            .and_then(Value::as_str)
            .map(str::to_string),
        prerelease: object
            .get("prerelease")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        assets,
    })
}

fn parse_manifest(value: &Value) -> Option<UpdateInfo> {
    if let Some(items) = value.as_array() {
        return items
            .iter()
            .filter_map(parse_release)
            .max_by(|left, right| {
                compare_versions(&left.version, &right.version)
                    .unwrap_or(0)
                    .cmp(&0)
            });
    }
    parse_release(value)
}

fn asset_score(asset: &UpdateAsset, want: &str) -> i32 {
    let platform = platform_name();
    if asset.platform != "unknown" && asset.platform != platform {
        return -1;
    }
    let inferred = infer_kind(&asset.name);
    let usable = inferred == want
        || (inferred == "other" && asset.kind == want && asset.platform == platform);
    if !usable {
        return -1;
    }
    let mut score = 10;
    if asset.platform == platform {
        score += 20;
    }
    let lower = asset.name.to_ascii_lowercase();
    if lower.contains("setup") || lower.contains("installer") {
        score += 20;
    }
    if format!("{}", arch_name()).contains("x86_64")
        && (lower.contains("x64") || lower.contains("amd64") || lower.contains("x86_64"))
    {
        score += 10;
    }
    if lower.contains("universal") {
        score += 15;
    }
    score
}

fn select_asset(assets: &[UpdateAsset], want: &str) -> Option<UpdateAsset> {
    assets
        .iter()
        .filter_map(|asset| {
            let score = asset_score(asset, want);
            if score >= 0 {
                Some((score, asset.clone()))
            } else {
                None
            }
        })
        .max_by_key(|(score, _)| *score)
        .map(|(_, asset)| asset)
}

fn choose_release_assets(release: &UpdateInfo) -> (Option<UpdateAsset>, Option<UpdateAsset>) {
    let install = select_asset(&release.assets, "installer");
    let download = install
        .clone()
        .or_else(|| select_asset(&release.assets, "portable"));
    (install, download)
}

struct Inner {
    last_result: Option<UpdateCheckResult>,
    last_feed_url: Option<String>,
    checking: bool,
    cancel_requested: Arc<AtomicBool>,
    progress: UpdateProgress,
}

pub struct UpdateService {
    settings: Arc<SettingsStore>,
    inner: Mutex<Inner>,
}

impl UpdateService {
    pub fn new(settings: Arc<SettingsStore>) -> Arc<Self> {
        let service = Arc::new(Self {
            settings: settings.clone(),
            inner: Mutex::new(Inner {
                last_result: None,
                last_feed_url: None,
                checking: false,
                cancel_requested: Arc::new(AtomicBool::new(false)),
                progress: UpdateProgress {
                    state: "idle".into(),
                    received: 0,
                    total: 0,
                    percent: 0,
                    error: None,
                    note: None,
                    path: None,
                },
            }),
        });
        service.hydrate();
        service
    }

    fn hydrate(&self) {
        let preferences = self.settings.updates();
        let state = load_state();
        let feed_url = preferences
            .get("feedUrl")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_UPDATE_FEED)
            .to_string();
        self.inner.lock().last_feed_url = state.feed_url.clone();
        let check_on_launch = preferences
            .get("checkOnLaunch")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if !check_on_launch || state.feed_url.as_deref() != Some(feed_url.as_str()) {
            return;
        }
        if let Some(release) = state.release {
            let result = self.result_for(&release, state.checked_at, false);
            self.inner.lock().last_result = Some(result);
        }
    }

    fn store_result() -> UpdateCheckResult {
        UpdateCheckResult {
            status: "store".into(),
            current_version: APP_VERSION.into(),
            checked_at: now_ms(),
            platform: platform_name().into(),
            update: None,
            release: None,
            install_asset: None,
            download_asset: None,
            error: None,
        }
    }

    pub fn status(&self) -> UpdateCheckResult {
        if crate::package::is_packaged() {
            return Self::store_result();
        }
        let inner = self.inner.lock();
        if let Some(result) = &inner.last_result {
            return result.clone();
        }
        let preferences = self.settings.updates();
        UpdateCheckResult {
            status: if preferences
                .get("checkOnLaunch")
                .and_then(Value::as_bool)
                .unwrap_or(true)
            {
                "current".into()
            } else {
                "disabled".into()
            },
            current_version: APP_VERSION.into(),
            checked_at: 0,
            platform: platform_name().into(),
            update: None,
            release: None,
            install_asset: None,
            download_asset: None,
            error: None,
        }
    }

    pub fn progress(&self) -> UpdateProgress {
        self.inner.lock().progress.clone()
    }

    pub fn check(&self, app: &AppHandle, manual: bool) -> Result<UpdateCheckResult, String> {
        if self.inner.lock().checking {
            return Ok(self.status());
        }
        self.inner.lock().checking = true;
        let result = self.perform_check(app, manual);
        self.inner.lock().checking = false;
        result
    }

    fn perform_check(&self, app: &AppHandle, manual: bool) -> Result<UpdateCheckResult, String> {
        if crate::package::is_packaged() {
            return Ok(self.finish(app, Self::store_result()));
        }
        let preferences = self.settings.updates();
        if !manual
            && !preferences
                .get("checkOnLaunch")
                .and_then(Value::as_bool)
                .unwrap_or(true)
        {
            return Ok(self.finish(
                app,
                UpdateCheckResult {
                    status: "disabled".into(),
                    current_version: APP_VERSION.into(),
                    checked_at: now_ms(),
                    platform: platform_name().into(),
                    update: None,
                    release: None,
                    install_asset: None,
                    download_asset: None,
                    error: None,
                },
            ));
        }
        let feed_url = std::env::var("SNAPLEAF_UPDATE_FEED")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| {
                preferences
                    .get("feedUrl")
                    .and_then(Value::as_str)
                    .unwrap_or(DEFAULT_UPDATE_FEED)
                    .to_string()
            });
        if !feed_url.starts_with("http://") && !feed_url.starts_with("https://") {
            return Ok(self.fail(
                "The update manifest URL must start with http:// or https://.".into(),
                manual,
            ));
        }
        {
            let mut inner = self.inner.lock();
            if inner.last_feed_url.as_deref() != Some(feed_url.as_str()) {
                inner.last_feed_url = Some(feed_url.clone());
                inner.last_result = None;
                save_state(UpdateState {
                    version: 1,
                    feed_url: Some(feed_url.clone()),
                    checked_at: 0,
                    release: None,
                    announced_version: None,
                    last_seen_version: None,
                });
            }
            if !manual {
                if let Some(last) = &inner.last_result {
                    if last.status != "error" && now_ms().saturating_sub(last.checked_at) < CACHE_MS
                    {
                        return Ok(last.clone());
                    }
                }
            }
        }
        let client = self.http_client(Duration::from_secs(REQUEST_TIMEOUT_SECS))?;
        let response = match client
            .get(&feed_url)
            .header("Accept", "application/json")
            .send()
        {
            Ok(response) => response,
            Err(error) => {
                logger::warn_meta("Update check failed", json!({ "error": error.to_string() }));
                return Ok(self.fail("Could not reach the update server.".into(), manual));
            }
        };
        if !response.status().is_success() {
            return Ok(self.fail(
                format!("The update server returned HTTP {}.", response.status()),
                manual,
            ));
        }
        let payload: Value = match response.json() {
            Ok(payload) => payload,
            Err(_) => return Ok(self.fail("The update manifest is not valid JSON.".into(), manual)),
        };
        let Some(release) = parse_manifest(&payload) else {
            return Ok(self.fail(
                "The update manifest is missing a version or download URL.".into(),
                manual,
            ));
        };
        let result = self.result_for(&release, now_ms(), manual);
        {
            let mut inner = self.inner.lock();
            if inner
                .last_result
                .as_ref()
                .and_then(|last| last.update.as_ref())
                .map(|update| update.version.as_str())
                != Some(release.version.as_str())
            {
                inner.progress = UpdateProgress {
                    state: "idle".into(),
                    received: 0,
                    total: 0,
                    percent: 0,
                    error: None,
                    note: None,
                    path: None,
                };
            }
            inner.last_result = Some(result.clone());
        }
        save_state(UpdateState {
            version: 1,
            feed_url: Some(feed_url),
            checked_at: result.checked_at,
            release: Some(release.clone()),
            announced_version: load_state().announced_version,
            last_seen_version: load_state().last_seen_version,
        });
        let _ = app.emit("updates:changed", result.clone());
        if !manual && result.status == "available" {
            self.notify(app, &release);
        }
        logger::info_meta(
            "Update check completed",
            json!({
                "running": APP_VERSION,
                "latest": release.version,
                "status": result.status
            }),
        );
        Ok(result)
    }

    fn result_for(&self, release: &UpdateInfo, checked_at: u64, manual: bool) -> UpdateCheckResult {
        let preferences = self.settings.updates();
        let comparison = compare_versions(&release.version, APP_VERSION);
        let (status, error) = match comparison {
            None => (
                "error".to_string(),
                Some(format!(
                    "The release tag \"{}\" is not a version this build can compare against.",
                    release.version
                )),
            ),
            Some(ordering) if ordering > 0 => {
                let skipped = preferences.get("skippedVersion").and_then(Value::as_str);
                let remind_after = preferences
                    .get("remindAfter")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                if !manual && skipped == Some(release.version.as_str()) {
                    ("skipped".into(), None)
                } else if !manual && remind_after > now_ms() {
                    ("reminded".into(), None)
                } else {
                    ("available".into(), None)
                }
            }
            Some(0) => ("current".into(), None),
            Some(_) => ("ahead".into(), None),
        };
        let offered = comparison.map(|value| value > 0).unwrap_or(false);
        let (install_asset, download_asset) = if offered {
            choose_release_assets(release)
        } else {
            (None, None)
        };
        UpdateCheckResult {
            status,
            current_version: APP_VERSION.into(),
            checked_at,
            platform: platform_name().into(),
            update: if offered { Some(release.clone()) } else { None },
            release: Some(release.clone()),
            install_asset,
            download_asset,
            error,
        }
    }

    fn fail(&self, message: String, manual: bool) -> UpdateCheckResult {
        logger::warn_meta(
            "Update check could not answer",
            json!({ "message": message }),
        );
        let result = UpdateCheckResult {
            status: "error".into(),
            current_version: APP_VERSION.into(),
            checked_at: now_ms(),
            platform: platform_name().into(),
            update: None,
            release: load_state().release,
            install_asset: None,
            download_asset: None,
            error: Some(message),
        };
        let mut inner = self.inner.lock();
        if manual || inner.last_result.is_none() {
            inner.last_result = Some(result.clone());
            return result;
        }
        inner.last_result.clone().unwrap()
    }

    fn finish(&self, app: &AppHandle, result: UpdateCheckResult) -> UpdateCheckResult {
        self.inner.lock().last_result = Some(result.clone());
        let _ = app.emit("updates:changed", result.clone());
        result
    }

    pub fn dismiss(&self, app: &AppHandle, kind: &str) -> UpdateCheckResult {
        let (offered, update) = {
            let inner = self.inner.lock();
            (
                inner.last_result.clone(),
                inner
                    .last_result
                    .as_ref()
                    .and_then(|result| result.update.clone()),
            )
        };
        let Some(update) = update else {
            return self.status();
        };
        let mut settings = self.settings.get();
        if let Some(updates) = settings.get_mut("updates").and_then(Value::as_object_mut) {
            updates.insert(
                "skippedVersion".into(),
                if kind == "skip" {
                    Value::String(update.version.clone())
                } else {
                    Value::Null
                },
            );
            updates.insert(
                "remindAfter".into(),
                if kind == "later" {
                    json!(now_ms() + REMIND_MS)
                } else {
                    Value::Null
                },
            );
        }
        let saved = self.settings.update(settings);
        let _ = app.emit("settings:changed", saved);
        let result = UpdateCheckResult {
            status: if kind == "skip" {
                "skipped".into()
            } else {
                "reminded".into()
            },
            checked_at: now_ms(),
            ..offered.unwrap_or_else(|| self.status())
        };
        self.inner.lock().last_result = Some(result.clone());
        let _ = app.emit("updates:changed", result.clone());
        result
    }

    pub fn open(&self) {
        let inner = self.inner.lock();
        let url = inner.last_result.as_ref().and_then(|result| {
            result
                .download_asset
                .as_ref()
                .map(|asset| asset.url.clone())
                .or_else(|| {
                    result
                        .update
                        .as_ref()
                        .map(|update| update.download_url.clone())
                })
        });
        drop(inner);
        if let Some(url) = url {
            let _ = open::that(url);
        }
    }

    pub fn install(&self, app: &AppHandle) -> UpdateProgress {
        if crate::package::is_packaged() {
            return self.fail_progress(
                app,
                "Snapleaf updates are delivered automatically by Microsoft Store.".into(),
            );
        }
        if self.is_busy() {
            return self.progress();
        }
        let install_asset = self
            .inner
            .lock()
            .last_result
            .as_ref()
            .and_then(|result| result.install_asset.clone());
        if let Some(asset) = install_asset {
            return self.perform_download(app, asset, true);
        }
        let fallback = self
            .inner
            .lock()
            .last_result
            .as_ref()
            .and_then(|result| result.download_asset.clone());
        if let Some(asset) = fallback {
            return self.perform_download(app, asset, false);
        }
        self.fail_progress(app, "This release has no installer for this computer. Open the release page to download it.".into())
    }

    pub fn download(&self, app: &AppHandle) -> UpdateProgress {
        if crate::package::is_packaged() {
            return self.fail_progress(
                app,
                "Snapleaf updates are delivered automatically by Microsoft Store.".into(),
            );
        }
        if self.is_busy() {
            return self.progress();
        }
        let asset = self
            .inner
            .lock()
            .last_result
            .as_ref()
            .and_then(|result| result.download_asset.clone());
        match asset {
            Some(asset) => self.perform_download(app, asset, false),
            None => self.fail_progress(app, "This release has no file for this computer.".into()),
        }
    }

    pub fn cancel(&self, app: &AppHandle) -> UpdateProgress {
        self.inner
            .lock()
            .cancel_requested
            .store(true, Ordering::Relaxed);
        self.set_progress(
            app,
            UpdateProgress {
                state: "idle".into(),
                received: 0,
                total: 0,
                percent: 0,
                error: None,
                note: Some("Update download cancelled.".into()),
                path: None,
            },
        );
        self.progress()
    }

    fn is_busy(&self) -> bool {
        matches!(
            self.inner.lock().progress.state.as_str(),
            "downloading" | "verifying" | "installing"
        )
    }

    fn http_client(&self, timeout: Duration) -> Result<reqwest::blocking::Client, String> {
        let mut builder = reqwest::blocking::Client::builder()
            .timeout(timeout)
            .user_agent(USER_AGENT);
        let (mode, server) = self.settings.proxy();
        match mode.as_str() {
            "none" => {
                builder = builder.no_proxy();
            }
            "manual" if !server.trim().is_empty() => {
                builder = builder.no_proxy();
                builder = builder
                    .proxy(reqwest::Proxy::all(server.trim()).map_err(|error| error.to_string())?);
            }
            _ => {}
        }
        builder.build().map_err(|error| error.to_string())
    }

    fn set_progress(&self, app: &AppHandle, progress: UpdateProgress) {
        self.inner.lock().progress = progress.clone();
        let _ = app.emit("updates:progress", progress);
    }

    fn fail_progress(&self, app: &AppHandle, message: String) -> UpdateProgress {
        self.set_progress(
            app,
            UpdateProgress {
                state: "error".into(),
                received: 0,
                total: 0,
                percent: 0,
                error: Some(message),
                note: None,
                path: None,
            },
        );
        self.progress()
    }

    fn perform_download(
        &self,
        app: &AppHandle,
        asset: UpdateAsset,
        install: bool,
    ) -> UpdateProgress {
        if !is_allowed_url(
            &asset.url,
            self.settings
                .updates()
                .get("feedUrl")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_UPDATE_FEED),
        ) {
            return self.fail_progress(app, "The update download link is not from a trusted HTTPS host. Open the release page instead.".into());
        }
        let cancel = self.inner.lock().cancel_requested.clone();
        cancel.store(false, Ordering::Relaxed);
        let target_dir = if install {
            std::env::temp_dir().join(UPDATE_FOLDER)
        } else {
            dirs::download_dir().unwrap_or_else(|| std::env::temp_dir())
        };
        let _ = fs::create_dir_all(&target_dir);
        let name = sanitize_file_name(&asset.name);
        // Always take a free path. A previous update attempt can leave its
        // installer running (or briefly scanned by antivirus), and Windows
        // locks that executable against being overwritten. Reusing the same
        // `Snapleaf-x.y.z-Setup.exe` name then fails to open with a sharing
        // violation, so retries get their own copy instead.
        let target = unique_path(&target_dir, &name);
        self.set_progress(
            app,
            UpdateProgress {
                state: "downloading".into(),
                received: 0,
                total: asset.size.unwrap_or(0),
                percent: 0,
                error: None,
                note: None,
                path: None,
            },
        );
        let client = match self.http_client(Duration::from_secs(120)) {
            Ok(client) => client,
            Err(error) => return self.fail_progress(app, error),
        };
        let response = match client
            .get(&asset.url)
            .header("Accept", "application/octet-stream")
            .send()
        {
            Ok(response) => response,
            Err(error) => return self.fail_progress(app, error.to_string()),
        };
        if !response.status().is_success() {
            return self.fail_progress(
                app,
                format!("The update server returned HTTP {}.", response.status()),
            );
        }
        let total = response.content_length().unwrap_or(asset.size.unwrap_or(0));
        let mut file = match create_update_file(&target) {
            Ok(file) => file,
            Err(error) => {
                let message = if is_sharing_violation(&error) {
                    "Windows is still using a previous update installer. Close any open Snapleaf setup window and try again.".into()
                } else {
                    format!("Could not save the update to {}: {error}", target.display())
                };
                return self.fail_progress(app, message);
            }
        };
        let mut received = 0u64;
        let mut last_report = 0u64;
        let mut reader = response;
        let mut buffer = [0u8; 64 * 1024];
        loop {
            if cancel.load(Ordering::Relaxed) {
                drop(file);
                let _ = fs::remove_file(&target);
                self.set_progress(
                    app,
                    UpdateProgress {
                        state: "idle".into(),
                        received: 0,
                        total: 0,
                        percent: 0,
                        error: None,
                        note: Some("Update download cancelled.".into()),
                        path: None,
                    },
                );
                return self.progress();
            }
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    if let Err(error) = file.write_all(&buffer[..count]) {
                        drop(file);
                        let _ = fs::remove_file(&target);
                        return self.fail_progress(app, error.to_string());
                    }
                    received += count as u64;
                    if now_ms().saturating_sub(last_report) >= 120
                        || (total > 0 && received >= total)
                    {
                        last_report = now_ms();
                        self.set_progress(
                            app,
                            UpdateProgress {
                                state: "downloading".into(),
                                received,
                                total,
                                percent: if total > 0 {
                                    ((received as f64 / total as f64) * 100.0)
                                        .min(100.0)
                                        .round() as u64
                                } else {
                                    0
                                },
                                error: None,
                                note: None,
                                path: None,
                            },
                        );
                    }
                }
                Err(error) => {
                    drop(file);
                    let _ = fs::remove_file(&target);
                    return self.fail_progress(app, error.to_string());
                }
            }
        }
        drop(file);
        if received == 0 {
            let _ = fs::remove_file(&target);
            return self.fail_progress(app, "The update download was empty.".into());
        }
        if let Some(expected) = asset.size {
            if received != expected {
                let _ = fs::remove_file(&target);
                return self.fail_progress(
                    app,
                    format!("The update download is incomplete ({received} of {expected} bytes)."),
                );
            }
        }
        if let Some(expected) = &asset.sha256 {
            self.set_progress(
                app,
                UpdateProgress {
                    state: "verifying".into(),
                    received,
                    total,
                    percent: 100,
                    error: None,
                    note: Some("Checking the download against the release checksum…".into()),
                    path: None,
                },
            );
            match sha256_file(&target) {
                Ok(digest) if &digest == expected => {}
                Ok(_) => {
                    let _ = fs::remove_file(&target);
                    return self.fail_progress(app, "The downloaded installer did not match the release checksum, so it was not run.".into());
                }
                Err(error) => {
                    let _ = fs::remove_file(&target);
                    return self.fail_progress(app, error);
                }
            }
        }
        if !install {
            self.set_progress(
                app,
                UpdateProgress {
                    state: "downloaded".into(),
                    received,
                    total,
                    percent: 100,
                    error: None,
                    note: Some(
                        "The download is complete. The file is selected in your Downloads folder."
                            .into(),
                    ),
                    path: Some(target.display().to_string()),
                },
            );
            let _ = crate::capture::reveal_in_folder(&target.display().to_string());
            return self.progress();
        }
        self.set_progress(
            app,
            UpdateProgress {
                state: "installing".into(),
                received,
                total,
                percent: 100,
                error: None,
                note: Some("Starting the installer…".into()),
                path: Some(target.display().to_string()),
            },
        );
        match launch_installer(&target) {
            Ok(()) => {
                self.set_progress(app, UpdateProgress {
                    state: "started".into(),
                    received,
                    total,
                    percent: 100,
                    error: None,
                    note: Some("The Snapleaf installer is running. Snapleaf will close so it can replace the app.".into()),
                    path: Some(target.display().to_string()),
                });
                if std::env::var("SNAPLEAF_E2E").as_deref() != Ok("1") {
                    let app = app.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(2200));
                        crate::runtime::quit(&app);
                    });
                }
                self.progress()
            }
            Err(error) => self.fail_progress(app, error),
        }
    }

    pub fn whats_new(&self) -> Option<WhatsNewInfo> {
        let state = load_state();
        if state.last_seen_version.is_none() {
            let upgrading = paths().library_file.exists();
            save_state(UpdateState {
                last_seen_version: Some(APP_VERSION.into()),
                ..load_state()
            });
            if !upgrading {
                return None;
            }
        }
        if state.last_seen_version.as_deref() == Some(APP_VERSION) {
            return None;
        }
        let notes = self.notes(APP_VERSION);
        Some(WhatsNewInfo {
            version: APP_VERSION.into(),
            previous_version: state.last_seen_version,
            notes: notes.notes,
            published_at: notes.published_at,
            release_url: notes.release_url,
        })
    }

    pub fn mark_whats_new_seen(&self) {
        save_state(UpdateState {
            last_seen_version: Some(APP_VERSION.into()),
            ..load_state()
        });
    }

    pub fn notes(&self, version: &str) -> ReleaseNotesInfo {
        let wanted = parse_version(version)
            .map(|_| version.trim().trim_start_matches(['v', 'V']).to_string())
            .unwrap_or_else(|| APP_VERSION.to_string());
        let release = self
            .inner
            .lock()
            .last_result
            .as_ref()
            .and_then(|result| result.release.clone());
        if let Some(release) = &release {
            if release.version == wanted && !release.notes.trim().is_empty() {
                return ReleaseNotesInfo {
                    version: wanted,
                    notes: release.notes.clone(),
                    published_at: release.published_at.clone(),
                    release_url: release.release_url.clone(),
                };
            }
        }
        let entry = changelog_entry(&wanted);
        match entry {
            Some((date, notes)) => ReleaseNotesInfo {
                version: wanted,
                notes,
                published_at: date,
                release_url: release
                    .map(|release| release.release_url)
                    .unwrap_or_else(|| {
                        format!(
                            "https://github.com/malikrajat/snapleaf/releases/tag/v{APP_VERSION}"
                        )
                    }),
            },
            None => ReleaseNotesInfo {
                version: wanted,
                notes: release
                    .as_ref()
                    .map(|release| release.notes.clone())
                    .unwrap_or_default(),
                published_at: release
                    .as_ref()
                    .and_then(|release| release.published_at.clone()),
                release_url: release
                    .map(|release| release.release_url)
                    .unwrap_or_else(|| "https://github.com/malikrajat/snapleaf/releases".into()),
            },
        }
    }

    fn notify(&self, app: &AppHandle, release: &UpdateInfo) {
        if std::env::var("SNAPLEAF_E2E").as_deref() == Ok("1")
            || !self.settings.notifications_enabled()
        {
            return;
        }
        let state = load_state();
        if state.announced_version.as_deref() == Some(release.version.as_str()) {
            return;
        }
        let installable = self
            .inner
            .lock()
            .last_result
            .as_ref()
            .map(|result| result.install_asset.is_some())
            .unwrap_or(false);
        let body = if installable {
            "Open Snapleaf to download and install it."
        } else {
            "Open Snapleaf to get it from the release page."
        };
        crate::notify::notify(
            None,
            &format!("Snapleaf {} is available", release.version),
            body,
        );
        let _ = app;
        save_state(UpdateState {
            announced_version: Some(release.version.clone()),
            ..load_state()
        });
    }
}

fn changelog_entry(version: &str) -> Option<(Option<String>, String)> {
    let file = crate::paths::resource_file("CHANGELOG.md")?;
    let text = fs::read_to_string(file).ok()?;
    let wanted = version.trim().trim_start_matches(['v', 'V']);
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut start = None;
    let mut date = None;
    for (index, line) in lines.iter().enumerate() {
        if !line.starts_with("## ") {
            continue;
        }
        let heading = line.trim_start_matches("## ").trim();
        let mut pieces = heading.splitn(2, ' ');
        let tag = pieces.next().unwrap_or("").trim_matches(['[', ']']);
        let tag = tag.trim_start_matches(['v', 'V']);
        if tag != wanted {
            continue;
        }
        start = Some(index + 1);
        date = pieces
            .next()
            .map(|value| {
                value
                    .trim()
                    .trim_start_matches('—')
                    .trim_start_matches('-')
                    .trim()
                    .to_string()
            })
            .filter(|value| !value.is_empty());
        break;
    }
    let start = start?;
    let mut body = Vec::new();
    for line in &lines[start..] {
        if line.starts_with("## ") || line.trim() == "---" {
            break;
        }
        body.push(*line);
    }
    Some((date, body.join("\n").trim().to_string()))
}

fn is_allowed_url(value: &str, feed_url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    if url.scheme() != "https" {
        return false;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host == "github.com"
        || host == "api.github.com"
        || host.ends_with(".githubusercontent.com")
        || host == "rajatmalik.dev"
        || host.ends_with(".rajatmalik.dev")
    {
        return true;
    }
    reqwest::Url::parse(feed_url)
        .ok()
        .and_then(|feed| feed.host_str().map(str::to_string))
        .map(|feed_host| feed_host.eq_ignore_ascii_case(&host))
        .unwrap_or(false)
}

fn sanitize_file_name(value: &str) -> String {
    let name = value
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(value)
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control()
            {
                '_'
            } else {
                ch
            }
        })
        .collect::<String>()
        .trim()
        .trim_start_matches('.')
        .chars()
        .take(140)
        .collect::<String>();
    if name.is_empty() {
        format!("Snapleaf-update-{}.bin", now_ms())
    } else {
        name
    }
}

/// Creates the download file, waiting briefly if Windows reports a transient
/// sharing or lock violation (often an antivirus scanner holding the file).
fn create_update_file(path: &Path) -> std::io::Result<fs::File> {
    let mut attempt = 0;
    loop {
        match fs::File::create(path) {
            Ok(file) => return Ok(file),
            Err(error) if attempt < 5 && is_sharing_violation(&error) => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(120 * attempt));
            }
            Err(error) => return Err(error),
        }
    }
}

fn is_sharing_violation(error: &std::io::Error) -> bool {
    #[cfg(target_os = "windows")]
    {
        matches!(error.raw_os_error(), Some(32) | Some(33))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = error;
        false
    }
}

fn unique_path(directory: &Path, name: &str) -> PathBuf {
    let first = directory.join(name);
    if !first.exists() {
        return first;
    }
    let path = Path::new(name);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Snapleaf");
    for index in 2..100 {
        let candidate = directory.join(format!("{stem} ({index}).{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    directory.join(format!("{stem}-{}.{extension}", now_ms()))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

#[cfg(target_os = "windows")]
fn shell_execute_runas(path: &Path, args: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::PCWSTR;

    let verb: Vec<u16> = "runas".encode_utf16().chain(std::iter::once(0)).collect();
    let file: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let params: Vec<u16> = args.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR(params.as_ptr()),
            PCWSTR(std::ptr::null()),
            SW_SHOWNORMAL,
        )
    };
    let code = result.0 as isize;
    if code <= 32 {
        Err(format!(
            "The installer could not be started (Windows error {code})."
        ))
    } else {
        Ok(())
    }
}

fn launch_installer(path: &Path) -> Result<(), String> {
    if !path.starts_with(std::env::temp_dir().join(UPDATE_FOLDER)) {
        return Err("Refusing to run a file outside the update folder.".into());
    }
    if !path.is_file() {
        return Err("The downloaded installer is missing.".into());
    }
    #[cfg(target_os = "windows")]
    {
        // Standalone (non-Store) builds can still run a downloaded update
        // setup silently and reopen Snapleaf afterwards. ShellExecute with the
        // `runas` verb elevates in one step (CreateProcess cannot show UAC and
        // fails with error 740). Store MSIX builds skip this path entirely.
        shell_execute_runas(path, "/S /UPDATE /R")
    }
    #[cfg(target_os = "macos")]
    {
        open::that(path).map_err(|error| error.to_string())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        use std::os::unix::fs::PermissionsExt;
        if path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.eq_ignore_ascii_case("appimage"))
            .unwrap_or(false)
        {
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o755));
        }
        open::that(path).map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_path_skips_existing_files() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("snapleaf-updates-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir)
            .unwrap_or_else(|error| panic!("could not create {}: {error}", dir.display()));
        let first = dir.join("Snapleaf-6.0.0-Setup.exe");
        fs::write(&first, b"old").unwrap();

        let next = unique_path(&dir, "Snapleaf-6.0.0-Setup.exe");
        assert_eq!(next, dir.join("Snapleaf-6.0.0-Setup (2).exe"));
        assert_ne!(next, first);

        fs::write(&next, b"new").unwrap();
        let third = unique_path(&dir, "Snapleaf-6.0.0-Setup.exe");
        assert_eq!(third, dir.join("Snapleaf-6.0.0-Setup (3).exe"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitized_names_cannot_escape_the_update_folder() {
        assert_eq!(sanitize_file_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(
            sanitize_file_name("C:\\Temp\\Snapleaf Setup.exe"),
            "Snapleaf Setup.exe"
        );
    }
}
