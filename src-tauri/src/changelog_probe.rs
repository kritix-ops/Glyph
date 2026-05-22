// Manual changelog probe.
//
// Phase 1 of _plans/2026-05-22-claude-coverage-full-handling.md.
//
// What this is: one Tauri command, `glyph_probe_changelog`, that fetches
// `https://code.claude.com/changelog` from Rust and returns the response
// body as a string. The frontend in SettingsView.tsx parses the body for
// headlines.
//
// Why this lives in Rust instead of the renderer: the renderer-side
// `fetch()` is blocked by Glyph's CSP (`connect-src` only lists
// `api.anthropic.com` and localhost), so the original frontend probe
// returned the generic `TypeError: Failed to fetch`. Even with CSP
// loosened, `code.claude.com` does not return CORS headers for the
// `tauri://localhost` origin. Rust has neither constraint.
//
// Security shape (rule 13 of CLAUDE.md):
// - URL is hardcoded. No caller-provided input → no SSRF surface.
// - HTTPS-only, via rustls-tls. No native-tls / system trust store.
// - `redirect::Policy::none()` — no redirects followed at all.
// - 10s total timeout.
// - 256 KiB body cap, enforced after the bytes arrive.
// - Custom User-Agent so server-side logs can identify Glyph traffic.
// - No cookies. No auth headers. No body. GET only.
//
// Errors are mapped to short user-readable strings (`timeout`, `network`,
// `http <code>`, `too large`). The frontend renders them verbatim in the
// Coverage panel.

use std::time::Duration;

/// Hardcoded URL. Not a parameter on purpose — see module-level comment.
const CHANGELOG_URL: &str = "https://code.claude.com/changelog";

/// Hard cap on response body. Matches the existing 256 KiB cap that the
/// frontend used to enforce post-fetch; keeping the same number so the
/// observable behaviour doesn't change.
const MAX_BODY_BYTES: usize = 256 * 1024;

/// Total request timeout. The probe is opt-in (user clicks "Check now"),
/// so a generous-but-bounded 10s is fine — we'd rather error than spin
/// indefinitely on a slow upstream.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// User-Agent header. Lets the upstream identify Glyph traffic and
/// throttle us specifically if we ever misbehave. Versioned so a future
/// breakage can be tied to a Glyph release.
const USER_AGENT: &str = concat!("Glyph/", env!("CARGO_PKG_VERSION"));

#[tauri::command]
pub async fn glyph_probe_changelog() -> Result<String, String> {
    log::info!("[changelog probe] begin url={}", CHANGELOG_URL);

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT)
        .https_only(true)
        .build()
        .map_err(|e| {
            log::warn!("[changelog probe] client build failed err={}", e);
            format!("client setup: {}", e)
        })?;

    let response = client
        .get(CHANGELOG_URL)
        .send()
        .await
        .map_err(|e| {
            // reqwest groups timeout / connect / DNS into one Error type;
            // we tease them apart for the user-facing message because
            // "timeout" vs "network" tells the user very different things
            // (slow upstream vs. their own connection broken).
            let kind = if e.is_timeout() {
                "timeout"
            } else if e.is_connect() {
                "network"
            } else if e.is_redirect() {
                "redirect blocked"
            } else {
                "fetch"
            };
            log::warn!("[changelog probe] err kind={} detail={}", kind, e);
            kind.to_string()
        })?;

    let status = response.status();
    if !status.is_success() {
        log::warn!("[changelog probe] http status={}", status.as_u16());
        return Err(format!("http {}", status.as_u16()));
    }

    let bytes = response.bytes().await.map_err(|e| {
        log::warn!("[changelog probe] body read failed err={}", e);
        "read".to_string()
    })?;

    if bytes.len() > MAX_BODY_BYTES {
        log::warn!(
            "[changelog probe] body too large bytes={} cap={}",
            bytes.len(),
            MAX_BODY_BYTES
        );
        return Err(format!("too large ({} bytes)", bytes.len()));
    }

    let body = String::from_utf8_lossy(&bytes).into_owned();
    log::info!("[changelog probe] ok bytes={}", body.len());
    Ok(body)
}
