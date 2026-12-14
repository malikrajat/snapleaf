use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use wait_timeout::ChildExt;

use crate::logger;
use crate::paths::resource_file;
use crate::util::{parse_data_url, sanitize_filename};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrLanguage {
    pub tag: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLanguageReport {
    pub platform: String,
    pub supported: bool,
    pub languages: Vec<OcrLanguage>,
    pub default_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRecognizeResult {
    pub text: String,
    pub lines: Vec<String>,
    pub language: String,
    pub language_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OcrSaveResult {
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Default)]
struct ScriptPayload {
    ok: bool,
    error: Option<String>,
    languages: Vec<OcrLanguage>,
    default_tag: Option<String>,
    text: String,
    lines: Vec<String>,
    language: String,
    language_name: String,
}

fn platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "other"
    }
}

fn tesseract_names() -> HashMap<&'static str, &'static str> {
    HashMap::from([
        ("ara", "Arabic"),
        ("ben", "Bengali"),
        ("chi_sim", "Chinese (Simplified)"),
        ("chi_tra", "Chinese (Traditional)"),
        ("deu", "German"),
        ("eng", "English"),
        ("fas", "Persian"),
        ("fil", "Filipino"),
        ("fra", "French"),
        ("guj", "Gujarati"),
        ("heb", "Hebrew"),
        ("hin", "Hindi"),
        ("ind", "Indonesian"),
        ("ita", "Italian"),
        ("jpn", "Japanese"),
        ("kan", "Kannada"),
        ("kor", "Korean"),
        ("mal", "Malayalam"),
        ("mar", "Marathi"),
        ("msa", "Malay"),
        ("nld", "Dutch"),
        ("pan", "Punjabi"),
        ("pol", "Polish"),
        ("por", "Portuguese"),
        ("rus", "Russian"),
        ("spa", "Spanish"),
        ("tam", "Tamil"),
        ("tel", "Telugu"),
        ("tha", "Thai"),
        ("tur", "Turkish"),
        ("ukr", "Ukrainian"),
        ("urd", "Urdu"),
        ("vie", "Vietnamese"),
    ])
}

