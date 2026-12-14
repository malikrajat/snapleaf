use base64::Engine;
use chrono::{Datelike, Local, Timelike};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePayload {
    pub mime: String,
    pub bytes: Vec<u8>,
}

pub fn parse_data_url(value: &str) -> Result<ImagePayload, String> {
    let (header, encoded) = value
        .split_once(',')
        .ok_or_else(|| "Invalid image payload".to_string())?;
    let mime = header
        .strip_prefix("data:")
        .and_then(|rest| rest.strip_suffix(";base64"))
        .ok_or_else(|| "Invalid image payload".to_string())?;
    if mime != "image/png" && mime != "image/jpeg" {
        return Err("Invalid image payload".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid image payload".to_string())?;
    if bytes.is_empty() {
        return Err("The image is empty".into());
    }
    Ok(ImagePayload {
        mime: mime.to_string(),
        bytes,
    })
}

pub fn png_data_url(bytes: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

pub fn image_data_url(mime: &str, bytes: &[u8]) -> String {
    format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

pub fn decode_image(bytes: &[u8]) -> Result<image::DynamicImage, String> {
    image::load_from_memory(bytes).map_err(|error| format!("Image could not be decoded: {error}"))
}

pub fn image_size(bytes: &[u8]) -> Result<(u32, u32), String> {
    let image = decode_image(bytes)?;
    let (width, height) = (image.width(), image.height());
    if width == 0 || height == 0 {
        return Err("Image could not be decoded".into());
    }
    Ok((width, height))
}

pub fn encode_png(image: &image::DynamicImage) -> Result<Vec<u8>, String> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|error| format!("Could not encode PNG: {error}"))?;
    Ok(cursor.into_inner())
}

/// Screenshot frames need to reach the overlay immediately. The default PNG
/// filter/compression search is much slower than the fast codec and produces
/// almost identical files for desktop screenshots.
pub fn encode_png_fast(image: &image::DynamicImage) -> Result<Vec<u8>, String> {
    use image::ImageEncoder;
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    let mut cursor = std::io::Cursor::new(Vec::new());
    let encoder =
        PngEncoder::new_with_quality(&mut cursor, CompressionType::Fast, FilterType::Adaptive);
    encoder
        .write_image(
            image.as_bytes(),
            image.width(),
            image.height(),
            image.color().into(),
        )
        .map_err(|error| format!("Could not encode PNG: {error}"))?;
    Ok(cursor.into_inner())
}

pub fn encode_jpeg(image: &image::DynamicImage, quality: u8) -> Result<Vec<u8>, String> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut cursor, quality);
    encoder
        .encode_image(image)
        .map_err(|error| format!("Could not encode JPEG: {error}"))?;
    Ok(cursor.into_inner())
}

pub fn e2e_path(name: &str) -> Option<PathBuf> {
    if std::env::var("SNAPLEAF_E2E").as_deref() != Ok("1") {
        return None;
    }
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

pub fn sanitize_filename(name: &str) -> String {
    let mut cleaned = String::with_capacity(name.len());
    for ch in name.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            cleaned.push('_');
        } else {
            cleaned.push(ch);
        }
    }
    let trimmed = cleaned.trim_matches(['.', ' ']).trim();
    if trimmed.is_empty() {
        "Snapleaf".into()
    } else {
        trimmed.chars().take(140).collect()
    }
}

pub fn format_filename(pattern: &str) -> String {
    let now = Local::now();
    let values = [
        ("yyyy", format!("{:04}", now.year())),
        ("MM", format!("{:02}", now.month())),
        ("dd", format!("{:02}", now.day())),
        ("HH", format!("{:02}", now.hour())),
        ("mm", format!("{:02}", now.minute())),
        ("ss", format!("{:02}", now.second())),
        ("counter", "1".to_string()),
    ];
    let mut output = pattern.to_string();
    for (token, value) in values {
        output = output.replace(&format!("{{{token}}}"), &value);
    }
    sanitize_filename(if output.trim().is_empty() {
        "Snapleaf"
    } else {
        &output
    })
}

pub fn extension_for(format: &str) -> &'static str {
    if format == "jpeg" || format == "jpg" {
        "jpg"
    } else {
        "png"
    }
}

pub fn mime_for(format: &str) -> &'static str {
    if format == "jpeg" || format == "jpg" {
        "image/jpeg"
    } else {
        "image/png"
    }
}

/// `dir/name` if free, otherwise `dir/name (2).ext`.
pub fn unique_path(directory: &Path, base: &str, extension: &str) -> PathBuf {
    let mut candidate = directory.join(format!("{base}.{extension}"));
    let mut counter = 2;
    while candidate.exists() && counter < 10_000 {
        candidate = directory.join(format!("{base} ({counter}).{extension}"));
        counter += 1;
    }
    candidate
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension(format!(
        "{}.tmp",
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("json")
    ));
    std::fs::write(&temporary, bytes)?;
    std::fs::rename(&temporary, path)
}
