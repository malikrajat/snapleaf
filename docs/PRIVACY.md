# Privacy and security

## Default posture

Snapleaf is local-first. It contains no analytics, advertising SDKs, account system, or
vendor cloud client. Screenshots, recordings, settings and logs stay under
`%APPDATA%\Snapleaf` unless you explicitly copy or save them.

## What leaves the computer

Nothing for screenshots, recordings, OCR or live annotation. The only outbound network
requests are update checks and an update download you explicitly start:

- `https://api.github.com/repos/malikrajat/snapleaf/releases/latest` by default.
- The configured HTTPS feed URL if you change it in Settings.
- A release asset URL on GitHub or the manifest's host when you press **Update now** or
  **Download**.

There is no upload server, share link, account, telemetry, or image proxy in this build.

## Telemetry

There is none. Snapleaf does not send usage events, image URLs, OCR text or diagnostics
anywhere. Copying diagnostics writes a local text report to the clipboard.

## Logs

`%APPDATA%\Snapleaf\logs\snapleaf.log` records local startup, capture, save, recording and
update events, including file paths. It is not uploaded. Delete it or use
**Settings → Advanced → Logs** to inspect the folder.

## Live annotation and magnifier

Opening live annotation does **not** read the screen. Only these actions read it:

- **Save** and **Copy** read the display that owns the toolbar once.
- **Eyedropper** reads the display once to sample a single pixel.
- The **magnifier** asks the native capture service for a small crop only while that tool
  is selected. It is never recorded.
- The **spotlight** asks Windows for the active application window's rectangle
  (position and size) only. It does not read the window title, contents or pixels.

## Clipboard

Copy uses the native clipboard. The app writes a PNG image when you copy an image and
plain text when you copy diagnostics or OCR text. It does not read your clipboard unless a
future paste feature is explicitly used.

## Network permissions

- Screenshot capture, OCR and recording do not use the network.
- Update checks use the Rust HTTP client and honor the system/none/manual proxy setting.
- WebView2 loads only the bundled renderer and the `snapleaf.localhost` custom protocol in
  the packaged app. The dev build also loads the local Vite server.
- Native notifications are sent from the Rust host, not from web content.

## Hardening ideas

- Microsoft Store MSIX packages are re-signed by the Store; classic installers
  should be Authenticode-signed before public distribution.
- Keep the default HTTPS update feed; a manual proxy should terminate TLS itself.
- Use the provided uninstaller's optional “delete app data” checkbox to remove
  `%APPDATA%\Snapleaf` when handing the machine to someone else.
