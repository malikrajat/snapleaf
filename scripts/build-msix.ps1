# Builds the Microsoft Store MSIX package for Snapleaf.
#
# The Tauri executable and resources are staged into a clean MSIX layout with
# AppxManifest.xml and Assets, then packed with the Windows SDK MakeAppx tool
# that ships with Windows 10/11 SDK (and GitHub windows-latest runners).
#
# Store identity defaults come from src-tauri/msix/msix.config.json. Override
# them without editing files by setting:
#   SNAPLEAF_MSIX_IDENTITY_NAME         Package/Identity/Name
#   SNAPLEAF_MSIX_PUBLISHER             Package/Identity/Publisher
#   SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME Properties/PublisherDisplayName
#   SNAPLEAF_MSIX_VERSION               optional 4-part version override
#
# Developer/creator, website, support and privacy links live in
# src-tauri/msix/msix.config.json and store/listing.json and are written into
# msix-build.json for the Store submission record.
#
# Local sideload signing is optional; Microsoft Store re-signs submissions for
# free, so no certificate is needed to produce a Store upload package. Provide
# a PFX (SNAPLEAF_MSIX_PFX / SNAPLEAF_MSIX_PFX_PASSWORD) or certificate
# thumbprint (SNAPLEAF_MSIX_THUMBPRINT) to sign a package for local testing.

[CmdletBinding()]
param(
  [ValidateSet('x64', 'arm64')]
  [string]$Architecture = 'x64',
  [switch]$SkipBuild,
  [string]$CertificatePath = $env:SNAPLEAF_MSIX_PFX,
  [string]$CertificatePassword = $env:SNAPLEAF_MSIX_PFX_PASSWORD,
  [string]$CertificateThumbprint = $env:SNAPLEAF_MSIX_THUMBPRINT,
  [string]$TimestampUrl = $env:SNAPLEAF_MSIX_TIMESTAMP_URL
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$srcTauri = Join-Path $root 'src-tauri'
$msixConfigDir = Join-Path $srcTauri 'msix'
Set-Location -LiteralPath $root

function Read-JsonFile([string]$path) {
  return (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json)
}

function Escape-Xml([string]$value) {
  return [System.Security.SecurityElement]::Escape($value)
}

function Find-SdkTool([string]$name) {
  $command = Get-Command $name -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }

  $kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  if (Test-Path -LiteralPath $kitsRoot) {
    $candidates = Get-ChildItem -LiteralPath $kitsRoot -Directory |
      Sort-Object Name -Descending |
      ForEach-Object {
        $candidate = Join-Path $_.FullName "x64\$name.exe"
        if (Test-Path -LiteralPath $candidate) { $candidate }
      } |
      Select-Object -First 1
    if ($candidates) { return $candidates }
  }
  throw "Could not find $name.exe. Install the Windows 10/11 SDK (Windows SDK Signing Tools / Packaging Tools)."
}

$config = Read-JsonFile (Join-Path $msixConfigDir 'msix.config.json')
$packageJson = Read-JsonFile (Join-Path $root 'package.json')

$identityName = if ($env:SNAPLEAF_MSIX_IDENTITY_NAME) { $env:SNAPLEAF_MSIX_IDENTITY_NAME } else { $config.identity.name }
$publisher = if ($env:SNAPLEAF_MSIX_PUBLISHER) { $env:SNAPLEAF_MSIX_PUBLISHER } else { $config.identity.publisher }
$publisherDisplayName = if ($env:SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME) { $env:SNAPLEAF_MSIX_PUBLISHER_DISPLAY_NAME } else { $config.identity.publisherDisplayName }

# MSIX versions are four integers (Major.Minor.Build.Revision). The Store
# reserves the fourth part and requires packages built with Revision = 0.
if ($env:SNAPLEAF_MSIX_VERSION) {
  $packageVersion = $env:SNAPLEAF_MSIX_VERSION
  if ($packageVersion -notmatch '^\d+\.\d+\.\d+\.0$') {
    throw "SNAPLEAF_MSIX_VERSION must be Major.Minor.Build.0 (four parts, last part 0)."
  }
} else {
  $rawVersion = [string]$packageJson.version
  if ($rawVersion -notmatch '^\d+\.\d+\.\d+$') {
    throw "package.json version '$rawVersion' must be Major.Minor.Patch."
  }
  $parts = $rawVersion.Split('.') | ForEach-Object { [int]$_ }
  foreach ($part in $parts) {
    if ($part -lt 0 -or $part -gt 65535) {
      throw "Version part $part is outside the MSIX range 0..65535."
    }
  }
  if ($parts[0] -lt 1) { throw "MSIX Major version must be at least 1." }
  $packageVersion = "$($parts[0]).$($parts[1]).$($parts[2]).0"
}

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

$msixRoot = Join-Path $srcTauri 'target\msix'
$stage = Join-Path $msixRoot "stage-$Architecture"
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage 'Assets') -Force | Out-Null

$executable = [string]$config.application.executable
if (-not $executable) { $executable = 'Snapleaf.exe' }
Copy-Item -LiteralPath $builtExe -Destination (Join-Path $stage $executable) -Force

