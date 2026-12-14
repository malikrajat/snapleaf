use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::encoder::{
    AudioSettingsBuilder, ContainerSettingsBuilder, VideoEncoder, VideoSettingsBuilder,
};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};

use crate::display::Rect;
use crate::logger;
use crate::recording::{RecordingControl, RecordingRegion};

pub struct CaptureFlags {
    pub control: Arc<RecordingControl>,
    pub audio: Arc<crate::recording::audio::AudioCapture>,
    pub region: RecordingRegion,
    pub display_label: String,
    pub display_device: Option<String>,
    pub display_primary: bool,
    pub output_width: u32,
    pub output_height: u32,
    pub fps: u32,
    pub bitrate: u32,
    pub path: PathBuf,
    pub has_audio: bool,
    pub display_bounds: Rect,
}

struct Handler {
    encoder: Option<VideoEncoder>,
    flags: CaptureFlags,
    last_audio_at: Instant,
    last_frame_ticks: i64,
    finished: bool,
}

fn flip_rows(bytes: &mut [u8], width: u32, height: u32) {
    let row = width as usize * 4;
    let mut top = 0usize;
    let mut bottom = (height as usize).saturating_sub(1) * row;
    while top < bottom {
        for index in 0..row {
            bytes.swap(top + index, bottom + index);
        }
        top += row;
        bottom = bottom.saturating_sub(row);
    }
}

