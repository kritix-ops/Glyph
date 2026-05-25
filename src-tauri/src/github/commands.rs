// Tauri command surface for the GitHub integration.
//
// One async `#[tauri::command]` per UI-callable operation. The handlers
// stay thin - they delegate to `gh_cli` for the subprocess work and
// orchestrate Tauri event emission + lifecycle management for the two
// long-running interactive operations (sign-in and clone).
//
// IMPORTANT: this surface deliberately does NOT expose the raw token.
// The frontend never sees `gho_*` strings. The auth-status command
// returns account metadata only; token reads happen inside Rust on
// the session-spawn path (Phase B) and the API layer (Phase E).
//
// Event channels (Tauri `Emitter`):
//   `github:device-code`     { code, verificationUrl }
//   `github:sign-in-complete` { login }
//   `github:sign-in-failed`   { reason }
//   `github:clone-progress`   { line }
//   `github:clone-complete`   { dest, repo }
//   `github:clone-failed`     { reason }

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::time::sleep;

use super::api::{
    self, GhCheckRunsList, GhComment, GhIssue, GhNotification, GhPullRequest, GhWorkflowRunsList,
};
use super::fgpat;
use super::gh_cli;
use super::remote::{self, DetectedGitHubRemote};
use super::{GhAccount, GhSessionBinding, GhSignInChild, GhTokenSource};

/// How long to wait for the user to complete the browser-side device
/// flow before we kill the spawned `gh auth login` process. GitHub's
/// own device-code TTL is 15 minutes; we stop at 10 to leave headroom
/// for the user to dismiss / retry.
const SIGN_IN_HARD_TIMEOUT: Duration = Duration::from_secs(600);

/// Polling cadence for `gh auth status --json hosts` while a sign-in
/// is in flight. 500ms matches the spike-validated subprocess cost
/// (~50ms) plus a generous slack - we'd burn ~7% of one CPU core if
/// gh status were free, well under 1% in practice.
const SIGN_IN_POLL_INTERVAL: Duration = Duration::from_millis(500);

