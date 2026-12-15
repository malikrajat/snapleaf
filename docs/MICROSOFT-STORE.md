# Microsoft Store (MSIX) publishing

Snapleaf publishes a **Microsoft Store MSIX package** alongside direct
Windows formats: **EXE setup**, **MSI** and **portable ZIP**. `npm run dist:win`
builds all four; `npm run dist:msix` builds only the Store MSIX.

For local testing before Store publication, the EXE, MSI and portable ZIP can
be used immediately without any certificate (see
[other Windows formats](#other-windows-formats-for-local-testing)).


## Product, developer and website metadata

| Field | Value / location |
| --- | --- |
| App name | `Snapleaf` |
| Publisher display name | `Rajat Malik` |
| Developer / creator | Rajat Malik, Gurgaon, Haryana, India |
| Developer portfolio | <https://rajatmalik.dev/> |
| Developer email | <contact@rajatmalik.dev> |
| App website | <https://snapleaf.rajatmalik.dev/> |
| Source repository | <https://github.com/malikrajat/snapleaf> |
| Support | <https://github.com/malikrajat/snapleaf/issues> |
| Privacy policy | <https://github.com/malikrajat/snapleaf/blob/main/docs/PRIVACY.md> |
| Copyright / license | Copyright © 2024-2026 Rajat Malik, MIT |
| GitHub / LinkedIn | <https://github.com/malikrajat> / <https://www.linkedin.com/in/errajatmalik/> |

These values are kept in:

- `package.json` — `author`, `publisher`, `homepage`, `repository`, `bugs`, `license`.
- `src-tauri/tauri.conf.json` — `productName`, `identifier`, `bundle.publisher`,
  `bundle.copyright`, `bundle.homepage`, descriptions.
- `src-tauri/msix/msix.config.json` — MSIX identity, publisher display name and
  developer/website metadata.
- `store/listing.json` — complete Partner Center listing, developer details,
  website, support, privacy policy, age rating, system requirements and
  restricted-capability justifications.
- In-app **Settings → Developer / About** — Rajat Malik profile, portfolio,
  contact, LinkedIn, GitHub and app website links.

The MSIX manifest itself has `Identity Publisher="CN=Rajat Malik"` and
`Properties PublisherDisplayName="Rajat Malik"`. Website, support and privacy
links are Store listing properties (Partner Center → Store listings → Properties),
not fields in `AppxManifest.xml`.

## Package configuration

| Item | Where it is configured |
| --- | --- |
| Package identity (`Identity/Name`, `Identity/Publisher`) | [`src-tauri/msix/msix.config.json`](../src-tauri/msix/msix.config.json) or `SNAPLEAF_MSIX_IDENTITY_NAME` / `SNAPLEAF_MSIX_PUBLISHER` |
| Publisher display name | `identity.publisherDisplayName` or `SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME` |
| Package version | `package.json` version converted to `Major.Minor.Patch.0`; override with `SNAPLEAF_MSIX_VERSION` |
| Manifest template | [`src-tauri/msix/AppxManifest.xml.template`](../src-tauri/msix/AppxManifest.xml.template) |
| Tile / Store / splash assets | [`src-tauri/msix/Assets`](../src-tauri/msix/Assets) |
| Store listing metadata | [`store/listing.json`](../store/listing.json) |
| Target device family | `Windows.Desktop`, minimum `10.0.17763.0` (Windows 10 1809) |
| Execution alias | `Snapleaf.exe` |
| Capabilities | `runFullTrust`, `unvirtualizedResources` |

The manifest is generated into the staged package by
[`scripts/build-msix.ps1`](../scripts/build-msix.ps1). `MakeAppx.exe` from the
Windows 10/11 SDK validates and packs it.

### Before the first Store submission

1. In Partner Center, reserve the app name **Snapleaf** and open
   **Product management → Product identity**.
2. Copy the three values exactly (case, spaces and punctuation matter):
   - `Package/Identity/Name` → `identity.name` (or `SNAPLEAF_MSIX_IDENTITY_NAME`)
   - `Package/Identity/Publisher` → `identity.publisher` (or `SNAPLEAF_MSIX_PUBLISHER`)
   - `Package/Identity/PublisherDisplayName` → `identity.publisherDisplayName`
     (or `SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME`)
3. Update `src-tauri/msix/msix.config.json` or set the environment variables
   for the build. The defaults (`RajatMalik.Snapleaf` / `CN=Rajat Malik` /
   `Rajat Malik`) produce a valid local/sideload package but will not match a
   Partner Center reservation until replaced.

## Building

```powershell
# All Windows formats: EXE setup + MSI + MSIX + portable ZIP
npm run dist:win
npm run build

# Individual formats
npm run dist:exe        # EXE setup in target/release/bundle/nsis/
npm run dist:msi        # MSI in target/release/bundle/msi/
npm run dist:msix       # Store MSIX in target/msix/
npm run dist:portable   # portable ZIP in target/release/bundle/portable/

# MSIX-only aliases / repack
npm run tauri:msix
npm run msix:pack
```

The script:

1. Runs `tauri build --no-bundle` to build `src-tauri/target/release/snapleaf.exe`.
2. Stages `Snapleaf.exe`, `Assets/` and every `bundle.resources` file from
   `tauri.conf.json` (`CHANGELOG.md`, `icon.ico`, `icon.png`,
   `ocr-windows.ps1`).
3. Generates `AppxManifest.xml` from the template and config.
4. Packs `src-tauri/target/msix/Snapleaf_<version>.0_x64.msix` with MakeAppx.
5. Writes `src-tauri/target/msix/msix-build.json` with the version, identity,
   developer/website metadata, SHA-256 and byte size for the release record.

Optional architecture build (requires the Rust arm64 target/toolchain):

```powershell
powershell -File scripts/build-msix.ps1 -Architecture arm64
```

The build script supports optional local-sideload signing through
`-CertificateThumbprint` (`SNAPLEAF_MSIX_THUMBPRINT`) or `-CertificatePath` +
`-CertificatePassword` (`SNAPLEAF_MSIX_PFX`, `SNAPLEAF_MSIX_PFX_PASSWORD`).
The certificate subject must match the manifest `Publisher`. A timestamp URL is
only used when `-TimestampUrl` / `SNAPLEAF_MSIX_TIMESTAMP_URL` is set; local
self-signed certificates do not need a timestamp server.

### Local testing: fix `0x800B010A` / “Publisher: Unknown”

The `.msix` produced by `npm run dist:msix` is **unsigned** for Store
submission. Windows App Installer rejects an unsigned package or a self-signed
package whose root is not trusted with:

```text
0x800B010A — The root certificate and all immediate certificates of the
signature in the app package must be verified
```

or shows **Publisher: Unknown**. This is expected for the Store upload package;
it is not a package-build failure.

For local testing, run the development install helper from a normal PowerShell:

```powershell
npm run msix:dev
```

The script auto-elevates once (UAC), then:

1. Reads `Identity/Publisher` from `src-tauri/msix/msix.config.json` (default
   `CN=Rajat Malik`).
2. Creates or reuses a code-signing certificate in `Cert:\CurrentUser\My` whose
   subject matches that publisher exactly.
3. Exports its public `.cer` to `src-tauri\target\msix\dev-cert\` and trusts it
   in `Cert:\LocalMachine\Root` and `Cert:\LocalMachine\TrustedPeople`.
4. Builds and signs the MSIX with `SignTool` using that certificate.
5. Closes any running `Snapleaf` process, removes the previous local package,
   runs `Add-AppxPackage`, and registers the new development package.

Useful script options (direct PowerShell invocation):

```powershell
powershell -File scripts/dev-msix.ps1 -SkipBuild       # reuse built release exe
powershell -File scripts/dev-msix.ps1 -SkipBuild -Launch
powershell -File scripts/dev-msix.ps1 -NoInstall       # sign only
```

Troubleshooting:

- **`0x800B010A` / untrusted chain** — the certificate is not trusted or was
  created for a different subject than the manifest `Publisher`. Re-run
  `npm run msix:dev`; it trusts the matching certificate in the machine stores.
- **`Publisher: Unknown` on the install dialog** — the package is unsigned or
  signed by an untrusted certificate. Confirm `signed: true` and
  `publisher: CN=Rajat Malik` in `src-tauri/target/msix/msix-build.json`.
- **“package already installed” / same version** — the script removes the
  existing local package before installing. You can also run:
  `Get-AppxPackage -Name RajatMalik.Snapleaf | Remove-AppxPackage`
- **“Package is not signed”** — run without `-SkipBuild` once, or pass
  `-CertificateThumbprint` to `scripts/build-msix.ps1`; the unsigned
  `dist:msix` package is intentionally for Store upload only.
- **App Launch fails on a clean Windows 10 VM** — install Microsoft Edge
  WebView2 Runtime; Windows 11 includes it.

The development certificate and signature are for **local testing only**.
Never upload a locally signed package to Partner Center; Microsoft Store
re-signs the unsigned `dist:msix` package after certification. `msix:dev`
overwrites `src-tauri/target/msix/Snapleaf_6.0.0.0_x64.msix` with the
dev-signed copy; run `npm run msix:pack` or `npm run dist:msix` again before
uploading to restore the clean unsigned Store package.

To clean up local testing artifacts later:

```powershell
Get-AppxPackage -Name RajatMalik.Snapleaf | Remove-AppxPackage

# Use the certificate thumbprint printed by npm run msix:dev
Remove-Item Cert:\LocalMachine\Root\<thumbprint>
Remove-Item Cert:\LocalMachine\TrustedPeople\<thumbprint>
Remove-Item Cert:\CurrentUser\My\<thumbprint>
```

### Other Windows formats for local testing

Before publishing to Microsoft Store, use the direct formats for testing or
sharing without a certificate:

| Format | Build command | Output | Local use |
| --- | --- | --- | --- |
| EXE setup | `npm run dist:exe` | `src-tauri/target/release/bundle/nsis/Snapleaf_6.0.0_x64-setup.exe` | Double-click or run `setup.exe /S`. Includes offline WebView2, stops running Snapleaf automatically and removes legacy Electron installs. |
| MSI | `npm run dist:msi` | `src-tauri/target/release/bundle/msi/Snapleaf_6.0.0_x64_en-US.msi` | Double-click or `msiexec /i Snapleaf_6.0.0_x64_en-US.msi`. Per-machine WiX installer with stable upgrade code and offline WebView2. |
| Portable ZIP | `npm run dist:portable` | `src-tauri/target/release/bundle/portable/Snapleaf_6.0.0_x64-portable.zip` | Extract and run `Snapleaf.exe`; no installation, no certificate. |
| MSIX | `npm run dist:msix` | `src-tauri/target/msix/Snapleaf_6.0.0.0_x64.msix` | Upload to Partner Center. For local install use `npm run msix:dev`. |

EXE, MSI and portable builds are unsigned for local use, so Windows SmartScreen
may show **Windows protected your PC** on a downloaded file; no developer
certificate is needed to install/run them. The EXE and MSI embed the offline
WebView2 runtime; the portable ZIP uses the system WebView2 Runtime.

### Store signing

Microsoft Store re-signs MSIX packages with a Microsoft certificate after
certification. You do **not** need a code-signing certificate or PFX for a
Store submission. Upload the unsigned `.msix` produced by `npm run dist:msix`.
See [CODE-SIGNING.md](CODE-SIGNING.md) for local sideload testing.

## Package versioning

MSIX versions have four parts: `Major.Minor.Build.Revision`.

- `package.json` `6.0.0` becomes `6.0.0.0`.
- Each part must be between 0 and 65535 and the major part cannot be 0.
- The fourth part (Revision) must stay `0` for Store packages; Store reserves it.
- Every Store submission needs a higher package version than the previous one.
  Bump `package.json` with `npm run version:bump -- 6.0.1` before building the
  next package.

## Assets

The package includes:

| File | Size | Use |
| --- | --- | --- |
| `Assets/StoreLogo.png` | 50×50 | Store listing logo |
| `Assets/Square44x44Logo.png` | 44×44 | App list / taskbar |
| `Assets/Square150x150Logo.png` | 150×150 | Start tile |
| `Assets/Square310x310Logo.png` | 310×310 | Large tile |
| `Assets/Wide310x150Logo.png` | 310×150 | Wide tile |
| `Assets/SplashScreen.png` | 620×300 | Splash screen |

Store screenshots are uploaded in Partner Center, not embedded in the MSIX.
Use real current-build 1366×768-or-larger PNGs; suggested shots are listed in
`store/listing.json` under `screenshots.suggested`.

## Capabilities and Store approval

The manifest declares two restricted capabilities. In Partner Center →
**Submission options → Restricted capabilities**, paste/adapt the
justification from `store/listing.json`
(`submissionOptions.restrictedCapabilitiesJustification`):

- **`runFullTrust`** — Native Win32 desktop studio: screen capture, global
  hotkeys, tray, Windows Graphics Capture recording, WASAPI audio, printing,
  offline Windows OCR and file save dialogs.
- **`unvirtualizedResources`** — Preserves `%APPDATA%\Snapleaf` captures,
  recordings, settings and library from previous classic Win32 releases and
  keeps HKCU Run / Print Screen / app registry keys visible to Windows. No
  system files or HKLM keys are modified.

The manifest sets `desktop6:FileSystemWriteVirtualization` and
`desktop6:RegistryWriteVirtualization` to `disabled` alongside the capability.
Without them, MSIX redirects new files/registry writes into a package-private
location, which would split existing user data and hide the login startup and
Print Screen keys from Windows.

### Store readiness checklist

- [ ] Replace the three Product identity values from Partner Center before
      building the submission package.
- [ ] Confirm website (`https://snapleaf.rajatmalik.dev/`), support URL,
      privacy policy URL and developer/contact details in the listing.
- [ ] Upload the unsigned `.msix` plus `msix-build.json` metadata.
- [ ] Paste restricted-capability justifications for `runFullTrust` and
      `unvirtualizedResources`.
- [ ] Provide real current-build screenshots (1366×768+ PNG).
- [ ] Complete the age-rating questionnaire: no violence, sexual content,
      profanity, drugs, gambling, alcohol, tobacco, online interaction or
      user-generated content (Store builds contain no ads, purchases or online
      services) → expected Everyone / 3+.
- [ ] Test account: none required; no sign-in or network service is needed for
      capture, annotation, OCR, recording, GIF export or Gallery.
- [ ] Run the Windows App Certification Kit on a clean test account/device.

## WebView2

The MSIX uses the shared system Evergreen WebView2 Runtime that ships with
Windows 11 and is delivered by Windows Update on Windows 10. No bootstrapper
or installer download runs at install time.

## Store listing setup

Use [`store/listing.json`](../store/listing.json) as the source for Partner
Center:

- **App name:** Snapleaf
- **Publisher display name:** Rajat Malik
- **Developer / creator:** Rajat Malik — <https://rajatmalik.dev/>
- **Short description / description / features / keywords:** copy from the JSON.
- **Category:** Multimedia design → Photo & video production.
- **Pricing:** Free, public, all markets.
- **Website:** <https://snapleaf.rajatmalik.dev/>
- **Support:** <https://github.com/malikrajat/snapleaf/issues> ·
  <contact@rajatmalik.dev>
- **Privacy policy:** <https://github.com/malikrajat/snapleaf/blob/main/docs/PRIVACY.md>
- **Copyright / license:** Copyright © 2024-2026 Rajat Malik, MIT.
- **Age rating:** expected Everyone / 3+.
- **Test account:** none required.
- **Screenshots:** real 1366×768+ PNGs of the current 6.0 build (Home, capture
  overlay, studio editor, recording dock, live annotation, Gallery, Settings).

## Store update behavior

A Store-installed MSIX does not use the GitHub update feed. When Snapleaf
detects package identity (`GetCurrentPackageFullName`), it skips the feed and
shows **"Updates are delivered automatically by Microsoft Store"** in Settings;
update checks make no network request. Standalone non-packaged development
builds can still use the optional feed described in [UPDATE-FEED.md](UPDATE-FEED.md).

Login startup in the packaged build points the `tools.snapleaf.app` Run value at
the stable `Snapleaf.exe` AppExecutionAlias instead of the versioned WindowsApps
install folder, so login startup keeps working after Store updates.

## Migrating existing Electron/classic users

An MSIX is a separate installation from the old Electron/classic desktop
build. Existing users moving to the Store version should uninstall the old
build first (or remove its Start-menu entry) to avoid two copies. Their
`%APPDATA%\Snapleaf` captures, recordings, settings, library, logs and update
state are preserved, and the MSIX manifest's unvirtualized resources keep using
that same folder.

## Verification checklist

```powershell
# 1. Build and inspect package metadata
npm run dist:msix
Get-Content src-tauri\target\msix\msix-build.json

# 2. Inspect the package contents / manifest
& "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.0.26100.0\x64\makeappx.exe" unpack /p src-tauri\target\msix\Snapleaf_6.0.0.0_x64.msix /d src-tauri\target\msix\inspect /o
Get-Content src-tauri\target\msix\inspect\AppxManifest.xml

# 3. Run the Windows App Certification Kit on a clean test account/device
#    (optional local sideload requires a trusted dev certificate matching Publisher)
```

The CI workflow builds all Windows packages on `windows-latest`, uploads them
as `snapleaf-windows-x64`, and attaches the EXE, MSI, MSIX and portable ZIP to
a `v*` GitHub release. Partner Center upload uses the `.msix` file.
