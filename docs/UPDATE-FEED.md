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
under **Settings → Advanced → Application updates**. Packaged builds require an
HTTPS feed. A local loopback HTTP feed can be injected for development/testing
only (the environment override is ignored when packaged):

```powershell
$env:SNAPLEAF_UPDATE_FEED = 'http://127.0.0.1:8123/latest.json'
```

## Manifest format

```json
{
  "version": "8.0.0",
  "releaseUrl": "https://github.com/malikrajat/snapleaf/releases/tag/v8.0.0",
  "notes": "Major release: editor/capture/recording workflow, localization, security and release tooling.",
  "publishedAt": "2026-12-26T10:00:00Z",
  "assets": [
    {
      "name": "Snapleaf-8.0.0-Setup.exe",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v8.0.0/Snapleaf-8.0.0-Setup.exe",
      "size": 87000000,
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "platform": "windows",
      "kind": "installer"
    },
    {
      "name": "Snapleaf-8.0.0-universal.dmg",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v8.0.0/Snapleaf-8.0.0-universal.dmg",
      "size": 120000000,
      "platform": "macos",
      "kind": "installer"
    },
    {
      "name": "Snapleaf-8.0.0-x86_64.AppImage",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v8.0.0/Snapleaf-8.0.0-x86_64.AppImage",
      "size": 98000000,
      "platform": "linux",
      "kind": "installer"
    },
    {
      "name": "Snapleaf-8.0.0-win-x64.zip",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v8.0.0/Snapleaf-8.0.0-win-x64.zip",
      "size": 93000000,
      "platform": "windows",
      "kind": "portable"
    }
  ],
  "deltas": [
    {
      "fromVersion": "7.2.0",
      "url": "https://github.com/malikrajat/snapleaf/releases/download/v8.0.0/Snapleaf-7.2.0-to-8.0.0.sdelta",
      "sha256": "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      "size": 4200000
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
| `deltas` | No | Optional `block-delta-v1` patches. When the previous installer is cached (`update-cache`), Snapleaf downloads the small patch, verifies its SHA-256, reconstructs the installer and checks the installer's full SHA-256; otherwise it falls back to the full download. Generate patches with `node scripts/make-delta.mjs old.exe new.exe out.sdelta`. |

### Asset fields

| Field | Required | Purpose |
| --- | --- | --- |
| `name` | Yes | File name, used to pick the platform and the temp path. |
| `url` / `downloadUrl` / `browser_download_url` | Yes | HTTPS download URL. |
| `size` | No | Byte count. A mismatch stops the install. |
| `sha256` / `digest` | Required for in-app install | Lower-case SHA-256; `sha256:` prefixes are accepted. A mismatch — or a missing digest when launching an installer — stops the install. |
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
- Packaged builds require an HTTPS manifest feed (plain HTTP is limited to a
  loopback dev/test server; in development, same-origin loopback HTTP asset/delta
  URLs are also accepted for integration tests). In-app downloads must be HTTPS
  in packaged builds and from GitHub's release hosts, `rajatmalik.dev`, or the
  manifest's own HTTPS origin. URLs
  with credentials are rejected.
- Network failures and invalid manifests are reported in Settings after a launch
  check, but never as a pop-up. A failure does not replace an update card that is
  already showing.
- An installer is started only when the manifest provides a SHA-256 digest, the
  downloaded bytes match it (re-checked immediately before launch), the file was
  created exclusively by Snapleaf inside its own temp update folder, is not a
  symlink, and has an allowed installer extension for the platform. Downloads are
  capped at 1 GB.
- On Windows, Snapleaf starts the NSIS `.exe` setup (or hands `.msi` to the OS)
  and closes after two seconds so the installer can replace the app. macOS opens
  `.dmg`/`.pkg`; Linux starts `.AppImage` or hands `.deb`/`.rpm` to the desktop
  installer. Other file types are rejected.
- After the version changes, the first launch shows a **What's New** card built
  from the feed or the bundled `CHANGELOG.md`.

## Publishing a release

1. Build the installers and portable files and sign them with the company
   certificate.
2. Compute a SHA-256 for each file and include it in every hand-written manifest
   (required for in-app installer execution).
3. Publish a GitHub release and attach the files. The default feed reads the
   latest non-draft, non-prerelease release automatically; no extra `latest.json`
   upload is needed.
4. Keep the release version higher than the installed `package.json` version.
5. Add the matching `## [x.y.z]` section to `CHANGELOG.md`; it ships with the app
   and is the offline fallback for What's New.

The feed carries no analytics or identifiers beyond what the host already
receives for any HTTP request.