# Copy the same bundle resources configured in tauri.conf.json into the package
# root so paths::resource_file() resolves CHANGELOG, OCR script and icons.
$tauriConfig = Read-JsonFile (Join-Path $srcTauri 'tauri.conf.json')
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

Copy-Item -Path (Join-Path $msixConfigDir 'Assets\*') -Destination (Join-Path $stage 'Assets') -Force

$template = Get-Content -LiteralPath (Join-Path $msixConfigDir 'AppxManifest.xml.template') -Raw
$tokens = @{
  '{{identityName}}' = Escape-Xml $identityName
  '{{publisher}}' = Escape-Xml $publisher
  '{{publisherDisplayName}}' = Escape-Xml $publisherDisplayName
  '{{version}}' = Escape-Xml $packageVersion
  '{{displayName}}' = Escape-Xml ([string]$config.application.displayName)
  '{{description}}' = Escape-Xml ([string]$config.application.description)
  '{{applicationId}}' = Escape-Xml ([string]$config.application.id)
  '{{executable}}' = Escape-Xml $executable
  '{{backgroundColor}}' = Escape-Xml ([string]$config.application.backgroundColor)
  '{{language}}' = Escape-Xml ([string]$config.application.language)
  '{{targetDeviceFamily}}' = Escape-Xml ([string]$config.targetDeviceFamily.name)
  '{{minVersion}}' = Escape-Xml ([string]$config.targetDeviceFamily.minVersion)
  '{{maxVersionTested}}' = Escape-Xml ([string]$config.targetDeviceFamily.maxVersionTested)
  '{{architecture}}' = $Architecture
  '{{executionAlias}}' = Escape-Xml ([string]$config.executionAlias)
}
foreach ($token in $tokens.Keys) {
  $template = $template.Replace($token, [string]$tokens[$token])
}
if ($template -match '\{\{[^}]+\}\}') {
  throw 'AppxManifest.xml.template has unresolved tokens.'
}
$manifestPath = Join-Path $stage 'AppxManifest.xml'
[System.IO.File]::WriteAllText($manifestPath, $template, (New-Object System.Text.UTF8Encoding($false)))

$outputDir = Join-Path $srcTauri 'target\msix'
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
$productName = [string]$tauriConfig.productName
if (-not $productName) { $productName = 'Snapleaf' }
$outputName = "${productName}_${packageVersion}_${Architecture}.msix"
$output = Join-Path $outputDir $outputName
if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output -Force }

$makeAppx = Find-SdkTool 'makeappx'
Write-Host "Packing $outputName ..."
& $makeAppx pack /d $stage /p $output /o
if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed with exit code $LASTEXITCODE" }

if ($CertificateThumbprint -or $CertificatePath) {
  $signTool = Find-SdkTool 'signtool'
  $signArgs = @('sign', '/fd', 'SHA256')
  if ($CertificateThumbprint) {
    $signArgs += @('/sha1', $CertificateThumbprint)
    if ($TimestampUrl) { $signArgs += @('/tr', $TimestampUrl, '/td', 'SHA256') }
    $signArgs += $output
    & $signTool @signArgs
  } else {
    $signArgs += @('/f', $CertificatePath)
    if ($CertificatePassword) { $signArgs += @('/p', $CertificatePassword) }
    if ($TimestampUrl) { $signArgs += @('/tr', $TimestampUrl, '/td', 'SHA256') }
    $signArgs += $output
    & $signTool @signArgs
  }
  if ($LASTEXITCODE -ne 0) { throw "SignTool failed with exit code $LASTEXITCODE" }
}

$file = Get-Item -LiteralPath $output
$hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
function Config-Value($object, [string]$property, [string]$fallback = '') {
  if ($null -ne $object -and $object.PSObject.Properties.Name -contains $property) {
    $value = $object.$property
    if ($null -ne $value -and [string]$value -ne '') { return [string]$value }
  }
  return $fallback
}
$developer = $config.developer
$metadata = [ordered]@{
  package = $output
  fileName = $file.Name
  bytes = $file.Length
  sha256 = $hash
  packageVersion = $packageVersion
  architecture = $Architecture
  identityName = $identityName
  publisher = $publisher
  publisherDisplayName = $publisherDisplayName
  developerName = Config-Value $developer 'name' $publisherDisplayName
  developerWebsite = Config-Value $developer 'website'
  productWebsite = Config-Value $developer 'productWebsite'
  supportUrl = Config-Value $developer 'support'
  privacyPolicyUrl = Config-Value $developer 'privacyPolicy'
  signed = [bool]($CertificateThumbprint -or $CertificatePath)
}
$metadata | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'msix-build.json') -Encoding UTF8

Write-Host "MSIX package: $output"
Write-Host "Version:     $packageVersion ($Architecture)"
Write-Host "Identity:    $identityName / $publisher"
Write-Host "SHA-256:     $hash"
Write-Host "Size:        $([math]::Round($file.Length / 1MB, 2)) MB"
