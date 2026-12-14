use std::path::{Path, PathBuf};

use tauri::http::{Response, StatusCode, header};

use crate::logger;
use crate::paths::paths;

pub fn protocol_handler(
    _ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let uri = request.uri();
    let host = uri.host().unwrap_or_default();
    let path = uri.path().trim_start_matches('/');
    let decoded = percent_decode(path);
    let mut segments = decoded.split('/').filter(|segment| !segment.is_empty());
    // On macOS/Linux the custom scheme keeps the folder in the first path
    // segment (`snapleaf://localhost/capture/file.png`). On Windows Wry turns
    // the same URL into `http://snapleaf.localhost/capture/file.png` before it
    // reaches this handler. The original Electron scheme
    // (`snapleaf://capture/file.png`) is still supported for old bookmarks and
    // for image URLs cached in an existing library index.
    let folder_name = match host {
        "capture" | "uploads" => host,
        "localhost" | "snapleaf.localhost" | "tauri.localhost" => match segments.next() {
            Some("capture") => "capture",
            Some("uploads") => "uploads",
            _ => return not_found(),
        },
        _ => return not_found(),
    };
    let folder = if folder_name == "capture" {
        &paths().captures
    } else {
        &paths().uploads
    };
    let name = Path::new(segments.next().unwrap_or_default())
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if name.is_empty() || name.contains('\0') {
        return not_found();
    }
    let file = folder.join(name);
    if !is_inside(folder, &file) || !file.is_file() {
        return not_found();
    }
    match std::fs::read(&file) {
        Ok(bytes) => {
            let mime = mime_for(&file);
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(
                    header::CACHE_CONTROL,
                    "private, max-age=31536000, immutable",
                )
                .body(bytes)
                .unwrap_or_else(|_| not_found())
        }
        Err(error) => {
            logger::warn_meta(
                "snapleaf:// request failed",
                serde_json::json!({ "path": file.display().to_string(), "error": error.to_string() }),
            );
            not_found()
        }
    }
}

fn is_inside(parent: &Path, child: &Path) -> bool {
    let parent = parent
        .canonicalize()
        .unwrap_or_else(|_| parent.to_path_buf());
    let child = child.canonicalize().unwrap_or_else(|_| child.to_path_buf());
    child.starts_with(parent)
}

fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/png",
    }
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain")
        .body(b"Not found".to_vec())
        .expect("valid response")
}

pub fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                output.push(high * 16 + low);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&output).to_string()
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

pub fn capture_url(filename: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://snapleaf.localhost/capture/{filename}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("snapleaf://capture/{filename}")
    }
}

pub fn uploads_dir() -> PathBuf {
    paths().uploads.clone()
}
