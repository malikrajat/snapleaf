use chrono::Utc;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use uuid::Uuid;

use crate::logger;
use crate::paths::paths;
use crate::util::{decode_image, parse_data_url, unique_path};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRecord {
    pub id: String,
    pub filename: String,
    pub path: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub created_at: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalleryData {
    pub captures: Vec<CaptureRecord>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct LibraryFile {
    #[serde(default = "library_version")]
    version: u32,
    #[serde(default)]
    captures: Vec<CaptureRecord>,
}

fn library_version() -> u32 {
    1
}

fn capture_url(filename: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://snapleaf.localhost/capture/{filename}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("snapleaf://capture/{filename}")
    }
}

fn normalize_record(mut record: CaptureRecord) -> CaptureRecord {
    record.url = capture_url(&record.filename);
    record
}

fn is_inside(parent: &Path, child: &Path) -> bool {
    let parent = parent
        .canonicalize()
        .unwrap_or_else(|_| parent.to_path_buf());
    let child = child.canonicalize().unwrap_or_else(|_| child.to_path_buf());
    child.starts_with(parent)
}

pub struct Library {
    data: RwLock<LibraryFile>,
    listeners: parking_lot::Mutex<Vec<Box<dyn Fn() + Send + Sync>>>,
}

impl Library {
    pub fn new() -> Arc<Self> {
        let library = Self {
            data: RwLock::new(Self::load()),
            listeners: parking_lot::Mutex::new(Vec::new()),
        };
        let library = Arc::new(library);
        library.prune();
        library
    }

    fn load() -> LibraryFile {
        let file = &paths().library_file;
        match fs::read_to_string(file) {
            Ok(text) => match serde_json::from_str::<LibraryFile>(&text) {
                Ok(mut parsed) => {
                    parsed.version = 1;
                    parsed.captures = parsed.captures.into_iter().map(normalize_record).collect();
                    parsed
                }
                Err(error) => {
                    logger::warn_meta(
                        "Could not read library index",
                        serde_json::json!({ "error": error.to_string() }),
                    );
                    LibraryFile {
                        version: 1,
                        captures: Vec::new(),
                    }
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => LibraryFile {
                version: 1,
                captures: Vec::new(),
            },
            Err(error) => {
                logger::warn_meta(
                    "Could not read library index",
                    serde_json::json!({ "error": error.to_string() }),
                );
                LibraryFile {
                    version: 1,
                    captures: Vec::new(),
                }
            }
        }
    }

    fn persist(&self) {
        let text = match serde_json::to_string_pretty(&*self.data.read()) {
            Ok(text) => text + "\n",
            Err(error) => {
                logger::error_meta(
                    "Could not serialise library",
                    serde_json::json!({ "error": error.to_string() }),
                );
                return;
            }
        };
        if let Err(error) = crate::util::atomic_write(&paths().library_file, text.as_bytes()) {
            logger::error_meta(
                "Could not persist library",
                serde_json::json!({ "error": error.to_string() }),
            );
        }
    }

    fn prune(&self) {
        let mut data = self.data.write();
        let before = data.captures.len();
        data.captures
            .retain(|record| Path::new(&record.path).exists());
        let changed = before != data.captures.len();
        drop(data);
        if changed {
            self.persist();
        }
    }

    pub fn on_change<F>(&self, listener: F)
    where
        F: Fn() + Send + Sync + 'static,
    {
        self.listeners.lock().push(Box::new(listener));
    }

    fn notify(&self) {
        for listener in self.listeners.lock().iter() {
            listener();
        }
    }

    pub fn list(&self) -> GalleryData {
        self.prune();
        let mut captures = self.data.read().captures.clone();
        captures.sort_by(|left, right| right.created_at.cmp(&left.created_at));
        GalleryData { captures }
    }

    pub fn add_capture(
        &self,
        data_url: &str,
        source: &str,
        display_label: Option<String>,
    ) -> Result<CaptureRecord, String> {
        let payload = parse_data_url(data_url)?;
        let image = decode_image(&payload.bytes)?;
        let (width, height) = (image.width(), image.height());
        if width == 0 || height == 0 {
            return Err("Capture image could not be decoded".into());
        }
        let id = format!(
            "cap_{}_{}",
            chrono::Utc::now()
                .timestamp_millis()
                .to_string()
                .get(..8)
                .unwrap_or("0"),
            Uuid::new_v4().simple()
        );
        let filename = format!("{id}.png");
        let path = paths().captures.join(&filename);
        fs::write(&path, &payload.bytes)
            .map_err(|error| format!("Could not write the capture: {error}"))?;
        let url = capture_url(&filename);
        let record = CaptureRecord {
            id,
            filename,
            path: path.display().to_string(),
            url,
            width,
            height,
            bytes: payload.bytes.len() as u64,
            created_at: Utc::now().to_rfc3339(),
            source: source.to_string(),
            display_label,
        };
        {
            let mut data = self.data.write();
            data.captures.insert(0, record.clone());
        }
        self.persist();
        self.notify();
        Ok(record)
    }

    pub fn import_image(&self, source_path: &Path) -> Result<CaptureRecord, String> {
        if !source_path.exists() {
            return Err("Image not found".into());
        }
        let extension = source_path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !["png", "jpg", "jpeg", "webp", "bmp", "gif"].contains(&extension.as_str()) {
            return Err("Unsupported image type".into());
        }
        let bytes =
            fs::read(source_path).map_err(|error| format!("Could not read the image: {error}"))?;
        let image = decode_image(&bytes)?;
        let (width, height) = (image.width(), image.height());
        if width == 0 || height == 0 {
            return Err("Image could not be decoded".into());
        }
        let id = format!(
            "img_{}_{}",
            chrono::Utc::now()
                .timestamp_millis()
                .to_string()
                .get(..8)
                .unwrap_or("0"),
            Uuid::new_v4().simple()
        );
        let normalized_extension = if extension == "jpeg" {
            "jpg"
        } else {
            extension.as_str()
        };
        let filename = format!("{id}.{normalized_extension}");
        let path = paths().captures.join(&filename);
        fs::copy(source_path, &path)
            .map_err(|error| format!("Could not copy the image: {error}"))?;
        let bytes = fs::metadata(&path)
            .map(|metadata| metadata.len())
            .unwrap_or(bytes.len() as u64);
        let url = capture_url(&filename);
        let record = CaptureRecord {
            id,
            filename,
            path: path.display().to_string(),
            url,
            width,
            height,
            bytes,
            created_at: Utc::now().to_rfc3339(),
            source: "file".into(),
            display_label: None,
        };
        {
            let mut data = self.data.write();
            data.captures.insert(0, record.clone());
        }
        self.persist();
        self.notify();
        Ok(record)
    }

    pub fn get_capture(&self, id: &str) -> Option<CaptureRecord> {
        self.data
            .read()
            .captures
            .iter()
            .find(|record| record.id == id)
            .cloned()
    }

    pub fn delete_capture(&self, id: &str) -> bool {
        let removed = {
            let mut data = self.data.write();
            if let Some(index) = data.captures.iter().position(|record| record.id == id) {
                Some(data.captures.remove(index))
            } else {
                None
            }
        };
        let Some(record) = removed else {
            return false;
        };
        let path = PathBuf::from(&record.path);
        if is_inside(&paths().captures, &path) {
            let _ = fs::remove_file(&path);
        } else {
            logger::warn_meta(
                "Refused to remove a file outside its library directory",
                serde_json::json!({ "path": record.path }),
            );
        }
        self.persist();
        self.notify();
        true
    }
}

pub fn save_image_to_folder(
    data_url: &str,
    format: &str,
    quality: u8,
    suggested_name: Option<&str>,
    directory: &Path,
    filename_pattern: &str,
    optimize_png: bool,
) -> Result<PathBuf, String> {
    let payload = parse_data_url(data_url)?;
    let image = decode_image(&payload.bytes)?;
    let bytes = if format == "jpeg" {
        crate::util::encode_jpeg(&image, quality)?
    } else if optimize_png {
        crate::util::encode_png(&image)?
    } else {
        payload.bytes
    };
    fs::create_dir_all(directory)
        .map_err(|error| format!("Could not create the folder: {error}"))?;
    let base = crate::util::sanitize_filename(
        suggested_name
            .map(str::to_string)
            .unwrap_or_else(|| crate::util::format_filename(filename_pattern))
            .as_str(),
    );
    let extension = crate::util::extension_for(format);
    let target = unique_path(directory, &base, extension);
    fs::write(&target, &bytes).map_err(|error| format!("Could not write the image: {error}"))?;
    Ok(target)
}
