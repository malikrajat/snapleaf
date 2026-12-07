# Building Linux packages from Windows with WSL

This guide builds Snapleaf's Linux x64 packages inside WSL: AppImage, RPM, or DEB. Building in
WSL's native filesystem is important: the Windows drive (`/mnt/d/...`) can block the symlink
operations that AppImage packaging needs.

> Snapleaf is primarily a Windows application. The Linux AppImage is useful for packaging
> and evaluation, but Windows-specific features (screen capture integration, global
> hotkeys, tray behavior) may not work the same on Linux.

## 1. Open WSL

From PowerShell:

```powershell
wsl
```

If you have more than one distro, list them with `wsl -l -v` and open the Ubuntu one with
`wsl -d Ubuntu-24.04`.

Confirm you are in Ubuntu:

```bash
cat /etc/os-release
```

## 2. Install build prerequisites

```bash
sudo apt update
sudo apt install -y \
  curl ca-certificates git rsync \
  build-essential python3 pkg-config \
  libarchive-tools libfuse2t64 \
  rpm xz-utils
```

`libfuse2t64` is the Ubuntu 24.04 package name. On Ubuntu 22.04 use `libfuse2` instead.
`rpm` and `xz-utils` are needed for the RPM package target.

## 3. Install Node.js in WSL

Do **not** use the Windows `node`/`npm` through WSL interop. Install a Linux Node 22:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

Verify it is the Linux binary, not `/mnt/c/...`:

```bash
which node
which npm
node -v
npm -v
```

`node -v` must be `v22.23.4` or newer. If `which node` shows `/mnt/c/...`, put the Linux
paths first and clear the shell cache:

```bash
export PATH="/usr/bin:$PATH"
hash -r
```

## 4. Copy the project into the Linux filesystem

Use the path that matches your Windows checkout:

```bash
mkdir -p ~/projects
rsync -a \
  --exclude node_modules \
  --exclude dist \
  --exclude out \
  --exclude analysis \
  --exclude .git \
  /mnt/d/project/snapleaf/ ~/projects/snapleaf/
cd ~/projects/snapleaf
```

Do not build from `/mnt/d/project/snapleaf` directly — the Windows filesystem breaks
AppImage symlinks and is much slower.

## 5. Install dependencies and build

```bash
npm ci
```

If `npm ci` reports that the lockfile is out of sync, run `npm install` instead.

Build all three Linux formats in one command:

```bash
npm run dist:linux:all
```

Or choose a single format:

```bash
# Portable AppImage — runs on most distributions without installing
npm run dist:linux

# RPM — Fedora, RHEL, CentOS, Rocky Linux, AlmaLinux, openSUSE
npm run dist:linux:rpm

# DEB — Debian, Ubuntu, Linux Mint, Pop!_OS
npm run dist:linux:deb
```

`npm ci` installs the Linux Electron binary and the Linux `uiohook-napi` prebuild. Each
command runs the production build and then packages the app in that format.

## 6. Find the artifacts

```bash
ls -lh dist/Snapleaf-*-x86_64.AppImage dist/Snapleaf-*-x86_64.rpm dist/Snapleaf-*-amd64.deb
```

Expected (`<version>` is the value from `package.json`):

```text
dist/Snapleaf-<version>-x86_64.AppImage
dist/Snapleaf-<version>-x86_64.rpm
dist/Snapleaf-<version>-amd64.deb
```

Copy them back to the Windows checkout if you want them next to the Windows installer:

```bash
cp dist/Snapleaf-* /mnt/d/project/snapleaf/dist/
```

## 7. Optional: run it in WSL

```bash
chmod +x dist/Snapleaf-*-x86_64.AppImage
./dist/Snapleaf-*-x86_64.AppImage
```

If FUSE is unavailable:

```bash
./dist/Snapleaf-*-x86_64.AppImage --appimage-extract-and-run
```

## Troubleshooting

### `EPERM: operation not permitted, symlink ...`

You are building on `/mnt/d`. Copy the project to `~/projects/snapleaf` and build there.

### `sh: 1: electron-vite: Permission denied`

This usually means `node_modules` was copied from the Windows checkout, or it was installed
with the Windows npm. Reinstall the dependencies from inside WSL:

```bash
pwd                     # should be ~/projects/snapleaf, not /mnt/d/...
rm -rf node_modules
npm ci
```

Then verify the Linux binary has execute permission:

```bash
ls -l node_modules/.bin/electron-vite
node -v
which npm
```

If `which npm` points to `/mnt/c/...`, fix the PATH first:

```bash
export PATH="/usr/bin:$PATH"
hash -r
which node
which npm
```

Then remove `node_modules` and run `npm ci` again.

### `node` or `npm` points to `/mnt/c/...`

The Windows Node is being used. Install Node inside WSL, then run:

```bash
export PATH="/usr/bin:$PATH"
hash -r
which node
```

### Node version is too old

Snapleaf requires Node `>=22.23.4`. Reinstall the Node 22 repository above.

### `uiohook-napi` tries to compile

The package ships prebuilds and `package.json` sets `npmRebuild: false`. Confirm the
prebuilds exist:

```bash
ls node_modules/uiohook-napi/prebuilds
```

If they are missing, delete `node_modules` and run `npm ci` again.

### RPM build fails with `Need executable 'rpmbuild' to convert dir to rpm`

Install the RPM tooling:

```bash
sudo apt install -y rpm xz-utils
```

### AppImage build fails with FUSE

Install the FUSE compatibility library:

```bash
sudo apt install -y libfuse2t64   # Ubuntu 24.04
# or
sudo apt install -y libfuse2      # Ubuntu 22.04
```
