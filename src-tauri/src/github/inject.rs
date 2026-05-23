// GH_TOKEN injection into the claude child process.
//
// Called by `start_session` in lib.rs after the `tokio::process::Command`
// has been built (cwd set, base args added) but before spawn. Reads the
// per-session GitHub binding, validates the gh-side state (account
// present, tokenSource is keyring, scopes match the workbench set),
// then injects the token as `GH_TOKEN` in the child env.
//
// Validation policy:
//   - Account-not-found in `gh auth status`: HARD FAIL. The user signed
//     out of the bound account between session create and session
//     spawn; the right answer is "tell the user, don't try to mask it."
//   - tokenSource != "keyring" on Windows: HARD FAIL. `gh` documented
//     fallback to a plain-text file when wincred is broken; we refuse
//     to feed a plain-text token into a child process.
//   - Account missing one of WORKBENCH_REQUIRED_SCOPES: WARN. We emit
//     `github:scope-warning` so the frontend can show a banner with a
//     one-click "Refresh scopes" action, but the session still spawns.
//     Rationale: Claude can do useful work on the repo without
//     `workflow` (most operations don't need it); the banner gives the
//     user an obvious fix path the moment they hit a 403.
//   - tokenSource = "fine-grained-pat": HARD FAIL until Phase F lands
//     the keyring read path. The frontend should not offer fgpat as a
//     selectable tokenSource until Phase F is shipped.
//
// Security shape:
//   - The token value is NEVER logged. Length and the public type
//     prefix only.
//   - The token is read inline at spawn, passed into `Command::env`,
//     and the local variable is dropped at function return - Glyph
//     itself retains no copy after this point.

use tauri::AppHandle;
use tokio::process::Command;

use super::{
    fgpat, gh_cli, token_prefix, GhSessionBinding, GhTokenSource, WORKBENCH_REQUIRED_SCOPES,
};

/// Validation outcome surfaced back to the spawn path so it can decide
/// whether to abort or emit a soft warning. Hard failures return Err;
/// soft warnings come back inside Ok variants so the caller can route
/// them to the right frontend event.
#[derive(Debug)]
pub struct InjectOutcome {
    /// Scopes the bound account is missing relative to
    /// `WORKBENCH_REQUIRED_SCOPES`. Empty if the account has every
    /// required scope. Non-empty means the caller should emit
    /// `github:scope-warning` so the frontend can show a banner.
    pub missing_scopes: Vec<String>,
}

/// Inject the bound account's token into `cmd` as `GH_TOKEN`. Returns
/// `Ok(InjectOutcome)` on success (token injected; outcome may carry
/// soft warnings); returns `Err(message)` on hard validation failures.
/// The caller is expected to surface the error to the user verbatim -
/// the strings are written to be human-readable.
pub async fn inject_into_command(
    app: &AppHandle,
    cmd: &mut Command,
    binding: &GhSessionBinding,
) -> Result<InjectOutcome, String> {
    log::info!(
        "[github inject] begin host={} account={} repo={} token_source={:?}",
        binding.host,
        binding.account_login,
        binding.repo_name_with_owner,
        binding.token_source
    );

    // 1. Pull the account row out of `gh auth status --json hosts`.
    //    The user might have signed out between session create and
    //    session start; surface that explicitly.
    let status = gh_cli::auth_status(app).await.map_err(|e| {
        log::warn!("[github inject] auth_status err err={}", e);
        format!(
            "Could not read GitHub auth status: {}. Try signing in again from Settings -> GitHub.",
            e
        )
    })?;
    let account = status
        .accounts
        .iter()
        .find(|a| a.host == binding.host && a.login == binding.account_login)
        .ok_or_else(|| {
            log::warn!(
                "[github inject] account_missing host={} account={}",
                binding.host,
                binding.account_login
            );
            format!(
                "The GitHub account '{}' on {} is no longer signed in. Sign in again from Settings -> GitHub.",
                binding.account_login, binding.host
            )
        })?;

    // 2. Refuse if the token storage was downgraded to plain text.
    //    Spike Finding 2 - `gh` documents this fallback when wincred
    //    is unavailable; we treat it as a hard stop on Windows so a
    //    plain-text token never leaks into a child process env.
    if !account.is_keyring_token() {
        log::warn!(
            "[github inject] token_source_not_keyring host={} account={} token_source={}",
            binding.host,
            binding.account_login,
            account.token_source
        );
        return Err(format!(
            "GitHub CLI stored '{}' in plain text instead of the Windows Credential Manager. \
             Fix the credential store and re-sign-in before starting a session bound to this account.",
            binding.account_login
        ));
    }

    // 3. Compare account scopes against the workbench requirement.
    //    Missing scopes are a soft warning - the session still spawns
    //    but the frontend gets a banner with a "Refresh scopes" CTA.
    let have = account.scope_set();
    let missing_scopes: Vec<String> = WORKBENCH_REQUIRED_SCOPES
        .iter()
        .filter(|req| !have.iter().any(|h| h == *req))
        .map(|s| s.to_string())
        .collect();
    if !missing_scopes.is_empty() {
        log::info!(
            "[github inject] scopes_incomplete account={} missing={:?}",
            binding.account_login,
            missing_scopes
        );
    }

    // 4. Read the token for the binding's tokenSource.
    let token = match binding.token_source {
        GhTokenSource::GhOauth => gh_cli::auth_token(app, &binding.account_login)
            .await
            .map_err(|e| {
                log::warn!(
                    "[github inject] auth_token err account={} err={}",
                    binding.account_login,
                    e
                );
                format!(
                    "Could not read the GitHub token for '{}': {}. Sign in again from Settings -> GitHub.",
                    binding.account_login, e
                )
            })?,
        GhTokenSource::FineGrainedPat => {
            // _plans/2026-05-23-github-management.md Phase F: read the
            // user-pasted fgpat from the OS keyring. Scope is narrowed
            // to (host, account, remote_url) so a single account can
            // have different per-repo PATs. Failure paths surface a
            // concrete next step instead of a generic error.
            fgpat::read_pat(&binding.host, &binding.account_login, &binding.remote_url)
                .map_err(|e| {
                    log::warn!(
                        "[github inject] fgpat_read_err account={} repo={} err={}",
                        binding.account_login,
                        binding.repo_name_with_owner,
                        e
                    );
                    format!(
                        "Could not read the stored fine-grained PAT for '{}': {}. \
                         Open Settings -> GitHub -> Per-repo tokens to add or rotate the token.",
                        binding.repo_name_with_owner, e
                    )
                })?
        }
    };

    // 5. Inject. The token value never appears in logs - only length
    //    and the public type prefix (gho_, ghp_, github_pat_).
    cmd.env("GH_TOKEN", &token);
    log::info!(
        "[github inject] ok host={} account={} repo={} token_len={} prefix={}",
        binding.host,
        binding.account_login,
        binding.repo_name_with_owner,
        token.len(),
        token_prefix(&token)
    );

    // 6. Drop the local `token` binding at return so the secret
    //    doesn't linger on the stack longer than necessary. (The
    //    Command::env call internally clones it into the child's env
    //    block; the spawn happens shortly after this function returns
    //    and that's the only consumer.)
    Ok(InjectOutcome { missing_scopes })
}
