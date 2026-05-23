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

use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::time::sleep;

use super::api::{
    self, GhCheckRunsList, GhComment, GhIssue, GhNotification, GhPullRequest, GhWorkflowRunsList,
};
use super::fgpat;
use super::gh_cli;
use super::{GhAccount, GhSignInChild};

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

    // Snapshot the current account list so we can compute the new
    // account that appears when sign-in succeeds.
    let pre_accounts: Vec<String> = gh_cli::auth_status(&app)
        .await
        .map(|s| s.accounts.iter().map(|a| a.login.clone()).collect())
        .unwrap_or_default();

    let mut child = gh_cli::auth_login_spawn(&app, &host, &scopes).await?;

    // Take stdout so the supervisor task can read line-by-line. We
    // leave stderr piped on the child; on failure we drain it via
    // `wait_with_output` in the timeout/exit branch.
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "gh auth login: stdout unavailable".to_string())?;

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
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "gh auth refresh: stdout unavailable".to_string())?;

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
        supervise_refresh(app_for_task, slot_for_task, stdout, login_for_task, pre_scopes).await;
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
// Supervisors - long-running per-operation tasks. Each emits Tauri
// events and cleans up the shared state slot on completion.
// ---------------------------------------------------------------

async fn supervise_sign_in(
    app: AppHandle,
    slot: GhSignInChild,
    stdout: tokio::process::ChildStdout,
    hostname: String,
    pre_accounts: Vec<String>,
) {
    let started = Instant::now();
    let mut reader = BufReader::new(stdout).lines();

    // First: read stdout until we either find the device code or the
    // child terminates. gh emits the code within ~1 second of spawn,
    // so we set a generous 10-second cap on this phase.
    let mut code_deadline = tokio::time::interval(Duration::from_secs(10));
    code_deadline.tick().await; // first tick is immediate; consume it

    loop {
        tokio::select! {
            // Stdout line arrived.
            line = reader.next_line() => {
                match line {
                    Ok(Some(text)) => {
                        log::info!("[github gh] auth_login stdout line={}", text.trim());
                        if let Some(code) = parse_device_code(&text) {
                            let verification_url = format!("https://{}/login/device", hostname);
                            log::info!("[github gh] auth_login device_code_parsed code_len={}", code.len());
                            let _ = app.emit(
                                "github:device-code",
                                DeviceCodeEvent {
                                    code,
                                    verification_url,
                                },
                            );
                            break;
                        }
                    }
                    Ok(None) => {
                        // Child closed stdout without emitting the code.
                        // Probably exited with an error.
                        log::warn!("[github gh] auth_login stdout_closed_early");
                        emit_sign_in_failed(&app, "gh exited before device code").await;
                        clear_slot(&slot);
                        return;
                    }
                    Err(e) => {
                        log::warn!("[github gh] auth_login stdout_read_err err={}", e);
                        emit_sign_in_failed(&app, "stdout read error").await;
                        clear_slot(&slot);
                        return;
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
                let new_account = status
                    .accounts
                    .iter()
                    .find(|a| !pre_accounts.iter().any(|p| p == &a.login));
                if let Some(acc) = new_account {
                    log::info!("[github gh] auth_login complete login={}", acc.login);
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
                if let Ok(s) = gh_cli::auth_status(&app).await {
                    let new_account = s
                        .accounts
                        .iter()
                        .find(|a| !pre_accounts.iter().any(|p| p == &a.login));
                    if let Some(acc) = new_account {
                        log::info!("[github gh] auth_login complete_late login={}", acc.login);
                        let _ = app.emit(
                            "github:sign-in-complete",
                            SignInCompleteEvent {
                                login: acc.login.clone(),
                            },
                        );
                    } else {
                        emit_sign_in_failed(&app, "gh exited 0 but no new account appeared").await;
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
    login: String,
    pre_scopes: String,
) {
    let started = Instant::now();
    let mut reader = BufReader::new(stdout).lines();

    // Read until device code emitted (same shape as sign-in).
    loop {
        match reader.next_line().await {
            Ok(Some(text)) => {
                log::info!("[github gh] auth_refresh stdout line={}", text.trim());
                if let Some(code) = parse_device_code(&text) {
                    let _ = app.emit(
                        "github:device-code",
                        DeviceCodeEvent {
                            code,
                            verification_url: "https://github.com/login/device".to_string(),
                        },
                    );
                    break;
                }
            }
            Ok(None) => {
                log::warn!("[github gh] auth_refresh stdout_closed_early");
                emit_sign_in_failed(&app, "gh exited before device code").await;
                clear_slot(&slot);
                return;
            }
            Err(e) => {
                log::warn!("[github gh] auth_refresh stdout_read_err err={}", e);
                emit_sign_in_failed(&app, "stdout read error").await;
                clear_slot(&slot);
                return;
            }
        }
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
        if exited.is_some() {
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
