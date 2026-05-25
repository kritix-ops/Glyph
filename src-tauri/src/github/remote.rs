// Working-directory remote detection.
//
// Inspects a workspace's `git remote get-url origin` (and optionally
// `git symbolic-ref refs/remotes/origin/HEAD` for the default branch)
// and returns a parsed candidate suitable for the auto-bind pill in
// the Glyph UI. Pure read; never network-bound. Never errors on the
// "not a git repo / no origin / not GitHub" paths — those are normal
// and surface as Ok(None) so the caller doesn't have to distinguish
// "real problem" from "expected absence."
//
// Why this lives outside `gh_cli.rs`: `gh_cli.rs` wraps the `gh`
// binary. This module wraps `git` and a URL parser. They share no
// state, so keeping them apart keeps each file's mental model narrow.
//
// _plans/2026-05-25-per-tab-github-repo-pin.md.

use std::process::Stdio;

use serde::Serialize;
use tokio::process::Command;

/// Result of inspecting a working-directory git remote for a GitHub
/// binding candidate. Field names mirror the TS `GitHubBinding`
/// interface in App.tsx for easy frontend pass-through.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedGitHubRemote {
    pub host: String,
    pub owner: String,
    pub repo: String,
    pub repo_name_with_owner: String,
    pub remote_url: String,
    /// Best-effort default branch read from
    /// `git symbolic-ref --short refs/remotes/origin/HEAD`. Many local
    /// clones don't have `origin/HEAD` set; in that case this is None
    /// and the frontend either falls back to "main" or asks the
    /// validate command to fetch it from the API.
    pub default_branch: Option<String>,
}

