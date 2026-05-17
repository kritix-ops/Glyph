# H1-rotation: force token expiry on a COPY of the credential, then spawn N
# concurrent claude -p processes that all see "token expired" and try to
# refresh simultaneously. Reveals whether the CLI handles concurrent
# rotation cleanly (file lock, internal serialization, etc.) or whether
# refresh-token races corrupt the credential file.
#
# SAFETY MODEL
#   1. Global ~/.claude/.credentials.json is backed up FIRST.
#   2. Test runs against a TEMP configDir whose .credentials.json is a copy
#      of the global cred with expiresAt pushed into the past.
#   3. If the test succeeds and the temp credential is still valid, we
#      OPTIONALLY sync the rotated tokens back to the global dir (--sync)
#      so the global session uses the new tokens. By default we DO sync,
#      because if Anthropic single-use-rotated the refresh token, the
#      global would be invalid otherwise.
#   4. If the temp credential is corrupted, we restore global from backup
#      and bail -- never copy garbage back.
#   5. The backup is preserved so you can manually restore later.
#
# REMAINING RISK
#   * Anthropic's OAuth MAY single-use the refresh token. If so, the moment
#     the first concurrent refresh succeeds the OLD refresh token (held in
#     global) is invalidated server-side. We handle this by syncing the new
#     credential back to global at end-of-test. Worst case: re-login needed.
#   * If the spawn(s) themselves fail (e.g. all 5 refreshes fail because
#     of a serialized rate limit), the temp credential may be invalid AND
#     the global may also be invalid (if the first refresh got far enough).
#     In that case the script prints "MANUAL RE-LOGIN REQUIRED".

$ErrorActionPreference = 'Stop'
$SpikeRoot = $PSScriptRoot
$ResultsDir = Join-Path $SpikeRoot 'results'
$BackupDir = Join-Path $SpikeRoot 'backup'
New-Item -ItemType Directory -Force -Path $ResultsDir, $BackupDir | Out-Null