impl GraphicsCaptureApiHandler for Handler {
    type Flags = CaptureFlags;
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        let flags = ctx.flags;
        let encoder = VideoEncoder::new(
            VideoSettingsBuilder::new(flags.output_width, flags.output_height)
                .sub_type(windows_capture::encoder::VideoSettingsSubType::H264)
                .bitrate(flags.bitrate)
                .frame_rate(flags.fps),
            AudioSettingsBuilder::default().disabled(!flags.has_audio),
            ContainerSettingsBuilder::default(),
            &flags.path,
        )?;
        Ok(Self {
            encoder: Some(encoder),
            flags,
            last_audio_at: Instant::now(),
            last_frame_ticks: 0,
            finished: false,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let control = self.flags.control.clone();
        if control.stop.load(Ordering::Relaxed) {
            self.finalize();
            capture_control.stop();
            return Ok(());
        }
        if !control.started.load(Ordering::Relaxed) || control.paused.load(Ordering::Relaxed) {
            // Do not let microphone or loopback audio accumulate while the
            // video timeline is paused. Without this the first frame after a
            // resume would contain several seconds of stale audio.
            self.flags.audio.clear();
            self.last_audio_at = Instant::now();
            return Ok(());
        }
        if control.last_frame.lock().is_none() {
            *control.last_frame.lock() = Some(Instant::now());
        }
        let bounds = &self.flags.display_bounds;
        let scale = self.flags.region.scale_factor;
        let frame_width = frame.width();
        let frame_height = frame.height();
        let ratio_x = frame_width as f64 / bounds.width.max(1) as f64;
        let ratio_y = frame_height as f64 / bounds.height.max(1) as f64;
        let region = &self.flags.region;
        let x = ((region.x * ratio_x).round() as i64).clamp(0, frame_width.saturating_sub(1) as i64)
            as u32;
        let y = ((region.y * ratio_y).round() as i64)
            .clamp(0, frame_height.saturating_sub(1) as i64) as u32;
        let width = ((region.width * ratio_x).round() as i64)
            .clamp(1, frame_width.saturating_sub(x) as i64) as u32;
        let height = ((region.height * ratio_y).round() as i64)
            .clamp(1, frame_height.saturating_sub(y) as i64) as u32;
        let _ = scale;
        let cropped = match frame.buffer_crop(x, y, x + width, y + height) {
            Ok(buffer) => {
                let mut padding = Vec::new();
                let bytes = buffer.as_nopadding_buffer(&mut padding).to_vec();
                (bytes, width, height)
            }
            Err(error) => {
                *control.failure.lock() = Some(format!("Screen frame could not be read: {error}"));
                if let Some(encoder) = self.encoder.take() {
                    let _ = encoder.finish();
                }
                capture_control.stop();
                return Ok(());
            }
        };
        let (mut bytes, source_width, source_height) = cropped;
        if self.flags.output_width != source_width || self.flags.output_height != source_height {
            let Some(image) = image::RgbaImage::from_raw(source_width, source_height, bytes) else {
                *control.failure.lock() = Some("Screen frame had an unexpected size".into());
                return Ok(());
            };
            let resized = image::imageops::resize(
                &image,
                self.flags.output_width,
                self.flags.output_height,
                image::imageops::FilterType::Triangle,
            );
            bytes = resized.into_raw();
        }
        flip_rows(
            &mut bytes,
            self.flags.output_width,
            self.flags.output_height,
        );

        let elapsed = control
            .last_frame
            .lock()
            .map(|first| first.elapsed())
            .unwrap_or_default();
        let paused = control.paused_total.lock().to_owned();
        let timestamp_ticks = elapsed
            .saturating_sub(paused)
            .as_nanos()
            .min(i64::MAX as u128) as i64
            / 100;
        let _ = self.last_frame_ticks;
        self.last_frame_ticks = timestamp_ticks;

        let now = Instant::now();
        let audio_elapsed = now.duration_since(self.last_audio_at);
        self.last_audio_at = now;
        let frames_wanted =
            ((audio_elapsed.as_secs_f64() * 48_000.0).round() as usize).clamp(1, 48_000 / 2);
        let mut samples = self.flags.audio.take(frames_wanted);
        // Keep the audio clock aligned with the video clock even when a
        // device delivers a short callback or drops out temporarily.
        samples.resize(frames_wanted * 2, 0.0);
        let muted = control.muted.load(Ordering::Relaxed);
        let mut pcm = Vec::with_capacity(samples.len() * 2);
        for sample in samples {
            let value: f32 = if muted { 0.0 } else { sample };
            let pcm_sample = (value.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
            pcm.extend_from_slice(&pcm_sample.to_le_bytes());
        }
        control.audio_level.store(
            if muted {
                0
            } else {
                self.flags.audio.level().to_bits()
            },
            Ordering::Relaxed,
        );
        let audio_active = self.flags.audio.has_audio();
        control.audio_active.store(audio_active, Ordering::Relaxed);
        control.microphone_captured.store(
            self.flags.audio.mic_active.load(Ordering::Relaxed),
            Ordering::Relaxed,
        );
        control.system_captured.store(
            self.flags.audio.system_active.load(Ordering::Relaxed),
            Ordering::Relaxed,
        );

        let result: Option<String> = if let Some(encoder) = self.encoder.as_mut() {
            if let Err(error) = encoder.send_frame_buffer(&bytes, timestamp_ticks) {
                Some(error.to_string())
            } else if self.flags.has_audio {
                encoder
                    .send_audio_buffer(&pcm, 0)
                    .err()
                    .map(|error| error.to_string())
            } else {
                None
            }
        } else {
            Some("The video encoder is no longer available".into())
        };
        if let Some(error) = result {
            *control.failure.lock() = Some(format!("Recording failed: {error}"));
            if let Some(encoder) = self.encoder.take() {
                let _ = encoder.finish();
            }
            capture_control.stop();
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        self.flags.control.stop.store(true, Ordering::Relaxed);
        self.finalize();
        Ok(())
    }
}

impl Handler {
    fn finalize(&mut self) {
        if self.finished {
            return;
        }
        self.finished = true;
        if let Some(encoder) = self.encoder.take() {
            if let Err(error) = encoder.finish() {
                *self.flags.control.failure.lock() = Some(error.to_string());
            }
        }
    }
}

pub fn start_capture(flags: CaptureFlags) -> Result<std::thread::JoinHandle<()>, String> {
    let monitors = Monitor::enumerate().map_err(|error| error.to_string())?;
    let expected =
        crate::display::physical_size_from_bounds(&flags.display_bounds, flags.region.scale_factor);
    let monitor = monitors
        .iter()
        .find(|monitor| {
            flags
                .display_device
                .as_deref()
                .filter(|device| !device.trim().is_empty())
                .and_then(|device| {
                    monitor
                        .device_name()
                        .ok()
                        .map(|name| name.eq_ignore_ascii_case(device))
                })
                .unwrap_or(false)
        })
        .or_else(|| {
            monitors.iter().find(|monitor| {
                monitor
                    .name()
                    .map(|name| name.eq_ignore_ascii_case(&flags.display_label))
                    .unwrap_or(false)
            })
        })
        .or_else(|| {
            monitors.iter().find(|monitor| {
                monitor
                    .width()
                    .map(|width| (width as i32 - expected.0 as i32).abs() <= 2)
                    .unwrap_or(false)
                    && monitor
                        .height()
                        .map(|height| (height as i32 - expected.1 as i32).abs() <= 2)
                        .unwrap_or(false)
            })
        })
        .or_else(|| {
            if flags.display_primary {
                Monitor::primary()
                    .ok()
                    .and_then(|primary| monitors.iter().find(|monitor| **monitor == primary))
            } else {
                None
            }
        })
        .or_else(|| monitors.first())
        .cloned()
        .ok_or_else(|| "The selected display is no longer available".to_string())?;
    let control = flags.control.clone();
    let interval = Duration::from_millis((1000 / flags.fps.max(1)) as u64);
    let settings = Settings::new(
        monitor,
        CursorCaptureSettings::WithoutCursor,
        DrawBorderSettings::WithoutBorder,
        SecondaryWindowSettings::Exclude,
        MinimumUpdateIntervalSettings::Custom(interval),
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        flags,
    );
    let capture = Handler::start_free_threaded(settings)
        .map_err(|error| format!("Recording could not start: {error}"))?;
    let callback = capture.callback();
    std::thread::Builder::new()
        .name("snapleaf-recorder".into())
        .spawn(move || {
            while !control.stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(20));
            }
            callback.lock().finalize();
            if let Err(error) = capture.stop() {
                *control.failure.lock() =
                    Some(format!("Recording could not stop cleanly: {error}"));
                logger::error_meta(
                    "Recording capture loop ended",
                    serde_json::json!({ "error": error.to_string() }),
                );
            }
        })
        .map_err(|error| error.to_string())
}
