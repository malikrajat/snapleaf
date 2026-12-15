# Building Snapleaf for Linux from Windows

Tauri builds Linux packages on Linux. The most reliable Windows host setup is a WSL 2
Ubuntu distribution with the project on the Linux filesystem.

> Native screen recording in this build is Windows-only (Windows Graphics Capture +
> WASAPI + Media Foundation). Screenshots, the editor, gallery, tray, hotkeys and OCR
> (through a local Tesseract install) build and run on Linux; recording reports a clear
> Windows-only message.

## 1. WSL setup

```powershell
wsl --install -d Ubuntu
wsl --update
```

Install the Rust toolchain and Tauri's Linux dependencies inside Ubuntu:

```bash
sudo apt update
sudo apt install -y build-essential curl wget file pkg-config \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libxdo-dev libssl-dev libx11-dev libxtst-dev libasound2-dev \
  patchelf
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

Install Node.js 22.23.4 or newer, then:

```bash
git clone <your-repository> ~/snapleaf
cd ~/snapleaf
npm ci
npm run typecheck
npm test
npm run tauri:linux
```

Artifacts are written under `src-tauri/target/release/bundle/`:

- `appimage/Snapleaf_*.AppImage`
- `deb/Snapleaf_*.deb`
- `rpm/Snapleaf_*.rpm` (with `npm run tauri:linux:rpm`)

## Common issues

### `webkit2gtk-4.1` is missing

Install `libwebkit2gtk-4.1-dev`; the older 4.0 package is not enough for Tauri 2.

### `patchelf`/`linuxdeploy` errors while bundling AppImage

Install `patchelf` and build inside WSL, not on the Windows filesystem. AppImage creation
uses symlinks and executable permission bits that do not survive a `/mnt/c` checkout.

### Rust build is slow

The first build compiles Tauri and the native crates. Later builds are incremental. Keep
`src-tauri/target` inside the Linux filesystem for the best filesystem performance.

### Recording says it is Windows-only

That is expected in this build. The recorder is implemented natively against Windows
Graphics Capture, WASAPI loopback, and Media Foundation. The UI and all other services
remain available on Linux.

## macOS

Build on macOS with Xcode command-line tools and Rust:

```bash
npm ci
npm run tauri:mac
```

The app is unsigned unless a signing identity is configured. macOS screen recording and
microphone permissions are declared through `src-tauri/Info.plist`; the native recorder is
currently Windows-only.
