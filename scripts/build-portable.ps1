# Builds the portable ZIP for Snapleaf.
#
# The archive contains Snapleaf.exe plus the same bundle resources as the
# installers. Extract it and run Snapleaf.exe; no installer and no certificate
# are needed.

[CmdletBinding()]
param(
  [ValidateSet('x64', 'arm64')]
  [string]$Architecture = 'x64',
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$srcTauri = Join-Path $root 'src-tauri'
Set-Location -LiteralPath $root

function Read-JsonFile([string]$path) {
  return (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json)
}

$packageJson = Read-JsonFile (Join-Path $root 'package.json')
$tauriConfig = Read-JsonFile (Join-Path $srcTauri 'tauri.conf.json')
$version = [string]$packageJson.version

$target = if ($Architecture -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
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
  Join-Path $targetRoot "$target\release"
}
$builtExe = Join-Path $exeDir 'snapleaf.exe'

if (-not $SkipBuild) {
  $tauriCli = Join-Path $root 'node_modules\.bin\tauri.cmd'
  if (-not (Test-Path -LiteralPath $tauriCli)) {
    throw "Local Tauri CLI was not found at $tauriCli. Run npm install first."
  }
  Write-Host "Building Snapleaf release executable ($Architecture)..."
  if ($Architecture -eq 'x64') {
    & $tauriCli build --no-bundle
  } else {
    & $tauriCli build --no-bundle --target $target
  }
  if ($LASTEXITCODE -ne 0) { throw "tauri build --no-bundle failed with exit code $LASTEXITCODE" }
}

if (-not (Test-Path -LiteralPath $builtExe)) {
  throw "Release executable not found: $builtExe. Run without -SkipBuild or build the app first."
}

$bundleRoot = Join-Path $exeDir 'bundle\portable'
if (Test-Path -LiteralPath $bundleRoot) { Remove-Item -LiteralPath $bundleRoot -Recurse -Force }
$stage = Join-Path $bundleRoot "Snapleaf-$version-$Architecture"
New-Item -ItemType Directory -Path $stage -Force | Out-Null

$productName = [string]$tauriConfig.productName
if (-not $productName) { $productName = 'Snapleaf' }
Copy-Item -LiteralPath $builtExe -Destination (Join-Path $stage "$productName.exe") -Force

$resources = $tauriConfig.bundle.resources
if ($resources -is [System.Management.Automation.PSCustomObject]) {
  foreach ($property in $resources.PSObject.Properties) {
    $sourcePath = Join-Path $srcTauri $property.Name
    $targetPath = Join-Path $stage $property.Value
    if (-not (Test-Path -LiteralPath $sourcePath)) {
      throw "Bundle resource not found: $sourcePath"
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $targetPath) -Force | Out-Null
    Copy-Item -LiteralPath $sourcePath -Destination $targetPath -Force
  }
} elseif ($resources -is [System.Collections.IEnumerable] -and $resources -isnot [string]) {
  foreach ($entry in $resources) {
    $sourcePath = Join-Path $srcTauri $entry
    if (-not (Test-Path -LiteralPath $sourcePath)) {
      throw "Bundle resource not found: $sourcePath"
    }
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $stage (Split-Path -Leaf $entry)) -Force
  }
}

$readme = @"
$productName $version portable ($Architecture)

Run $productName.exe to start. No installation and no certificate are needed.
Settings, captures, recordings and the library live in %APPDATA%\Snapleaf.

Website:   https://snapleaf.rajatmalik.dev/
Developer: Rajat Malik - https://rajatmalik.dev/
Support:   https://github.com/malikrajat/snapleaf/issues
License:   MIT
"@
[System.IO.File]::WriteAllText(
  (Join-Path $stage 'README.txt'),
  $readme,
  (New-Object System.Text.UTF8Encoding($false))
)

$zipName = "${productName}_${version}_${Architecture}-portable.zip"
$output = Join-Path $bundleRoot $zipName
if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $output -Force
$file = Get-Item -LiteralPath $output
$hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()

Write-Host "Portable ZIP: $output"
Write-Host "Version:      $version ($Architecture)"
Write-Host "SHA-256:      $hash"
Write-Host "Size:         $([math]::Round($file.Length / 1MB, 2)) MB"
