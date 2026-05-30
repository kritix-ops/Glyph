// Runtime capability probe for the installed Claude CLI.
//
// Phase 2b of _plans/2026-05-29-cli-version-handling.md.
//
// What this is: a one-shot async function that spawns `claude --print
// --output-format stream-json` against a fixed micro-prompt, reads the
// first `system/init` event off stdout, validates that it carries every
// field Glyph relies on, kills the subprocess, and returns a
// ProbeVerdict the rest of the backend stores in
// ClaudeProbeVerdict + an on-disk cache.
//
// Why this exists: the hand-stamped version pin used to fire warnings
// whenever the installed CLI was newer than the const, which was noise
// because the CLI auto-updates. The new model trusts the CLI by default
// and only warns when a real contract break is detected. The probe is
// the detector.
//
// Cost note (rule 8): the probe issues a real `claude --print` call,
// which means one short Claude API turn. With a four-token prompt and
// the subprocess killed as soon as system/init lands, the typical cost
// per probe is well under 100 input tokens and ~0 output tokens (we
// kill before the assistant streams). The probe only runs when the
// installed CLI version differs from the cached verdict's version, so
// in steady state the cost is zero. Documented here so a future
// maintainer doesn't go hunting for a phantom expense.
//
// Cache shape (on disk at app-local-data/cli_probe_cache.json): the
// serialized ProbeVerdict, no envelope. Drop and rewrite on every probe
// run. Corrupt cache = empty cache (logged, not fatal).
//
// What the probe deliberately does NOT do:
// - Touch the network outside the spawned claude process.
// - Time out the assistant turn (we kill on first init, the assistant
//   never finishes).
// - Validate stream-event types beyond system/init (the dispatcher's
//   unknown-event path handles new event types as drift, not breakage).
//
// What the probe DOES pass:
// - `--bare` to skip SessionStart hooks, LSP startup, and plugin load.
//   Empirically (2026-05-31, claude 2.1.156, Yoav's Windows install
//   with 3 SessionStart hooks) the difference is ~25s without --bare
//   vs ~4s with. The probe is only validating the system/init envelope
//   shape, not exercising user-configured side effects, so skipping
//   that machinery is correct: hooks fire in real sessions; we don't
//   need them firing during a startup smoke check the user didn't ask
//   for. system/init still carries all 7 required fields with --bare.

use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::time::timeout;

use crate::harness::ProbeVerdict;

/// Fixed micro-prompt. Keep terse to minimize input tokens. Content
/// doesn't matter because we kill the subprocess on system/init before
/// the assistant turn produces output.
const PROBE_PROMPT: &str = "ok";

/// Hard ceiling on how long the probe is allowed to run. 15s covers a
/// slow plugin load + hook startup on a cold cache; beyond that
/// something is genuinely stuck and we'd rather record a Fail than
/// hold the startup task open forever.
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// Fields the system/init event must carry for Glyph to operate. Order
/// matches the captured 2026-05-20 stream-json contract (see
/// _plans/2026-05-20-stream-json-observed-contract.md). If a new
/// version drops one of these, the probe surfaces it as a Fail verdict
/// naming the missing field, which the Coverage panel renders verbatim.
const REQUIRED_FIELDS: &[&str] = &[
    "claude_code_version",
    "session_id",
    "cwd",
    "model",
    "tools",
    "slash_commands",
    "mcp_servers",
];

/// Filename of the on-disk verdict cache. Sits next to other Glyph
/// state under app-local-data; survives restarts so a verified CLI
/// stays verified across launches.
const CACHE_FILENAME: &str = "cli_probe_cache.json";

fn now_epoch_ms_string() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

fn cache_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut p = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app local data dir: {}", e))?;
    p.push(CACHE_FILENAME);
    Ok(p)
}

/// Read the cached verdict from disk. Returns None on missing file,
/// corrupt JSON, or any I/O error. Never panics. Logs the reason at
/// info level so a stale or unreadable cache is debuggable.
pub async fn read_cache(app: &AppHandle) -> Option<ProbeVerdict> {
    let path = match cache_path(app) {
        Ok(p) => p,
        Err(e) => {
            log::info!("[cli probe] cache path unavailable: {}", e);
            return None;
        }
    };
    let bytes = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::info!("[cli probe] cache miss (no file yet)");
            return None;
        }
        Err(e) => {
            log::warn!("[cli probe] cache read failed: {}", e);
            return None;
        }
    };
    match serde_json::from_slice::<ProbeVerdict>(&bytes) {
        Ok(v) => {
            log::info!(
                "[cli probe] cache hit cli_version={}",
                v.cli_version()
            );
            Some(v)
        }
        Err(e) => {
            log::warn!("[cli probe] cache parse failed (treating as miss): {}", e);
            None
        }
    }
}