$LogPath = Join-Path $ResultsDir ("h1-rotation-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))
function Log($msg) {
  $line = "[{0:HH:mm:ss}] {1}" -f (Get-Date), $msg
  Write-Host $line
  Add-Content -Path $LogPath -Value $line
}

# --- 1. Backup global cred --------------------------------------------
$GlobalCred = Join-Path $env:USERPROFILE '.claude\.credentials.json'
if (-not (Test-Path $GlobalCred)) {
  Log "FATAL: global .credentials.json missing at $GlobalCred. Run 'claude auth login' first."
  exit 1
}

$BackupPath = Join-Path $BackupDir ("global-pre-rotation-{0:yyyyMMdd-HHmmss}.json" -f (Get-Date))
Copy-Item -Path $GlobalCred -Destination $BackupPath -Force
Log "Backed up global credentials -> $BackupPath"

# --- 2. Sanity-check current state ------------------------------------
$preStatus = & claude auth status --json 2>&1 | ConvertFrom-Json
if (-not $preStatus.loggedIn) {
  Log "FATAL: pre-test 'claude auth status' says NOT logged in. Aborting."
  exit 1
}
Log "Pre-test status: loggedIn=$($preStatus.loggedIn) email=$($preStatus.email) sub=$($preStatus.subscriptionType)"

# --- 3. Build temp configDir with expired-token copy ------------------
$TestDir = Join-Path $env:TEMP ("glyph-spike-h1-rot-{0}" -f ([guid]::NewGuid().ToString('N').Substring(0,8)))
New-Item -ItemType Directory -Force -Path $TestDir | Out-Null
$TestCred = Join-Path $TestDir '.credentials.json'

$cred = Get-Content $GlobalCred -Raw | ConvertFrom-Json
$originalExpiresAt = $cred.claudeAiOauth.expiresAt
$originalAccessTokenHash = ((New-Object Security.Cryptography.SHA256Managed).ComputeHash([Text.Encoding]::UTF8.GetBytes($cred.claudeAiOauth.accessToken)) | ForEach-Object { $_.ToString('x2') }) -join ''
$originalRefreshTokenHash = ((New-Object Security.Cryptography.SHA256Managed).ComputeHash([Text.Encoding]::UTF8.GetBytes($cred.claudeAiOauth.refreshToken)) | ForEach-Object { $_.ToString('x2') }) -join ''

# Push expiresAt 1 hour into the past
$cred.claudeAiOauth.expiresAt = [DateTimeOffset]::UtcNow.AddHours(-1).ToUnixTimeMilliseconds()
$cred | ConvertTo-Json -Depth 10 | Set-Content -Path $TestCred -Encoding utf8
Log "Test configDir = $TestDir"
Log "Original expiresAt = $originalExpiresAt"
Log "Mutated expiresAt  = $($cred.claudeAiOauth.expiresAt) (1 hour in the past)"
Log "Original accessToken sha256[..12]:  $($originalAccessTokenHash.Substring(0,12))"
Log "Original refreshToken sha256[..12]: $($originalRefreshTokenHash.Substring(0,12))"

# --- 4. Fire N concurrent spawns and watch them race rotation ---------
$Concurrency = 5
$Prompt = 'say only the word PONG and nothing else'
Log "Firing $Concurrency concurrent claude -p (each will see expired token and attempt refresh)..."
$sw = [Diagnostics.Stopwatch]::StartNew()
$jobs = @()
for ($i = 0; $i -lt $Concurrency; $i++) {
  $jobs += Start-Job -ScriptBlock {
    param($prompt, $configDir, $idx)
    $env:CLAUDE_CONFIG_DIR = $configDir
    $out = & claude -p $prompt 2>&1
    [PSCustomObject]@{
      idx = $idx
      exitCode = $LASTEXITCODE
      outLength = ($out | Out-String).Length
      first120 = ($out | Out-String).Trim().Substring(0, [Math]::Min(120, ($out | Out-String).Trim().Length))
    }
  } -ArgumentList $Prompt, $TestDir, $i
}
$results = $jobs | Wait-Job | Receive-Job
$jobs | Remove-Job
$sw.Stop()

$okCount = 0
$failCount = 0
foreach ($r in $results) {
  $tag = if ($r.exitCode -eq 0) { '[OK]' } else { '[FAIL]' }
  if ($r.exitCode -eq 0) { $okCount++ } else { $failCount++ }
  Log "  $tag spawn[$($r.idx)] exit=$($r.exitCode) outLen=$($r.outLength) first120='$($r.first120)'"
}
Log "Elapsed: $($sw.ElapsedMilliseconds)ms ; ok=$okCount fail=$failCount / $Concurrency"

# --- 5. Inspect post-test credential state ----------------------------
$postOk = $false
$rotated = $false
try {
  $postCred = Get-Content $TestCred -Raw | ConvertFrom-Json
  if ($postCred.claudeAiOauth -and $postCred.claudeAiOauth.accessToken -and $postCred.claudeAiOauth.refreshToken) {
    $postOk = $true
    $postAccessTokenHash = ((New-Object Security.Cryptography.SHA256Managed).ComputeHash([Text.Encoding]::UTF8.GetBytes($postCred.claudeAiOauth.accessToken)) | ForEach-Object { $_.ToString('x2') }) -join ''
    $postRefreshTokenHash = ((New-Object Security.Cryptography.SHA256Managed).ComputeHash([Text.Encoding]::UTF8.GetBytes($postCred.claudeAiOauth.refreshToken)) | ForEach-Object { $_.ToString('x2') }) -join ''
    $accessRotated  = $postAccessTokenHash  -ne $originalAccessTokenHash
    $refreshRotated = $postRefreshTokenHash -ne $originalRefreshTokenHash
    $rotated = $accessRotated -or $refreshRotated
    Log "Post-test credential PARSE_OK schema_complete=true"
    Log "  accessToken  rotated: $accessRotated  (sha256[..12]: $($postAccessTokenHash.Substring(0,12)))"
    Log "  refreshToken rotated: $refreshRotated (sha256[..12]: $($postRefreshTokenHash.Substring(0,12)))"
    Log "  new expiresAt: $($postCred.claudeAiOauth.expiresAt) ($([DateTimeOffset]::FromUnixTimeMilliseconds([long]$postCred.claudeAiOauth.expiresAt).UtcDateTime))"
  } else {
    Log "[FAIL] Post-test credential MISSING REQUIRED FIELDS"
  }
} catch {
  Log "[FAIL] Post-test credential PARSE FAILED: $_"
}

# --- 6. Verdict + sync decision ---------------------------------------
$verdict = ''
if (-not $postOk) {
  $verdict = "FAIL (H1-rotation confirmed: credential file corrupted by concurrent rotation)"
} elseif ($failCount -eq 0) {
  $verdict = "PASS (all $Concurrency concurrent rotations succeeded; rotated=$rotated)"
} elseif ($okCount -gt 0 -and $rotated) {
  $verdict = "PARTIAL ($okCount/$Concurrency succeeded, $failCount failed, but credential intact and rotated. Likely some spawns lost the rotation race but the credential survived.)"
} else {
  $verdict = "FAIL (no spawn succeeded; rotation likely failed for all)"
}
Log "VERDICT: $verdict"

# --- 7. Sync rotated credential back to global (if rotated cleanly) ---
if ($postOk -and $rotated) {
  Log "Syncing rotated credential back to global ($GlobalCred) so the global session uses the new tokens..."
  Copy-Item -Path $TestCred -Destination $GlobalCred -Force
  $verify = & claude auth status --json 2>&1 | ConvertFrom-Json
  if ($verify.loggedIn) {
    Log "  [OK] global 'claude auth status' confirms loggedIn=true after sync (email=$($verify.email))"
  } else {
    Log "  [WARN] global 'claude auth status' says NOT loggedIn after sync. Restoring backup..."
    Copy-Item -Path $BackupPath -Destination $GlobalCred -Force
    Log "  Restored. MANUAL RE-LOGIN MAY BE REQUIRED: claude auth login --claudeai"
  }
} elseif (-not $postOk) {
  Log "Temp credential is corrupted. NOT syncing back. Global credential still on original (pre-rotation) tokens."
  Log "  If natural expiry hits the global token, you may need to re-login: claude auth login --claudeai"
} else {
  Log "No rotation happened (token unchanged). Global credential untouched."
}

# --- 8. Cleanup --------------------------------------------------------
Remove-Item -Recurse -Force -Path $TestDir
Log "Cleaned up test dir $TestDir"
Log "Backup preserved at: $BackupPath"
Log "Full log: $LogPath"
