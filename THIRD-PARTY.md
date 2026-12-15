# Third-party software

Snapleaf is MIT licensed. The following projects are used at build time or runtime and
retain their own licenses.

| Project | Purpose | License |
| --- | --- | --- |
| Tauri 2 / Wry / Tao | Desktop runtime and WebView2 host | MIT / Apache-2.0 |
| React / React DOM | Renderer UI | MIT |
| Vite | Renderer build and dev server | MIT |
| TypeScript | Type checking | Apache-2.0 |
| lucide-react | Icons | ISC |
| gifenc | Local GIF export | MIT |
| Vitest | Unit tests | MIT |
| Playwright Core | Tauri/WebView2 E2E | Apache-2.0 |
| xcap | Native monitor capture | Apache-2.0 |
| windows-capture | Windows Graphics Capture recorder | MIT |
| windows / windows-sys | Win32/WinRT bindings | MIT / Apache-2.0 |
| cpal | Microphone capture | Apache-2.0 |
| wasapi | WASAPI loopback audio | MIT |
| Media Foundation (Windows SDK) | H.264/AAC encoding and MP4 muxing | Windows SDK terms |
| image / png / zune-jpeg / image-webp | Image decode/encode | MIT / Apache-2.0 |
| arboard | Clipboard image/text | MIT / Apache-2.0 |
| rfd | Native file dialogs | MIT |
| global-hotkey | Global shortcut registration | MIT / Apache-2.0 |
| rdev | Laser pointer input hook | MIT |
| reqwest / rustls | HTTPS update checks/downloads | MIT / Apache-2.0 / ISC |
| sha2 | SHA-256 verification | MIT / Apache-2.0 |
| serde / serde_json | Serialization | MIT / Apache-2.0 |
| chrono / uuid / dirs | Time, IDs, paths | MIT / Apache-2.0 |
| windows-registry (winreg) | PrintScreen setting and autostart | MIT |
| Tesseract (optional) | OCR fallback on macOS/Linux | Apache-2.0 |
| NSIS | Windows EXE setup packaging | zlib/libpng |
| WiX Toolset | Windows MSI packaging | MS-RL |

Windows OCR uses the operating system's `Windows.Media.Ocr` API, not a bundled third-party
engine. Microsoft, Windows, and WebView2 are trademarks of Microsoft Corporation. Lightshot
is a trademark of its owner; Snapleaf is not affiliated with Skillbrains.
