use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: i64,
    pub label: String,
    pub primary: bool,
    pub bounds: Rect,
    pub work_area: Rect,
    pub scale_factor: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

fn stable_id(text: &str, fallback: usize) -> i64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in text.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    if hash == 0 {
        fallback as i64 + 1
    } else {
        (hash & 0x7fff_ffff) as i64 + 1
    }
}

#[cfg(target_os = "windows")]
fn windows_displays() -> Vec<DisplayInfo> {
    use windows::Win32::Foundation::{LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        DISPLAY_DEVICEW, EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR,
        MONITORINFOEXW,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;
    use windows::core::{BOOL, PCWSTR};

    unsafe extern "system" fn callback(
        monitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        unsafe {
            let list = &mut *(data.0 as *mut Vec<DisplayInfo>);
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            if !GetMonitorInfoW(monitor, &mut info.monitorInfo as *mut _ as *mut _).as_bool() {
                return BOOL(1);
            }
            let mut dpi_x = 96u32;
            let mut dpi_y = 96u32;
            let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
            let scale = (dpi_x.max(48) as f64) / 96.0;
            let device_name = String::from_utf16_lossy(
                &info
                    .szDevice
                    .iter()
                    .take_while(|value| **value != 0)
                    .copied()
                    .collect::<Vec<u16>>(),
            );
            let mut label = String::new();
            let mut display_device = DISPLAY_DEVICEW::default();
            display_device.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
            let wide: Vec<u16> = device_name
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            if EnumDisplayDevicesW(PCWSTR(wide.as_ptr()), 0, &mut display_device, 0).as_bool() {
                let text = String::from_utf16_lossy(
                    &display_device
                        .DeviceString
                        .iter()
                        .take_while(|value| **value != 0)
                        .copied()
                        .collect::<Vec<u16>>(),
                );
                if !text.trim().is_empty() {
                    label = text.trim().to_string();
                }
            }
            let primary = (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0;
            if label.is_empty() {
                label = if primary {
                    "Primary display".into()
                } else {
                    format!("Display {}", list.len() + 1)
                };
            }
            let bounds = info.monitorInfo.rcMonitor;
            let work = info.monitorInfo.rcWork;
            list.push(DisplayInfo {
                id: stable_id(&device_name, list.len()),
                label,
                primary,
                bounds: Rect {
                    x: (bounds.left as f64 / scale).round() as i32,
                    y: (bounds.top as f64 / scale).round() as i32,
                    width: ((bounds.right - bounds.left) as f64 / scale)
                        .round()
                        .max(1.0) as i32,
                    height: ((bounds.bottom - bounds.top) as f64 / scale)
                        .round()
                        .max(1.0) as i32,
                },
                work_area: Rect {
                    x: (work.left as f64 / scale).round() as i32,
                    y: (work.top as f64 / scale).round() as i32,
                    width: ((work.right - work.left) as f64 / scale).round().max(1.0) as i32,
                    height: ((work.bottom - work.top) as f64 / scale).round().max(1.0) as i32,
                },
                scale_factor: scale,
                device_name: Some(device_name),
            });
            BOOL(1)
        }
    }

    let mut displays: Vec<DisplayInfo> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(callback),
            LPARAM(&mut displays as *mut _ as isize),
        );
    }
    displays.sort_by(|left, right| {
        Number(right.primary)
            .cmp(&Number(left.primary))
            .then(left.bounds.x.cmp(&right.bounds.x))
            .then(left.bounds.y.cmp(&right.bounds.y))
    });
    displays
}

struct Number(bool);
impl Number {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.cmp(&other.0)
    }
}

#[cfg(not(target_os = "windows"))]
fn tauri_displays(app: &tauri::AppHandle) -> Vec<DisplayInfo> {
    use tauri::Manager;
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let mut displays: Vec<DisplayInfo> = monitors
        .iter()
        .enumerate()
        .map(|(index, monitor)| {
            let scale = monitor.scale_factor();
            let position = monitor.position();
            let size = monitor.size();
            let bounds = Rect {
                x: (position.x as f64 / scale).round() as i32,
                y: (position.y as f64 / scale).round() as i32,
                width: (size.width as f64 / scale).round().max(1.0) as i32,
                height: (size.height as f64 / scale).round().max(1.0) as i32,
            };
            let label = monitor
                .name()
                .clone()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| format!("Display {}", index + 1));
            let is_primary = primary
                .as_ref()
                .map(|current| {
                    current.position() == monitor.position() && current.size() == monitor.size()
                })
                .unwrap_or(index == 0);
            DisplayInfo {
                id: stable_id(monitor.name().as_deref().unwrap_or(&label), index),
                label,
                primary: is_primary,
                bounds: bounds.clone(),
                work_area: bounds,
                scale_factor: scale,
                device_name: monitor.name().cloned(),
            }
        })
        .collect();
    displays.sort_by(|left, right| {
        Number(right.primary)
            .cmp(&Number(left.primary))
            .then(left.bounds.x.cmp(&right.bounds.x))
            .then(left.bounds.y.cmp(&right.bounds.y))
    });
    displays
}

