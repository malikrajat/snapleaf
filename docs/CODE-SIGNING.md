# Code signing and Windows SmartScreen

Snapleaf's Windows binaries are currently **unsigned**. A fresh download can therefore
show:

> Windows protected your PC
> Microsoft Defender SmartScreen prevented an unrecognized app from starting.

That dialog is about the **Authenticode signature and download reputation**, not about
Tauri and not about a virus scan. The same unsigned Electron build could open without it
when it was built and launched locally: a locally built file has no Mark-of-the-Web, while
a downloaded file does, and SmartScreen reputation is tied to the exact file hash.

## Installing the current unsigned build

Only do this for a setup you built yourself or downloaded from the official release page.

1. Click **More info**.
2. Check the file name.
3. Click **Run anyway**.
4. Compare the SHA-256 with the release notes:

```powershell
Get-FileHash .\Snapleaf_6.0.0_x64-setup.exe -Algorithm SHA256
```

The UAC prompt still says **Unknown publisher** because there is no certificate. The
publisher, copyright and product metadata in Add/Remove Programs are set correctly; they
are not a substitute for a signature.

Do not disable SmartScreen globally and do not run `Set-MpPreference` changes to bypass
the warning.

## What each signing option changes

| Option | What Windows shows | Notes |
| --- | --- | --- |
| Nothing (today) | Yellow shield, _Unknown publisher_, SmartScreen on a fresh download | The current unsigned build |
| Self-signed certificate | _Unknown publisher_ on other machines | Only trusted where its root is installed. Useful for testing the pipeline, never for public downloads |
| OV certificate | Blue shield with the verified publisher name | Reputation still starts at zero, so SmartScreen can interrupt early downloads. Private key must be on a FIPS 140-2 Level 2 token or cloud HSM |
| EV certificate | Blue shield with the verified publisher name, generally no SmartScreen interruption | Microsoft grants instant reputation. More expensive and also token/HSM based |
| Azure Trusted Signing | Blue shield with the verified publisher name | Microsoft's cloud signer, short-lived certificates, no hardware token. Identity verification is required |

The certificate must be issued in the name users should see. Timestamp every signature:
without a timestamp, installers stop validating when the certificate expires.

## Wiring a local certificate

Import the certificate and private key into the Windows certificate store, then read its
SHA-1 thumbprint:

```powershell
Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
  Format-List Subject, Thumbprint, NotAfter
```

Add the thumbprint to `src-tauri/tauri.conf.json`:

```json
"bundle": {
  "windows": {
    "certificateThumbprint": "AB12...9F",
    "digestAlgorithm": "sha256",
    "timestampUrl": "http://timestamp.digicert.com",
    "tsp": true
  }
}
```

Then rebuild:

```powershell
npm run dist:win
```

Tauri signs the app binary and the NSIS setup. The custom NSIS template in
`src-tauri/nsis/installer.nsi` is compatible with Tauri's signing step; do not disable it
to work around a signing error.

## Wiring a cloud signer

Cloud signers perform their own timestamping. Tauri accepts a custom command and replaces
`%1` with each binary it bundles:

```json
"bundle": {
  "windows": {
    "digestAlgorithm": "sha256",
    "signCommand": {
      "cmd": "trusted-signing-cli",
      "args": [
        "-e", "https://weu.codesigning.azure.net",
        "-a", "<account>",
        "-c", "<profile>",
        "-d", "Snapleaf",
        "%1"
      ]
    }
  }
}
```

Keep credentials in the environment (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`,
`AZURE_CLIENT_SECRET`) or CI secrets, never in the repository. For a one-off CI run, Tauri
merges a JSON overlay from `TAURI_CONFIG`:

```powershell
$env:TAURI_CONFIG = '{"bundle":{"windows":{"signCommand":"trusted-signing-cli ... %1"}}}'
npm run dist:win
```

## Signing in CI

The Windows job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) reads two
optional repository secrets:

- `WINDOWS_CERTIFICATE_BASE64` — a password-protected `.pfx` encoded as base64
- `WINDOWS_CERTIFICATE_PASSWORD` — the `.pfx` password

When the certificate secret is present, the job imports it into the runner's certificate
store, merges `certificateThumbprint`, `digestAlgorithm`, `timestampUrl` and `tsp` into the
Tauri build through `TAURI_CONFIG`, and then fails if either the app or the setup is not
validly signed. When the secret is absent, the job builds the same unsigned installer as
before; this is why forks and local builds keep working without a certificate.

A certificate that cannot be exported as a `.pfx` (an EV token or a cloud HSM) should use
the `signCommand` route instead; keep its credentials in CI secrets and add the command
through the same `TAURI_CONFIG` overlay. The CI job never stores certificate material in
the repository.

## Verifying a build before publishing

```powershell
Get-AuthenticodeSignature .\Snapleaf_6.0.0_x64-setup.exe |
  Format-List Status, StatusMessage, SignerCertificate

signtool verify /pa /v .\Snapleaf_6.0.0_x64-setup.exe

(Get-Item .\Snapleaf_6.0.0_x64-setup.exe).VersionInfo |
  Format-List CompanyName, ProductName, FileVersion, LegalCopyright
```

`Status` must be `Valid`; `NotSigned` or `HashMismatch` means the build must not be
published. Check both `snapleaf.exe` and the NSIS setup: they are separate files and one
being signed does not prove the other is.

## macOS and Linux

macOS builds are unsigned and not notarized; Gatekeeper will block a downloaded `.app`
until the user allows it in **System Settings → Privacy & Security**. Removing the
quarantine flag is only appropriate for a file whose checksum has been verified:

```bash
shasum -a 256 ~/Downloads/Snapleaf_6.0.0_universal.dmg
xattr -dr com.apple.quarantine /Applications/Snapleaf.app
```

Linux AppImage/DEB/RPM builds are not signed. Publish a SHA-256 for every artifact and let
users verify it before installing.

## Current release status

The 6.0.0 setup is unsigned:

```text
Get-AuthenticodeSignature Snapleaf_6.0.0_x64-setup.exe
Status: NotSigned
```

This is a known release limitation, not a Tauri defect. Until a certificate or cloud
signing identity is configured, the SmartScreen warning will remain for new downloads.
