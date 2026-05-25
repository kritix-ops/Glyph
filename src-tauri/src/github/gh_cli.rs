// gh CLI subprocess wrappers.
//
// Thin wrappers around the subset of `gh` subcommands Glyph uses. Each
// wrapper is async (returns a Future), uses `tokio::process::Command`,
// validates the exit code, and maps non-zero exits to user-readable
// short tags. Token-bearing commands NEVER log the token value; only
// the length and the public type prefix (`gho_`, `ghp_`, ...).
//
// Wire shapes (validated during the spike,
// `_plans/2026-05-23-github-spike-findings.md`):
//   `gh auth status --json hosts`
//     -> {"hosts": {"<host>": [<GhAccount>, ...]}}
//   `gh auth token --user <login>`
//     -> stdout: 40-char `gho_`-prefixed token + newline; stderr: empty
//   `gh auth login --web --hostname <host> --git-protocol https`
//     -> stdout: "! First copy your one-time code: XXXX-XXXX" then
//        "Press Enter to open github.com in your browser..." then
//        waits for browser callback; exits 0 on success.
//   `gh auth logout --user <login>`
//     -> exit 0 on success.
//   `gh auth refresh --user <login> --scopes <comma-list>`
//     -> interactive, opens browser; exits 0 on success.
//   `gh repo list --json <fields> --limit <N>`
//     -> JSON array on stdout.
//   `gh repo clone <owner>/<repo> <dest>`
//     -> stderr: progress lines; exits 0 on success.

use std::path::PathBuf;
use std::process::Stdio;
use tauri::AppHandle;
use tokio::process::{Child, Command};

use super::binary::gh_path;
use super::{token_prefix, GhAccount, GhAuthStatus, GhRepoSummary};