/// Repo-name allowed character set. Matches GitHub's own rule
/// (ASCII letters, digits, `.`, `_`, `-`) so a legitimate value is
/// never rejected. Used to bail on malformed input before it reaches
/// any subprocess argv or env block — defense in depth even though
/// we are not shelling out to anything with this value.
fn is_safe_segment(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Parse a git remote URL into (host, owner, repo). Returns None for
/// anything that isn't a GitHub-compatible URL Glyph can act on.
///
/// Supported shapes:
///   - `https://github.com/owner/repo`
///   - `https://github.com/owner/repo.git`
///   - `https://<ghes-host>/owner/repo[.git]`
///   - `git@github.com:owner/repo[.git]`
///   - `git@<ghes-host>:owner/repo[.git]`
///   - `ssh://git@github.com/owner/repo[.git]`
///   - `ssh://git@<ghes-host>/owner/repo[.git]`
///
/// Rejected (silently — these are normal): empty strings, file://
/// paths, http:// (we require https for the canonical URL), URLs
/// with extra path components beyond `owner/repo`, and URLs whose
/// owner/repo segments contain characters GitHub itself forbids.
pub fn parse_remote_url(raw: &str) -> Option<(String, String, String)> {
    let url = raw.trim();
    if url.is_empty() {
        return None;
    }

    // ssh://[user@]host/owner/repo[.git]
    if let Some(rest) = url.strip_prefix("ssh://") {
        let rest = rest.split_once('@').map(|(_, r)| r).unwrap_or(rest);
        let (host, path) = rest.split_once('/')?;
        return finalize(host, path);
    }

    // git@host:owner/repo[.git]   (the SCP-style shorthand)
    if let Some(rest) = url.strip_prefix("git@") {
        let (host, path) = rest.split_once(':')?;
        return finalize(host, path);
    }

    // https://host/owner/repo[.git]
    //
    // http:// is deliberately rejected — every modern GitHub install
    // serves HTTPS, and Glyph's API client is https-only. Accepting
    // http here would let a misconfigured clone surface a binding
    // we can't validate.
    let rest = url.strip_prefix("https://")?;
    let (host, path) = rest.split_once('/')?;
    finalize(host, path)
}

fn finalize(host: &str, path: &str) -> Option<(String, String, String)> {
    let host = host.trim_end_matches('/').trim();
    if host.is_empty() {
        return None;
    }
    // Strip the optional `.git` suffix and any trailing slash before
    // splitting. Order matters — `.git/` (rare but legal in some
    // tooling output) should land as `owner/repo`, not `owner/repo.git`.
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/');
    let owner = parts.next()?.to_string();
    let repo = parts.next()?.to_string();
    // Reject extra components — `owner/repo/something-else` is not a
    // valid GitHub repo URL.
    if parts.next().is_some() {
        return None;
    }
    if !is_safe_segment(&owner) || !is_safe_segment(&repo) {
        return None;
    }
    Some((host.to_string(), owner, repo))
}

/// Build the canonical https URL for a parsed (host, owner, repo)
/// triple. Always https, never with `.git` — the result is the same
/// shape `gh repo view` would print.
fn canonical_https(host: &str, owner: &str, repo: &str) -> String {
    format!("https://{}/{}/{}", host, owner, repo)
}

/// Run `git -C <cwd> remote get-url origin`. Returns the raw URL on
/// success; returns Ok(None) for any failure mode that's normal
/// (not a git repo, no `origin`, git missing) so the caller can
/// treat absence as a non-event.
async fn read_origin_url(cwd: &str) -> Option<String> {
    let output = Command::new("git")
        .current_dir(cwd)
        .args(["remote", "get-url", "origin"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Run `git -C <cwd> symbolic-ref --short refs/remotes/origin/HEAD`
/// and strip the leading `origin/`. Returns None when `origin/HEAD`
/// is unset (common — many local clones don't have it) or git fails.
async fn read_default_branch(cwd: &str) -> Option<String> {
    let output = Command::new("git")
        .current_dir(cwd)
        .args(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let branch = s.strip_prefix("origin/")?;
    if branch.is_empty() {
        None
    } else {
        Some(branch.to_string())
    }
}

/// Inspect a working directory for a GitHub-backed `origin` remote.
/// Returns Ok(Some(_)) when a parseable GitHub remote is found,
/// Ok(None) for every "no candidate" outcome (not a git repo, no
/// origin, non-GitHub remote, unparseable URL). Never errors —
/// absence is a routine, expected state.
pub async fn detect_github_remote(cwd: &str) -> Option<DetectedGitHubRemote> {
    if cwd.is_empty() {
        log::info!("[github remote] detect skipped cwd=<empty>");
        return None;
    }
    let raw = match read_origin_url(cwd).await {
        Some(u) => u,
        None => {
            log::info!("[github remote] detect cwd={} result=no-origin", cwd);
            return None;
        }
    };
    let (host, owner, repo) = match parse_remote_url(&raw) {
        Some(t) => t,
        None => {
            log::info!(
                "[github remote] detect cwd={} result=unparseable raw_len={}",
                cwd,
                raw.len()
            );
            return None;
        }
    };
    let default_branch = read_default_branch(cwd).await;
    let repo_name_with_owner = format!("{}/{}", owner, repo);
    let remote_url = canonical_https(&host, &owner, &repo);
    log::info!(
        "[github remote] detect cwd={} result=ok host={} repo={} default_branch={:?}",
        cwd,
        host,
        repo_name_with_owner,
        default_branch
    );
    Some(DetectedGitHubRemote {
        host,
        owner,
        repo,
        repo_name_with_owner,
        remote_url,
        default_branch,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_canonical() {
        let (h, o, r) = parse_remote_url("https://github.com/owner/repo").unwrap();
        assert_eq!(h, "github.com");
        assert_eq!(o, "owner");
        assert_eq!(r, "repo");
    }

    #[test]
    fn parses_https_with_dot_git() {
        let (h, o, r) =
            parse_remote_url("https://github.com/flexelent/glyph.git").unwrap();
        assert_eq!(h, "github.com");
        assert_eq!(o, "flexelent");
        assert_eq!(r, "glyph");
    }

    #[test]
    fn parses_https_ghes() {
        let (h, o, r) =
            parse_remote_url("https://ghes.example.com/team/proj.git").unwrap();
        assert_eq!(h, "ghes.example.com");
        assert_eq!(o, "team");
        assert_eq!(r, "proj");
    }

    #[test]
    fn parses_scp_style_ssh() {
        let (h, o, r) = parse_remote_url("git@github.com:owner/repo.git").unwrap();
        assert_eq!(h, "github.com");
        assert_eq!(o, "owner");
        assert_eq!(r, "repo");
    }

    #[test]
    fn parses_ssh_url() {
        let (h, o, r) =
            parse_remote_url("ssh://git@github.com/owner/repo.git").unwrap();
        assert_eq!(h, "github.com");
        assert_eq!(o, "owner");
        assert_eq!(r, "repo");
    }

    #[test]
    fn parses_ssh_url_ghes() {
        let (h, o, r) =
            parse_remote_url("ssh://git@ghes.example.com/team/proj").unwrap();
        assert_eq!(h, "ghes.example.com");
        assert_eq!(o, "team");
        assert_eq!(r, "proj");
    }

    #[test]
    fn parses_repo_names_with_dots_dashes_underscores() {
        // GitHub permits these in both owner and repo segments.
        let (_, o, r) =
            parse_remote_url("https://github.com/A_B-C.d/repo.name-1").unwrap();
        assert_eq!(o, "A_B-C.d");
        assert_eq!(r, "repo.name-1");
    }

    #[test]
    fn strips_trailing_slash() {
        let (_, o, r) = parse_remote_url("https://github.com/o/r/").unwrap();
        assert_eq!(o, "o");
        assert_eq!(r, "r");
    }

    #[test]
    fn rejects_empty() {
        assert!(parse_remote_url("").is_none());
        assert!(parse_remote_url("   ").is_none());
    }

    #[test]
    fn rejects_http() {
        // http:// is deliberately not supported — the validate step
        // is https-only, so accepting http here would surface a
        // binding the caller can't act on.
        assert!(parse_remote_url("http://github.com/o/r").is_none());
    }

    #[test]
    fn rejects_file_url() {
        assert!(parse_remote_url("file:///tmp/repo.git").is_none());
    }

    #[test]
    fn rejects_extra_path_components() {
        assert!(parse_remote_url("https://github.com/owner/repo/wiki").is_none());
        assert!(parse_remote_url("git@github.com:a/b/c.git").is_none());
    }

    #[test]
    fn rejects_unsafe_chars() {
        assert!(parse_remote_url("https://github.com/o w n/repo").is_none());
        assert!(parse_remote_url("https://github.com/owner/repo;rm").is_none());
        assert!(parse_remote_url("https://github.com/owner/$(whoami)").is_none());
    }

    #[test]
    fn rejects_missing_repo() {
        assert!(parse_remote_url("https://github.com/owner").is_none());
        assert!(parse_remote_url("https://github.com/owner/").is_none());
    }

    #[test]
    fn rejects_missing_host() {
        assert!(parse_remote_url("https:///owner/repo").is_none());
    }

    #[test]
    fn canonical_url_shape() {
        assert_eq!(
            canonical_https("github.com", "owner", "repo"),
            "https://github.com/owner/repo"
        );
        assert_eq!(
            canonical_https("ghes.example.com", "team", "proj"),
            "https://ghes.example.com/team/proj"
        );
    }
}
