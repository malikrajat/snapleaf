# Builds Snapleaf Windows deliverables.
#
# Default formats (all): exe, msi, msix, portable
#   exe      - per-machine EXE setup (Tauri NSIS, offline WebView2)
#   msi      - per-machine MSI installer (WiX)
#   msix     - Microsoft Store package (unsigned for Store upload)
#   portable - ZIP archive that runs without installation or certificate
#
# Usage:
#   npm run dist:win                         # all Windows formats
#   powershell -File scripts/build-windows.ps1 -Formats exe,msi
#   powershell -File scripts/build-windows.ps1 -Formats exe
#   powershell -File scripts/build-windows.ps1 -Formats msi
#   powershell -File scripts/build-windows.ps1 -Formats msix
#   powershell -File scripts/build-windows.ps1 -Formats portable

[CmdletBinding()]
param(
  [ValidateSet('x64', 'arm64')]
  [string]$Architecture = 'x64',
  [string[]]$Formats = @('exe', 'msi', 'msix', 'portable')
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$srcTauri = Join-Path $root 'src-tauri'
Set-Location -LiteralPath $root
$supported = @('exe', 'msi', 'msix', 'portable')
$selected = @()
foreach ($format in $Formats) {
  foreach ($part in ([string]$format).Split(',')) {
    $name = $part.Trim().ToLowerInvariant()
    if (-not $name) { continue }
    if ($supported -notcontains $name) {
      throw "Unsupported format '$name'. Supported Windows formats: $($supported -join ', ')."
    }
    if ($selected -notcontains $name) { $selected += $name }
  }
}
if ($selected.Count -eq 0) { throw 'No Windows formats selected.' }

$bundleTargets = @()
if ($selected -contains 'exe') { $bundleTargets += 'nsis' }
if ($selected -contains 'msi') { $bundleTargets += 'msi' }

$targetRoot = if ($env:CARGO_TARGET_DIR) {
  if ([System.IO.Path]::IsPathRooted($env:CARGO_TARGET_DIR)) {
    $env:CARGO_TARGET_DIR
  } else {
    Join-Path $root $env:CARGO_TARGET_DIR
  }
} else {
  Join-Path $srcTauri 'target'
}
$exeDir = if ($Architecture -eq 'x64') {
  Join-Path $targetRoot 'release'
} else {
  Join-Path $targetRoot 'aarch64-pc-windows-msvc\release'
}

function Remove-PreviousBundles([string]$directory, [string[]]$patterns) {
  if (-not (Test-Path -LiteralPath $directory)) { return }
  foreach ($pattern in $patterns) {
    $files = @(Get-ChildItem -LiteralPath $directory -Filter $pattern -File -ErrorAction SilentlyContinue)
    foreach ($item in $files) {
      $target = $item.FullName
      $removed = $false
      for ($attempt = 1; $attempt -le 8; $attempt += 1) {
        try {
          Remove-Item -LiteralPath $target -Force -ErrorAction Stop
          $removed = $true
          break
        } catch {
          Start-Sleep -Milliseconds 300
        }
      }
      if (-not $removed) {
        throw "Could not replace existing build output '$target'. Close any running Snapleaf or setup window, wait for antivirus scanning, then retry."
      }
    }
  }
}

if ($bundleTargets -contains 'nsis') {
  Remove-PreviousBundles (Join-Path $exeDir 'bundle\nsis') @('*.exe')
}
if ($bundleTargets -contains 'msi') {
  Remove-PreviousBundles (Join-Path $exeDir 'bundle\msi') @('*.msi')
}

$tauriCli = Join-Path $root 'node_modules\.bin\tauri.cmd'
if (-not (Test-Path -LiteralPath $tauriCli)) {
  throw "Local Tauri CLI was not found at $tauriCli. Run npm install first."
}
Write-Host "Building Windows formats: $($selected -join ', ') ($Architecture)"
$tauriArgs = @('build')
if ($Architecture -eq 'arm64') {
  $tauriArgs += @('--target', 'aarch64-pc-windows-msvc')
}
if ($bundleTargets.Count -gt 0) {
  $tauriArgs += @('--bundles', ($bundleTargets -join ','))
} else {
  $tauriArgs += '--no-bundle'
}
& $tauriCli @tauriArgs
if ($LASTEXITCODE -ne 0) { throw "tauri build failed with exit code $LASTEXITCODE" }

if ($selected -contains 'msix') {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build-msix.ps1') -SkipBuild -Architecture $Architecture
  if ($LASTEXITCODE -ne 0) { throw "MSIX packaging failed with exit code $LASTEXITCODE" }
}

if ($selected -contains 'portable') {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build-portable.ps1') -SkipBuild -Architecture $Architecture
  if ($LASTEXITCODE -ne 0) { throw "Portable packaging failed with exit code $LASTEXITCODE" }
}

Write-Host ''
Write-Host 'Windows build complete:'
if ($selected -contains 'exe') {
  $setup = Get-ChildItem (Join-Path $exeDir 'bundle\nsis') -Filter '*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($setup) { Write-Host "  EXE setup:  $($setup.FullName) ($([math]::Round($setup.Length / 1MB, 1)) MB)" }
}
if ($selected -contains 'msi') {
  $msi = Get-ChildItem (Join-Path $exeDir 'bundle\msi') -Filter '*.msi' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($msi) { Write-Host "  MSI:        $($msi.FullName) ($([math]::Round($msi.Length / 1MB, 1)) MB)" }
}
if ($selected -contains 'msix') {
  $msix = Get-ChildItem (Join-Path $srcTauri 'target\msix') -Filter '*.msix' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($msix) { Write-Host "  MSIX:       $($msix.FullName) ($([math]::Round($msix.Length / 1MB, 1)) MB)" }
}
if ($selected -contains 'portable') {
  $zip = Get-ChildItem (Join-Path $exeDir 'bundle\portable') -Filter '*.zip' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($zip) { Write-Host "  Portable:   $($zip.FullName) ($([math]::Round($zip.Length / 1MB, 1)) MB)" }
}
