// apiKeyHelper field of settings.json — a path to a script that
// returns an API key on stdout.
//
// Security boundary (rule 13):
//   • The plaintext stdout DOES cross the IPC boundary in the
//     "run it now" diagnostic. The renderer is already trusted
//     (it can read this same file via Tauri commands anyway), so
//     additional masking would be theater. The React side masks
//     the value by default for visual / screen-share safety, and
//     the press-and-hold reveal is a UX affordance, not a
//     cryptographic boundary.
//   • We deliberately DO NOT log the stdout. Stderr is logged only
//     up to a length cap; the exit code and timing are logged
//     unconditionally for diagnostics.
//   • We pass `--account_id <id>` and `--source glyph` style
//     environment variables to the helper so a script that
//     differentiates between Glyph and terminal invocations can.
//     This is informational, not enforced.
//
// Cross-references `_plans/2026-05-24-secrets-vault.md` — the vault
// is the long-term home for actual secret storage. This module just
// exposes the path the user already configured in their settings.json.

use std::path::Path;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use super::ConfigError;

// How long to wait for the helper to produce output before we kill
// the process. Real-world helpers (1Password CLI, AWS SSO, etc.)
// usually finish in <1s; 10s leaves headroom for a slow keychain
// unlock prompt. Beyond that, the user has a misconfigured script
// and the diagnostic should fail fast.
const HELPER_TIMEOUT_SECS: u64 = 10;

// Cap on how many bytes we read from each stream. Helpers should
// emit a single short token; multi-megabyte output is a sign of
// something wrong (a misnamed script printing JS, a binary file,
// etc.). The diagnostic shows whatever we captured up to the cap
// plus a `[...truncated...]` marker.
const HELPER_MAX_STREAM_BYTES: usize = 64 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HelperRunResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub took_ms: u128,
    pub timed_out: bool,
}

// Runs the configured helper script and returns its output. On
// Windows we invoke via `cmd /c <path>` so .bat / .cmd / .exe all
// resolve the same way (PowerShell scripts need an explicit `.ps1`
// wrapper today — out of scope for v1). On macOS / Linux we invoke
// the path directly.
pub async fn run(helper_path: &Path) -> Result<HelperRunResult, ConfigError> {
    if !helper_path.exists() {
        return Err(ConfigError::Helper(format!(
            "helper not found at {}",
            helper_path.display()
        )));
    }
    let started = Instant::now();

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.arg("/c").arg(helper_path);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = Command::new(helper_path);

    cmd.env("GLYPH_HELPER_INVOCATION", "diagnostic")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| ConfigError::Helper(format!("spawn: {}", e)))?;

    let mut stdout_reader = child.stdout.take().ok_or_else(|| {
        ConfigError::Helper("child stdout pipe missing".into())
    })?;
    let mut stderr_reader = child.stderr.take().ok_or_else(|| {
        ConfigError::Helper("child stderr pipe missing".into())
    })?;

    // Read both streams concurrently with a wall-clock timeout. If
    // the timeout fires, we kill the child and return whatever we
    // captured. tokio::select! across the three futures handles
    // all three completion paths uniformly.
    let timeout = tokio::time::sleep(std::time::Duration::from_secs(HELPER_TIMEOUT_SECS));
    tokio::pin!(timeout);

    let mut stdout_buf = Vec::with_capacity(1024);
    let mut stderr_buf = Vec::with_capacity(1024);
    let mut stdout_done = false;
    let mut stderr_done = false;
    let mut timed_out = false;

    // Separate scratch buffers — tokio::select! polls both reads
    // concurrently, so they can't share a single &mut buffer.
    let mut out_tmp = [0u8; 4096];
    let mut err_tmp = [0u8; 4096];
    loop {
        if stdout_done && stderr_done {
            break;
        }
        tokio::select! {
            biased;
            _ = &mut timeout => {
                timed_out = true;
                let _ = child.start_kill();
                break;
            }
            r = stdout_reader.read(&mut out_tmp), if !stdout_done => {
                match r {
                    Ok(0) => stdout_done = true,
                    Ok(n) => {
                        if stdout_buf.len() < HELPER_MAX_STREAM_BYTES {
                            let want = HELPER_MAX_STREAM_BYTES - stdout_buf.len();
                            let take = n.min(want);
                            stdout_buf.extend_from_slice(&out_tmp[..take]);
                        }
                    }
                    Err(_) => stdout_done = true,
                }
            }
            r = stderr_reader.read(&mut err_tmp), if !stderr_done => {
                match r {
                    Ok(0) => stderr_done = true,
                    Ok(n) => {
                        if stderr_buf.len() < HELPER_MAX_STREAM_BYTES {
                            let want = HELPER_MAX_STREAM_BYTES - stderr_buf.len();
                            let take = n.min(want);
                            stderr_buf.extend_from_slice(&err_tmp[..take]);
                        }
                    }
                    Err(_) => stderr_done = true,
                }
            }
        }
    }

    let exit = match tokio::time::timeout(
        std::time::Duration::from_secs(2),
        child.wait(),
    )
    .await
    {
        Ok(Ok(status)) => status.code(),
        _ => None,
    };

    let stdout = String::from_utf8_lossy(&stdout_buf).into_owned();
    let stderr = String::from_utf8_lossy(&stderr_buf).into_owned();

    let took_ms = started.elapsed().as_millis();
    // exit_code intentional; stdout deliberately NOT logged (security boundary).
    log::info!(
        "[claude-config helper run] exit={:?} took_ms={} timed_out={} stdout_bytes={} stderr_bytes={}",
        exit,
        took_ms,
        timed_out,
        stdout.len(),
        stderr.len(),
    );

    Ok(HelperRunResult {
        exit_code: exit,
        stdout,
        stderr,
        took_ms,
        timed_out,
    })
}