/// Write the verdict to disk. Best-effort: logs and returns the error
/// string on failure, but the caller treats a failed cache write as
/// non-fatal (the in-memory verdict is still authoritative for this
/// run).
pub async fn write_cache(app: &AppHandle, verdict: &ProbeVerdict) -> Result<(), String> {
    let path = cache_path(app)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("mkdir {}: {}", parent.display(), e))?;
    }
    let bytes = serde_json::to_vec_pretty(verdict)
        .map_err(|e| format!("serialize: {}", e))?;
    tokio::fs::write(&path, bytes)
        .await
        .map_err(|e| format!("write {}: {}", path.display(), e))?;
    log::info!(
        "[cli probe] cache wrote cli_version={}",
        verdict.cli_version()
    );
    Ok(())
}

/// Validate the system/init payload. Returns Ok(()) when every required
/// field is present (regardless of value), or Err with a short
/// human-readable name for the first missing field. The error string is
/// what surfaces in the red banner; keep it terse and grep-friendly.
fn validate_init_fields(init: &Value) -> Result<(), String> {
    for field in REQUIRED_FIELDS {
        if init.get(field).is_none() {
            return Err(format!("missing field: {}", field));
        }
    }
    Ok(())
}

/// Result of probing one stdout stream. Internal helper that the
/// public `probe_cli_compat` wraps with subprocess management +
/// timeout.
enum StreamResult {
    InitFound { cli_version: String },
    InitMissingField { detail: String },
    StreamEnded,
    ParseError(String),
}

async fn read_until_init<R: tokio::io::AsyncRead + Unpin>(reader: R) -> StreamResult {
    let mut lines = BufReader::new(reader).lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => {
                if line.trim().is_empty() {
                    continue;
                }
                let parsed: Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(e) => {
                        return StreamResult::ParseError(format!(
                            "stream-json parse: {}",
                            e
                        ));
                    }
                };
                let is_init = parsed.get("type").and_then(|v| v.as_str()) == Some("system")
                    && parsed.get("subtype").and_then(|v| v.as_str()) == Some("init");
                if !is_init {
                    continue;
                }
                if let Err(detail) = validate_init_fields(&parsed) {
                    return StreamResult::InitMissingField { detail };
                }
                let cli_version = parsed
                    .get("claude_code_version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                return StreamResult::InitFound { cli_version };
            }
            Ok(None) => return StreamResult::StreamEnded,
            Err(e) => return StreamResult::ParseError(format!("stdout read: {}", e)),
        }
    }
}