fn normalize_text(value: &str) -> String {
    value
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

fn temp_directory() -> PathBuf {
    std::env::temp_dir().join(format!("snapleaf-ocr-{}", uuid::Uuid::new_v4().simple()))
}

fn run_script(
    action: &str,
    language: Option<&str>,
    image: Option<&[u8]>,
) -> Result<ScriptPayload, String> {
    let directory = temp_directory();
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let result_path = directory.join("result.json");
    let image_path = directory.join("capture.png");
    let cleanup = Cleanup(directory.clone());
    if let Some(image) = image {
        fs::write(&image_path, image).map_err(|error| error.to_string())?;
    }
    let script = resource_file("ocr-windows.ps1")
        .ok_or_else(|| "The Windows OCR helper script is missing".to_string())?;
    let no_image = PathBuf::new();
    let image_argument = if image.is_some() {
        &image_path
    } else {
        &no_image
    };
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script.display().to_string(),
        ])
        .env("SNAPLEAF_OCR_ACTION", action)
        .env("SNAPLEAF_OCR_OUT", &result_path)
        .env("SNAPLEAF_OCR_IMAGE", image_argument)
        .env("SNAPLEAF_OCR_LANGUAGE", language.unwrap_or(""))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let status = child
        .wait_timeout(Duration::from_secs(45))
        .map_err(|error| error.to_string())?;
    if status.is_none() {
        let _ = child.kill();
        return Err("Windows OCR timed out".into());
    }
    if !result_path.exists() {
        let stderr = child
            .stderr
            .take()
            .map(|mut pipe| {
                use std::io::Read;
                let mut text = String::new();
                let _ = pipe.read_to_string(&mut text);
                text
            })
            .unwrap_or_default();
        return Err(if stderr.trim().is_empty() {
            "Windows OCR did not return a result".into()
        } else {
            stderr.trim().chars().take(500).collect()
        });
    }
    let raw = fs::read_to_string(&result_path)
        .map_err(|error| error.to_string())?
        .trim_start_matches('\u{feff}')
        .to_string();
    let value: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    let payload = ScriptPayload {
        ok: value.get("ok").and_then(Value::as_bool).unwrap_or(false),
        error: value
            .get("error")
            .and_then(Value::as_str)
            .map(str::to_string),
        languages: value
            .get("languages")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        Some(OcrLanguage {
                            tag: item.get("tag")?.as_str()?.to_string(),
                            name: item.get("name")?.as_str()?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default(),
        default_tag: value
            .get("defaultTag")
            .and_then(Value::as_str)
            .map(str::to_string),
        text: value
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        lines: value
            .get("lines")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        language: value
            .get("language")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        language_name: value
            .get("languageName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    };
    drop(cleanup);
    Ok(payload)
}

struct Cleanup(PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run_tesseract(args: &[String], timeout: Duration) -> Result<(String, String), String> {
    let mut command = Command::new("tesseract");
    command
        .args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let status = child
        .wait_timeout(timeout)
        .map_err(|error| error.to_string())?;
    if status.is_none() {
        let _ = child.kill();
        return Err("Tesseract timed out".into());
    }
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok((
        String::from_utf8_lossy(&output.stdout).to_string(),
        String::from_utf8_lossy(&output.stderr).to_string(),
    ))
}

fn tesseract_languages() -> OcrLanguageReport {
    let args = vec!["--list-langs".to_string()];
    match run_tesseract(&args, Duration::from_secs(10)) {
        Ok((stdout, _)) => {
            let names = tesseract_names();
            let languages: Vec<OcrLanguage> = stdout
                .lines()
                .map(str::trim)
                .filter(|line| {
                    !line.is_empty()
                        && !line
                            .to_ascii_lowercase()
                            .starts_with("list of available languages")
                        && *line != "osd"
                })
                .map(|tag| OcrLanguage {
                    tag: tag.to_string(),
                    name: names.get(tag).copied().unwrap_or(tag).to_string(),
                })
                .collect();
            let supported = !languages.is_empty();
            let default_tag = languages
                .iter()
                .find(|language| language.tag == "eng")
                .or_else(|| languages.first())
                .map(|language| language.tag.clone());
            OcrLanguageReport {
                platform: platform_name().into(),
                supported,
                default_tag,
                languages,
                note: Some(if supported {
                    "Uses the Tesseract language data installed on this computer. Nothing is uploaded.".into()
                } else {
                    "Tesseract is installed but has no language data. Install at least one language pack.".into()
                }),
            }
        }
        Err(error) => {
            logger::warn_meta("Tesseract OCR is unavailable", json!({ "error": error }));
            OcrLanguageReport {
                platform: platform_name().into(),
                supported: false,
                languages: Vec::new(),
                default_tag: None,
                note: Some("Text extraction on this platform uses a local Tesseract install. Install Tesseract and its language data, then restart Snapleaf. Everything stays on this computer.".into()),
            }
        }
    }
}

pub fn languages() -> OcrLanguageReport {
    if cfg!(target_os = "windows") {
        match run_script("languages", None, None) {
            Ok(payload) if payload.ok => {
                let supported = !payload.languages.is_empty();
                let languages = payload.languages;
                OcrLanguageReport {
                    platform: platform_name().into(),
                    supported,
                    default_tag: payload
                        .default_tag
                        .or_else(|| languages.first().map(|language| language.tag.clone())),
                    note: Some(if supported {
                        "Uses the Windows OCR language packs installed on this PC. Add more in Windows language settings.".into()
                    } else {
                        "Windows has no OCR language installed. Add a language in Settings > Time & language > Language & region, then try again.".into()
                    }),
                    languages,
                }
            }
            Ok(payload) => OcrLanguageReport {
                platform: platform_name().into(),
                supported: false,
                languages: Vec::new(),
                default_tag: None,
                note: Some(format!(
                    "Windows OCR could not start: {}",
                    payload.error.unwrap_or_else(|| "unknown error".into())
                )),
            },
            Err(error) => {
                logger::warn_meta(
                    "Could not list Windows OCR languages",
                    json!({ "error": error }),
                );
                OcrLanguageReport {
                    platform: platform_name().into(),
                    supported: false,
                    languages: Vec::new(),
                    default_tag: None,
                    note: Some(format!("Windows OCR could not start: {error}")),
                }
            }
        }
    } else {
        tesseract_languages()
    }
}

pub fn recognize(data_url: &str, language: Option<&str>) -> Result<OcrRecognizeResult, String> {
    let payload = parse_data_url(data_url)?;
    if payload.bytes.is_empty() {
        return Err("The selected area is empty".into());
    }
    if cfg!(target_os = "windows") {
        let result = run_script("recognize", language, Some(&payload.bytes))?;
        if !result.ok {
            return Err(result
                .error
                .unwrap_or_else(|| "Windows OCR could not read this image".into()));
        }
        let joined_lines = result.lines.join("\n");
        let source = if result.text.is_empty() {
            joined_lines.as_str()
        } else {
            result.text.as_str()
        };
        let text = normalize_text(source);
        return Ok(OcrRecognizeResult {
            lines: if text.is_empty() {
                result.lines
            } else {
                text.split('\n').map(str::to_string).collect()
            },
            text,
            language: if result.language.is_empty() {
                language.unwrap_or("").to_string()
            } else {
                result.language
            },
            language_name: if result.language_name.is_empty() {
                "Windows OCR".into()
            } else {
                result.language_name
            },
        });
    }
    let report = tesseract_languages();
    if !report.supported {
        return Err(report
            .note
            .unwrap_or_else(|| "Tesseract OCR is unavailable".into()));
    }
    let language = language
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .or_else(|| report.default_tag.clone())
        .unwrap_or_else(|| "eng".into());
    let directory = temp_directory();
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let cleanup = Cleanup(directory.clone());
    let image_path = directory.join("capture.png");
    fs::write(&image_path, &payload.bytes).map_err(|error| error.to_string())?;
    let args = vec![
        image_path.display().to_string(),
        "stdout".to_string(),
        "-l".to_string(),
        language.clone(),
        "--oem".to_string(),
        "1".to_string(),
        "--psm".to_string(),
        "3".to_string(),
        "-c".to_string(),
        "preserve_interword_spaces=1".to_string(),
    ];
    let (stdout, _) = run_tesseract(&args, Duration::from_secs(60))?;
    let text = normalize_text(&stdout);
    drop(cleanup);
    Ok(OcrRecognizeResult {
        lines: if text.is_empty() {
            Vec::new()
        } else {
            text.split('\n').map(str::to_string).collect()
        },
        text,
        language_name: report
            .languages
            .iter()
            .find(|item| item.tag == language)
            .map(|item| item.name.clone())
            .unwrap_or_else(|| language.clone()),
        language,
    })
}

pub fn copy_text(text: &str) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    clipboard.set_text(text).map_err(|error| error.to_string())
}

pub fn save_text(
    text: &str,
    suggested_name: Option<&str>,
    directory: &std::path::Path,
    pattern: &str,
    parent: Option<&tauri::WebviewWindow>,
) -> Result<OcrSaveResult, String> {
    if text.trim().is_empty() {
        return Err("No text to save".into());
    }
    let base = sanitize_filename(
        suggested_name
            .map(str::to_string)
            .unwrap_or_else(|| format!("{} text", crate::util::format_filename(pattern)))
            .as_str(),
    );
    let _ = fs::create_dir_all(directory);
    let target = crate::util::unique_path(directory, &base, "txt");
    if let Some(target) = crate::util::e2e_path("SNAPLEAF_E2E_OCR_PATH") {
        fs::write(&target, text).map_err(|error| error.to_string())?;
        return Ok(OcrSaveResult {
            canceled: false,
            path: Some(target.display().to_string()),
        });
    }
    let mut dialog = rfd::FileDialog::new()
        .set_title("Save extracted text")
        .set_directory(directory)
        .set_file_name(
            target
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("text.txt"),
        )
        .add_filter("Text file", &["txt"]);
    if let Some(parent) = parent {
        dialog = dialog.set_parent(parent);
    }
    let Some(target) = dialog.save_file() else {
        return Ok(OcrSaveResult {
            canceled: true,
            path: None,
        });
    };
    fs::write(&target, text).map_err(|error| error.to_string())?;
    logger::info_meta(
        "Extracted text saved",
        json!({ "path": target.display().to_string(), "characters": text.chars().count() }),
    );
    Ok(OcrSaveResult {
        canceled: false,
        path: Some(target.display().to_string()),
    })
}

pub fn open_language_settings() -> bool {
    if !cfg!(target_os = "windows") {
        return false;
    }
    open::that("ms-settings:regionlanguage").is_ok()
}
