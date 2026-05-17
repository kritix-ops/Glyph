# H1-safe: same-configDir concurrent claude -p spawns, no forced rotation.
#
# Tests whether the CLI's normal file-locking handles N concurrent processes
# reading the SAME .credentials.json. Token rotation is NOT forced -- current
# access token must still be valid (otherwise multiple concurrent rotations
# WILL fight over the refresh token, which is a separate test -- see
# h1-rotation.ps1).
#
# Safe to re-run. Worst case: backup is restored automatically if integrity
# check fails after a round.

$ErrorActionPreference = 'Stop'
$SpikeRoot = $PSScriptRoot
$ResultsDir = Join-Path $SpikeRoot 'results'
$BackupDir = Join-Path $SpikeRoot 'backup'
New-Item -ItemType Directory -Force -Path $ResultsDir, $BackupDir | Out-Null

$LogPath = Join-Path $ResultsDir ("h1-safe-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))
function Log($msg) {
  $line = "[{0:HH:mm:ss}] {1}" -f (Get-Date), $msg
  Write-Host $line
  Add-Content -Path $LogPath -Value $line
}

# --- 1. Locate the credential file to test against ---------------------
# Use a TEMP CONFIG DIR seeded with a COPY of the global credential. The
# global file itself is NEVER touched by the test spawns -- only the temp
# copy. Even so, we back up the global file before the run as a paranoia
# measure.
$GlobalCred = Join-Path $env:USERPROFILE '.claude\.credentials.json'
if (-not (Test-Path $GlobalCred)) {
  Log "FATAL: global .credentials.json missing at $GlobalCred. Run 'claude auth login' first."
  exit 1
}

$BackupPath = Join-Path $BackupDir ("global-credentials-{0:yyyyMMdd-HHmmss}.json" -f (Get-Date))
Copy-Item -Path $GlobalCred -Destination $BackupPath -Force
Log "Backed up global credentials -> $BackupPath"

$TestDir = Join-Path $env:TEMP ("glyph-spike-h1-{0}" -f ([guid]::NewGuid().ToString('N').Substring(0,8)))
New-Item -ItemType Directory -Force -Path $TestDir | Out-Null
$TestCred = Join-Path $TestDir '.credentials.json'
Copy-Item -Path $GlobalCred -Destination $TestCred -Force
Log "Test configDir = $TestDir"

# --- 2. Capture the baseline integrity signature -----------------------
function Get-CredSignature($path) {
  $bytes = [System.IO.File]::ReadAllBytes($path)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $hash = -join ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
  $json = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
  [PSCustomObject]@{
    size = $bytes.Length
    sha256 = $hash
    hasClaudeAiOauth = [bool]$json.claudeAiOauth
    hasAccessToken = [bool]$json.claudeAiOauth.accessToken
    hasRefreshToken = [bool]$json.claudeAiOauth.refreshToken
    hasExpiresAt = [bool]$json.claudeAiOauth.expiresAt
    subscriptionType = $json.claudeAiOauth.subscriptionType
    parseOk = $true
  }
}

try {
  $baseline = Get-CredSignature $TestCred
  Log "Baseline: size=$($baseline.size) sha256=$($baseline.sha256.Substring(0,12))... parseOk=$($baseline.parseOk) subscription=$($baseline.subscriptionType)"
} catch {
  Log "FATAL baseline parse: $_"
  exit 1
}

# --- 3. The race loop ---------------------------------------------------
$Rounds = 5
$Concurrency = 5
$Prompt = 'say only the word PING and nothing else'
$AnyCorruption = $false
$AllResults = @()

for ($round = 1; $round -le $Rounds; $round++) {
  Log "Round $round / $Rounds (concurrency=$Concurrency)"
  $jobs = @()
  $sw = [Diagnostics.Stopwatch]::StartNew()

  for ($i = 0; $i -lt $Concurrency; $i++) {
    $jobs += Start-Job -ScriptBlock {
      param($prompt, $configDir, $idx)
      $env:CLAUDE_CONFIG_DIR = $configDir
      $out = & claude -p $prompt 2>&1
      $exitCode = $LASTEXITCODE
      [PSCustomObject]@{
        idx = $idx
        exitCode = $exitCode
        outLength = ($out | Out-String).Length
        first40 = ($out | Out-String).Trim().Substring(0, [Math]::Min(40, ($out | Out-String).Trim().Length))
      }
    } -ArgumentList $Prompt, $TestDir, $i
  }

  $results = $jobs | Wait-Job | Receive-Job
  $jobs | Remove-Job
  $sw.Stop()
  foreach ($r in $results) {
    Log "  spawn[$($r.idx)] exit=$($r.exitCode) outLen=$($r.outLength) first40='$($r.first40)'"
  }
  Log "  elapsed=$($sw.ElapsedMilliseconds)ms"

  # Verify credential integrity after the round
  try {
    $sig = Get-CredSignature $TestCred
    if ($sig.size -ne $baseline.size -or $sig.sha256 -ne $baseline.sha256) {
      Log "  [WARN] CREDENTIAL FILE CHANGED: size $($baseline.size) -> $($sig.size), sha256 $($baseline.sha256.Substring(0,12)) -> $($sig.sha256.Substring(0,12))"
      if (-not $sig.parseOk -or -not $sig.hasClaudeAiOauth -or -not $sig.hasAccessToken -or -not $sig.hasRefreshToken) {
        Log "  [FAIL] CORRUPTION: parseOk=$($sig.parseOk) claudeAiOauth=$($sig.hasClaudeAiOauth) accessToken=$($sig.hasAccessToken) refreshToken=$($sig.hasRefreshToken)"
        $AnyCorruption = $true
      } else {
        Log "  [INFO] rewritten but structure intact (likely rotation happened naturally)"
      }
      $baseline = $sig
    } else {
      Log "  [OK] credential file unchanged"
    }
  } catch {
    Log "  [FAIL] POST-ROUND PARSE FAILURE: $_"
    $AnyCorruption = $true
  }

  $AllResults += [PSCustomObject]@{ round = $round; results = $results; sig = $sig; elapsedMs = $sw.ElapsedMilliseconds }

  if ($AnyCorruption) {
    Log "  Stopping early due to corruption."
    break
  }
}

# --- 4. Verify global cred is untouched ---------------------------------
$globalSig = Get-CredSignature $GlobalCred
$backupSig = Get-CredSignature $BackupPath
if ($globalSig.sha256 -eq $backupSig.sha256) {
  Log "[OK] Global credential untouched (sha256 matches backup)"
} else {
  Log "[FAIL] Global credential CHANGED -- restoring from backup"
  Copy-Item -Path $BackupPath -Destination $GlobalCred -Force
  Log "  Restored. Manually verify with: claude auth status --json"
}

# --- 5. Cleanup + verdict -----------------------------------------------
Remove-Item -Recurse -Force -Path $TestDir
Log "Cleaned up test dir $TestDir"

$verdict = if ($AnyCorruption) { 'FAIL (H1 confirmed -- concurrent spawn corrupted file)' } else { 'PASS (no corruption observed in this run)' }
Log "VERDICT (H1-safe, $Rounds rounds x $Concurrency concurrent): $verdict"
Log "Full log saved to: $LogPath"