/// Repo name allowed character set. Used to validate user-supplied
/// `<owner>/<repo>` strings before any `gh repo clone`. GitHub itself
/// permits ASCII letters, digits, `.`, `_`, and `-` in both owner and
/// repo names; we mirror that.
fn is_safe_repo_name(name: &str) -> bool {
    let mut parts = name.split('/');
    let (Some(owner), Some(repo), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    if owner.is_empty() || repo.is_empty() {
        return false;
    }
    let safe = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    safe(owner) && safe(repo)
}

/// Build a non-interactive `Command` using the resolved `gh` path.
/// Stdin is set to `Stdio::null()` by default so accidentally
/// interactive subcommands cannot hang the parent process.
fn gh_command(gh: &PathBuf) -> Command {
    let mut cmd = Command::new(gh);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    // Inherit env. We deliberately do NOT clear it - `gh` honours
    // GH_HOST, GH_CONFIG_DIR, HTTPS_PROXY, etc., and those are useful
    // for users behind corporate proxies or on GHES setups.
    cmd
}

/// `gh auth status --json hosts`. Returns the flattened list of all
/// known accounts across hosts. Pure read; safe to call frequently.
///
/// Performance: the spike measured this at ~50ms per call on a warm
/// process. The frontend should still cache the result for ~5-30s to
/// avoid spamming subprocess spawns on every UI tick.
pub async fn auth_status(app: &AppHandle) -> Result<GhAuthStatus, String> {
    let gh = gh_path(app)?;
    log::info!("[github gh] auth_status begin path={}", gh.display());

    let output = gh_command(&gh)
        .args(["auth", "status", "--json", "hosts"])
        .output()
        .await
        .map_err(|e| {
            log::warn!("[github gh] auth_status spawn err={}", e);
            format!("spawn gh: {}", e)
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let exit = output.status.code().unwrap_or(-1);
        // `gh auth status` exits with 1 when no accounts are logged
        // in, which is a normal state (first-run users). Distinguish
        // it from genuine errors by sniffing stderr.
        if stderr.contains("not logged in") || stderr.contains("You are not logged into") {
            log::info!("[github gh] auth_status no_accounts");
            return Ok(GhAuthStatus { accounts: vec![] });
        }
        log::warn!(
            "[github gh] auth_status fail exit={} stderr={}",
            exit,
            stderr.trim()
        );
        return Err(format!("gh auth status: exit {}", exit));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    // Shape: {"hosts": {"<host>": [<account>, ...]}}. Flatten to one
    // list since the picker doesn't care about per-host grouping.
    let raw: serde_json::Value = serde_json::from_str(&stdout).map_err(|e| {
        log::warn!("[github gh] auth_status parse err={}", e);
        format!("parse gh auth status: {}", e)
    })?;

    let mut accounts: Vec<GhAccount> = Vec::new();
    if let Some(hosts) = raw.get("hosts").and_then(|v| v.as_object()) {
        for (_host, list) in hosts {
            if let Some(arr) = list.as_array() {
                for item in arr {
                    match serde_json::from_value::<GhAccount>(item.clone()) {
                        Ok(acc) => accounts.push(acc),
                        Err(e) => {
                            log::warn!("[github gh] auth_status row_parse_err err={}", e);
                        }
                    }
                }
            }
        }
    }

    log::info!("[github gh] auth_status ok count={}", accounts.len());
    Ok(GhAuthStatus { accounts })
}

/// `gh auth token --user <login>`. Reads the token for a specific
/// account (active or not) without changing global gh state.
///
/// CRATE-PRIVATE on purpose: tokens MUST NOT cross the IPC boundary
/// to the frontend. Callers should be internal Rust code only:
///   - the session-spawn path injecting GH_TOKEN into the claude
///     child env (Phase B),
///   - `repo_list` and the API layer in `super::api` building
///     authenticated requests for a specific account.
///
/// Returns the token trimmed of trailing newline / CR (spike confirmed
/// neither is present, but we trim defensively in case of a future
/// gh-side change).
pub(crate) async fn auth_token(app: &AppHandle, login: &str) -> Result<String, String> {
    if login.is_empty() {
        return Err("login: empty".to_string());
    }
    let gh = gh_path(app)?;
    log::info!("[github gh] auth_token begin login={}", login);

    let output = gh_command(&gh)
        .args(["auth", "token", "--user", login])
        .output()
        .await
        .map_err(|e| {
            log::warn!("[github gh] auth_token spawn err={}", e);
            format!("spawn gh: {}", e)
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let exit = output.status.code().unwrap_or(-1);
        log::warn!(
            "[github gh] auth_token fail login={} exit={} stderr={}",
            login,
            exit,
            stderr.trim()
        );
        return Err(format!("gh auth token: exit {}", exit));
    }

    // Trim trailing whitespace only; the token itself is ASCII alnum
    // with `_` separators and never contains internal whitespace.
    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if token.is_empty() {
        log::warn!("[github gh] auth_token empty login={}", login);
        return Err("gh auth token: empty response".to_string());
    }

    log::info!(
        "[github gh] auth_token ok login={} token_len={} prefix={}",
        login,
        token.len(),
        token_prefix(&token)
    );
    Ok(token)
}

/// `gh auth logout --user <login>`. Removes the account from gh's
/// keychain. Idempotent on the frontend side: if the account is
/// already gone, gh exits non-zero with "not logged into" and we
/// treat that as success.
pub async fn auth_logout(app: &AppHandle, login: &str) -> Result<(), String> {
    if login.is_empty() {
        return Err("login: empty".to_string());
    }
    let gh = gh_path(app)?;
    log::info!("[github gh] auth_logout begin login={}", login);

    let output = gh_command(&gh)
        .args(["auth", "logout", "--user", login])
        .output()
        .await
        .map_err(|e| {
            log::warn!("[github gh] auth_logout spawn err={}", e);
            format!("spawn gh: {}", e)
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let exit = output.status.code().unwrap_or(-1);
        // "not logged into" path = already gone = idempotent success.
        if stderr.contains("not logged into") || stderr.contains("no user") {
            log::info!("[github gh] auth_logout already_gone login={}", login);
            return Ok(());
        }
        log::warn!(
            "[github gh] auth_logout fail login={} exit={} stderr={}",
            login,
            exit,
            stderr.trim()
        );
        return Err(format!("gh auth logout: exit {}", exit));
    }
    log::info!("[github gh] auth_logout ok login={}", login);
    Ok(())
}

/// Spawn `gh auth login --web --hostname <host> --git-protocol https
/// [--scopes <list>]` as a child process. Returns the running Child
/// so the caller can:
///   1. Stream stdout to parse the one-time device code.
///   2. Store the Child in `GhSignInChild` for user-cancellation.
///   3. Poll `auth_status` to detect completion.
///
/// stdio is fully piped. Stdin is left open (not Stdio::null()) so the
/// caller can write a newline if `gh` ever introduces a "press Enter
/// to continue" prompt we need to acknowledge.
pub async fn auth_login_spawn(
    app: &AppHandle,
    hostname: &str,
    scopes: &[String],
) -> Result<Child, String> {
    if hostname.is_empty() {
        return Err("hostname: empty".to_string());
    }
    let gh = gh_path(app)?;

    let mut cmd = Command::new(&gh);
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    // QA Fix: if Glyph shuts down mid-sign-in, the spawned gh
    // process would otherwise keep running until the user manually
    // killed it or completed the browser flow. kill_on_drop ties
    // the child's lifetime to the Child handle - dropping the
    // GhSignInChild slot at app shutdown now reliably cleans up.
    cmd.kill_on_drop(true);
    cmd.args([
        "auth",
        "login",
        "--web",
        "--hostname",
        hostname,
        "--git-protocol",
        "https",
    ]);
    if !scopes.is_empty() {
        let joined = scopes.join(",");
        cmd.args(["--scopes", &joined]);
    }

    log::info!(
        "[github gh] auth_login spawn hostname={} scopes_count={}",
        hostname,
        scopes.len()
    );

    let child = cmd.spawn().map_err(|e| {
        log::warn!("[github gh] auth_login spawn_err err={}", e);
        format!("spawn gh: {}", e)
    })?;
    Ok(child)
}

/// Spawn `gh auth refresh --user <login> --scopes <list>` for the
/// add-missing-scopes flow. Like `auth_login_spawn`, this is
/// interactive and opens a browser - caller manages lifecycle.
pub async fn auth_refresh_spawn(
    app: &AppHandle,
    login: &str,
    scopes: &[String],
) -> Result<Child, String> {
    if login.is_empty() || scopes.is_empty() {
        return Err("login/scopes: empty".to_string());
    }
    let gh = gh_path(app)?;
    let joined = scopes.join(",");

    let mut cmd = Command::new(&gh);
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    cmd.args(["auth", "refresh", "--user", login, "--scopes", &joined]);

    log::info!(
        "[github gh] auth_refresh spawn login={} scopes_count={}",
        login,
        scopes.len()
    );

    let child = cmd.spawn().map_err(|e| {
        log::warn!("[github gh] auth_refresh spawn_err err={}", e);
        format!("spawn gh: {}", e)
    })?;
    Ok(child)
}

/// `gh repo list --json nameWithOwner,description,pushedAt,
/// isPrivate,defaultBranchRef --limit <N>`. Returns the most recently
/// pushed repos visible to the bound account.
///
/// When `account_login` is `Some`, we set `GH_TOKEN` on the subprocess
/// to that account's token. gh prefers GH_TOKEN over its keychain, so
/// the listing reflects what that specific account can see WITHOUT
/// touching `gh auth switch` (no global state mutation). When `None`,
/// gh uses whichever account is currently active.
///
/// The picker UI calls this on every account change in the modal, so
/// callers should debounce / cache (~30s TTL) at the frontend layer.
pub async fn repo_list(
    app: &AppHandle,
    limit: u32,
    account_login: Option<&str>,
) -> Result<Vec<GhRepoSummary>, String> {
    let gh = gh_path(app)?;
    let limit_s = limit.to_string();
    log::info!(
        "[github gh] repo_list begin limit={} account={}",
        limit,
        account_login.unwrap_or("<active>")
    );

    let mut cmd = gh_command(&gh);
    cmd.args([
        "repo",
        "list",
        "--json",
        "nameWithOwner,description,pushedAt,isPrivate,defaultBranchRef",
        "--limit",
        &limit_s,
    ]);

    // Inject GH_TOKEN for the specific account if requested. The
    // helper reads the token via `gh auth token --user <login>` which
    // does not change global state. Token never appears in logs.
    if let Some(login) = account_login {
        let token = auth_token(app, login).await?;
        cmd.env("GH_TOKEN", &token);
    }

    let output = cmd.output().await.map_err(|e| {
        log::warn!("[github gh] repo_list spawn err={}", e);
        format!("spawn gh: {}", e)
    })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let exit = output.status.code().unwrap_or(-1);
        log::warn!(
            "[github gh] repo_list fail exit={} stderr={}",
            exit,
            stderr.trim()
        );
        return Err(format!("gh repo list: exit {}", exit));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let repos: Vec<GhRepoSummary> = serde_json::from_str(&stdout).map_err(|e| {
        log::warn!("[github gh] repo_list parse err={}", e);
        format!("parse gh repo list: {}", e)
    })?;
    log::info!("[github gh] repo_list ok count={}", repos.len());
    Ok(repos)
}

/// Spawn `gh repo clone <owner>/<repo> <dest>`. Returns the running
/// Child so the caller can stream stderr (gh writes progress there)
/// and surface it to the picker UI as a progress bar.
///
/// When `account_login` is `Some`, the bound account's token is read
/// via `gh auth token` and set as GH_TOKEN on the subprocess so the
/// clone runs as that user (private repos visible to them clone fine
/// even if a different account is currently active in gh).
///
/// `repo` is validated against the safe-name regex before spawning.
/// `dest` is passed as a single argv item (no shell), so path
/// metacharacters are safe.
pub async fn repo_clone_spawn(
    app: &AppHandle,
    repo: &str,
    dest: &std::path::Path,
    account_login: Option<&str>,
) -> Result<Child, String> {
    if !is_safe_repo_name(repo) {
        log::warn!("[github gh] repo_clone reject_name repo={}", repo);
        return Err("repo name contains unsupported characters".to_string());
    }
    let gh = gh_path(app)?;
    let dest_s = dest.to_string_lossy().to_string();

    let mut cmd = Command::new(&gh);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    cmd.args(["repo", "clone", repo, &dest_s]);

    if let Some(login) = account_login {
        let token = auth_token(app, login).await?;
        cmd.env("GH_TOKEN", &token);
    }

    log::info!(
        "[github gh] repo_clone spawn repo={} dest={} account={}",
        repo,
        dest.display(),
        account_login.unwrap_or("<active>")
    );

    let child = cmd.spawn().map_err(|e| {
        log::warn!("[github gh] repo_clone spawn_err err={}", e);
        format!("spawn gh: {}", e)
    })?;
    Ok(child)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_repo_name_accepts_typical_shapes() {
        assert!(is_safe_repo_name("kritix-ops/Glyph"));
        assert!(is_safe_repo_name("foo/bar"));
        assert!(is_safe_repo_name("a.b.c/d_e-f"));
        assert!(is_safe_repo_name("Org123/repo.name-1"));
    }

    #[test]
    fn safe_repo_name_rejects_attack_shapes() {
        assert!(!is_safe_repo_name("foo"));
        assert!(!is_safe_repo_name("foo/bar/baz"));
        assert!(!is_safe_repo_name("/bar"));
        assert!(!is_safe_repo_name("foo/"));
        assert!(!is_safe_repo_name("foo/bar; rm -rf"));
        assert!(!is_safe_repo_name("foo/bar`whoami`"));
        assert!(!is_safe_repo_name("foo/$(whoami)"));
        assert!(!is_safe_repo_name("../foo/bar"));
        assert!(!is_safe_repo_name("foo bar/baz"));
    }
}
