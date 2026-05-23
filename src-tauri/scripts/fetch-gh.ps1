# fetch-gh.ps1
#
# Downloads, verifies, and unpacks the GitHub CLI (`gh`) into
# `src-tauri/binaries/` for Glyph's bundled-binary path.
#
# Why this exists: _plans/2026-05-23-github-management.md commits Glyph
# to a bundled gh.exe so Hebrew Windows users who have never opened
# PowerShell can sign in to GitHub without a separate install step.
# The spike (`_plans/2026-05-23-github-spike-findings.md`) confirmed
# that gh invoked from an arbitrary absolute path shares the system's
# wincred storage, so bundling does not create a second silo.
#
# What it does:
#   1. Downloads gh's windows_amd64 zip for the pinned version.
#   2. Downloads the matching checksums.txt and verifies SHA-256.
#   3. Extracts bin/gh.exe to src-tauri/binaries/gh.exe.
#   4. Cleans up the temp directory.
#
# Idempotent: if the binary at the target path already matches the
# expected SHA, the script skips download and exits cleanly. Re-run
# any time to refresh.
#
# Usage (from repo root):
#   pwsh -ExecutionPolicy Bypass -File src-tauri/scripts/fetch-gh.ps1
#
# Pinning: bump $GhVersion deliberately. The script will refuse to use
# a different version even if it is locally newer - keeping the
# bundled binary deterministic across developer machines and CI.

$ErrorActionPreference = 'Stop'

# Version pinned. Bump deliberately. The matching checksums.txt is
# served by GitHub for every release; we do not hardcode the SHA here
# because the upstream artefact name encodes the version and a typo
# would silently land the wrong binary.
$GhVersion = '2.92.0'
$Platform  = 'windows_amd64'

# Repo layout. The script lives in src-tauri/scripts/, so the binaries
# folder is one level up.
$ScriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Definition
$BinariesDir = Resolve-Path (Join-Path $ScriptDir '..\binaries') -ErrorAction SilentlyContinue
if (-not $BinariesDir) {
    $BinariesDir = Join-Path (Split-Path -Parent $ScriptDir) 'binaries'
    New-Item -ItemType Directory -Force -Path $BinariesDir | Out-Null
}
$TargetPath = Join-Path $BinariesDir 'gh.exe'

$ArchiveName = "gh_${GhVersion}_${Platform}.zip"
$ChecksumsName = "gh_${GhVersion}_checksums.txt"
$BaseUrl = "https://github.com/cli/cli/releases/download/v${GhVersion}"
$ArchiveUrl = "$BaseUrl/$ArchiveName"
$ChecksumsUrl = "$BaseUrl/$ChecksumsName"

Write-Output "[fetch-gh] target version=$GhVersion platform=$Platform"
Write-Output "[fetch-gh] target path=$TargetPath"

# Download the checksums.txt first so we can early-exit if the local
# binary already matches.
$Tmp = New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "glyph-fetch-gh-$([guid]::NewGuid())")
try {
    $ChecksumsPath = Join-Path $Tmp $ChecksumsName
    Write-Output "[fetch-gh] downloading checksums url=$ChecksumsUrl"
    Invoke-WebRequest -Uri $ChecksumsUrl -OutFile $ChecksumsPath -UseBasicParsing

    # Find the expected SHA for the zip we will fetch. checksums.txt
    # rows look like: "<sha256>  gh_2.92.0_windows_amd64.zip".
    $ExpectedZipSha = (Get-Content $ChecksumsPath |
        Where-Object { $_ -match "\s$([regex]::Escape($ArchiveName))$" } |
        ForEach-Object { ($_ -split '\s+')[0] } |
        Select-Object -First 1)

    if (-not $ExpectedZipSha) {
        throw "checksums.txt did not contain a row for $ArchiveName"
    }
    Write-Output "[fetch-gh] expected_zip_sha=$ExpectedZipSha"

    # Idempotence: if the local binary already exists, hash it. The
    # checksums file gives us the zip's hash, not the inner gh.exe's
    # hash, so we re-extract every time we need to verify the binary
    # itself - but the zip download can be skipped if we already have
    # a verified copy.
    $LocalZipPath = Join-Path $BinariesDir ".gh_${GhVersion}_${Platform}.zip"
    if (Test-Path $LocalZipPath) {
        $LocalZipSha = (Get-FileHash -Algorithm SHA256 -Path $LocalZipPath).Hash.ToLower()
        if ($LocalZipSha -eq $ExpectedZipSha.ToLower()) {
            Write-Output "[fetch-gh] cached zip matches; skipping download"
        } else {
            Write-Output "[fetch-gh] cached zip stale local=$LocalZipSha expected=$ExpectedZipSha; refetching"
            Remove-Item $LocalZipPath
        }
    }

    if (-not (Test-Path $LocalZipPath)) {
        Write-Output "[fetch-gh] downloading zip url=$ArchiveUrl"
        Invoke-WebRequest -Uri $ArchiveUrl -OutFile $LocalZipPath -UseBasicParsing
        $ActualZipSha = (Get-FileHash -Algorithm SHA256 -Path $LocalZipPath).Hash.ToLower()
        if ($ActualZipSha -ne $ExpectedZipSha.ToLower()) {
            Remove-Item $LocalZipPath -ErrorAction SilentlyContinue
            throw "SHA-256 mismatch - expected=$ExpectedZipSha actual=$ActualZipSha"
        }
        Write-Output "[fetch-gh] zip verified sha=$ActualZipSha"
    }

    # Extract bin/gh.exe out of the zip.
    $ExtractDir = Join-Path $Tmp 'extract'
    Expand-Archive -Path $LocalZipPath -DestinationPath $ExtractDir -Force
    $InnerExe = Get-ChildItem -Path $ExtractDir -Filter 'gh.exe' -Recurse |
                Select-Object -First 1
    if (-not $InnerExe) {
        throw "gh.exe not found inside $ArchiveName"
    }

    Copy-Item -Path $InnerExe.FullName -Destination $TargetPath -Force
    Write-Output "[fetch-gh] placed binary path=$TargetPath bytes=$((Get-Item $TargetPath).Length)"

    # Sanity check: invoke the binary and confirm the version.
    $reportedVersion = & $TargetPath --version | Select-Object -First 1
    Write-Output "[fetch-gh] gh reports: $reportedVersion"
    if (-not ($reportedVersion -match "gh version $([regex]::Escape($GhVersion))")) {
        throw "Bundled gh.exe reports unexpected version: $reportedVersion"
    }

    Write-Output "[fetch-gh] success"
} finally {
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