pub fn all_displays(app: &tauri::AppHandle) -> Vec<DisplayInfo> {
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        windows_displays()
    }
    #[cfg(not(target_os = "windows"))]
    {
        tauri_displays(app)
    }
}

pub fn primary_display(app: &tauri::AppHandle) -> DisplayInfo {
    let displays = all_displays(app);
    displays
        .iter()
        .find(|display| display.primary)
        .cloned()
        .or_else(|| displays.first().cloned())
        .unwrap_or(DisplayInfo {
            id: 1,
            label: "Display 1".into(),
            primary: true,
            bounds: Rect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: Rect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            scale_factor: 1.0,
            device_name: None,
        })
}

pub fn display_by_id(app: &tauri::AppHandle, id: i64) -> Option<DisplayInfo> {
    all_displays(app)
        .into_iter()
        .find(|display| display.id == id)
}

pub fn display_at(app: &tauri::AppHandle, point: (i32, i32)) -> DisplayInfo {
    let displays = all_displays(app);
    displays
        .iter()
        .find(|display| {
            point.0 >= display.bounds.x
                && point.0 < display.bounds.x + display.bounds.width
                && point.1 >= display.bounds.y
                && point.1 < display.bounds.y + display.bounds.height
        })
        .cloned()
        .or_else(|| displays.iter().find(|display| display.primary).cloned())
        .or_else(|| displays.first().cloned())
        .unwrap_or_else(|| primary_display(app))
}

pub fn cursor_point(app: &tauri::AppHandle) -> (i32, i32) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::POINT;
        use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut point = POINT::default();
        if unsafe { GetCursorPos(&mut point) }.is_ok() {
            // GetCursorPos is physical; place it on a display and convert to DIP.
            let displays = all_displays(app);
            for display in &displays {
                let physical_x = (display.bounds.x as f64 * display.scale_factor).round() as i32;
                let physical_y = (display.bounds.y as f64 * display.scale_factor).round() as i32;
                let physical_width =
                    (display.bounds.width as f64 * display.scale_factor).round() as i32;
                let physical_height =
                    (display.bounds.height as f64 * display.scale_factor).round() as i32;
                if point.x >= physical_x
                    && point.x < physical_x + physical_width
                    && point.y >= physical_y
                    && point.y < physical_y + physical_height
                {
                    return (
                        display.bounds.x
                            + ((point.x - physical_x) as f64 / display.scale_factor).round() as i32,
                        display.bounds.y
                            + ((point.y - physical_y) as f64 / display.scale_factor).round() as i32,
                    );
                }
            }
            return (point.x, point.y);
        }
        let _ = app;
        (0, 0)
    }
    #[cfg(not(target_os = "windows"))]
    {
        use tauri::Manager;
        if let Ok(position) = app.cursor_position() {
            let display = display_at(app, (position.x.round() as i32, position.y.round() as i32));
            let physical_x = (display.bounds.x as f64 * display.scale_factor).round() as i32;
            let physical_y = (display.bounds.y as f64 * display.scale_factor).round() as i32;
            return (
                display.bounds.x
                    + ((position.x.round() as i32 - physical_x) as f64 / display.scale_factor)
                        .round() as i32,
                display.bounds.y
                    + ((position.y.round() as i32 - physical_y) as f64 / display.scale_factor)
                        .round() as i32,
            );
        }
        (0, 0)
    }
}

pub fn virtual_bounds(displays: &[DisplayInfo]) -> Rect {
    if displays.is_empty() {
        return Rect {
            x: 0,
            y: 0,
            width: 1,
            height: 1,
        };
    }
    let left = displays
        .iter()
        .map(|display| display.bounds.x)
        .min()
        .unwrap_or(0);
    let top = displays
        .iter()
        .map(|display| display.bounds.y)
        .min()
        .unwrap_or(0);
    let right = displays
        .iter()
        .map(|display| display.bounds.x + display.bounds.width)
        .max()
        .unwrap_or(left + 1);
    let bottom = displays
        .iter()
        .map(|display| display.bounds.y + display.bounds.height)
        .max()
        .unwrap_or(top + 1);
    Rect {
        x: left,
        y: top,
        width: (right - left).max(1),
        height: (bottom - top).max(1),
    }
}

pub fn physical_size(display: &DisplayInfo) -> (u32, u32) {
    (
        (display.bounds.width as f64 * display.scale_factor)
            .round()
            .max(1.0) as u32,
        (display.bounds.height as f64 * display.scale_factor)
            .round()
            .max(1.0) as u32,
    )
}

pub fn physical_size_from_bounds(bounds: &Rect, scale: f64) -> (u32, u32) {
    (
        (bounds.width as f64 * scale).round().max(1.0) as u32,
        (bounds.height as f64 * scale).round().max(1.0) as u32,
    )
}