/// How long to wait for a clone to finish before declaring failure.
/// 5 minutes covers a several-hundred-MB repo on a slow connection.
/// Beyond that the user is better off interrupting and retrying.
const CLONE_HARD_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DeviceCodeEvent {
    code: String,
    verification_url: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SignInCompleteEvent {
    login: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SignInFailedEvent {
    reason: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CloneProgressEvent {
    line: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CloneCompleteEvent {
    dest: String,
    repo: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CloneFailedEvent {
    reason: String,
}

/// Default root path Glyph clones GitHub repos into. Resolves to
/// `<home>/glyph-workspace` on every platform. Surfaced as a Tauri
/// command so the frontend doesn't have to thread platform-specific
/// path handling (the existing codebase keeps all path resolution
/// in Rust).
///
/// A future Settings entry (Phase G) can let users override the
/// default; for now the root is fixed.
#[tauri::command]
pub async fn glyph_github_default_clone_root(app: AppHandle) -> Result<String, String> {
    let home = app.path().home_dir().map_err(|e| {
        log::warn!("[github cmd] default_clone_root home_err err={}", e);
        format!("home dir unavailable: {}", e)
    })?;
    let root = home.join("glyph-workspace");
    log::info!(
        "[github cmd] default_clone_root path={}",
        root.display()
    );
    Ok(root.to_string_lossy().to_string())
}

/// List all gh accounts known to the system. Returns an empty list
/// if no accounts are logged in (a normal first-run state).
#[tauri::command]
pub async fn glyph_github_list_accounts(app: AppHandle) -> Result<Vec<GhAccount>, String> {
    log::info!("[github cmd] list_accounts begin");
    let status = gh_cli::auth_status(&app).await?;
    log::info!("[github cmd] list_accounts ok count={}", status.accounts.len());
    Ok(status.accounts)
}

/// Sign out of a specific account. Wraps `gh auth logout --user`.
/// Idempotent: returns Ok even if the account is already gone.
#[tauri::command]
pub async fn glyph_github_sign_out(app: AppHandle, login: String) -> Result<(), String> {
    log::info!("[github cmd] sign_out begin login={}", login);
    gh_cli::auth_logout(&app, &login).await?;
    log::info!("[github cmd] sign_out ok login={}", login);
    Ok(())
}

/// Start an interactive sign-in. Spawns `gh auth login --web` in the
/// background, parses the device code from stdout, emits a
/// `github:device-code` event for the modal to render, polls
/// `gh auth status` until a new account appears, then emits
/// `github:sign-in-complete`. Returns immediately to the frontend.
///
/// At most one sign-in can be in flight per process. Calling this
/// while another is running cancels the previous one (matches every
/// other "sign-in" UX in the world).
#[tauri::command]
pub async fn glyph_github_sign_in_start(
    app: AppHandle,
    state: State<'_, GhSignInChild>,
    hostname: String,
    scopes: Vec<String>,
) -> Result<(), String> {
    let host = if hostname.is_empty() {
        "github.com".to_string()
    } else {
        hostname
    };
    log::info!(
        "[github cmd] sign_in_start hostname={} scopes_count={}",
        host,
        scopes.len()
    );

    // Cancel any in-flight sign-in. Drop the lock immediately -
    // start_kill is async-safe and we don't want to hold the lock
    // across the spawn point below.
    {
        let mut slot = state.0.lock().map_err(|_| "lock poisoned")?;
        if let Some(mut prev) = slot.take() {
            log::info!("[github cmd] sign_in_start cancel_previous");
            let _ = prev.start_kill();
        }
    }

    // Snapshot (login, scopes) for each account so the supervisor
    // can detect three flavours of success after gh exits:
    //   1. A brand new login appeared on the target host (the
    //      classic "added another account" path).
    //   2. An existing login is now present with different scopes
    //      (the user re-authenticated and added or removed scopes).
    //   3. Nothing visibly changed BUT gh exited 0 - the user
    //      re-authenticated an existing account with the same scope
    //      set (common when the existing token expired). We accept
    //      this as success too and pick the active account.
    let pre_accounts: Vec<(String, String)> = gh_cli::auth_status(&app)
        .await
        .map(|s| {
            s.accounts
                .iter()
                .map(|a| (a.login.clone(), a.scopes.clone()))
                .collect()
        })
        .unwrap_or_default();

    let mut child = gh_cli::auth_login_spawn(&app, &host, &scopes).await?;

    // QA Fix: gh writes the device code prompt to STDERR (verified
    // against gh's source - `fmt.Fprintf(c.IO.ErrOut, "! First copy
    // your one-time code: %s\n", ...)`). The earlier supervisor read
    // stdout only, so the device code never reached the parser and
    // stderr's pipe buffer eventually filled, blocking gh on its
    // own write. We take both streams now and let the supervisor
    // poll whichever has a line ready.
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "gh auth login: stdout unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "gh auth login: stderr unavailable".to_string())?;

    // Store the child in shared state so a cancel command can kill it.
    {
        let mut slot = state.0.lock().map_err(|_| "lock poisoned")?;
        *slot = Some(child);
    }

    // Spawn the supervisor task. Cloning the Arc<Mutex<...>> via
    // GhSignInChild's Clone impl is the right shape - `state` itself
    // is a borrow with the command's lifetime and can't move into a
    // 'static task.
    let app_for_task = app.clone();
    let slot_for_task = state.inner().clone();
    let host_for_task = host.clone();

    tokio::spawn(async move {
        supervise_sign_in(
            app_for_task,
            slot_for_task,
            stdout,
            stderr,
            host_for_task,
            pre_accounts,
        )
        .await;
    });

    Ok(())
}

/// Cancel the in-flight sign-in (if any). No-op if none is running.
#[tauri::command]
pub async fn glyph_github_sign_in_cancel(state: State<'_, GhSignInChild>) -> Result<(), String> {
    log::info!("[github cmd] sign_in_cancel");
    let mut slot = state.0.lock().map_err(|_| "lock poisoned")?;
    if let Some(mut prev) = slot.take() {
        let _ = prev.start_kill();
    }
    Ok(())
}

/// Refresh additional scopes on an existing account. Wraps
/// `gh auth refresh --user <login> --scopes <list>`. Interactive
/// (opens browser); the modal should poll back via
/// `github_list_accounts` after the browser tab closes to confirm
/// the new scope set.
#[tauri::command]
pub async fn glyph_github_refresh_scopes(
    app: AppHandle,
    state: State<'_, GhSignInChild>,
    login: String,
    scopes: Vec<String>,
) -> Result<(), String> {
    log::info!(
        "[github cmd] refresh_scopes login={} scopes_count={}",
        login,
        scopes.len()
    );

    // Reuse the sign-in slot: refresh is conceptually the same
    // lifecycle (long-running interactive child) so the cancel
    // command works against it too.
    {
        let mut slot = state.0.lock().map_err(|_| "lock poisoned")?;
        if let Some(mut prev) = slot.take() {
            let _ = prev.start_kill();
        }
    }

    let mut child = gh_cli::auth_refresh_spawn(&app, &login, &scopes).await?;
    // QA Fix: same reason as sign_in - gh writes the device code to
    // stderr, so we take BOTH streams and the supervisor reads
    // whichever has a line ready.
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "gh auth refresh: stdout unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "gh auth refresh: stderr unavailable".to_string())?;

    {
        let mut slot = state.0.lock().map_err(|_| "lock poisoned")?;
        *slot = Some(child);
    }

    let app_for_task = app.clone();
    let slot_for_task = state.inner().clone();
    let login_for_task = login.clone();
    // Snapshot the account so we can detect when scopes change.
    let pre_scopes = gh_cli::auth_status(&app)
        .await
        .ok()
        .and_then(|s| s.accounts.into_iter().find(|a| a.login == login))
        .map(|a| a.scopes)
        .unwrap_or_default();

    tokio::spawn(async move {
        supervise_refresh(
            app_for_task,
            slot_for_task,
            stdout,
            stderr,
            login_for_task,
            pre_scopes,
        )
        .await;
    });

    Ok(())
}

/// List repos visible to the specified gh account (or the active
/// account when `account_login` is None). `limit` is the number of
/// repos returned in a single call; the frontend can page by calling
/// repeatedly with different limits or by adding a search filter.
///
/// The Rust side reads the chosen account's token via `gh auth token`
/// and sets GH_TOKEN on the `gh repo list` subprocess so the listing
/// reflects what that account can see - without touching `gh auth
/// switch` (which would mutate global state).
#[tauri::command]
pub async fn glyph_github_list_repos(
    app: AppHandle,
    limit: u32,
    account_login: Option<String>,
) -> Result<Vec<super::GhRepoSummary>, String> {
    let safe_limit = limit.clamp(1, 200);
    log::info!(
        "[github cmd] list_repos limit={} account={}",
        safe_limit,
        account_login.as_deref().unwrap_or("<active>")
    );
    gh_cli::repo_list(&app, safe_limit, account_login.as_deref()).await
}

/// Clone a repo to a destination folder. Spawns `gh repo clone` with
/// the chosen account's token in env (so the clone runs AS that user
/// even if a different gh account is currently active), streams
/// stderr to `github:clone-progress`, and emits
/// `github:clone-complete` or `github:clone-failed` at termination.
/// Returns immediately; the frontend listens for the events.
#[tauri::command]
pub async fn glyph_github_clone_repo(
    app: AppHandle,
    repo: String,
    dest: String,
    account_login: Option<String>,
) -> Result<(), String> {
    log::info!(
        "[github cmd] clone_repo repo={} dest={} account={}",
        repo,
        dest,
        account_login.as_deref().unwrap_or("<active>")
    );

    let dest_path = std::path::PathBuf::from(&dest);
    // Reject destinations that already exist as non-empty dirs to
    // avoid surprising the user with merged clones. gh itself will
    // refuse, but the message is friendlier when we catch it here.
    if dest_path.exists() {
        if dest_path.is_dir() {
            let empty = std::fs::read_dir(&dest_path)
                .map(|mut it| it.next().is_none())
                .unwrap_or(false);
            if !empty {
                log::warn!("[github cmd] clone_repo dest_non_empty dest={}", dest);
                return Err("destination folder exists and is not empty".to_string());
            }
        } else {
            log::warn!("[github cmd] clone_repo dest_is_file dest={}", dest);
            return Err("destination path exists as a file".to_string());
        }
    }

    let mut child = gh_cli::repo_clone_spawn(&app, &repo, &dest_path, account_login.as_deref()).await?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "gh repo clone: stderr unavailable".to_string())?;

    let app_for_task = app.clone();
    let repo_for_task = repo.clone();
    let dest_for_task = dest.clone();

    tokio::spawn(async move {
        supervise_clone(
            app_for_task,
            child,
            stderr,
            repo_for_task,
            dest_for_task,
        )
        .await;
    });

    Ok(())
}

// ---------------------------------------------------------------
// Workbench API commands. All take (host, login, owner, repo) so the
// frontend can drive multiple sessions from the same workbench panel
// without baking session identity into the command surface.
// ---------------------------------------------------------------

#[tauri::command]
pub async fn glyph_github_list_pulls(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    state: String,
) -> Result<Vec<GhPullRequest>, String> {
    log::info!(
        "[github cmd] list_pulls owner={} repo={} state={}",
        owner,
        repo,
        state
    );
    api::list_pulls(&app, &host, &login, &owner, &repo, &state)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_get_pull(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
) -> Result<GhPullRequest, String> {
    log::info!(
        "[github cmd] get_pull owner={} repo={} number={}",
        owner,
        repo,
        number
    );
    api::get_pull(&app, &host, &login, &owner, &repo, number)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_list_issue_comments(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
) -> Result<Vec<GhComment>, String> {
    api::list_issue_comments(&app, &host, &login, &owner, &repo, number)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_create_issue_comment(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
    body: String,
) -> Result<GhComment, String> {
    api::create_issue_comment(&app, &host, &login, &owner, &repo, number, &body)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_merge_pull(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
    method: String,
) -> Result<(), String> {
    let valid_method = match method.as_str() {
        "merge" | "squash" | "rebase" => method.as_str(),
        _ => {
            return Err("merge method must be merge | squash | rebase".to_string());
        }
    };
    log::info!(
        "[github cmd] merge_pull owner={} repo={} number={} method={}",
        owner,
        repo,
        number,
        valid_method
    );
    api::merge_pull(&app, &host, &login, &owner, &repo, number, valid_method)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_update_pull(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
    title: Option<String>,
    body: Option<String>,
    state: Option<String>,
) -> Result<GhPullRequest, String> {
    api::update_pull(
        &app,
        &host,
        &login,
        &owner,
        &repo,
        number,
        title.as_deref(),
        body.as_deref(),
        state.as_deref(),
    )
    .await
    .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_submit_pr_review(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
    event: String,
    body: String,
) -> Result<(), String> {
    let valid_event = match event.as_str() {
        "APPROVE" | "REQUEST_CHANGES" | "COMMENT" => event.as_str(),
        _ => {
            return Err("review event must be APPROVE | REQUEST_CHANGES | COMMENT".to_string());
        }
    };
    api::submit_pr_review(
        &app, &host, &login, &owner, &repo, number, valid_event, &body,
    )
    .await
    .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_list_issues(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    state: String,
) -> Result<Vec<GhIssue>, String> {
    api::list_issues(&app, &host, &login, &owner, &repo, &state)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_get_issue(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
) -> Result<GhIssue, String> {
    api::get_issue(&app, &host, &login, &owner, &repo, number)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_create_issue(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    title: String,
    body: Option<String>,
) -> Result<GhIssue, String> {
    api::create_issue(&app, &host, &login, &owner, &repo, &title, body.as_deref())
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_update_issue(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    number: u64,
    title: Option<String>,
    body: Option<String>,
    state: Option<String>,
) -> Result<GhIssue, String> {
    api::update_issue(
        &app,
        &host,
        &login,
        &owner,
        &repo,
        number,
        title.as_deref(),
        body.as_deref(),
        state.as_deref(),
    )
    .await
    .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_list_workflow_runs(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    branch: Option<String>,
) -> Result<GhWorkflowRunsList, String> {
    api::list_workflow_runs(&app, &host, &login, &owner, &repo, branch.as_deref())
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_list_check_runs(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    git_ref: String,
) -> Result<GhCheckRunsList, String> {
    api::list_check_runs_for_ref(&app, &host, &login, &owner, &repo, &git_ref)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_rerun_workflow(
    app: AppHandle,
    host: String,
    login: String,
    owner: String,
    repo: String,
    run_id: u64,
    failed_only: bool,
) -> Result<(), String> {
    if failed_only {
        api::rerun_failed_jobs(&app, &host, &login, &owner, &repo, run_id)
            .await
            .map_err(|e| e.into_string())
    } else {
        api::rerun_workflow_run(&app, &host, &login, &owner, &repo, run_id)
            .await
            .map_err(|e| e.into_string())
    }
}

#[tauri::command]
pub async fn glyph_github_list_notifications(
    app: AppHandle,
    host: String,
    login: String,
    all: bool,
) -> Result<Vec<GhNotification>, String> {
    api::list_notifications(&app, &host, &login, all)
        .await
        .map_err(|e| e.into_string())
}

#[tauri::command]
pub async fn glyph_github_mark_notification_read(
    app: AppHandle,
    host: String,
    login: String,
    thread_id: String,
) -> Result<(), String> {
    api::mark_notification_thread_read(&app, &host, &login, &thread_id)
        .await
        .map_err(|e| e.into_string())
}

// ---------------------------------------------------------------
// Fine-grained PAT management.
//
// _plans/2026-05-23-github-management.md Phase F. The frontend can
// SET, DELETE, and CHECK existence of stored PATs - but never READ.
// Reads happen on the spawn path via `inject::inject_into_command`
// and stay entirely Rust-side.
// ---------------------------------------------------------------

#[tauri::command]
pub async fn glyph_github_set_fgpat(
    host: String,
    account_login: String,
    remote_url: String,
    pat: String,
) -> Result<(), String> {
    log::info!(
        "[github cmd] set_fgpat host={} account={} remote_url={} pat_len={}",
        host,
        account_login,
        remote_url,
        pat.len()
    );
    fgpat::store_pat(&host, &account_login, &remote_url, &pat)
}

#[tauri::command]
pub async fn glyph_github_delete_fgpat(
    host: String,
    account_login: String,
    remote_url: String,
) -> Result<(), String> {
    log::info!(
        "[github cmd] delete_fgpat host={} account={} remote_url={}",
        host,
        account_login,
        remote_url
    );
    fgpat::delete_pat(&host, &account_login, &remote_url)
}

#[tauri::command]
pub async fn glyph_github_has_fgpat(
    host: String,
    account_login: String,
    remote_url: String,
) -> Result<bool, String> {
    fgpat::has_pat(&host, &account_login, &remote_url)
}

// ---------------------------------------------------------------
// Per-tab GitHub repo pinning.
//
// _plans/2026-05-25-per-tab-github-repo-pin.md. Three concerns:
//   1. Detect — inspect a workspace cwd for a GitHub-backed `origin`
//      remote so the frontend can offer a one-click "Pin owner/repo
//      to this tab?" pill.
//   2. Validate — confirm a user-typed or auto-detected (owner, repo)
//      pair via the GitHub API before persisting. Rejects typos /
//      no-access bindings before they reach the session JSON.
//   3. Suppress — remember "don't ask for this folder again" choices
//      so the auto-detect pill doesn't re-appear on every focus.
// ---------------------------------------------------------------

/// Minimal subset of the `GET /repos/{owner}/{repo}` response. We
/// only need the fields that fill the GhSessionBinding gaps the
/// caller can't compute locally (default branch). `full_name` is
/// pulled too as a normalization safety net — if the user typed a
/// case-different `OwNer/RePo`, GitHub returns the canonical
/// casing and we persist that.
#[derive(Debug, Deserialize)]
struct RepoValidateResponse {
    #[serde(rename = "full_name")]
    full_name: String,
    #[serde(rename = "default_branch")]
    default_branch: String,
}

/// Defense-in-depth segment validator. Same charset as
/// `gh_cli::is_safe_repo_name`. Public-facing because the validate
/// command rejects bad input before any network call.
fn is_safe_repo_segment(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Inspect `cwd` for a GitHub-backed `origin` remote. Returns
/// `Ok(None)` for every "no candidate" outcome (not a git repo, no
/// origin, non-GitHub URL, unparseable URL) so the caller can treat
/// absence as a non-event. Never errors.
#[tauri::command]
pub async fn glyph_git_github_remote(
    cwd: String,
) -> Result<Option<DetectedGitHubRemote>, String> {
    log::info!("[github cmd] git_github_remote cwd={}", cwd);
    Ok(remote::detect_github_remote(&cwd).await)
}

/// Validate a user-supplied or auto-detected (host, account, repo)
/// triple against the GitHub API and return a fully-populated
/// `GhSessionBinding` suitable for persisting on a Session.
///
/// On 200 we trust the API's `full_name` (canonical owner/repo
/// casing) and `default_branch` over whatever the caller passed in
/// — the API is the source of truth.
///
/// On 404 / 403 / network failures we surface user-readable error
/// strings so the frontend modal can render them verbatim without
/// translating opaque codes.
#[tauri::command]
pub async fn glyph_github_validate_binding(
    app: AppHandle,
    host: String,
    account_login: String,
    repo_name_with_owner: String,
    clone_dir: String,
    token_source: String,
) -> Result<GhSessionBinding, String> {
    log::info!(
        "[github validate] begin repo={} host={} account={} token_source={}",
        repo_name_with_owner,
        host,
        account_login,
        token_source
    );
    if host.trim().is_empty() {
        return Err("Host is required.".to_string());
    }
    if account_login.trim().is_empty() {
        return Err("Pick a GitHub account first.".to_string());
    }
    let mut parts = repo_name_with_owner.split('/');
    let (owner, repo) = match (parts.next(), parts.next(), parts.next()) {
        (Some(o), Some(r), None) if is_safe_repo_segment(o) && is_safe_repo_segment(r) => {
            (o.to_string(), r.to_string())
        }
        _ => {
            log::warn!(
                "[github validate] reject_input repo={} reason=bad-shape",
                repo_name_with_owner
            );
            return Err(
                "Repository must be in the form `owner/repo` (letters, digits, dot, dash, underscore)."
                    .to_string(),
            );
        }
    };
    let ts = match token_source.as_str() {
        "gh-oauth" => GhTokenSource::GhOauth,
        "fine-grained-pat" => GhTokenSource::FineGrainedPat,
        _ => {
            return Err(
                "tokenSource must be `gh-oauth` or `fine-grained-pat`.".to_string(),
            );
        }
    };

    let path = format!("/repos/{}/{}", owner, repo);
    let resp: RepoValidateResponse =
        api::api_get(&app, &host, &account_login, &path)
            .await
            .map_err(|e| {
                let status = e.status;
                let tag = e.tag.clone();
                log::warn!(
                    "[github validate] api_fail repo={}/{} status={} tag={}",
                    owner,
                    repo,
                    status,
                    tag
                );
                match status {
                    404 => format!(
                        "Couldn't find `{}/{}`, or your GitHub account doesn't have access.",
                        owner, repo
                    ),
                    401 | 403 => format!(
                        "Your GitHub account `{}` doesn't have access to `{}/{}`. \
                         Try a different account or re-authenticate from Settings.",
                        account_login, owner, repo
                    ),
                    0 => {
                        "Couldn't reach GitHub. Check your connection and try again."
                            .to_string()
                    }
                    _ => format!(
                        "GitHub validation failed: {} ({})",
                        e.message, status
                    ),
                }
            })?;

    // Re-split the canonical full_name in case GitHub corrected the
    // casing or fixed a stray segment. Defense-in-depth: also
    // validate the canonical shape before persisting.
    let mut canon = resp.full_name.split('/');
    let (canon_owner, canon_repo) = match (canon.next(), canon.next(), canon.next()) {
        (Some(o), Some(r), None) if is_safe_repo_segment(o) && is_safe_repo_segment(r) => (o, r),
        _ => {
            log::warn!(
                "[github validate] api_returned_unsafe full_name={}",
                resp.full_name
            );
            return Err(format!(
                "GitHub returned an unexpected repository name: {}",
                resp.full_name
            ));
        }
    };
    let remote_url = format!("https://{}/{}/{}", host, canon_owner, canon_repo);
    let binding = GhSessionBinding {
        host: host.clone(),
        account_login: account_login.clone(),
        remote_url,
        repo_name_with_owner: resp.full_name.clone(),
        default_branch: resp.default_branch,
        clone_dir,
        token_source: ts,
    };
    log::info!(
        "[github validate] ok repo={} default_branch={}",
        binding.repo_name_with_owner,
        binding.default_branch
    );
    Ok(binding)
}

/// Persisted shape of the suppress list. The version field lets us
/// migrate the file format later without breaking older installs.
#[derive(Debug, Default, Serialize, Deserialize)]
struct SuppressList {
    #[serde(default = "default_suppress_version")]
    version: u32,
    #[serde(default)]
    paths: Vec<String>,
}

fn default_suppress_version() -> u32 {
    1
}

fn suppress_list_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {}", e))?;
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| {
            format!("create app_local_data_dir {}: {}", dir.display(), e)
        })?;
    }
    Ok(dir.join("github-autobind-suppressed.json"))
}

/// Normalize a cwd string for suppress-list comparison. Canonicalize
/// when possible (defeats symlink-based bypass attempts); fall back
/// to a lowercase-on-Windows raw form so the suppress entry keeps
/// working if the user later deletes the folder. The fallback path
/// matters: a user who said "don't ask for this folder" typically
/// expects that intent to stick across folder lifecycles.
fn normalize_for_suppress(path: &str) -> String {
    let p = std::path::Path::new(path);
    let abs = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = abs.to_string_lossy().to_string();
    // Strip the Windows `\\?\` extended-path prefix that canonicalize
    // applies on some Windows configurations — it would otherwise
    // never match a UI-side cwd that the user sees as `C:\Projects\...`.
    let s = s.strip_prefix(r"\\?\").map(|t| t.to_string()).unwrap_or(s);
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

fn read_suppress_list(app: &AppHandle) -> SuppressList {
    let path = match suppress_list_path(app) {
        Ok(p) => p,
        Err(e) => {
            log::warn!("[github autobind-suppress] path_err err={}", e);
            return SuppressList::default();
        }
    };
    if !path.exists() {
        return SuppressList::default();
    }
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            log::warn!(
                "[github autobind-suppress] read_err path={} err={}",
                path.display(),
                e
            );
            return SuppressList::default();
        }
    };
    serde_json::from_str(&raw).unwrap_or_else(|e| {
        log::warn!(
            "[github autobind-suppress] parse_err path={} err={}",
            path.display(),
            e
        );
        SuppressList::default()
    })
}

fn write_suppress_list(app: &AppHandle, list: &SuppressList) -> Result<(), String> {
    let path = suppress_list_path(app)?;
    let json = serde_json::to_string_pretty(list)
        .map_err(|e| format!("serialize suppress list: {}", e))?;
    // Atomic write-temp-rename. Same shape as save_sessions in lib.rs.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json.as_bytes())
        .map_err(|e| format!("write temp {}: {}", tmp.display(), e))?;
    std::fs::rename(&tmp, &path)
        .map_err(|e| format!("rename {} -> {}: {}", tmp.display(), path.display(), e))?;
    Ok(())
}

/// Return true iff `cwd` is in the auto-bind suppress list. The
/// frontend calls this on tab focus before running detection, so
/// users who chose "Don't ask for this folder" never see the pill
/// again for that folder.
#[tauri::command]
pub async fn glyph_github_autobind_is_suppressed(
    app: AppHandle,
    cwd: String,
) -> Result<bool, String> {
    let key = normalize_for_suppress(&cwd);
    let list = read_suppress_list(&app);
    let hit = list.paths.iter().any(|p| p == &key);
    log::info!(
        "[github autobind-suppress] check cwd={} hit={}",
        cwd,
        hit
    );
    Ok(hit)
}

/// Append `cwd` to the auto-bind suppress list. Idempotent: a path
/// already present is not duplicated. The user reaches this via the
/// "Don't ask for this folder" button on the auto-detect pill.
#[tauri::command]
pub async fn glyph_github_autobind_suppress(
    app: AppHandle,
    cwd: String,
) -> Result<(), String> {
    let key = normalize_for_suppress(&cwd);
    let mut list = read_suppress_list(&app);
    let already = list.paths.iter().any(|p| p == &key);
    if !already {
        list.paths.push(key.clone());
        write_suppress_list(&app, &list)?;
    }
    log::info!(
        "[github autobind-suppress] suppress cwd={} added={}",
        cwd,
        !already
    );
    Ok(())
}

// ---------------------------------------------------------------
// Supervisors - long-running per-operation tasks. Each emits Tauri
// events and cleans up the shared state slot on completion.
// ---------------------------------------------------------------

/// Pick the login that just succeeded by comparing post-auth state
/// against the pre-auth snapshot. Returns:
///   - the new account's login if one appeared,
///   - or the login whose scopes changed,
///   - or the active account's login on the target host (fallback
///     for re-auth with no visible state change),
///   - or None if no account is present on the host.
fn detect_completed_login(
    pre: &[(String, String)],
    post: &[GhAccount],
    host: &str,
) -> Option<String> {
    let pre_lookup: std::collections::HashMap<&str, &str> = pre
        .iter()
        .map(|(login, scopes)| (login.as_str(), scopes.as_str()))
        .collect();
    let on_host: Vec<&GhAccount> = post.iter().filter(|a| a.host == host).collect();
    // 1. Brand new login on this host.
    if let Some(new) = on_host
        .iter()
        .find(|a| !pre_lookup.contains_key(a.login.as_str()))
    {
        return Some(new.login.clone());
    }
    // 2. Existing login with mutated scopes.
    if let Some(changed) = on_host.iter().find(|a| {
        pre_lookup
            .get(a.login.as_str())
            .map(|pre_scopes| *pre_scopes != a.scopes.as_str())
            .unwrap_or(false)
    }) {
        return Some(changed.login.clone());
    }
    // 3. Re-auth fallback: same accounts, same scopes - just trust
    //    the active account on this host. Both branches yield the
    //    same Option<&GhAccount> shape via `.copied()` (which here
    //    dereferences Option<&&GhAccount> by one level).
    on_host
        .iter()
        .find(|a| a.active)
        .copied()
        .or_else(|| on_host.first().copied())
        .map(|a| a.login.clone())
}

async fn supervise_sign_in(
    app: AppHandle,
    slot: GhSignInChild,
    stdout: tokio::process::ChildStdout,
    stderr: tokio::process::ChildStderr,
    hostname: String,
    pre_accounts: Vec<(String, String)>,
) {
    let started = Instant::now();
    let mut out_reader = BufReader::new(stdout).lines();
    let mut err_reader = BufReader::new(stderr).lines();
    // Both streams must be drained continuously even after we parse
    // the device code, otherwise gh blocks on a full pipe buffer
    // (gh prints "Press Enter to open browser..." after the code,
    // expects user input, and once a stream backs up the whole
    // process hangs).
    let mut out_closed = false;
    let mut err_closed = false;

    // First: poll both streams until we find the device code or the
    // child terminates. gh emits the code within ~1 second of spawn,
    // so we set a generous 10-second cap on this phase. gh writes
    // the device code to STDERR, but we read STDOUT too in case a
    // future version moves it.
    let mut code_deadline = tokio::time::interval(Duration::from_secs(10));
    code_deadline.tick().await; // first tick is immediate; consume it

    loop {
        tokio::select! {
            line = out_reader.next_line(), if !out_closed => {
                match line {
                    Ok(Some(text)) => {
                        log::info!("[github gh] auth_login stdout line={}", text.trim());
                        if let Some(code) = parse_device_code(&text) {
                            emit_device_code(&app, &hostname, &code);
                            break;
                        }
                    }
                    Ok(None) => { out_closed = true; }
                    Err(e) => {
                        log::warn!("[github gh] auth_login stdout_read_err err={}", e);
                        out_closed = true;
                    }
                }
            }
            line = err_reader.next_line(), if !err_closed => {
                match line {
                    Ok(Some(text)) => {
                        log::info!("[github gh] auth_login stderr line={}", text.trim());
                        if let Some(code) = parse_device_code(&text) {
                            emit_device_code(&app, &hostname, &code);
                            break;
                        }
                    }
                    Ok(None) => { err_closed = true; }
                    Err(e) => {
                        log::warn!("[github gh] auth_login stderr_read_err err={}", e);
                        err_closed = true;
                    }
                }
            }
            _ = code_deadline.tick() => {
                log::warn!("[github gh] auth_login device_code_timeout");
                emit_sign_in_failed(&app, "device code did not appear in time").await;
                kill_slot(&slot);
                return;
            }
        }
        if out_closed && err_closed {
            log::warn!("[github gh] auth_login both_streams_closed_early");
            emit_sign_in_failed(&app, "gh exited before device code").await;
            clear_slot(&slot);
            return;
        }
    }

    // Drain remaining output in the background so gh's "Press Enter
    // to open browser" doesn't block on a full stderr pipe. The
    // drainers stop once the child is killed or closes the streams.
    tokio::spawn(async move {
        while let Ok(Some(line)) = out_reader.next_line().await {
            log::info!("[github gh] auth_login stdout (drain) line={}", line.trim());
        }
    });
    tokio::spawn(async move {
        while let Ok(Some(line)) = err_reader.next_line().await {
            log::info!("[github gh] auth_login stderr (drain) line={}", line.trim());
        }
    });

    // Press the Enter key gh is waiting for. gh's device-flow
    // helper prints "Press Enter to open the URL in your browser..."
    // after the code and reads stdin. Without this newline the
    // browser never opens. We take the stdin handle while holding
    // the lock briefly, drop the lock, THEN await on write_all - the
    // std Mutex guard is not Send and can't span the await.
    let stdin_handle = {
        let mut s = match slot.0.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        s.as_mut().and_then(|child| child.stdin.take())
    };
    if let Some(mut stdin) = stdin_handle {
        use tokio::io::AsyncWriteExt;
        let _ = stdin.write_all(b"\n").await;
        let _ = stdin.flush().await;
        // Dropping `stdin` here closes the pipe, signalling EOF to
        // gh in case it does another stdin read.
    }

    // Second phase: poll auth_status until a new account appears.
    loop {
        if started.elapsed() > SIGN_IN_HARD_TIMEOUT {
            log::warn!("[github gh] auth_login hard_timeout");
            emit_sign_in_failed(&app, "sign-in took too long").await;
            kill_slot(&slot);
            return;
        }

        sleep(SIGN_IN_POLL_INTERVAL).await;

        match gh_cli::auth_status(&app).await {
            Ok(status) => {
                // During the poll loop we only declare success on a
                // POSITIVE state change (new account or scope diff).
                // The re-auth-with-no-visible-change case is handled
                // below in the exit-0 branch - we don't want to fire
                // a false positive while gh is still running and the
                // user hasn't actually completed the browser flow.
                let pre_lookup: std::collections::HashMap<&str, &str> = pre_accounts
                    .iter()
                    .map(|(login, scopes)| (login.as_str(), scopes.as_str()))
                    .collect();
                let positive_change = status.accounts.iter().find(|a| {
                    a.host == hostname
                        && (!pre_lookup.contains_key(a.login.as_str())
                            || pre_lookup
                                .get(a.login.as_str())
                                .map(|s| *s != a.scopes.as_str())
                                .unwrap_or(false))
                });
                if let Some(acc) = positive_change {
                    log::info!(
                        "[github gh] auth_login complete login={}",
                        acc.login
                    );
                    let _ = app.emit(
                        "github:sign-in-complete",
                        SignInCompleteEvent {
                            login: acc.login.clone(),
                        },
                    );
                    clear_slot(&slot);
                    return;
                }
            }
            Err(e) => {
                // Transient failure is OK; we'll retry on the next tick.
                log::info!("[github gh] auth_login poll_err err={}", e);
            }
        }

        // Check if the child has exited unexpectedly. If gh died
        // before the browser callback, abort the poll loop.
        let exited = {
            let mut s = match slot.0.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            match s.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => Some(status),
                    Ok(None) => None,
                    Err(_) => None,
                },
                None => return, // someone else cleared the slot (cancel)
            }
        };
        if let Some(status) = exited {
            if !status.success() {
                log::warn!(
                    "[github gh] auth_login child_exited code={}",
                    status.code().unwrap_or(-1)
                );
                emit_sign_in_failed(&app, "gh auth login exited with error").await;
            } else {
                // gh said "I'm done" - give auth_status one more shot.
                // We trust gh's exit code: if it exited 0 the
                // sign-in succeeded, even if the visible state
                // (account list + scopes) did not change. Most
                // commonly this is a re-auth of an existing account
                // with the same scope set - perfectly valid, but the
                // diff is empty so the earlier "new account" check
                // would have flagged it as a false failure.
                match gh_cli::auth_status(&app).await {
                    Ok(s) => match detect_completed_login(
                        &pre_accounts,
                        &s.accounts,
                        &hostname,
                    ) {
                        Some(login) => {
                            log::info!(
                                "[github gh] auth_login complete_late login={}",
                                login
                            );
                            let _ = app.emit(
                                "github:sign-in-complete",
                                SignInCompleteEvent { login },
                            );
                        }
                        None => {
                            emit_sign_in_failed(
                                &app,
                                "gh exited 0 but no account is signed in for this host",
                            )
                            .await;
                        }
                    },
                    Err(e) => {
                        log::warn!(
                            "[github gh] auth_login final_status_err err={}",
                            e
                        );
                        emit_sign_in_failed(
                            &app,
                            "gh exited but auth status was unreadable",
                        )
                        .await;
                    }
                }
            }
            clear_slot(&slot);
            return;
        }
    }
}

async fn supervise_refresh(
    app: AppHandle,
    slot: GhSignInChild,
    stdout: tokio::process::ChildStdout,
    stderr: tokio::process::ChildStderr,
    login: String,
    pre_scopes: String,
) {
    let started = Instant::now();
    let mut out_reader = BufReader::new(stdout).lines();
    let mut err_reader = BufReader::new(stderr).lines();
    let mut out_closed = false;
    let mut err_closed = false;

    // QA Fix: gh writes the device code to STDERR. We read both
    // streams so we catch the code regardless of which stream gh
    // chose (and a future gh version moving it won't break us), and
    // we keep both streams drained so gh doesn't block on a full
    // pipe.
    let mut code_deadline = tokio::time::interval(Duration::from_secs(10));
    code_deadline.tick().await;

    loop {
        tokio::select! {
            line = out_reader.next_line(), if !out_closed => {
                match line {
                    Ok(Some(text)) => {
                        log::info!("[github gh] auth_refresh stdout line={}", text.trim());
                        if let Some(code) = parse_device_code(&text) {
                            emit_device_code(&app, "github.com", &code);
                            break;
                        }
                    }
                    Ok(None) => { out_closed = true; }
                    Err(e) => {
                        log::warn!("[github gh] auth_refresh stdout_read_err err={}", e);
                        out_closed = true;
                    }
                }
            }
            line = err_reader.next_line(), if !err_closed => {
                match line {
                    Ok(Some(text)) => {
                        log::info!("[github gh] auth_refresh stderr line={}", text.trim());
                        if let Some(code) = parse_device_code(&text) {
                            emit_device_code(&app, "github.com", &code);
                            break;
                        }
                    }
                    Ok(None) => { err_closed = true; }
                    Err(e) => {
                        log::warn!("[github gh] auth_refresh stderr_read_err err={}", e);
                        err_closed = true;
                    }
                }
            }
            _ = code_deadline.tick() => {
                log::warn!("[github gh] auth_refresh device_code_timeout");
                emit_sign_in_failed(&app, "device code did not appear in time").await;
                kill_slot(&slot);
                return;
            }
        }
        if out_closed && err_closed {
            log::warn!("[github gh] auth_refresh both_streams_closed_early");
            emit_sign_in_failed(&app, "gh exited before device code").await;
            clear_slot(&slot);
            return;
        }
    }

    // Drain remaining output so gh doesn't block on "Press Enter".
    tokio::spawn(async move {
        while let Ok(Some(line)) = out_reader.next_line().await {
            log::info!("[github gh] auth_refresh stdout (drain) line={}", line.trim());
        }
    });
    tokio::spawn(async move {
        while let Ok(Some(line)) = err_reader.next_line().await {
            log::info!("[github gh] auth_refresh stderr (drain) line={}", line.trim());
        }
    });

    // Send Enter to unblock gh's "Press Enter to open browser..."
    // prompt. Same Send-safety concern as supervise_sign_in: take
    // the stdin handle while holding the lock briefly, drop the
    // lock, then write outside the locked scope.
    let stdin_handle = {
        let mut s = match slot.0.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        s.as_mut().and_then(|child| child.stdin.take())
    };
    if let Some(mut stdin) = stdin_handle {
        use tokio::io::AsyncWriteExt;
        let _ = stdin.write_all(b"\n").await;
        let _ = stdin.flush().await;
    }

    // Poll until scopes change.
    loop {
        if started.elapsed() > SIGN_IN_HARD_TIMEOUT {
            log::warn!("[github gh] auth_refresh hard_timeout");
            emit_sign_in_failed(&app, "scope refresh took too long").await;
            kill_slot(&slot);
            return;
        }
        sleep(SIGN_IN_POLL_INTERVAL).await;

        if let Ok(status) = gh_cli::auth_status(&app).await {
            if let Some(acc) = status.accounts.iter().find(|a| a.login == login) {
                if acc.scopes != pre_scopes {
                    log::info!("[github gh] auth_refresh complete login={}", login);
                    let _ = app.emit(
                        "github:sign-in-complete",
                        SignInCompleteEvent {
                            login: login.clone(),
                        },
                    );
                    clear_slot(&slot);
                    return;
                }
            }
        }

        let exited = {
            let mut s = match slot.0.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            match s.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => Some(status),
                    Ok(None) => None,
                    Err(_) => None,
                },
                None => return,
            }
        };
        if let Some(status) = exited {
            // QA Fix: refresh exits the same way sign-in does, but
            // when the child terminates we previously cleared the
            // slot without emitting anything, leaving the modal
            // hanging. Always emit complete OR failed before
            // dropping the slot.
            if !status.success() {
                log::warn!(
                    "[github gh] auth_refresh child_exited code={}",
                    status.code().unwrap_or(-1)
                );
                emit_sign_in_failed(
                    &app,
                    "gh auth refresh exited with an error",
                )
                .await;
            } else {
                match gh_cli::auth_status(&app).await {
                    Ok(s) => {
                        let acc = s.accounts.iter().find(|a| a.login == login);
                        match acc {
                            Some(a) if a.scopes != pre_scopes => {
                                log::info!(
                                    "[github gh] auth_refresh complete_late login={}",
                                    login
                                );
                                let _ = app.emit(
                                    "github:sign-in-complete",
                                    SignInCompleteEvent {
                                        login: login.clone(),
                                    },
                                );
                            }
                            _ => {
                                emit_sign_in_failed(
                                    &app,
                                    "gh exited 0 but scopes did not change",
                                )
                                .await;
                            }
                        }
                    }
                    Err(e) => {
                        log::warn!(
                            "[github gh] auth_refresh final_status_err err={}",
                            e
                        );
                        emit_sign_in_failed(
                            &app,
                            "gh exited but auth status was unreadable",
                        )
                        .await;
                    }
                }
            }
            clear_slot(&slot);
            return;
        }
    }
}

async fn supervise_clone(
    app: AppHandle,
    mut child: tokio::process::Child,
    stderr: tokio::process::ChildStderr,
    repo: String,
    dest: String,
) {
    let started = Instant::now();
    let mut reader = BufReader::new(stderr).lines();

    loop {
        tokio::select! {
            line = reader.next_line() => {
                match line {
                    Ok(Some(text)) => {
                        log::info!("[github gh] repo_clone progress line={}", text.trim());
                        let _ = app.emit(
                            "github:clone-progress",
                            CloneProgressEvent { line: text },
                        );
                    }
                    Ok(None) => break, // stderr closed; child should be exiting
                    Err(e) => {
                        log::warn!("[github gh] repo_clone stderr_err err={}", e);
                        break;
                    }
                }
            }
            _ = sleep(Duration::from_millis(250)) => {
                // Tick to check overall timeout. Without this, a hung
                // child that emits no stderr would wait forever.
                if started.elapsed() > CLONE_HARD_TIMEOUT {
                    log::warn!("[github gh] repo_clone hard_timeout");
                    let _ = child.start_kill();
                    let _ = app.emit(
                        "github:clone-failed",
                        CloneFailedEvent {
                            reason: "clone took too long".to_string(),
                        },
                    );
                    return;
                }
            }
        }
    }

    match child.wait().await {
        Ok(status) if status.success() => {
            log::info!("[github gh] repo_clone complete repo={} dest={}", repo, dest);
            let _ = app.emit(
                "github:clone-complete",
                CloneCompleteEvent {
                    dest: dest.clone(),
                    repo: repo.clone(),
                },
            );
        }
        Ok(status) => {
            log::warn!(
                "[github gh] repo_clone child_failed code={}",
                status.code().unwrap_or(-1)
            );
            let _ = app.emit(
                "github:clone-failed",
                CloneFailedEvent {
                    reason: format!("gh repo clone exit {}", status.code().unwrap_or(-1)),
                },
            );
        }
        Err(e) => {
            log::warn!("[github gh] repo_clone wait_err err={}", e);
            let _ = app.emit(
                "github:clone-failed",
                CloneFailedEvent {
                    reason: "child wait failed".to_string(),
                },
            );
        }
    }
}

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------

/// Parse `! First copy your one-time code: ABCD-1234` from a single
/// gh stdout line. Returns None if the line doesn't match. Matches
/// case-insensitively on the "code:" marker since gh has used both
/// "code:" and "code: " over its release history.
fn parse_device_code(line: &str) -> Option<String> {
    let lower = line.to_lowercase();
    let marker = "one-time code:";
    let pos = lower.find(marker)?;
    let tail = &line[pos + marker.len()..];
    let code: String = tail
        .trim()
        .split_whitespace()
        .next()?
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    if code.is_empty() {
        None
    } else {
        Some(code)
    }
}

async fn emit_sign_in_failed(app: &AppHandle, reason: &str) {
    let _ = app.emit(
        "github:sign-in-failed",
        SignInFailedEvent {
            reason: reason.to_string(),
        },
    );
}

/// Emit the parsed device code to the frontend modal. Hostname is
/// used to build the verification URL (github.com/login/device for
/// the public host, or `<host>/login/device` for GHES).
fn emit_device_code(app: &AppHandle, hostname: &str, code: &str) {
    let verification_url = format!("https://{}/login/device", hostname);
    log::info!(
        "[github gh] device_code_parsed code_len={}",
        code.len()
    );
    let _ = app.emit(
        "github:device-code",
        DeviceCodeEvent {
            code: code.to_string(),
            verification_url,
        },
    );
}

fn clear_slot(slot: &GhSignInChild) {
    if let Ok(mut s) = slot.0.lock() {
        let _ = s.take();
    }
}

fn kill_slot(slot: &GhSignInChild) {
    if let Ok(mut s) = slot.0.lock() {
        if let Some(mut child) = s.take() {
            let _ = child.start_kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_canonical_device_code_line() {
        let s = "! First copy your one-time code: A1F4-3B3C";
        assert_eq!(parse_device_code(s), Some("A1F4-3B3C".to_string()));
    }

    #[test]
    fn parses_lowercase_marker() {
        let s = "first copy your one-time code: WXYZ-1234";
        assert_eq!(parse_device_code(s), Some("WXYZ-1234".to_string()));
    }

    #[test]
    fn rejects_unrelated_line() {
        assert_eq!(parse_device_code("Press Enter to open github.com"), None);
        assert_eq!(parse_device_code("✓ Authentication complete."), None);
    }

    #[test]
    fn strips_trailing_punctuation() {
        let s = "! First copy your one-time code: AAAA-BBBB.";
        assert_eq!(parse_device_code(s), Some("AAAA-BBBB".to_string()));
    }
}