/// Run the probe end-to-end against the user's installed `claude`
/// binary. Always returns a verdict (Pass or Fail); never panics, never
/// propagates a Result. Timeout, spawn failure, stream EOF before init,
/// or any field missing all map to a Fail with a short reason.
///
/// `cli_version_hint` is used as a fallback if the system/init payload
/// somehow lacks claude_code_version (defensive). The probe's own
/// extracted version takes priority when present.
pub async fn probe_cli_compat(cli_version_hint: &str) -> ProbeVerdict {
    log::info!("[cli probe] begin cli_version_hint={}", cli_version_hint);

    let spawn_result = Command::new("claude")
        // --bare skips SessionStart hooks, LSP startup, and plugin load.
        // See module-level comment for the empirical 25s -> 4s timing.
        .arg("--bare")
        .arg("--print")
        .arg("--output-format")
        .arg("stream-json")
        .arg("--verbose")
        .arg("--max-turns")
        .arg("1")
        .arg(PROBE_PROMPT)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn();

    let mut child = match spawn_result {
        Ok(c) => c,
        Err(e) => {
            let detail = format!("spawn claude: {}", e);
            log::warn!("[cli probe] spawn failed: {}", e);
            return ProbeVerdict::Fail {
                cli_version: cli_version_hint.to_string(),
                probed_at: now_epoch_ms_string(),
                detail,
            };
        }
    };

    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            let detail = "stdout pipe missing".to_string();
            log::warn!("[cli probe] {}", detail);
            let _ = child.kill().await;
            return ProbeVerdict::Fail {
                cli_version: cli_version_hint.to_string(),
                probed_at: now_epoch_ms_string(),
                detail,
            };
        }
    };

    let timed = timeout(PROBE_TIMEOUT, read_until_init(stdout)).await;

    // Kill the subprocess regardless of outcome. We have everything we
    // need by the time read_until_init resolves.
    let _ = child.kill().await;

    let verdict = match timed {
        Ok(StreamResult::InitFound { cli_version }) => {
            log::info!(
                "[cli probe] pass cli_version_observed={}",
                cli_version
            );
            ProbeVerdict::Pass {
                cli_version: if cli_version.is_empty() {
                    cli_version_hint.to_string()
                } else {
                    cli_version
                },
                probed_at: now_epoch_ms_string(),
            }
        }
        Ok(StreamResult::InitMissingField { detail }) => {
            log::warn!("[cli probe] fail detail={}", detail);
            ProbeVerdict::Fail {
                cli_version: cli_version_hint.to_string(),
                probed_at: now_epoch_ms_string(),
                detail,
            }
        }
        Ok(StreamResult::StreamEnded) => {
            let detail = "stream ended before system/init".to_string();
            log::warn!("[cli probe] {}", detail);
            ProbeVerdict::Fail {
                cli_version: cli_version_hint.to_string(),
                probed_at: now_epoch_ms_string(),
                detail,
            }
        }
        Ok(StreamResult::ParseError(detail)) => {
            log::warn!("[cli probe] parse error: {}", detail);
            ProbeVerdict::Fail {
                cli_version: cli_version_hint.to_string(),
                probed_at: now_epoch_ms_string(),
                detail,
            }
        }
        Err(_) => {
            let detail = format!("probe timeout after {}s", PROBE_TIMEOUT.as_secs());
            log::warn!("[cli probe] {}", detail);
            ProbeVerdict::Fail {
                cli_version: cli_version_hint.to_string(),
                probed_at: now_epoch_ms_string(),
                detail,
            }
        }
    };

    verdict
}

/// Decide whether the cached verdict is still authoritative for the
/// currently installed CLI. Pure version comparison: if the cached
/// verdict was probed against the same version string we just observed,
/// trust the cache. Anything else means the CLI changed under us and
/// the cache is stale.
pub fn cache_is_fresh(cached: &ProbeVerdict, installed: &str) -> bool {
    cached.cli_version().trim() == installed.trim()
}

/// Read the persisted setting that gates the startup probe. Defaults
/// to `true` (probe runs) when the settings file is absent, unreadable,
/// or doesn't carry the key. Conservative: a missing setting must NOT
/// silently disable the safety net.
///
/// Manual re-checks via `glyph_recheck_cli_probe` ignore this gate by
/// design; the user explicitly clicking a button is consent enough.
fn probe_enabled_in_settings() -> bool {
    let Some(settings) = crate::boot_manifest::read_settings_value() else {
        return true;
    };
    settings
        .get("harness")
        .and_then(|h| h.get("probeCompat"))
        .and_then(|p| p.get("enabled"))
        .and_then(|e| e.as_bool())
        .unwrap_or(true)
}

/// Run the startup probe flow: hydrate the cache, decide whether to
/// re-probe, do it if needed, persist the verdict, and update the
/// shared state. Called from the existing preflight task in lib.rs
/// after the installed version has been captured.
///
/// The user-facing setting `harness.probeCompat.enabled` (default ON)
/// gates the subprocess spawn. When disabled, the cache is still
/// hydrated so a previously-Verified verdict carries over across
/// launches, but the live probe never runs and a missing/stale cache
/// leaves the verdict empty (status falls back to Healthy: above-floor,
/// no probe verdict).
pub async fn run_startup_probe(app: AppHandle, installed_version: String) {
    let cached = read_cache(&app).await;
    if let Some(ref v) = cached {
        if cache_is_fresh(v, &installed_version) {
            log::info!(
                "[cli probe] startup skip (cache fresh) cli_version={}",
                installed_version
            );
            seed_state(&app, v.clone());
            return;
        }
        log::info!(
            "[cli probe] startup re-probe (cache stale) cached_version={} installed_version={}",
            v.cli_version(),
            installed_version
        );
    } else {
        log::info!(
            "[cli probe] startup probe (no cache) installed_version={}",
            installed_version
        );
    }

    if !probe_enabled_in_settings() {
        log::info!(
            "[cli probe] startup skip (disabled by harness.probeCompat.enabled=false)"
        );
        return;
    }

    let verdict = probe_cli_compat(&installed_version).await;
    if let Err(e) = write_cache(&app, &verdict).await {
        log::warn!("[cli probe] cache write failed: {}", e);
    }
    seed_state(&app, verdict);
}

