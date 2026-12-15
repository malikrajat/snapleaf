# Builds, signs and installs Snapleaf's MSIX for local testing.
#
# Windows App Installer refuses an unsigned package or a self-signed package
# whose root certificate is not trusted (0x800B010A). This script creates a
# development code-signing certificate whose subject matches the manifest
# Publisher, trusts its public certificate in LocalMachine\Root and
# LocalMachine\TrustedPeople, signs the MSIX with SignTool and installs it with
# Add-AppxPackage.
#
# The certificate and signature are for local testing only. Never upload a
# locally signed package to Microsoft Store: the Store re-signs submissions.

[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$NoInstall,
  [switch]$Launch,
  [switch]$Elevated
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$srcTauri = Join-Path $root 'src-tauri'
Set-Location -LiteralPath $root
$configPath = Join-Path $srcTauri 'msix\msix.config.json'
$buildScript = Join-Path $PSScriptRoot 'build-msix.ps1'
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$publisher = [string]$config.identity.publisher
if (-not $publisher) { throw "identity.publisher is missing from $configPath" }

function Test-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Trusting the root certificate writes to LocalMachine stores, so elevate once.
if (-not (Test-Administrator)) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Elevated')
  if ($SkipBuild) { $argList += '-SkipBuild' }
  if ($NoInstall) { $argList += '-NoInstall' }
  if ($Launch) { $argList += '-Launch' }
  Write-Host 'Requesting administrator access to trust the local development certificate...'
  $process = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -WorkingDirectory $root -Verb RunAs -Wait -PassThru
  exit $process.ExitCode
}

$codeSigningOid = '1.3.6.1.5.5.7.3.3'
$certificate = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue |
  Where-Object {
    $_.Subject -eq $publisher -and
    $_.HasPrivateKey -and
    $_.NotAfter -gt (Get-Date) -and
    ($_.EnhancedKeyUsageList.ObjectId -contains $codeSigningOid)
  } |
  Sort-Object NotAfter -Descending |
  Select-Object -First 1

if (-not $certificate) {
  Write-Host "Creating development code-signing certificate for publisher: $publisher"
  $certificate = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject $publisher `
    -KeyUsage DigitalSignature `
    -FriendlyName 'Snapleaf MSIX development' `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -NotAfter (Get-Date).AddYears(2)
}

$thumbprint = $certificate.Thumbprint
$devDir = Join-Path $srcTauri 'target\msix\dev-cert'
New-Item -ItemType Directory -Path $devDir -Force | Out-Null
$cerPath = Join-Path $devDir 'Snapleaf-Dev.cer'
Export-Certificate -Cert $certificate -FilePath $cerPath -Force | Out-Null

foreach ($store in @('Root', 'TrustedPeople')) {
  $storePath = "Cert:\LocalMachine\$store\$thumbprint"
  if (-not (Test-Path -LiteralPath $storePath)) {
    Import-Certificate -FilePath $cerPath -CertStoreLocation "Cert:\LocalMachine\$store" | Out-Null
    Write-Host "Trusted development certificate in LocalMachine\$store."
  }
}

if (-not $SkipBuild) {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScript -CertificateThumbprint $thumbprint
  if ($LASTEXITCODE -ne 0) { throw "MSIX build/sign failed with exit code $LASTEXITCODE" }
} else {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScript -SkipBuild -CertificateThumbprint $thumbprint
  if ($LASTEXITCODE -ne 0) { throw "MSIX sign/pack failed with exit code $LASTEXITCODE" }
}

$metadataPath = Join-Path $srcTauri 'target\msix\msix-build.json'
$metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
$packagePath = [string]$metadata.package
if (-not (Test-Path -LiteralPath $packagePath)) {
  throw "Signed MSIX package was not created: $packagePath"
}

if (-not $NoInstall) {
  $identityName = [string]$config.identity.name
  $applicationId = [string]$config.application.id

  Get-Process -Name Snapleaf -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 400

  $existing = @(Get-AppxPackage -Name $identityName -ErrorAction SilentlyContinue)
  foreach ($package in $existing) {
    Write-Host "Removing previous local package: $($package.PackageFullName)"
    Remove-AppxPackage -Package $package.PackageFullName -ErrorAction Stop
  }

  Write-Host "Installing signed development MSIX: $packagePath"
  Add-AppxPackage -Path $packagePath -ErrorAction Stop
  $installed = Get-AppxPackage -Name $identityName | Select-Object -First 1
  if (-not $installed) { throw "Snapleaf was not registered after Add-AppxPackage." }
  Write-Host "Installed: $($installed.PackageFullName)"

  if ($Launch) {
    Start-Process explorer.exe -ArgumentList "shell:AppsFolder\$($installed.PackageFamilyName)!$applicationId"
  }
}

Write-Host ''
Write-Host 'Local MSIX test package ready.'
Write-Host "Publisher / certificate subject: $publisher"
Write-Host "Certificate thumbprint:        $thumbprint"
Write-Host "Signed package:                $packagePath"
Write-Host 'Local development signature only; Microsoft Store will re-sign the production upload.'
