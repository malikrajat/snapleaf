use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::logger;
use crate::paths::paths;
use crate::settings::SettingsStore;
use crate::util;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingRegion {
    pub display_id: i64,
    pub display_label: String,
    pub scale_factor: f64,
    #[serde(default)]
    pub device_name: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStartRequest {
    pub region: RecordingRegion,
    pub format: String,
    pub output: String,
    pub fps: u32,
    pub audio_source: String,
    pub microphone_id: String,
    pub microphone_label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecordingStarted {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingFinishRequest {
    pub format: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration_ms: u64,
    pub has_audio: bool,
    pub audio_active: bool,
    pub audio_source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub id: String,
    pub format: String,
    pub output: String,
    pub mime_type: String,
    pub file_name: String,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration_ms: u64,
    pub has_audio: bool,
    pub audio_active: bool,
    pub audio_source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingFileData {
    pub data: Vec<u8>,
    pub mime_type: String,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SaveResult {
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingPermissionReport {
    pub platform: String,
    pub microphone: String,
    pub screen: String,
    pub system_audio: String,
    pub microphone_note: String,
    pub screen_note: String,
    pub system_audio_note: String,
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

fn recording_bitrate(width: u32, height: u32, fps: u32) -> u32 {
    let pixels = (width.max(1) as u64) * (height.max(1) as u64);
    let per_frame = (pixels as f64 * if fps >= 60 { 0.1 } else { 0.14 }).round() as u64;
    (per_frame.saturating_mul(fps as u64)).clamp(2_500_000, 40_000_000) as u32
}

fn fit_output(region: &RecordingRegion, quality: &str) -> (u32, u32) {
    let physical_width = (region.width * region.scale_factor).round().max(2.0) as u32;
    let physical_height = (region.height * region.scale_factor).round().max(2.0) as u32;
    let limit = match quality {
        "1080p" => 1920.0,
        "720p" => 1280.0,
        _ => f64::INFINITY,
    };
    let longest = physical_width.max(physical_height) as f64;
    let scale = (limit / longest).min(1.0);
    (
        (((physical_width as f64 * scale).round() as u32) / 2).max(1) * 2,
        (((physical_height as f64 * scale).round() as u32) / 2).max(1) * 2,
    )
}

pub struct RecordingControl {
    pub stop: AtomicBool,
    pub started: AtomicBool,
    pub paused: AtomicBool,
    pub muted: AtomicBool,
    pub pause_started: Mutex<Option<Instant>>,
    pub paused_total: Mutex<Duration>,
    pub last_frame: Mutex<Option<Instant>>,
    pub audio_active: AtomicBool,
    pub audio_level: std::sync::atomic::AtomicU32,
    pub microphone_captured: AtomicBool,
    pub system_captured: AtomicBool,
    pub bytes: AtomicU64,
    pub failure: Mutex<Option<String>>,
}

impl RecordingControl {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            stop: AtomicBool::new(false),
            started: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            muted: AtomicBool::new(false),
            pause_started: Mutex::new(None),
            paused_total: Mutex::new(Duration::ZERO),
            last_frame: Mutex::new(None),
            audio_active: AtomicBool::new(false),
            audio_level: std::sync::atomic::AtomicU32::new(0),
            microphone_captured: AtomicBool::new(false),
            system_captured: AtomicBool::new(false),
            bytes: AtomicU64::new(0),
            failure: Mutex::new(None),
        })
    }

    pub fn elapsed(&self) -> Duration {
        let paused = self.paused_total.lock().to_owned();
        let active_pause = self
            .pause_started
            .lock()
            .map(|started| started.elapsed())
            .unwrap_or_default();
        self.last_frame
            .lock()
            .map(|first| first.elapsed())
            .unwrap_or_default()
            .saturating_sub(paused)
            .saturating_sub(active_pause)
    }
}

#[cfg(target_os = "windows")]
pub(crate) mod audio {
    use super::*;
    use cpal::SampleFormat;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use wasapi::{Direction, SampleType, StreamMode, WaveFormat, initialize_mta};

    const OUTPUT_RATE: f64 = 48_000.0;
    const MAX_SECONDS: usize = 2;

    /// A small streaming linear resampler. Both microphones and loopback
    /// endpoints can use 44.1 kHz (or a device-specific rate); the encoder is
    /// fixed at 48 kHz stereo, so every source must be converted continuously.
    struct LinearResampler {
        step: f64,
        next: f64,
        consumed: u64,
        frames: VecDeque<(f32, f32)>,
    }

    impl LinearResampler {
        fn new(input_rate: f64) -> Self {
            Self {
                step: (input_rate.max(1.0) / OUTPUT_RATE).max(0.0001),
                next: 0.0,
                consumed: 0,
                frames: VecDeque::with_capacity(4096),
            }
        }

        fn push(&mut self, left: f32, right: f32, output: &mut Vec<f32>) {
            self.frames.push_back((left, right));
            let available = self.consumed + self.frames.len() as u64;
            while self.next + 1.0 <= available as f64 {
                let floor = self.next.floor();
                let index = (floor as u64 - self.consumed) as usize;
                if index + 1 >= self.frames.len() {
                    break;
                }
                let fraction = (self.next - floor) as f32;
                let a = self.frames[index];
                let b = self.frames[index + 1];
                output.push(a.0 + (b.0 - a.0) * fraction);
                output.push(a.1 + (b.1 - a.1) * fraction);
                self.next += self.step;
            }
            let floor = self.next.floor() as u64;
            if floor > self.consumed + 64 {
                let drop = (floor - 1 - self.consumed) as usize;
                let drop = drop.min(self.frames.len().saturating_sub(2));
                for _ in 0..drop {
                    self.frames.pop_front();
                    self.consumed += 1;
                }
            }
        }
    }

    fn push_queue(samples: &Arc<Mutex<VecDeque<f32>>>, output: Vec<f32>) {
        if output.is_empty() {
            return;
        }
        let mut queue = samples.lock();
        let limit = (OUTPUT_RATE as usize) * MAX_SECONDS * 2;
        if queue.len() + output.len() > limit {
            let excess = queue.len() + output.len() - limit;
            let count = excess.min(queue.len());
            queue.drain(..count);
        }
        queue.extend(output);
    }

    fn feed_frames<T: Copy>(
        data: &[T],
        channels: usize,
        resampler: &mut LinearResampler,
        samples: &Arc<Mutex<VecDeque<f32>>>,
        active: &Arc<AtomicBool>,
        convert: fn(T) -> f32,
    ) {
        let channels = channels.max(1);
        if data.is_empty() {
            return;
        }
        active.store(true, Ordering::Relaxed);
        let mut output = Vec::with_capacity((data.len() / channels) * 2);
        for frame in data.chunks(channels) {
            let left = convert(frame[0]);
            let right = frame.get(1).copied().map(convert).unwrap_or(left);
            resampler.push(left, right, &mut output);
        }
        push_queue(samples, output);
    }

    pub struct AudioCapture {
        stop: Arc<AtomicBool>,
        handles: Mutex<Vec<std::thread::JoinHandle<()>>>,
        mic_stop: Arc<AtomicBool>,
        mic_handle: Mutex<Option<std::thread::JoinHandle<()>>>,
        wants_mic: bool,
        pub mic_active: Arc<AtomicBool>,
        pub system_active: Arc<AtomicBool>,
        mic_samples: Arc<Mutex<VecDeque<f32>>>,
        system_samples: Arc<Mutex<VecDeque<f32>>>,
        level: Arc<std::sync::atomic::AtomicU32>,
    }

    impl AudioCapture {
        pub fn start(source: &str, microphone_label: &str) -> Arc<Self> {
            let stop = Arc::new(AtomicBool::new(false));
            let mic_stop = Arc::new(AtomicBool::new(false));
            let mic_samples = Arc::new(Mutex::new(VecDeque::<f32>::with_capacity(48_000 * 2)));
            let system_samples = Arc::new(Mutex::new(VecDeque::<f32>::with_capacity(48_000 * 2)));
            let mic_active = Arc::new(AtomicBool::new(false));
            let system_active = Arc::new(AtomicBool::new(false));
            let wants_mic = source == "microphone" || source == "both";
            let wants_system = source == "system" || source == "both";
            let capture = Arc::new(Self {
                stop,
                handles: Mutex::new(Vec::new()),
                mic_stop,
                mic_handle: Mutex::new(None),
                wants_mic,
                mic_active,
                system_active: system_active.clone(),
                mic_samples,
                system_samples: system_samples.clone(),
                level: Arc::new(std::sync::atomic::AtomicU32::new(0)),
            });
            if wants_mic {
                capture.restart_mic(microphone_label);
            }
            if wants_system {
                let stop = capture.stop.clone();
                let samples = system_samples;
                let active = system_active;
                let handle = std::thread::spawn(move || {
                    if let Err(error) = system_loop(&stop, &samples, &active) {
                        logger::warn_meta(
                            "System audio capture could not start",
                            json!({ "error": error }),
                        );
                        active.store(false, Ordering::Relaxed);
                    }
                });
                capture.handles.lock().push(handle);
            }
            capture
        }

        fn restart_mic(&self, label: &str) {
            if !self.wants_mic || self.stop.load(Ordering::Relaxed) {
                return;
            }
            self.mic_stop.store(true, Ordering::Relaxed);
            if let Some(handle) = self.mic_handle.lock().take() {
                let _ = handle.join();
            }
            self.mic_samples.lock().clear();
            self.mic_active.store(false, Ordering::Relaxed);
            self.mic_stop.store(false, Ordering::Relaxed);
            let stop = self.mic_stop.clone();
            let samples = self.mic_samples.clone();
            let active = self.mic_active.clone();
            let label = label.to_string();
            let handle = std::thread::spawn(move || {
                if let Err(error) = mic_loop(&stop, &samples, &active, &label) {
                    logger::warn_meta(
                        "Microphone capture could not start",
                        json!({ "error": error }),
                    );
                    active.store(false, Ordering::Relaxed);
                }
            });
            *self.mic_handle.lock() = Some(handle);
        }

        pub fn switch_microphone(&self, label: &str) -> Result<(), String> {
            if !self.wants_mic {
                return Err("This recording does not include a microphone".into());
            }
            self.restart_mic(label);
            Ok(())
        }

        pub fn take(&self, max_frames: usize) -> Vec<f32> {
            if max_frames == 0 {
                self.level.store(0, Ordering::Relaxed);
                return Vec::new();
            }
            let mut mic = self.mic_samples.lock();
            let mut system = self.system_samples.lock();
            let both = self.mic_active.load(Ordering::Relaxed)
                && self.system_active.load(Ordering::Relaxed);
            let mut output = Vec::with_capacity(max_frames.saturating_mul(2));
            let mut energy = 0.0f32;
            for _ in 0..max_frames {
                let mic_left = mic.pop_front().unwrap_or(0.0);
                let mic_right = mic.pop_front().unwrap_or(0.0);
                let system_left = system.pop_front().unwrap_or(0.0);
                let system_right = system.pop_front().unwrap_or(0.0);
                let gain = if both { 0.8 } else { 1.0 };
                let left = ((mic_left + system_left) * gain).clamp(-1.0, 1.0);
                let right = ((mic_right + system_right) * gain).clamp(-1.0, 1.0);
                energy += (left * left + right * right) * 0.5;
                output.push(left);
                output.push(right);
            }
            let level = (energy / max_frames as f32).sqrt().clamp(0.0, 1.0);
            self.level.store(level.to_bits(), Ordering::Relaxed);
            output
        }

        pub fn level(&self) -> f32 {
            f32::from_bits(self.level.load(Ordering::Relaxed))
        }

        pub fn clear(&self) {
            self.mic_samples.lock().clear();
            self.system_samples.lock().clear();
            self.level.store(0, Ordering::Relaxed);
        }

        pub fn has_audio(&self) -> bool {
            self.mic_active.load(Ordering::Relaxed) || self.system_active.load(Ordering::Relaxed)
        }

        pub fn stop(&self) {
            self.stop.store(true, Ordering::Relaxed);
            self.mic_stop.store(true, Ordering::Relaxed);
        }
    }

    impl Drop for AudioCapture {
        fn drop(&mut self) {
            self.stop();
            for handle in self.handles.lock().drain(..) {
                let _ = handle.join();
            }
            if let Some(handle) = self.mic_handle.lock().take() {
                let _ = handle.join();
            }
        }
    }

    fn mic_loop(
        stop: &Arc<AtomicBool>,
        samples: &Arc<Mutex<VecDeque<f32>>>,
        active: &Arc<AtomicBool>,
        label: &str,
    ) -> Result<(), String> {
        let host = cpal::default_host();
        let mut device = host
            .default_input_device()
            .ok_or_else(|| "No microphone was found".to_string())?;
        if !label.trim().is_empty() {
            if let Ok(devices) = host.input_devices() {
                for candidate in devices {
                    let name = candidate.name().unwrap_or_default();
                    if name.eq_ignore_ascii_case(label) || name.contains(label) {
                        device = candidate;
                        break;
                    }
                }
            }
        }
        let supported = device
            .default_input_config()
            .map_err(|error| format!("Microphone format is unavailable: {error}"))?;
        let sample_format = supported.sample_format();
        let config: cpal::StreamConfig = supported.into();
        let channels = config.channels.max(1) as usize;
        let rate = config.sample_rate.0 as f64;
        let error_callback = |error: cpal::StreamError| {
            logger::warn_meta(
                "Microphone stream error",
                json!({ "error": error.to_string() }),
            )
        };
        let stream = match sample_format {
            SampleFormat::F32 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[f32], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            value
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::F64 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[f64], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            value as f32
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::I8 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[i8], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            value as f32 / 128.0
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::U8 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[u8], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            (value as f32 - 128.0) / 128.0
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::I16 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[i16], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            value as f32 / 32768.0
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::U16 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[u16], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            (value as f32 - 32768.0) / 32768.0
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::I32 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[i32], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            value as f32 / 2_147_483_648.0
                        })
                    },
                    error_callback,
                    None,
                )
            }
            SampleFormat::U32 => {
                let mut resampler = LinearResampler::new(rate);
                let samples = samples.clone();
                let active = active.clone();
                device.build_input_stream(
                    &config,
                    move |data: &[u32], _| {
                        feed_frames(data, channels, &mut resampler, &samples, &active, |value| {
                            (value as f64 - 2_147_483_648.0) as f32 / 2_147_483_648.0
                        })
                    },
                    error_callback,
                    None,
                )
            }
            _ => return Err("Unsupported microphone sample format".into()),
        }
        .map_err(|error| error.to_string())?;
        stream.play().map_err(|error| error.to_string())?;
        while !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = stream.pause();
        active.store(false, Ordering::Relaxed);
        Ok(())
    }

    fn convert_bytes_to_stereo(bytes: &[u8], format: &WaveFormat, output: &mut VecDeque<f32>) {
        let channels = format.get_nchannels().max(1) as usize;
        let bits = format.get_bitspersample();
        let sample_type = format.get_subformat().unwrap_or(SampleType::Float);
        let frame_bytes = (bits as usize / 8) * channels;
        if frame_bytes == 0 {
            return;
        }
        for frame in bytes.chunks_exact(frame_bytes) {
            let read = |channel: usize| -> f32 {
                let offset = channel * (bits as usize / 8);
                match (sample_type, bits) {
                    (SampleType::Float, 32) => {
                        let mut raw = [0u8; 4];
                        raw.copy_from_slice(&frame[offset..offset + 4]);
                        f32::from_le_bytes(raw)
                    }
                    (SampleType::Int, 16) => {
                        let mut raw = [0u8; 2];
                        raw.copy_from_slice(&frame[offset..offset + 2]);
                        i16::from_le_bytes(raw) as f32 / 32768.0
                    }
                    (SampleType::Int, 24) => {
                        let bytes = [frame[offset], frame[offset + 1], frame[offset + 2]];
                        let mut value =
                            ((bytes[2] as i32) << 16) | ((bytes[1] as i32) << 8) | bytes[0] as i32;
                        if value & 0x80_0000 != 0 {
                            value |= !0xFF_FFFF;
                        }
                        value as f32 / 8_388_608.0
                    }
                    (SampleType::Int, 32) => {
                        let mut raw = [0u8; 4];
                        raw.copy_from_slice(&frame[offset..offset + 4]);
                        i32::from_le_bytes(raw) as f32 / 2_147_483_648.0
                    }
                    _ => 0.0,
                }
            };
            let left = read(0);
            let right = if channels > 1 { read(1) } else { left };
            output.push_back(left.clamp(-1.0, 1.0));
            output.push_back(right.clamp(-1.0, 1.0));
        }
    }

    fn system_loop(
        stop: &Arc<AtomicBool>,
        samples: &Arc<Mutex<VecDeque<f32>>>,
        active: &Arc<AtomicBool>,
    ) -> Result<(), String> {
        let _ = initialize_mta();
        let device = wasapi::get_default_device(&Direction::Render)
            .map_err(|error| format!("System audio is unavailable: {error}"))?;
        let mut client = device
            .get_iaudioclient()
            .map_err(|error| format!("System audio is unavailable: {error}"))?;
        let format = client
            .get_mixformat()
            .unwrap_or_else(|_| WaveFormat::new(32, 32, &SampleType::Float, 48_000, 2, None));
        let (default_period, _) = client.get_device_period().unwrap_or((200_000, 200_000));
        client
            .initialize_client(
                &format,
                &Direction::Capture,
                &StreamMode::PollingShared {
                    autoconvert: true,
                    buffer_duration_hns: default_period.max(100_000),
                },
            )
            .map_err(|error| format!("System audio could not start: {error}"))?;
        let capture = client
            .get_audiocaptureclient()
            .map_err(|error| format!("System audio could not start: {error}"))?;
        client
            .start_stream()
            .map_err(|error| format!("System audio could not start: {error}"))?;
        let mut bytes = VecDeque::<u8>::new();
        let mut resampler = LinearResampler::new(format.get_samplespersec().max(1) as f64);
        active.store(true, Ordering::Relaxed);
        while !stop.load(Ordering::Relaxed) {
            let result = capture.read_from_device_to_deque(&mut bytes);
            if result.is_err() {
                break;
            }
            if !bytes.is_empty() {
                let raw: Vec<u8> = bytes.drain(..).collect();
                let mut converted = VecDeque::new();
                convert_bytes_to_stereo(&raw, &format, &mut converted);
                let mut output = Vec::with_capacity(converted.len());
                while let (Some(left), Some(right)) = (converted.pop_front(), converted.pop_front())
                {
                    resampler.push(left, right, &mut output);
                }
                push_queue(samples, output);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = client.stop_stream();
        active.store(false, Ordering::Relaxed);
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) mod audio {
    use super::*;
    pub struct AudioCapture {
        pub mic_active: Arc<AtomicBool>,
        pub system_active: Arc<AtomicBool>,
    }
    impl AudioCapture {
        pub fn start(_source: &str, _microphone_label: &str) -> Arc<Self> {
            Arc::new(Self {
                mic_active: Arc::new(AtomicBool::new(false)),
                system_active: Arc::new(AtomicBool::new(false)),
            })
        }
        pub fn take(&self, _max_frames: usize) -> Vec<f32> {
            Vec::new()
        }
        pub fn has_audio(&self) -> bool {
            false
        }
        pub fn level(&self) -> f32 {
            0.0
        }
        pub fn clear(&self) {}
        pub fn switch_microphone(&self, _label: &str) -> Result<(), String> {
            Err("Microphone switching is available on Windows in this build.".into())
        }
        pub fn stop(&self) {}
    }
}

struct Session {
    id: String,
    owner: String,
    region: RecordingRegion,
    display_bounds: crate::display::Rect,
    display_label: String,
    display_device: Option<String>,
    display_primary: bool,
    width: u32,
    height: u32,
    fps: u32,
    format: String,
    output: String,
    audio_source: String,
    file_name: String,
    file_path: PathBuf,
    mime_type: String,
    control: Arc<RecordingControl>,
    audio: Arc<audio::AudioCapture>,
    started_at: Instant,
    duration_ms: u64,
    phase: String,
    has_audio: bool,
    audio_active: bool,
    saved_path: Option<String>,
    capture_thread: Option<std::thread::JoinHandle<()>>,
}

pub struct RecordingService {
    session: Mutex<Option<Session>>,
    settings: Arc<SettingsStore>,
}

impl RecordingService {
    pub fn new(settings: Arc<SettingsStore>) -> Arc<Self> {
        Arc::new(Self {
            session: Mutex::new(None),
            settings,
        })
    }

    pub fn is_active(&self) -> bool {
        self.session.lock().is_some()
    }

    pub fn is_recording(&self) -> bool {
        self.session
            .lock()
            .as_ref()
            .map(|session| session.phase == "recording" || session.phase == "starting")
            .unwrap_or(false)
    }

    pub fn permissions(&self) -> RecordingPermissionReport {
        let settings = self.settings.get();
        let mic_granted = settings
            .pointer("/recording/micPermissionGranted")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let platform = platform_name();
        RecordingPermissionReport {
            platform: platform.into(),
            microphone: if mic_granted {
                "granted".into()
            } else {
                "not-determined".into()
            },
            screen: "granted".into(),
            system_audio: if platform == "win32" {
                "supported".into()
            } else if platform == "darwin" {
                "limited".into()
            } else if platform == "linux" {
                "limited".into()
            } else {
                "unsupported".into()
            },
            microphone_note: if platform == "win32" {
                "Windows asks the first time Snapleaf uses your microphone. If it was blocked, re-enable it in Settings › Privacy & security › Microphone.".into()
            } else if platform == "darwin" {
                "macOS asks the first time Snapleaf uses your microphone. If it was denied, enable Snapleaf in System Settings › Privacy & Security › Microphone.".into()
            } else {
                "Microphone access is managed by your operating system.".into()
            },
            screen_note: if platform == "win32" {
                "Windows does not require a per-app screen recording permission. Snapleaf records only the selected area.".into()
            } else if platform == "darwin" {
                "macOS requires Screen Recording permission. Enable Snapleaf in System Settings › Privacy & Security › Screen Recording, then relaunch if macOS asks.".into()
            } else {
                "On Wayland, screen capture goes through the XDG desktop portal and PipeWire. Your desktop may show a source picker the first time.".into()
            },
            system_audio_note: if platform == "win32" {
                "Windows system audio is captured through WASAPI loopback and may include every sound playing on the default output device.".into()
            } else if platform == "darwin" {
                "System audio uses ScreenCaptureKit loopback on macOS 14.2+. Conference speakers should be selected as the microphone input to avoid echo.".into()
            } else {
                "Linux system audio needs an exposed monitor source (PulseAudio/PipeWire). Pick a “Monitor of …” input if your desktop provides one.".into()
            },
        }
    }

    pub fn request_microphone_access(&self) -> String {
        #[cfg(target_os = "windows")]
        {
            // Opening and immediately dropping a microphone stream triggers the OS
            // consent prompt and verifies the device without keeping the indicator on.
            match audio::AudioCapture::start("microphone", "") {
                capture => {
                    std::thread::sleep(Duration::from_millis(150));
                    if capture.mic_active.load(Ordering::Relaxed) {
                        capture.stop();
                        let mut settings = self.settings.get();
                        if let Some(recording) =
                            settings.get_mut("recording").and_then(Value::as_object_mut)
                        {
                            recording.insert("micPermissionGranted".into(), Value::Bool(true));
                        }
                        self.settings.update(settings);
                        return "granted".into();
                    }
                    capture.stop();
                    return "denied".into();
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            "unknown".into()
        }
    }

    pub fn mark_permission(&self, kind: &str, granted: bool) {
        let mut settings = self.settings.get();
        if let Some(recording) = settings.get_mut("recording").and_then(Value::as_object_mut) {
            let key = if kind == "microphone" {
                "micPermissionGranted"
            } else {
                "screenPermissionGranted"
            };
            recording.insert(key.into(), Value::Bool(granted));
        }
        self.settings.update(settings);
    }

    pub fn open_privacy_settings(&self, kind: &str) -> bool {
        if cfg!(not(target_os = "windows")) {
            return false;
        }
        let url = if kind == "microphone" {
            "ms-settings:privacy-microphone"
        } else if kind == "system-audio" {
            "ms-settings:sound"
        } else {
            "ms-settings:privacy"
        };
        open::that(url).is_ok()
    }

    pub fn begin(
        &self,
        owner: &str,
        request: RecordingStartRequest,
    ) -> Result<RecordingStarted, String> {
        if self.session.lock().is_some() {
            return Err("A recording is already active".into());
        }
        if !["mp4", "webm"].contains(&request.format.as_str()) {
            return Err("Invalid recording format".into());
        }
        if !["video", "gif"].contains(&request.output.as_str()) {
            return Err("Invalid recording output".into());
        }
        if request.fps != 30 && request.fps != 60 {
            return Err("Invalid frame rate".into());
        }
        if !["none", "microphone", "system", "both"].contains(&request.audio_source.as_str()) {
            return Err("Invalid audio source".into());
        }
        let width = (request.region.width.max(32.0).round() as u32).min(100_000);
        let height = (request.region.height.max(32.0).round() as u32).min(100_000);
        if width < 32 || height < 32 {
            return Err("Choose a larger recording area".into());
        }
        let id = format!(
            "rec_{}_{}",
            chrono::Utc::now().timestamp_millis(),
            uuid::Uuid::new_v4().simple()
        );
        fs::create_dir_all(&paths().recordings).map_err(|error| error.to_string())?;
        let file_name = format!("{id}.{}", request.format);
        let file_path = paths().recordings.join(format!("{id}.part"));
        let audio = audio::AudioCapture::start(&request.audio_source, &request.microphone_label);
        let control = RecordingControl::new();
        let display = crate::runtime::app()
            .and_then(|app| crate::display::display_by_id(app, request.region.display_id));
        let display_bounds = display
            .as_ref()
            .map(|display| display.bounds.clone())
            .unwrap_or(crate::display::Rect {
                x: 0,
                y: 0,
                width: width as i32,
                height: height as i32,
            });
        let display_label = display
            .as_ref()
            .map(|display| display.label.clone())
            .unwrap_or_else(|| request.region.display_label.clone());
        let display_device = display
            .as_ref()
            .and_then(|display| display.device_name.clone())
            .or_else(|| request.region.device_name.clone());
        let display_primary = display.map(|display| display.primary).unwrap_or(true);
        let session = Session {
            id: id.clone(),
            owner: owner.to_string(),
            region: request.region.clone(),
            display_bounds,
            display_label,
            display_device,
            display_primary,
            width,
            height,
            fps: request.fps,
            format: request.format.clone(),
            output: request.output.clone(),
            audio_source: request.audio_source.clone(),
            file_name,
            file_path,
            mime_type: if request.format == "mp4" {
                "video/mp4".into()
            } else {
                "video/webm".into()
            },
            control,
            audio,
            started_at: Instant::now(),
            duration_ms: 0,
            phase: "starting".into(),
            has_audio: request.audio_source != "none",
            audio_active: false,
            saved_path: None,
            capture_thread: None,
        };
        *self.session.lock() = Some(session);
        self.persist_last_region(&request);
        logger::info_meta(
            "Recording started from capture overlay",
            json!({
                "id": id,
                "region": request.region,
                "format": request.format,
                "output": request.output,
                "audio": request.audio_source
            }),
        );
        Ok(RecordingStarted { id })
    }

    fn persist_last_region(&self, request: &RecordingStartRequest) {
        let settings = self.settings.get();
        let keeps = settings
            .pointer("/capture/keepSelection")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let mut settings = settings;
        if let Some(recording) = settings.get_mut("recording").and_then(Value::as_object_mut) {
            recording.insert(
                "micDeviceId".into(),
                Value::String(request.microphone_id.clone()),
            );
            recording.insert(
                "micDeviceLabel".into(),
                Value::String(request.microphone_label.clone()),
            );
        }
        if keeps {
            if let Some(capture) = settings.get_mut("capture").and_then(Value::as_object_mut) {
                capture.insert(
                    "lastRegion".into(),
                    json!({
                        "displayId": request.region.display_id,
                        "x": request.region.x.round() as i64,
                        "y": request.region.y.round() as i64,
                        "width": request.region.width.round().max(1.0) as i64,
                        "height": request.region.height.round().max(1.0) as i64
                    }),
                );
            }
        }
        self.settings.update(settings);
    }

    pub fn prepare(&self, owner: &str) -> Result<Value, String> {
        let target = {
            let session = self.session.lock();
            let session = session
                .as_ref()
                .ok_or_else(|| "Recording window mismatch".to_string())?;
            if session.owner != owner {
                return Err("Recording window mismatch".into());
            }
            session.clone_target()
        };
        let (target_width, target_height) = target;
        let quality = self.settings.recording_quality();
        let (width, height) = if quality == "source" {
            (target_width, target_height)
        } else {
            fit_output(
                &self.session.lock().as_ref().unwrap().region.clone(),
                &quality,
            )
        };
        {
            let mut session = self.session.lock();
            let session = session
                .as_mut()
                .ok_or_else(|| "Recording window mismatch".to_string())?;
            session.width = width;
            session.height = height;
        }
        #[cfg(target_os = "windows")]
        {
            let flags = {
                let session = self.session.lock();
                let session = session
                    .as_ref()
                    .ok_or_else(|| "Recording window mismatch".to_string())?;
                crate::recording_win::CaptureFlags {
                    control: session.control.clone(),
                    audio: session.audio.clone(),
                    region: session.region.clone(),
                    output_width: width,
                    output_height: height,
                    fps: session.fps,
                    bitrate: recording_bitrate(width, height, session.fps),
                    path: session.file_path.clone(),
                    has_audio: session.has_audio,
                    display_bounds: session.display_bounds.clone(),
                    display_label: session.display_label.clone(),
                    display_device: session.display_device.clone(),
                    display_primary: session.display_primary,
                }
            };
            let thread = crate::recording_win::start_capture(flags)?;
            self.set_capture_thread(thread);
        }
        #[cfg(not(target_os = "windows"))]
        {
            return Err("Screen recording is available on Windows in this build.".into());
        }
        let (audio, audio_source) = {
            let session = self.session.lock();
            let session = session
                .as_ref()
                .ok_or_else(|| "Recording window mismatch".to_string())?;
            (session.audio.clone(), session.audio_source.clone())
        };
        let wants_mic = audio_source == "microphone" || audio_source == "both";
        let wants_system = audio_source == "system" || audio_source == "both";
        let deadline = Instant::now() + Duration::from_millis(600);
        while Instant::now() < deadline {
            let mic = !wants_mic || audio.mic_active.load(Ordering::Relaxed);
            let system = !wants_system || audio.system_active.load(Ordering::Relaxed);
            if mic && system {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let microphone_captured = audio.mic_active.load(Ordering::Relaxed);
        let system_captured = audio.system_active.load(Ordering::Relaxed);
        let mut warnings = Vec::<String>::new();
        if wants_mic && !microphone_captured {
            warnings
                .push("The microphone did not deliver audio; the recording will be silent.".into());
        }
        if wants_system && !system_captured {
            warnings.push("System audio did not start; the recording will be silent.".into());
        }
        Ok(json!({
            "actualFormat": "mp4",
            "mimeType": "video/mp4",
            "hasAudio": self.session.lock().as_ref().map(|session| session.has_audio).unwrap_or(false),
            "microphoneCaptured": microphone_captured,
            "systemCaptured": system_captured,
            "warnings": warnings,
            "width": width,
            "height": height,
            "fps": self.session.lock().as_ref().map(|session| session.fps).unwrap_or(30)
        }))
    }

    pub fn start(&self, owner: &str) -> Result<(), String> {
        let mut session = self.session.lock();
        let session = session
            .as_mut()
            .ok_or_else(|| "Recording window mismatch".to_string())?;
        if session.owner != owner {
            return Err("Recording window mismatch".into());
        }
        session.phase = "recording".into();
        session.control.started.store(true, Ordering::Relaxed);
        if let Some(first) = session.control.last_frame.lock().as_ref() {
            let _ = first;
        } else {
            *session.control.last_frame.lock() = Some(Instant::now());
        }
        session.started_at = Instant::now();
        Ok(())
    }

    pub fn pause(&self, owner: &str) -> bool {
        let session = self.session.lock();
        let Some(session) = session.as_ref() else {
            return false;
        };
        if session.owner != owner || session.phase != "recording" {
            return false;
        }
        session.control.paused.store(true, Ordering::Relaxed);
        session.audio.clear();
        *session.control.pause_started.lock() = Some(Instant::now());
        true
    }

    pub fn resume(&self, owner: &str) -> bool {
        let session = self.session.lock();
        let Some(session) = session.as_ref() else {
            return false;
        };
        if session.owner != owner || !session.control.paused.load(Ordering::Relaxed) {
            return false;
        }
        if let Some(started) = session.control.pause_started.lock().take() {
            *session.control.paused_total.lock() += started.elapsed();
        }
        session.audio.clear();
        session.control.paused.store(false, Ordering::Relaxed);
        true
    }

    pub fn set_muted(&self, owner: &str, muted: bool) {
        if let Some(session) = self.session.lock().as_ref() {
            if session.owner == owner {
                session.control.muted.store(muted, Ordering::Relaxed);
            }
        }
    }

    pub fn switch_microphone(&self, owner: &str, label: &str) -> Result<(), String> {
        let session = self.session.lock();
        let session = session
            .as_ref()
            .ok_or_else(|| "Recording window mismatch".to_string())?;
        if session.owner != owner {
            return Err("Recording window mismatch".into());
        }
        if session.phase != "recording" && session.phase != "paused" {
            return Err("Microphone can only be changed during a recording".into());
        }
        session.audio.switch_microphone(label)
    }

    pub fn finish(
        &self,
        owner: &str,
        request: &RecordingFinishRequest,
    ) -> Result<RecordingResult, String> {
        let (control, audio, capture_thread) = {
            let mut session = self.session.lock();
            let session = session
                .as_mut()
                .ok_or_else(|| "Recording window mismatch".to_string())?;
            if session.owner != owner {
                return Err("Recording window mismatch".into());
            }
            if session.phase == "finished" {
                return Ok(result_for(session));
            }
            session.phase = "stopping".into();
            session.control.stop.store(true, Ordering::Relaxed);
            session.control.started.store(false, Ordering::Relaxed);
            (
                session.control.clone(),
                session.audio.clone(),
                session.capture_thread.take(),
            )
        };
        if let Some(thread) = capture_thread {
            let _ = thread.join();
        }
        audio.stop();
        if let Some(failure) = control.failure.lock().clone() {
            return Err(failure);
        }
        let mut session = self.session.lock();
        let session = session
            .as_mut()
            .ok_or_else(|| "Recording window mismatch".to_string())?;
        let format = if request.mime_type.starts_with("video/mp4") {
            "mp4"
        } else {
            "webm"
        };
        let final_path = paths()
            .recordings
            .join(format!("{}.{}", session.id, format));
        if session.file_path != final_path {
            let _ = fs::rename(&session.file_path, &final_path);
            session.file_path = final_path;
            session.file_name = format!("{}.{}", session.id, format);
        }
        session.phase = "finished".into();
        session.format = format.into();
        session.mime_type = request.mime_type.clone();
        session.width = request.width.max(2);
        session.height = request.height.max(2);
        session.fps = if request.fps == 60 { 60 } else { 30 };
        session.duration_ms = request.duration_ms;
        session.has_audio = request.has_audio;
        session.audio_active = request.audio_active;
        session.audio_source = request.audio_source.clone();
        session
            .control
            .audio_active
            .store(request.audio_active, Ordering::Relaxed);
        let bytes = fs::metadata(&session.file_path)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        let result = result_for(session);
        if !self
            .settings
            .boolean(&["recording", "screenPermissionGranted"], false)
        {
            self.mark_permission("screen", true);
        }
        logger::info_meta(
            "Recording finished",
            json!({ "id": result.id, "bytes": bytes, "width": result.width, "height": result.height, "durationMs": result.duration_ms, "format": result.format, "audio": result.has_audio }),
        );
        Ok(result)
    }

    pub fn read(&self, owner: &str) -> Result<RecordingFileData, String> {
        let session = self.session.lock();
        let session = session
            .as_ref()
            .ok_or_else(|| "Recording window mismatch".to_string())?;
        if session.owner != owner {
            return Err("Recording window mismatch".into());
        }
        if session.phase != "finished" {
            return Err("There is no finished recording to convert".into());
        }
        let bytes = fs::read(&session.file_path).map_err(|error| error.to_string())?;
        if bytes.len() > 512 * 1024 * 1024 {
            return Err(
                "This recording is too large for GIF conversion. Download the video instead."
                    .into(),
            );
        }
        Ok(RecordingFileData {
            data: bytes,
            mime_type: session.mime_type.clone(),
            file_name: session.file_name.clone(),
        })
    }

    pub fn save(
        &self,
        owner: &str,
        parent: Option<&tauri::WebviewWindow>,
    ) -> Result<SaveResult, String> {
        let (file_path, format, output) = {
            let session = self.session.lock();
            let session = session
                .as_ref()
                .ok_or_else(|| "Recording window mismatch".to_string())?;
            if session.owner != owner {
                return Err("Recording window mismatch".into());
            }
            if session.phase != "finished" {
                return Err("There is no finished recording to save".into());
            }
            (
                session.file_path.clone(),
                session.format.clone(),
                session.output.clone(),
            )
        };
        let directory = self.settings.recording_directory();
        let _ = fs::create_dir_all(&directory);
        let base = util::format_filename(&self.settings.filename_pattern());
        let extension = if format == "webm" { "webm" } else { "mp4" };
        let candidate = util::unique_path(&directory, &base, extension);
        if let Some(target) = util::e2e_path("SNAPLEAF_E2E_VIDEO_PATH") {
            fs::copy(&file_path, &target).map_err(|error| error.to_string())?;
            if let Some(session) = self.session.lock().as_mut() {
                session.saved_path = Some(target.display().to_string());
            }
            return Ok(SaveResult {
                canceled: false,
                path: Some(target.display().to_string()),
            });
        }
        let mut dialog = rfd::FileDialog::new()
            .set_title(if output == "gif" {
                "Save original video"
            } else {
                "Save recording"
            })
            .set_directory(&directory)
            .set_file_name(
                candidate
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("recording.mp4"),
            )
            .add_filter(
                if format == "webm" {
                    "WebM video"
                } else {
                    "MP4 video"
                },
                &[extension],
            );
        if let Some(parent) = parent {
            dialog = dialog.set_parent(parent);
        }
        let Some(target) = dialog.save_file() else {
            return Ok(SaveResult {
                canceled: true,
                path: None,
            });
        };
        fs::copy(&file_path, &target).map_err(|error| error.to_string())?;
        if let Some(session) = self.session.lock().as_mut() {
            session.saved_path = Some(target.display().to_string());
        }
        logger::info_meta(
            "Recording saved",
            json!({ "path": target.display().to_string() }),
        );
        Ok(SaveResult {
            canceled: false,
            path: Some(target.display().to_string()),
        })
    }

    pub fn save_gif(
        &self,
        owner: &str,
        parent: Option<&tauri::WebviewWindow>,
        bytes: &[u8],
    ) -> Result<SaveResult, String> {
        {
            let session = self.session.lock();
            let session = session
                .as_ref()
                .ok_or_else(|| "Recording window mismatch".to_string())?;
            if session.owner != owner {
                return Err("Recording window mismatch".into());
            }
            if session.phase != "finished" {
                return Err("There is no finished recording to export".into());
            }
        }
        if bytes.len() < 6 || (&bytes[..6] != b"GIF89a" && &bytes[..6] != b"GIF87a") {
            return Err("The GIF export is not a valid GIF file".into());
        }
        if let Some(target) = util::e2e_path("SNAPLEAF_E2E_GIF_PATH") {
            fs::write(&target, bytes).map_err(|error| error.to_string())?;
            if let Some(session) = self.session.lock().as_mut() {
                session.saved_path = Some(target.display().to_string());
            }
            return Ok(SaveResult {
                canceled: false,
                path: Some(target.display().to_string()),
            });
        }
        let directory = self.settings.recording_directory();
        let _ = fs::create_dir_all(&directory);
        let base = util::format_filename(&self.settings.filename_pattern());
        let candidate = util::unique_path(&directory, &base, "gif");
        let mut dialog = rfd::FileDialog::new()
            .set_title("Save animated GIF")
            .set_directory(&directory)
            .set_file_name(
                candidate
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("recording.gif"),
            )
            .add_filter("Animated GIF", &["gif"]);
        if let Some(parent) = parent {
            dialog = dialog.set_parent(parent);
        }
        let Some(mut target) = dialog.save_file() else {
            return Ok(SaveResult {
                canceled: true,
                path: None,
            });
        };
        if target
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| !value.eq_ignore_ascii_case("gif"))
            .unwrap_or(true)
        {
            target.set_extension("gif");
            let mut counter = 2;
            while target.exists() && counter < 10_000 {
                target = directory.join(format!("{base} ({counter}).gif"));
                counter += 1;
            }
        }
        fs::write(&target, bytes).map_err(|error| error.to_string())?;
        if let Some(session) = self.session.lock().as_mut() {
            session.saved_path = Some(target.display().to_string());
        }
        logger::info_meta(
            "GIF saved",
            json!({ "path": target.display().to_string(), "bytes": bytes.len() }),
        );
        Ok(SaveResult {
            canceled: false,
            path: Some(target.display().to_string()),
        })
    }

    pub fn discard(&self, owner: Option<&str>) -> Result<(), String> {
        let session = {
            let mut current = self.session.lock();
            if let Some(owner) = owner {
                if current.as_ref().map(|session| session.owner.as_str()) != Some(owner) {
                    return Err("Recording window mismatch".into());
                }
            }
            current.take()
        };
        let Some(session) = session else {
            return Ok(());
        };
        session.control.stop.store(true, Ordering::Relaxed);
        let _ = session.audio.stop();
        if let Some(thread) = session.capture_thread {
            let _ = thread.join();
        }
        let _ = fs::remove_file(&session.file_path);
        logger::info("Recording discarded");
        Ok(())
    }

    pub fn attach_thread(&self, handle: std::thread::JoinHandle<()>) {
        if let Some(session) = self.session.lock().as_mut() {
            session.capture_thread = Some(handle);
        }
    }

    pub fn set_capture_thread(&self, handle: std::thread::JoinHandle<()>) {
        self.attach_thread(handle);
    }

    pub fn update_flags(&self) {
        let session = self.session.lock();
        let Some(session) = session.as_ref() else {
            return;
        };
        if let Some(failure) = session.control.failure.lock().clone() {
            logger::error_meta("Recording failed", json!({ "error": failure }));
        }
    }

    pub fn duration_ms(&self) -> u64 {
        self.session
            .lock()
            .as_ref()
            .map(|session| session.started_at.elapsed().as_millis() as u64)
            .unwrap_or(0)
    }

    pub fn status(&self) -> Value {
        let session = self.session.lock();
        match session.as_ref() {
            None => json!({ "active": false, "phase": "idle" }),
            Some(session) => {
                let bytes = fs::metadata(&session.file_path)
                    .map(|metadata| metadata.len())
                    .unwrap_or_else(|_| session.control.bytes.load(Ordering::Relaxed));
                session.control.bytes.store(bytes, Ordering::Relaxed);
                let level = if session.control.muted.load(Ordering::Relaxed) {
                    0.0
                } else {
                    f32::from_bits(session.control.audio_level.load(Ordering::Relaxed))
                };
                json!({
                    "active": true,
                    "phase": session.phase,
                    "id": session.id,
                    "elapsedMs": session.started_at.elapsed().as_millis() as u64,
                    "level": level,
                    "bytes": bytes
                })
            }
        }
    }

    pub fn dispose(&self) {
        if let Some(session) = self.session.lock().take() {
            session.control.stop.store(true, Ordering::Relaxed);
            let _ = session.audio.stop();
            if let Some(thread) = session.capture_thread {
                let _ = thread.join();
            }
            let _ = fs::remove_file(&session.file_path);
        }
    }
}

impl Session {
    fn clone_target(&self) -> (u32, u32) {
        (
            (self.region.width * self.region.scale_factor)
                .round()
                .max(2.0) as u32,
            (self.region.height * self.region.scale_factor)
                .round()
                .max(2.0) as u32,
        )
    }
}

fn result_for(session: &Session) -> RecordingResult {
    RecordingResult {
        id: session.id.clone(),
        format: session.format.clone(),
        output: session.output.clone(),
        mime_type: session.mime_type.clone(),
        file_name: session.file_name.clone(),
        bytes: fs::metadata(&session.file_path)
            .map(|metadata| metadata.len())
            .unwrap_or(0),
        width: session.width,
        height: session.height,
        fps: session.fps,
        duration_ms: session.duration_ms,
        has_audio: session.has_audio,
        audio_active: session.audio_active,
        audio_source: session.audio_source.clone(),
        saved_path: session.saved_path.clone(),
    }
}
