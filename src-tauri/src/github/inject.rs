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

/// Build the system-prompt preamble that tells Claude which GitHub
/// repo this tab is bound to. Returns None when there is no binding
/// (no work to do) — the caller folds the Option into its overall
/// `--append-system-prompt` assembly with `if let Some(...)`.
///
/// Why this lives next to `inject_into_command`: both functions are
/// the only places Glyph leans on the per-session binding at spawn
/// time, and keeping them in one file makes the security-review
/// surface tiny (one module, two exports).
///
/// Security: the binding fields are user-controlled but already
/// validated at pin time (`glyph_github_validate_binding` rejects
/// anything that doesn't pass `GET /repos/{owner}/{repo}`) and the
/// repo-name segments themselves match the GitHub-permitted charset
/// (`[A-Za-z0-9._-]`). The default-branch field comes back from the
/// GitHub API. None of these values need additional escaping for
/// inclusion in a Claude system prompt — the only consumer is the
/// model, and the worst case is a confusingly-named repo, not
/// command injection.
///
/// _plans/2026-05-25-per-tab-github-repo-pin.md.
pub fn build_system_prompt_block(binding: Option<&GhSessionBinding>) -> Option<String> {
    let b = binding?;
    Some(format!(
        "# Glyph: GitHub binding\n\n\
         This Glyph tab is bound to GitHub repo `{}` on `{}` \
         (default branch `{}`). When you need to use GitHub tools \
         (gh CLI, GitHub MCP, etc.), prefer this repo unless I tell \
         you otherwise. The repo is checked out at `{}`.",
        b.repo_name_with_owner, b.host, b.default_branch, b.clone_dir
    ))
}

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

    // Pull the token AND the soft scope-warning by branching on
    // tokenSource. The two paths have very different validation
    // surfaces:
    //   - gh-oauth needs (a) the account still signed in to gh,
    //     (b) gh's token storage to be the OS keyring (not the
    //     plaintext fallback), and (c) the scope set checked
    //     against the workbench requirement.
    //   - fine-grained-pat reads from OUR keyring and is independent
    //     of gh's storage state. We attempt a non-fatal gh status
    //     lookup for the scope warning, but the inject path
    //     succeeds even if gh has no record of this account at all
    //     (e.g. user signed out of gh but kept the fgpat).
    let (token, missing_scopes) = match binding.token_source {
        GhTokenSource::GhOauth => {
            // 1. Account must still exist in gh.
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

            // 2. Refuse if the token storage was downgraded to plain
            //    text. Spike Finding 2 - `gh` documents this fallback
            //    when wincred is unavailable; we treat it as a hard
            //    stop on Windows so a plain-text token never leaks
            //    into a child process env.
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

            // 3. Scope warning (soft) against the workbench
            //    requirement.
            let have = account.scope_set();
            let missing: Vec<String> = WORKBENCH_REQUIRED_SCOPES
                .iter()
                .filter(|req| !have.iter().any(|h| h == *req))
                .map(|s| s.to_string())
                .collect();
            if !missing.is_empty() {
                log::info!(
                    "[github inject] scopes_incomplete account={} missing={:?}",
                    binding.account_login,
                    missing
                );
            }

            // 4. Read the token from gh.
            let token = gh_cli::auth_token(app, &binding.account_login)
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
                })?;
            (token, missing)
        }
        GhTokenSource::FineGrainedPat => {
            // _plans/2026-05-23-github-management.md Phase F: read
            // the user-pasted fgpat from OUR keyring. Independent of
            // gh's storage state and gh-side scope set (the fgpat has
            // its own scope set picked when the user generated it on
            // github.com).
            //
            // We still try a best-effort scope read so the frontend
            // can warn about the gh-side account if the workbench
            // panels (which use gh's OAuth token, not the fgpat)
            // would be scope-incomplete. A failure here is non-fatal
            // for the inject path - the session can still spawn even
            // if gh has been signed out entirely.
            let missing: Vec<String> = match gh_cli::auth_status(app).await {
                Ok(status) => status
                    .accounts
                    .iter()
                    .find(|a| a.host == binding.host && a.login == binding.account_login)
                    .map(|account| {
                        let have = account.scope_set();
                        WORKBENCH_REQUIRED_SCOPES
                            .iter()
                            .filter(|req| !have.iter().any(|h| h == *req))
                            .map(|s| s.to_string())
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default(),
                Err(_) => Vec::new(),
            };
            let token = fgpat::read_pat(
                &binding.host,
                &binding.account_login,
                &binding.remote_url,
            )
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
            })?;
            (token, missing)
        }
    };

    // Inject. The token value never appears in logs - only length
    // and the public type prefix (gho_, ghp_, github_pat_).
    cmd.env("GH_TOKEN", &token);
    log::info!(
        "[github inject] ok host={} account={} repo={} token_len={} prefix={}",
        binding.host,
        binding.account_login,
        binding.repo_name_with_owner,
        token.len(),
        token_prefix(&token)
    );

    // Drop the local `token` binding at return so the secret does
    // not linger on the stack longer than necessary. (The
    // Command::env call internally clones it into the child's env
    // block; the spawn happens shortly after this function returns
    // and that's the only consumer.)
    Ok(InjectOutcome { missing_scopes })
}