/// Push a verdict into the shared `ClaudeProbeVerdict` Mutex so
/// glyph_get_claude_version + the in-session notice logic see it. Split
/// from the probe so callers (startup, manual re-check, test setup) can
/// reuse the seeding without copy-pasting Mutex acquire boilerplate.
fn seed_state(app: &AppHandle, verdict: ProbeVerdict) {
    // Mirror the lib.rs Mutex pattern: bind the State, then bind the
    // lock guard, then assign. Inner block scopes the guard so it drops
    // before `state` does. The lib.rs codebase relies on `.unwrap()` for
    // mutex lock results because PoisonError on startup state is a
    // crash-worthy invariant; matching that convention here.
    let state: tauri::State<crate::ClaudeProbeVerdict> = app.state();
    {
        let mut slot = state.0.lock().unwrap();
        *slot = Some(verdict);
    }
}

/// Manual re-check triggered from Settings -> Claude Coverage. Always
/// re-runs the probe (ignores cache freshness), updates state, and
/// returns the fresh verdict to the renderer so the pill flips
/// immediately.
#[tauri::command]
pub async fn glyph_recheck_cli_probe(app: AppHandle) -> Result<ProbeVerdict, String> {
    // Pull the installed version out of state. If the preflight hasn't
    // run yet (cold launch race), bail with a clear error rather than
    // probing against an empty version string.
    let installed = {
        let info: tauri::State<crate::ClaudeCliVersionInfo> = app.state();
        let slot = info
            .0
            .lock()
            .map_err(|_| "version state Mutex poisoned".to_string())?;
        slot.clone()
    };
    let installed = installed.ok_or_else(|| "installed version not yet captured".to_string())?;
    log::info!(
        "[cli probe] manual recheck installed_version={}",
        installed
    );
    let verdict = probe_cli_compat(&installed).await;
    if let Err(e) = write_cache(&app, &verdict).await {
        log::warn!("[cli probe] manual recheck cache write failed: {}", e);
    }
    seed_state(&app, verdict.clone());
    Ok(verdict)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn full_init() -> Value {
        json!({
            "type": "system",
            "subtype": "init",
            "cwd": "C:\\\\Projects\\\\Glyph",
            "session_id": "abc",
            "tools": ["Bash", "Read"],
            "slash_commands": ["/clear"],
            "mcp_servers": [],
            "model": "claude-opus-4-7",
            "claude_code_version": "2.1.156"
        })
    }

    #[test]
    fn validate_passes_when_all_fields_present() {
        assert!(validate_init_fields(&full_init()).is_ok());
    }

    #[test]
    fn validate_fails_when_claude_code_version_missing() {
        let mut init = full_init();
        init.as_object_mut().unwrap().remove("claude_code_version");
        let err = validate_init_fields(&init).unwrap_err();
        assert!(err.contains("claude_code_version"), "got: {}", err);
    }

    #[test]
    fn validate_fails_when_tools_missing() {
        let mut init = full_init();
        init.as_object_mut().unwrap().remove("tools");
        let err = validate_init_fields(&init).unwrap_err();
        assert!(err.contains("tools"), "got: {}", err);
    }

    #[test]
    fn validate_fails_when_session_id_missing() {
        let mut init = full_init();
        init.as_object_mut().unwrap().remove("session_id");
        let err = validate_init_fields(&init).unwrap_err();
        assert!(err.contains("session_id"), "got: {}", err);
    }

    #[test]
    fn validate_tolerates_empty_arrays() {
        // slash_commands being [] is legitimate (no custom commands
        // installed). Required means "field exists", not "field
        // non-empty".
        let mut init = full_init();
        init["slash_commands"] = json!([]);
        init["tools"] = json!([]);
        init["mcp_servers"] = json!([]);
        assert!(validate_init_fields(&init).is_ok());
    }

    #[test]
    fn validate_reports_first_missing_field_only() {
        // When several fields are missing, return the first per
        // REQUIRED_FIELDS order. Keeps the banner deterministic across
        // runs.
        let mut init = full_init();
        init.as_object_mut().unwrap().remove("tools");
        init.as_object_mut().unwrap().remove("claude_code_version");
        let err = validate_init_fields(&init).unwrap_err();
        // claude_code_version comes first in REQUIRED_FIELDS.
        assert!(
            err.contains("claude_code_version"),
            "expected first-missing field, got: {}",
            err
        );
    }

    // ─── read_until_init tests ─────────────────────────────────────

    async fn read_str(input: &str) -> StreamResult {
        read_until_init(input.as_bytes()).await
    }

    #[tokio::test]
    async fn read_until_init_finds_init_in_first_line() {
        let line = serde_json::to_string(&full_init()).unwrap();
        let input = format!("{}\n", line);
        match read_str(&input).await {
            StreamResult::InitFound { cli_version } => {
                assert_eq!(cli_version, "2.1.156");
            }
            other => panic!("expected InitFound, got something else: {:?}", match other {
                StreamResult::InitMissingField { detail } => detail,
                StreamResult::StreamEnded => "StreamEnded".to_string(),
                StreamResult::ParseError(e) => format!("ParseError: {}", e),
                StreamResult::InitFound { .. } => unreachable!(),
            }),
        }
    }

    #[tokio::test]
    async fn read_until_init_skips_hook_events_before_init() {
        // Real 2.1.156 streams emit SessionStart hook events ahead of
        // system/init. The probe must skip past them.
        let hook = r#"{"type":"system","subtype":"hook_started","hook_id":"x","hook_name":"SessionStart:startup"}"#;
        let init_line = serde_json::to_string(&full_init()).unwrap();
        let input = format!("{}\n{}\n{}\n", hook, hook, init_line);
        let res = read_str(&input).await;
        assert!(matches!(res, StreamResult::InitFound { .. }));
    }

    #[tokio::test]
    async fn read_until_init_fails_on_missing_field() {
        let mut init = full_init();
        init.as_object_mut().unwrap().remove("tools");
        let line = serde_json::to_string(&init).unwrap();
        let input = format!("{}\n", line);
        match read_str(&input).await {
            StreamResult::InitMissingField { detail } => {
                assert!(detail.contains("tools"), "got: {}", detail);
            }
            _ => panic!("expected InitMissingField"),
        }
    }

    #[tokio::test]
    async fn read_until_init_returns_stream_ended_when_no_init() {
        // Stream that emits only hook events and ends without init.
        let hook = r#"{"type":"system","subtype":"hook_started","hook_id":"x"}"#;
        let input = format!("{}\n", hook);
        let res = read_str(&input).await;
        assert!(matches!(res, StreamResult::StreamEnded));
    }

    #[tokio::test]
    async fn read_until_init_returns_parse_error_on_garbage() {
        let input = "this is not json\n";
        match read_str(input).await {
            StreamResult::ParseError(detail) => {
                assert!(detail.contains("parse") || detail.contains("expected"));
            }
            _ => panic!("expected ParseError"),
        }
    }

    #[tokio::test]
    async fn read_until_init_skips_blank_lines() {
        let line = serde_json::to_string(&full_init()).unwrap();
        let input = format!("\n\n{}\n", line);
        let res = read_str(&input).await;
        assert!(matches!(res, StreamResult::InitFound { .. }));
    }

    // ─── cache_is_fresh ────────────────────────────────────────────

    #[test]
    fn cache_is_fresh_matches_same_version() {
        let v = ProbeVerdict::Pass {
            cli_version: "2.1.156".to_string(),
            probed_at: "0".to_string(),
        };
        assert!(cache_is_fresh(&v, "2.1.156"));
    }

    #[test]
    fn cache_is_fresh_rejects_different_version() {
        let v = ProbeVerdict::Pass {
            cli_version: "2.1.156".to_string(),
            probed_at: "0".to_string(),
        };
        assert!(!cache_is_fresh(&v, "2.1.158"));
    }

    #[test]
    fn cache_is_fresh_trims_whitespace_both_sides() {
        let v = ProbeVerdict::Pass {
            cli_version: " 2.1.156 ".to_string(),
            probed_at: "0".to_string(),
        };
        assert!(cache_is_fresh(&v, "2.1.156\n"));
    }
}
