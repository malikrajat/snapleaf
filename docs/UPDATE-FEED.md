# Update feed

Snapleaf checks a JSON update feed when it starts. If the feed advertises a
newer version, the app shows an update card on Home, Gallery, and Settings, and
posts a notification. The card can:

- **download and install** the new build inside the app when the release carries a
  setup for this computer;
- **download a portable build** to the Downloads folder and reveal it when there is
  no installer;
- fall back to the release page when there is no file for this platform.

Nothing is downloaded until the user presses **Update now** or **Download**.

## Default location

```
https://api.github.com/repos/malikrajat/snapleaf/releases/latest
```

Snapleaf reads the latest published GitHub release for the project, so the
version and the files always come from the same place. The URL can be changed
under **Settings → Advanced → Application updates**. A different feed can also
be injected for testing:

```powershell
$env:SNAPLEAF_UPDATE_FEED = 'http://127.0.0.1:8123/latest.json'
```

## Manifest format

```json
{
  "version": "6.0.0",
  "releaseUrl": "https://github.com/malikrajat/snapleaf/releases/tag/v6.0.0",
  "notes": "Native Tauri 2 + Rust release with Windows Graphics Capture recording, preserved settings and library, and in-place Electron migration.",
  "publishedAt": "2026-12-15T10:00:00Z",
  "assets": [
    {
      "name": "Snapleaf_6.0.0_x64-setup.exe",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v6.0.0/Snapleaf_6.0.0_x64-setup.exe",
      "size": 301877068,
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "platform": "windows",
      "kind": "installer"
    },
    {
      "name": "Snapleaf_6.0.0_universal.dmg",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v6.0.0/Snapleaf_6.0.0_universal.dmg",
      "size": 120000000,
      "platform": "macos",
      "kind": "installer"
    },
    {
      "name": "Snapleaf_6.0.0_amd64.AppImage",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v6.0.0/Snapleaf_6.0.0_amd64.AppImage",
      "size": 98000000,
      "platform": "linux",
      "kind": "installer"
    },
    {
      "name": "Snapleaf_6.0.0_x64-portable.zip",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v6.0.0/Snapleaf_6.0.0_x64-portable.zip",
      "size": 14000000,
      "platform": "windows",
      "kind": "portable"
    }
  ]
}
```

| Field | Required | Purpose |
| --- | --- | --- |
| `version` | Yes | Version being advertised, with or without a leading `v`. |
| `releaseUrl` | No | The release page. Falls back to `downloadUrl` / the first asset. |
| `notes` | No | Markdown release notes. Headings, bullets, bold, code, and links are shown. |
| `publishedAt` | No | ISO date shown on the update card and About page. |
| `assets` | No | Per-platform files. When absent, `downloadUrl` is used as a single fallback. |
| `downloadUrl` | No | Legacy fallback: a page or file opened in the browser. |

### Asset fields

| Field | Required | Purpose |
| --- | --- | --- |
| `name` | Yes | File name, used to pick the platform and the temp path. |
| `url` / `downloadUrl` / `browser_download_url` | Yes | HTTPS download URL. |
| `size` | No | Byte count. A mismatch stops the install. |
| `sha256` / `digest` | No | Lower-case SHA-256; `sha256:` prefixes are accepted. A mismatch stops the install. |
| `platform` | No | `windows`, `macos`, or `linux`. Inferred from the name when omitted. |
| `kind` | No | `installer`, `portable`, or `other`. Inferred from the extension when omitted. |

A GitHub `releases/latest` API response is accepted as well: `tag_name`,
`html_url`, `body`, `published_at` and the `assets` array are read automatically.
A GitHub releases **list** is also accepted; Snapleaf picks the newest version.
Draft releases are ignored.

## Behaviour

- Checks run on launch when **Check for updates when Snapleaf starts** is enabled.
- A successful check is cached for six hours per feed URL, and the last answer is
  kept across launches in `update-state.json`.
- **Remind me later** suppresses the card for 24 hours.
- **Skip this version** suppresses only that version; a newer one prompts again.
- Manual checks from Settings ignore the reminder and skipped-version filters.
- The notification is posted once per version and is skipped when
  **Settings → General → Notifications** is off.
- Only `http` and `https` URLs are accepted from a manifest. In-app downloads must
  be HTTPS and from GitHub's release hosts or the manifest's own origin.
- Network failures and invalid manifests are reported in Settings after a launch
  check, but never as a pop-up. A failure does not replace an update card that is
  already showing.
- An installer is started only when it was written by Snapleaf to its own temp
  folder, so a tampered manifest cannot run an arbitrary file. Every attempt
  writes to a fresh name in that folder when the previous one still exists or
  is locked by Windows, so a retry never tries to overwrite a running setup.
- On Windows, Snapleaf elevates and starts the NSIS setup silently with
  `/S /UPDATE /R`, waits two seconds, and closes so the installer can replace
  the app and reopen it. The installer stops any running Snapleaf process
  automatically, and the Windows setup embeds the offline WebView2 runtime so
  installation never needs internet access. macOS opens the disk image; Linux
  starts the AppImage or hands a `.deb`/`.rpm` to the desktop installer.
- After the version changes, the first launch shows a **What's New** card built
  from the feed or the bundled `CHANGELOG.md`.

## Publishing a release

1. Build the installers and portable files.
2. Compute a SHA-256 for each file if you are also maintaining a hand-written
   manifest.
3. Publish a GitHub release and attach the files. The default feed reads the
   latest non-draft, non-prerelease release automatically; no extra `latest.json`
   upload is needed.
4. Keep the release version higher than the installed `package.json` version.
5. Add the matching `## [x.y.z]` section to `CHANGELOG.md`; it ships with the app
   and is the offline fallback for What's New.

The feed carries no analytics or identifiers beyond what the host already
receives for any HTTP request.
