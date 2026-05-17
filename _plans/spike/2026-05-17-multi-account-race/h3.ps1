# H3: Does `claude auth login --claudeai` honor a pinned CLAUDE_CONFIG_DIR
# and write the resulting .credentials.json to THAT dir (not the default
# ~/.claude/)?
#
# WHAT YOU DO
#   Run this script. It will:
#     1. Back up your global credentials.
#     2. Set CLAUDE_CONFIG_DIR to a fresh temp dir.
#     3. Launch `claude auth login --claudeai`. Your browser will open.
#     4. Complete OAuth in the browser (you can use the SAME account if
#        you don't have a second one -- the test is about WHERE the
#        credential lands, not WHICH credential).
#     5. The CLI exits. We then check both the temp dir and the global dir
#        to see which one got the credential.
#     6. If H3 is FALSE (global dir got overwritten), we restore from backup.
#
# SAFETY
#   * Global cred is backed up first.
#   * If global cred is touched, it is auto-restored.
#   * The temp dir is preserved at the end so you can manually inspect.
#
# COST
#   * One OAuth round-trip (~30 seconds in browser).

$ErrorActionPreference = 'Stop'
$SpikeRoot = $PSScriptRoot
$ResultsDir = Join-Path $SpikeRoot 'results'
$BackupDir = Join-Path $SpikeRoot 'backup'
New-Item -ItemType Directory -Force -Path $ResultsDir, $BackupDir | Out-Null

$LogPath = Join-Path $ResultsDir ("h3-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))
function Log($msg) {
  $line = "[{0:HH:mm:ss}] {1}" -f (Get-Date), $msg
  Write-Host $line
  Add-Content -Path $LogPath -Value $line
}

# --- Backup -----------------------------------------------------------
$GlobalCred = Join-Path $env:USERPROFILE '.claude\.credentials.json'
$GlobalDir  = Join-Path $env:USERPROFILE '.claude'
$BackupPath = Join-Path $BackupDir ("global-pre-h3-{0:yyyyMMdd-HHmmss}.json" -f (Get-Date))
Copy-Item -Path $GlobalCred -Destination $BackupPath -Force
$preGlobalHash = (Get-FileHash $GlobalCred -Algorithm SHA256).Hash
Log "Backed up global cred -> $BackupPath"
Log "Global pre-test sha256: $($preGlobalHash.Substring(0,12))"

# --- Temp dir for the test --------------------------------------------
$TestDir = Join-Path $env:TEMP ("glyph-spike-h3-{0}" -f ([guid]::NewGuid().ToString('N').Substring(0,8)))
New-Item -ItemType Directory -Force -Path $TestDir | Out-Null
$TestCred = Join-Path $TestDir '.credentials.json'
Log "Test configDir = $TestDir"
Log "Test cred path = $TestCred"
Log "Test cred exists pre-login: $(Test-Path $TestCred)"

# --- Launch the login flow --------------------------------------------
Log ""
Log "========================================================"
Log " Launching: claude auth login --claudeai"
Log " with CLAUDE_CONFIG_DIR=$TestDir"
Log ""
Log " Your browser will open. Complete OAuth, then return here."
Log " Press Ctrl+C if you want to cancel."
Log "========================================================"
Log ""

$env:CLAUDE_CONFIG_DIR = $TestDir
$loginOutput = & claude auth login --claudeai 2>&1
$exitCode = $LASTEXITCODE
Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue
Log "claude auth login exit code: $exitCode"
foreach ($line in ($loginOutput -split "`n")) {
  Log "  > $line"
}

# --- Inspect post-login state -----------------------------------------
$testCredExists = Test-Path $TestCred
$globalCredExists = Test-Path $GlobalCred
$postGlobalHash = if ($globalCredExists) { (Get-FileHash $GlobalCred -Algorithm SHA256).Hash } else { 'MISSING' }

Log ""
Log "Post-login inspection:"
Log "  Temp configDir cred exists:  $testCredExists  (expected: TRUE if H3 PASS)"
Log "  Global cred exists:          $globalCredExists"
Log "  Global cred sha256: $($postGlobalHash.Substring(0,12)) (was $($preGlobalHash.Substring(0,12)))"
Log "  Global changed:    $(if ($postGlobalHash -ne $preGlobalHash) {'YES -- H3 FAIL: login wrote to global'} else {'NO -- H3 likely PASS'})"

if ($testCredExists) {
  $testJson = Get-Content $TestCred -Raw | ConvertFrom-Json
  Log "  Test cred parse_ok: $($testJson.claudeAiOauth -ne $null)"
  if ($testJson.claudeAiOauth) {
    Log "  Test cred has accessToken=$($testJson.claudeAiOauth.accessToken.Length -gt 0) refreshToken=$($testJson.claudeAiOauth.refreshToken.Length -gt 0)"
    Log "  Test cred subscription=$($testJson.claudeAiOauth.subscriptionType)"
  }
}

# --- Verdict -----------------------------------------------------------
$h3Verdict = ''
if ($testCredExists -and ($postGlobalHash -eq $preGlobalHash)) {
  $h3Verdict = "PASS -- credential landed in pinned CLAUDE_CONFIG_DIR, global untouched"
} elseif ($testCredExists -and ($postGlobalHash -ne $preGlobalHash)) {
  $h3Verdict = "PARTIAL -- credential landed in BOTH temp and global (CLI may double-write). Restoring global."
  Copy-Item -Path $BackupPath -Destination $GlobalCred -Force
  Log "  Restored global from backup."
} elseif ((-not $testCredExists) -and ($postGlobalHash -ne $preGlobalHash)) {
  $h3Verdict = "FAIL -- credential landed in GLOBAL (ignored CLAUDE_CONFIG_DIR). Restoring global."
  Copy-Item -Path $BackupPath -Destination $GlobalCred -Force
  Log "  Restored global from backup."
} elseif (-not $testCredExists -and ($postGlobalHash -eq $preGlobalHash)) {
  $h3Verdict = "INCONCLUSIVE -- no credential written anywhere. Did OAuth complete? Exit code was $exitCode."
} else {
  $h3Verdict = "UNEXPECTED STATE -- manually inspect $TestDir and $GlobalCred"
}

Log ""
Log "H3 VERDICT: $h3Verdict"
Log ""
Log "Temp dir preserved at: $TestDir"
Log "  (delete with: Remove-Item -Recurse -Force '$TestDir')"
Log "Backup preserved at: $BackupPath"
Log "Full log: $LogPath"
Log ""
Log "If H3 PASS and you want to also run H2 (different-configDir concurrent spawns)"
Log "while the temp account is still valid, run: .\h2.ps1 -SecondConfigDir '$TestDir'"
