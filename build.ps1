# build.ps1 - Windows PowerShell Build and Packaging for SweetClocker Module
$ErrorActionPreference = "Stop"

Set-Location $PSScriptRoot

$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if ((Test-Path $cargoBin) -and ($env:PATH -notlike "*$cargoBin*")) {
    $env:PATH = "$cargoBin;$env:PATH"
}

if (!(Get-Command zig -ErrorAction SilentlyContinue)) {
    $wingetPkgs = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"
    if (Test-Path $wingetPkgs) {
        $zigExe = Get-ChildItem -Path $wingetPkgs -Filter "zig.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($zigExe) {
            $env:PATH = "$($zigExe.DirectoryName);$env:PATH"
        }
    }
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][scriptblock]$Command
    )
    Write-Host "==> $Label..." -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE"
    }
}

Invoke-Checked "Running Rust unit tests (scctl)" {
    cargo test --manifest-path native/scctl/Cargo.toml
}

Invoke-Checked "Cross-compiling native scctl (aarch64-unknown-linux-musl)" {
    cargo zigbuild --manifest-path native/scctl/Cargo.toml --release --target aarch64-unknown-linux-musl
}

$scctlBin = "native\scctl\target\aarch64-unknown-linux-musl\release\scctl"
if (!(Test-Path $scctlBin)) {
    throw "Expected compiled binary not found at $scctlBin"
}

New-Item -ItemType Directory -Force -Path "bin\arm64-v8a" | Out-Null
Copy-Item -Path $scctlBin -Destination "bin\arm64-v8a\scctl" -Force

Invoke-Checked "Running TypeScript typecheck" {
    npm.cmd run typecheck
}

Invoke-Checked "Running Vitest suite" {
    npm.cmd test
}

Invoke-Checked "Building WebUI with Vite" {
    npm.cmd run build
}

Invoke-Checked "Packaging flashable module" {
    node scripts/package-module.mjs
}
