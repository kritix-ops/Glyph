# H2: Concurrent `claude -p` against TWO DIFFERENT CLAUDE_CONFIG_DIRs are
# safe (no cross-contamination, no file-system races).
#
# Prereqs:
#   * H3 has already run successfully and you have a valid second
#     credential at -SecondConfigDir.
#   * The first credential is your normal global ~/.claude/.credentials.json.
#
# Usage: .\h2.ps1 -SecondConfigDir 'C:\Users\Yoav\AppData\Local\Temp\glyph-spike-h3-XXXX'

param(
  [Parameter(Mandatory=$true)]
  [string]$SecondConfigDir
)

$ErrorActionPreference = 'Stop'
$SpikeRoot = $PSScriptRoot
$ResultsDir = Join-Path $SpikeRoot 'results'
New-Item -ItemType Directory -Force -Path $ResultsDir | Out-Null

$LogPath = Join-Path $ResultsDir ("h2-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))
function Log($msg) {
  $line = "[{0:HH:mm:ss}] {1}" -f (Get-Date), $msg
  Write-Host $line
  Add-Content -Path $LogPath -Value $line
}

# --- Verify both creds exist ------------------------------------------
$FirstConfigDir = Join-Path $env:USERPROFILE '.claude'
$FirstCred  = Join-Path $FirstConfigDir '.credentials.json'
$SecondCred = Join-Path $SecondConfigDir '.credentials.json'

if (-not (Test-Path $FirstCred)) { Log "FATAL: first cred missing at $FirstCred"; exit 1 }
if (-not (Test-Path $SecondCred)) { Log "FATAL: second cred missing at $SecondCred"; exit 1 }

$firstHash  = (Get-FileHash $FirstCred  -Algorithm SHA256).Hash
$secondHash = (Get-FileHash $SecondCred -Algorithm SHA256).Hash
Log "First  configDir: $FirstConfigDir  (sha256[..12]: $($firstHash.Substring(0,12)))"
Log "Second configDir: $SecondConfigDir  (sha256[..12]: $($secondHash.Substring(0,12)))"

# --- Confirm they identify differently --------------------------------
# NOTE: do NOT use `2>&1` here. In PowerShell 5.1, merging a native exe's
# stderr into a pipeline that ends in ConvertFrom-Json wraps each stderr
# line as a NativeCommandError and breaks the parse even when exit=0.
# `claude auth status --json` writes the JSON to stdout cleanly; stderr
# noise (if any) we can ignore for the identity probe.
$env:CLAUDE_CONFIG_DIR = $FirstConfigDir
$firstRaw = & claude auth status --json
$first = $firstRaw | ConvertFrom-Json
$env:CLAUDE_CONFIG_DIR = $SecondConfigDir
$secondRaw = & claude auth status --json
$second = $secondRaw | ConvertFrom-Json
Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue

Log "First  identifies as: email=$($first.email)  org=$($first.orgName)  sub=$($first.subscriptionType)"
Log "Second identifies as: email=$($second.email) org=$($second.orgName) sub=$($second.subscriptionType)"

# --- Run the race -----------------------------------------------------
$Rounds = 3
$PerConfig = 3   # 3 concurrent against EACH config => 6 total per round
$Prompt = 'say only the word PING and nothing else'
$AnyCorruption = $false

for ($round = 1; $round -le $Rounds; $round++) {
  Log "Round $round / $Rounds  (concurrency: ${PerConfig} against first + ${PerConfig} against second)"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $jobs = @()

  for ($i = 0; $i -lt $PerConfig; $i++) {
    $jobs += Start-Job -ScriptBlock {
      param($prompt, $configDir, $tag, $idx)
      $env:CLAUDE_CONFIG_DIR = $configDir
      $out = & claude -p $prompt
      [PSCustomObject]@{ tag=$tag; idx=$idx; exitCode=$LASTEXITCODE; outLen=($out|Out-String).Length; first40=($out|Out-String).Trim().Substring(0,[Math]::Min(40,($out|Out-String).Trim().Length)) }
    } -ArgumentList $Prompt, $FirstConfigDir, 'first', $i

    $jobs += Start-Job -ScriptBlock {
      param($prompt, $configDir, $tag, $idx)
      $env:CLAUDE_CONFIG_DIR = $configDir
      $out = & claude -p $prompt
      [PSCustomObject]@{ tag=$tag; idx=$idx; exitCode=$LASTEXITCODE; outLen=($out|Out-String).Length; first40=($out|Out-String).Trim().Substring(0,[Math]::Min(40,($out|Out-String).Trim().Length)) }
    } -ArgumentList $Prompt, $SecondConfigDir, 'second', $i
  }

  $results = $jobs | Wait-Job | Receive-Job
  $jobs | Remove-Job
  $sw.Stop()

  foreach ($r in $results) {
    $tag = if ($r.exitCode -eq 0) { '[OK]' } else { '[FAIL]' }
    Log "  $tag $($r.tag)[$($r.idx)] exit=$($r.exitCode) outLen=$($r.outLen) first40='$($r.first40)'"
  }
  Log "  elapsed=$($sw.ElapsedMilliseconds)ms"

  # Verify both creds untouched
  $newFirstHash  = (Get-FileHash $FirstCred  -Algorithm SHA256).Hash
  $newSecondHash = (Get-FileHash $SecondCred -Algorithm SHA256).Hash
  if ($newFirstHash -ne $firstHash) {
    Log "  [WARN] first cred file changed sha256: $($firstHash.Substring(0,12)) -> $($newFirstHash.Substring(0,12))"
    $firstHash = $newFirstHash
  } else { Log "  [OK] first cred untouched" }
  if ($newSecondHash -ne $secondHash) {
    Log "  [WARN] second cred file changed sha256: $($secondHash.Substring(0,12)) -> $($newSecondHash.Substring(0,12))"
    $secondHash = $newSecondHash
  } else { Log "  [OK] second cred untouched" }
}

Log ""
Log "H2 VERDICT: PASS if all rounds show [OK] for both first+second and no [FAIL] cross-contamination."
Log "Full log: $LogPath"
