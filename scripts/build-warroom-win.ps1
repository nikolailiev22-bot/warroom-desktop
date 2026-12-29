# Repeatable Windows x64 NSIS installer build script for WarRoom.
param(
  [switch]$RebuildResourceMonitor
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

# Ensure vite-plus (Node 26 + pnpm) is on PATH.
$VpBin = Join-Path $env:LOCALAPPDATA 'vite-plus\bin'
if (Test-Path $VpBin) {
  $env:PATH = "$VpBin;$env:PATH"
}

# Ensure app-builder-lib resEdit.js has Windows Defender EBUSY/UNKNOWN retry logic.
node "$RepoRoot\scripts\ensure-win-resedit-retry.mjs"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Reuse native resource monitor binary if Cargo/MSVC is not installed locally.
$ResourceMonitorTarget = Join-Path $RepoRoot 'native\resource-monitor\target\x86_64-pc-windows-msvc\release\t3-resource-monitor.exe'
if (-not $RebuildResourceMonitor) {
  if (-not (Test-Path $ResourceMonitorTarget)) {
    $Candidates = @(
      (Join-Path $env:LOCALAPPDATA 'Programs\WarRoom\resources\t3-resource-monitor.exe'),
      (Join-Path $env:LOCALAPPDATA 'Programs\T3 Code (Beta)\resources\t3-resource-monitor.exe'),
      (Join-Path $env:LOCALAPPDATA 'Programs\T3 Code\resources\t3-resource-monitor.exe')
    )
    $Found = $Candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($Found) {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ResourceMonitorTarget) | Out-Null
      Copy-Item -Force $Found $ResourceMonitorTarget
      Write-Host "Copied prebuilt t3-resource-monitor.exe from $Found"
    }
  }
  if (Test-Path $ResourceMonitorTarget) {
    $env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = 'true'
  }
}

Write-Host "Building WarRoom Windows x64 NSIS installer..."
$env:T3CODE_DESKTOP_UPDATE_REPOSITORY = 'nikolailiev22-bot/warroom-desktop'
node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$Installer = Get-ChildItem (Join-Path $RepoRoot 'release\WarRoom-Setup-*-x64.exe') | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($Installer) {
  $Hash = (Get-FileHash -Algorithm SHA256 $Installer.FullName).Hash
  Write-Host ""
  Write-Host "Installer ready:" -ForegroundColor Green
  Write-Host "  Path:   $($Installer.FullName)"
  Write-Host "  Size:   $([Math]::Round($Installer.Length / 1MB, 2)) MB"
  Write-Host "  SHA256: $Hash"
}
