# Microsoft Store signing and Windows packaging

Snapleaf builds four Windows formats: **EXE setup**, **MSI**, **portable ZIP**
and **Microsoft Store MSIX**. `npm run dist:win` builds all four; individual
commands are `dist:exe`, `dist:msi`, `dist:portable` and `dist:msix`.

For direct testing without a certificate:

- **EXE setup** (`dist:exe`) — run the generated setup file; SmartScreen may
  show a warning because it is unsigned, but no certificate is required.
- **MSI** (`dist:msi`) — run the `.msi` or `msiexec /i`; no certificate is
  required.
- **Portable ZIP** (`dist:portable`) — extract and run `Snapleaf.exe`; no
  installation and no certificate.

The **MSIX** Store submission package from `npm run dist:msix` is uploaded
**unsigned**:

- Microsoft Store re-signs accepted MSIX packages with a Microsoft certificate
  during certification.
- You do not need a code-signing certificate, PFX, HSM or cloud signer for
  Store submission.
- The Store signature replaces any local signature after approval.

See [MICROSOFT-STORE.md](MICROSOFT-STORE.md) for identity, listing metadata,
capabilities justification, website and developer details. The rest of the
package identity and local-sideload sections below apply to MSIX.

## Package identity before signing

`Identity/Name`, `Identity/Publisher` and `Properties/PublisherDisplayName`
must match the reserved product's values in **Partner Center → Product
management → Product identity**. They are configured in
`src-tauri/msix/msix.config.json` or through:

```text
SNAPLEAF_MSIX_IDENTITY_NAME
SNAPLEAF_MSIX_PUBLISHER
SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME
```

The package manifest also declares:

- `runFullTrust` — required for the full-trust Win32 desktop host.
- `unvirtualizedResources` — keeps `%APPDATA%\Snapleaf`, HKCU Run and the
  Print Screen setting compatible with existing Windows installs. Paste the
  justification from `store/listing.json` into the Store submission options.

## Local sideload testing only

The output of `npm run dist:msix` is unsigned for Store submission. To install
a locally built MSIX outside the Store you need a development certificate whose
subject matches `Identity/Publisher`, and its root must be trusted on the test
machine. Otherwise Windows App Installer reports `0x800B010A` (“The root
certificate and all immediate certificates of the signature in the app package
must be verified”) or shows **Publisher: Unknown**.

The easiest path is the development helper:

```powershell
npm run msix:dev
```

It auto-elevates once, creates/reuses a certificate with the manifest publisher
subject (`CN=Rajat Malik` by default), trusts the public certificate in
`Cert:\LocalMachine\Root` and `Cert:\LocalMachine\TrustedPeople`, signs the
MSIX with SignTool, removes any previous local package and installs it with
`Add-AppxPackage`. Use `powershell -File scripts/dev-msix.ps1 -SkipBuild` to
skip the Cargo build, or `-NoInstall` to sign only. See
[MICROSOFT-STORE.md](MICROSOFT-STORE.md#local-testing-fix-0x800b010a--publisher-unknown).

Manual equivalent:

```powershell
# Create a development certificate whose subject matches the manifest publisher
$certificate = New-SelfSignedCertificate `
  -Type CodeSigningCert `
  -Subject 'CN=Rajat Malik' `
  -KeyUsage DigitalSignature `
  -FriendlyName 'Snapleaf MSIX development' `
  -CertStoreLocation Cert:\CurrentUser\My
$certificate | Format-List Subject, Thumbprint, NotAfter

# Build and sign the package for local testing
$env:SNAPLEAF_MSIX_THUMBPRINT = $certificate.Thumbprint
npm run dist:msix

# Trust the certificate (administrator) then install
Export-Certificate -Cert $certificate -FilePath .\snapleaf-dev.cer
Import-Certificate -FilePath .\snapleaf-dev.cer -CertStoreLocation Cert:\LocalMachine\Root
Import-Certificate -FilePath .\snapleaf-dev.cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople
Add-AppxPackage .\src-tauri\target\msix\Snapleaf_6.0.0.0_x64.msix
```

The build script also accepts a PFX for local testing:

```powershell
$env:SNAPLEAF_MSIX_PFX = 'C:\path\to\certificate.pfx'
$env:SNAPLEAF_MSIX_PFX_PASSWORD = 'password'
npm run dist:msix
```

The PFX or certificate subject must match `Identity/Publisher` in the manifest.
Do not commit certificates or passwords. Use a timestamp URL only for CA-issued
certificates (`SNAPLEAF_MSIX_TIMESTAMP_URL`); local self-signed certificates do
not need one.

## Signing in CI

The Windows job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)
builds all Windows packages: EXE (NSIS), MSI (WiX), MSIX and portable ZIP.
Optional secrets supply Partner Center product identity for MSIX without
committing values:

- `SNAPLEAF_MSIX_IDENTITY_NAME`
- `SNAPLEAF_MSIX_PUBLISHER`
- `SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME`

The job uploads the packages and `msix-build.json` as the
`snapleaf-windows-x64` artifact. Microsoft Store performs MSIX signing after
certification; no certificate secret is needed for Store submission. EXE/MSI
outputs are currently unsigned and intended for direct testing; add an
Authenticode certificate or cloud signCommand later if you want to distribute
them outside the Store without SmartScreen warnings.

## Verifying packages before uploading

```powershell
Get-Content .\src-tauri\target\msix\msix-build.json
Get-FileHash .\src-tauri\target\msix\Snapleaf_6.0.0.0_x64.msix -Algorithm SHA256
Get-FileHash .\src-tauri\target\release\bundle\nsis\Snapleaf_6.0.0_x64-setup.exe -Algorithm SHA256
Get-FileHash .\src-tauri\target\release\bundle\msi\*.msi -Algorithm SHA256
Get-FileHash .\src-tauri\target\release\bundle\portable\*.zip -Algorithm SHA256

# Inspect manifest identity and package layout
& "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.0.26100.0\x64\makeappx.exe" `
  unpack /p .\src-tauri\target\msix\Snapleaf_6.0.0.0_x64.msix `
  /d .\src-tauri\target\msix\inspect /o
Get-Content .\src-tauri\target\msix\inspect\AppxManifest.xml
```

Confirm:

- `Identity Name`, `Identity Publisher` and `PublisherDisplayName` match
  Partner Center exactly (including case, spaces and punctuation).
- `Version` uses four parts with revision `0` (for example `6.0.0.0`) and is
  higher than any previously submitted Store package.
- `Properties/DisplayName` is `Snapleaf`.
- The package contains `Snapleaf.exe`, `Assets/`, `CHANGELOG.md`,
  `ocr-windows.ps1`, `icon.png` and `icon.ico`.
- The local build is unsigned (`signed: false` in `msix-build.json`) for Store
  upload. That is expected.

## Standalone binaries outside the Store

EXE, MSI and portable ZIP builds work without a certificate for local testing
and direct installation; Windows may show a SmartScreen warning because they
are unsigned. Before wide public distribution outside the Store, sign the EXE
and MSI with a CA-issued or cloud code-signing certificate and publish their
SHA-256. The portable ZIP itself is not Authenticode-signed; publish its
checksum and consider signing `Snapleaf.exe` before zipping if needed.
Self-signed certificates are for local testing only. macOS and Linux builds
remain unsigned; publish their checksums and follow the platform's normal
Gatekeeper/package-signing process.
