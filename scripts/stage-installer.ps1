# Copies the newest NSIS setup out of the low-integrity workspace.
#
# Application-control systems can give D:\project\snapleaf a Low mandatory
# integrity label. Files built there inherit that label, and an NSIS setup run
# at Low integrity cannot write its extraction files under %TEMP%, which is a
# Medium-integrity folder. The result is:
#
#   NSIS Error
#   Error writing temporary file. Make sure your temp folder is valid.
#
# Copying the setup to Downloads creates a normal Medium-integrity file, so the
# local build can be installed without changing the workspace or the installer.

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$bundle = Join-Path $root 'src-tauri\target\release\bundle\nsis'
$source = Get-ChildItem $bundle -Filter 'Snapleaf_*_x64-setup.exe' -File |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if (-not $source) {
  throw "No NSIS setup found in $bundle. Run npm run dist:win first."
}

$downloads = Join-Path $env:USERPROFILE 'Downloads'
$targetDir = if (Test-Path $downloads) { $downloads } else { $env:TEMP }
$target = Join-Path $targetDir $source.Name

Copy-Item $source.FullName $target -Force
$hash = (Get-FileHash $target -Algorithm SHA256).Hash

Write-Output "Staged installer: $target"
Write-Output "SHA-256:          $hash"
Write-Output 'Run that copy, not the file under src-tauri\target, for a local install.'
