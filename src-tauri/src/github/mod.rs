// GitHub integration subsystem.
//
// Implements `_plans/2026-05-23-github-management.md`. See also
// `_plans/2026-05-23-github-spike-findings.md` for the validation that
// shaped these wrappers.
//
// Why this module exists: Glyph wraps Claude Code. Users want to point a
// session at a GitHub repo and have Claude operate against it. That needs
// three pieces - (1) GitHub auth, (2) repo selection and clone, (3) a
// workbench surface for PRs / issues / checks / notifications. This
// module owns all three on the Rust side.
//
// Auth philosophy: Glyph does NOT ship its own OAuth App. Token storage,
// device flow, multi-account switching, and GHES support are all delegated
// to the bundled `gh.exe` (Windows credential manager via DPAPI). Glyph
// reads from `gh` via short non-interactive subprocess calls and never
// persists OAuth tokens itself. The fine-grained PAT override path stores
// per-repo tokens in the OS keyring (added in a later phase) but the
// gh-OAuth path is the default.
//
// Security shape (rule 13 of CLAUDE.md):
// - Token values NEVER appear in logs. Length and the public type prefix
//   (`gho_`, `ghp_`, `github_pat_`) only. There is a build-time grep
//   that fails the build if a token value pattern is near a `log::`
//   macro call.
// - Subprocess argv is always built with `Command::args([...])`, never
//   joined into a shell string. Repo names are validated against
//   `^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$` before any `gh repo clone`.
// - The `gh` binary path is resolved once and pinned for the process
//   lifetime; we never search PATH per-call (avoids PATH shadowing).
// - On Windows, the `tokenSource` field of `gh auth status --json hosts`
//   is checked before any token-injection step. If it is not `keyring`,
//   we refuse to use the token and surface a user-visible "Your token
//   is stored in plain text - fix Windows Credential Manager and
//   re-sign-in" error.
// - GitHub API calls go through the Rust side (via `api`), never the
//   renderer. The CSP `connect-src` does not list `api.github.com` and
//   we deliberately do not add it; the token never crosses the IPC
//   boundary to the frontend.
//
// Observability (rule 14):
// - Every subprocess invocation logs `[github gh]` at start and at end
//   with the exit code and any user-visible error short tag.
// - Every API call logs `[github api]` with the path and status; bodies
//   never appear.
// - Cache hits/misses and TTL evictions log `[github cache]`.
// - GH_TOKEN injection logs `[github inject]` with `host`, `account`,
//   `repo`, and `token_len` (never the token value).
//
// Phase A delivers the wrappers, the Tauri commands, and the bundled
// `gh.exe` resolution. Session integration (env injection) lands in
// Phase B; UI in Phase C+.

pub mod api;
pub mod binary;
pub mod commands;
pub mod fgpat;
pub mod gh_cli;
pub mod inject;
// _plans/2026-05-25-per-tab-github-repo-pin.md: wraps `git remote
// get-url origin` + URL parser so the frontend can offer a one-click
// auto-bind pill when a tab's cwd is a GitHub-backed checkout.
pub mod remote;

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tokio::process::Child;

// Re-export the Tauri commands so lib.rs's invoke_handler can list them
// as `github::cmd_name` without a longer path.
pub use commands::*;

/// State slot held by Tauri for the in-flight `gh auth login` child
/// process. Mirrors `AuthLoginChild` in lib.rs (the Claude-side login
/// supervisor): a sign-in is interactive and long-lived, so we need a
/// handle to kill it on user cancel or on the hard timeout.
///
/// At most one sign-in can be in flight at a time; starting a second
/// cancels the first (same pattern as every other sign-in UX).
#[derive(Default, Clone)]
pub struct GhSignInChild(pub Arc<Mutex<Option<Child>>>);

/// Per-host, per-account auth row from `gh auth status --json hosts`.
/// Field names match the JSON shape verified during the spike
/// (`_plans/2026-05-23-github-spike-findings.md`).
///
/// `scopes` arrives as a single comma-separated string like
/// `"gist, read:org, repo, workflow"`. We split on `, ` (note the space)
/// when comparing against required scope sets.
///
/// `token_source` is `"keyring"` on a healthy install. Any other value
/// (e.g. plain-text fallback) is a signal we should refuse to inject
/// the token until the user fixes their credential store.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhAccount {
    pub state: String,
    pub active: bool,
    pub host: String,
    pub login: String,
    pub token_source: String,
    pub scopes: String,
    pub git_protocol: String,
}

// Helpers consumed in Phase B (session-start validation) and Phase E
// (workbench action gating). Exported on the type now so call sites can
// reach them without restructuring later.
#[allow(dead_code)]
impl GhAccount {
    /// Returns the parsed scope set as a Vec<String>. The JSON shape is
    /// a comma-and-space-separated string; we split on `", "` rather
    /// than `,` because `gh` emits the space deterministically.
    pub fn scope_set(&self) -> Vec<String> {
        self.scopes
            .split(", ")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    }

    /// Returns true iff every required scope is in this account's scope
    /// set. Used at session-start to decide whether to surface the
    /// "Refresh scopes" prompt before injecting the token.
    pub fn has_scopes(&self, required: &[&str]) -> bool {
        let have = self.scope_set();
        required.iter().all(|r| have.iter().any(|h| h == r))
    }

    /// Returns true iff the token storage is the OS keyring. False
    /// indicates `gh` fell back to a plain-text file (rare but real;
    /// the `gh` help text documents the fallback). We treat false as
    /// a hard stop for GH_TOKEN injection on Windows.
    pub fn is_keyring_token(&self) -> bool {
        self.token_source == "keyring"
    }
}

/// Full result of `gh auth status --json hosts`. Outer shape is
/// `{"hosts": {"github.com": [<GhAccount>, ...]}}`; we flatten the
/// per-host list when serializing back to the frontend so the UI
/// can render a single account picker without re-walking the map.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhAuthStatus {
    pub accounts: Vec<GhAccount>,
}

/// Repo summary returned by `gh repo list --json
/// nameWithOwner,description,pushedAt,isPrivate,defaultBranchRef`.
/// We deliberately ask for a narrow field set; the picker only needs
/// these. Adding fields here without adding them to the `--json` arg
/// list will produce all-None or empty values silently.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhRepoSummary {
    pub name_with_owner: String,
    #[serde(default)]
    pub description: String,
    pub pushed_at: String,
    pub is_private: bool,
    #[serde(default)]
    pub default_branch_ref: Option<GhBranchRef>,
}

/// Inner `defaultBranchRef.name` from the repo-list JSON. `gh` returns
/// `null` for empty repos; the field is wrapped in Option<...> above.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhBranchRef {
    pub name: String,
}

/// Per-session GitHub binding. Mirrors the TS `GitHubBinding` interface
/// in App.tsx. When a Session carries one, the spawn path reads the
/// account's token (via `gh auth token --user`), validates `tokenSource`
/// against the keyring requirement, validates the account's scopes
/// against `WORKBENCH_REQUIRED_SCOPES`, then injects the token as
/// `GH_TOKEN` into the claude child env. See `inject::inject_into_command`.
///
/// Immutable for the session's lifetime - the frontend treats repo
/// switches as new-session events. This keeps the spawn path simple
/// (no token-rotation watcher) and gives the user a clear mental model
/// (one tab = one repo).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhSessionBinding {
    pub host: String,
    pub account_login: String,
    pub remote_url: String,
    pub repo_name_with_owner: String,
    pub default_branch: String,
    pub clone_dir: String,
    pub token_source: GhTokenSource,
}

/// Source of the token Glyph injects as `GH_TOKEN`. The default path
/// is `gh-oauth` (the user's gh-managed OAuth token, account-wide).
/// `fine-grained-pat` is the per-repo override: user generates a PAT
/// on github.com scoped to one repo, pastes once, Glyph stores in
/// keyring keyed by `{remote_url, account_login}` and uses *that* per
/// session instead of the account-wide token. Reduces the blast
/// radius of prompt-injection-via-cloned-README from "every repo the
/// user owns" to "this one repo for this session."
///
/// `kebab-case` for the wire shape because the TS-side type is
/// `'gh-oauth' | 'fine-grained-pat'`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum GhTokenSource {
    GhOauth,
    FineGrainedPat,
}

/// The scope set the full workbench requires. Union of every API
/// endpoint we plan to hit with write semantics. Surfaced at session
/// start so users can see (and fix) a scope-incomplete account before
/// hitting a 403 mid-flow.
#[allow(dead_code)] // wired up in Phase B (session-start scope-gate)
pub const WORKBENCH_REQUIRED_SCOPES: &[&str] = &[
    "repo",          // PRs, issues, branches, commits, contents (read+write)
    "read:org",      // list org-affiliated repos
    "gist",          // gh default; included for parity with default sign-in
    "workflow",      // rerun checks, view workflow logs
    "notifications", // notifications inbox: read + mark-done
];

/// Returns the prefix (first 4 chars) of a token, used for redacted
/// logging. We log only the type prefix (`gho_`, `ghp_`, `github_pat_`)
/// because that is public knowledge - it identifies the token kind
/// without leaking any secret material. If the token is shorter than
/// 4 chars (impossible in practice, but `&str` slicing would panic)
/// we return `"<short>"`.
#[allow(dead_code)] // used internally by gh_cli::auth_token; called from Phase B onward
pub fn token_prefix(token: &str) -> &str {
    if token.len() >= 4 {
        &token[..4]
    } else {
        "<short>"
    }
}

// ---------------------------------------------------------------
// Token redaction lint.
//
// _plans/2026-05-23-github-management.md Phase G: a build-time gate
// that fails if any `log::` macro call inside github/*.rs receives a
// raw token value as an argument. The check is heuristic - it scans
// for the patterns we have seen actually leak tokens in past code
// review:
//   - the literal `&token` or `&pat` (followed by `,` or `)`) used
//     as a macro argument
//   - the token-type prefixes (`gho_`, `ghp_`, `github_pat_`, ...)
//     appearing as string literals near a log call
//
// Acceptable patterns the test must NOT flag:
//   - `token_len`, `token_prefix(&token)`, `pat_len` - all derived
//     values that leak no secret material
//   - `&token` appearing OUTSIDE a `log::` macro (e.g. in
//     `cmd.env("GH_TOKEN", &token)` which is the intended use)
//
// The scanner is exposed as `scan_for_token_leaks` so unit tests can
// pass synthetic strings and confirm both happy AND adversarial
// paths. The integration test then walks the github directory and
// feeds each file through the same scanner.
// ---------------------------------------------------------------

#[cfg(test)]
const FORBIDDEN_ARG_PATTERNS: &[&str] = &[
    ", &token,",
    ", &token)",
    ", token,",
    ", token)",
    ", &pat,",
    ", &pat)",
    ", pat,",
    ", pat)",
];

#[cfg(test)]
const FORBIDDEN_QUOTED_PREFIXES: &[&str] = &[
    "\"gho_",
    "\"ghp_",
    "\"github_pat_",
    "\"ghs_",
    "\"ghu_",
    "\"ghr_",
];

/// Strip `//` line comments from Rust source so that documentation
/// mentioning forbidden patterns does not trigger the lint. Multi-
/// line strings spanning a `//` would be a false positive here, but
/// none of the github/*.rs files use multi-line string literals.
#[cfg(test)]
fn strip_line_comments(src: &str) -> String {
    src.lines()
        .map(|l| match l.find("//") {
            Some(idx) => &l[..idx],
            None => l,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Collect each `log::` macro call as a single joined string,
/// merging multi-line invocations by tracking paren depth. Whitespace
/// (newlines, tabs, repeated spaces) is collapsed to single spaces
/// and any space immediately before `)` is stripped, so the
/// forbidden-pattern matcher does not have to deal with formatting
/// variation.
#[cfg(test)]
fn collect_log_calls(src: &str) -> Vec<String> {
    let mut joined: Vec<String> = Vec::new();
    let lines: Vec<&str> = src.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        if lines[i].contains("log::") {
            let mut acc = String::new();
            let mut depth: i32 = 0;
            let mut started = false;
            'outer: for j in i..lines.len() {
                if j > i {
                    acc.push(' ');
                }
                acc.push_str(lines[j]);
                for ch in lines[j].chars() {
                    if ch == '(' {
                        depth += 1;
                        started = true;
                    } else if ch == ')' {
                        depth -= 1;
                        if started && depth == 0 {
                            i = j;
                            break 'outer;
                        }
                    }
                }
            }
            joined.push(normalize_whitespace(&acc));
        }
        i += 1;
    }
    joined
}

/// Collapse runs of whitespace into single spaces and strip space
/// directly before `)`. Lets the forbidden-pattern strings stay
/// simple ("&token)" instead of "&token\\s*)").
#[cfg(test)]
fn normalize_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            prev_space = false;
            out.push(ch);
        }
    }
    // Strip ` )` -> `)`.
    out.replace(" )", ")")
}

/// Scan a single source file for token-leak patterns. Returns one
/// human-readable violation string per detected leak; empty Vec
/// means the file is clean.
///
/// `file_label` is shown in violation messages - real callers pass
/// the file path; tests pass a label like "synthetic".
#[cfg(test)]
fn scan_for_token_leaks(file_label: &str, raw_contents: &str) -> Vec<String> {
    let contents = strip_line_comments(raw_contents);
    let calls = collect_log_calls(&contents);
    let mut violations: Vec<String> = Vec::new();
    // mod.rs hosts the lint's own constants AND the unit tests'
    // synthetic source strings (raw-string literals containing
    // sample `log::` calls with planted leaks). Both would
    // false-positive against the integration scan. Since mod.rs
    // does NOT contain any real production log calls (types only),
    // skipping it for the scan is safe. Real production logging
    // lives in gh_cli.rs / commands.rs / inject.rs / fgpat.rs /
    // api.rs / binary.rs, all of which are still scanned.
    let is_lint_file = file_label.ends_with("mod.rs");
    if is_lint_file {
        return violations;
    }

    for call in calls {
        for needle in FORBIDDEN_ARG_PATTERNS {
            if call.contains(needle) {
                violations.push(format!(
                    "{}: log macro contains forbidden arg pattern {:?} in: {}",
                    file_label,
                    needle,
                    call.trim()
                ));
            }
        }
        for needle in FORBIDDEN_QUOTED_PREFIXES {
            if call.contains(needle) {
                violations.push(format!(
                    "{}: log macro contains quoted token prefix {:?} in: {}",
                    file_label,
                    needle,
                    call.trim()
                ));
            }
        }
    }
    violations
}

#[cfg(test)]
mod redaction_lint {
    use super::*;
    use std::path::PathBuf;

    /// Scan every .rs file in this module's directory and verify
    /// log macro calls do not leak token values.
    #[test]
    fn no_token_value_in_log_macros() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("github");
        let mut violations: Vec<String> = Vec::new();

        for entry in std::fs::read_dir(&dir).expect("read github dir") {
            let entry = entry.expect("entry");
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("rs") {
                continue;
            }
            let raw = std::fs::read_to_string(&path).expect("read file");
            violations.extend(scan_for_token_leaks(
                path.to_string_lossy().as_ref(),
                &raw,
            ));
        }

        assert!(
            violations.is_empty(),
            "token redaction lint failed:\n{}",
            violations.join("\n")
        );
    }

    // -----------------------------------------------------------
    // Negative tests - confirm the scanner actually catches the
    // patterns it claims to catch. Without these the integration
    // test above would pass even if the scanner were silently
    // broken (e.g. a future refactor breaks the FORBIDDEN list).
    // -----------------------------------------------------------

    #[test]
    fn catches_bare_token_arg_at_end_of_args() {
        let src = r#"
            fn leak() {
                log::info!("[github gh] token={}", token);
            }
        "#;
        let v = scan_for_token_leaks("synthetic.rs", src);
        assert_eq!(v.len(), 1, "expected one violation, got: {:?}", v);
        assert!(v[0].contains("forbidden arg pattern"));
        assert!(v[0].contains(", token)"));
    }

    #[test]
    fn catches_bare_token_arg_in_middle() {
        let src = r#"
            fn leak() {
                log::warn!("a {} b {}", token, other);
            }
        "#;
        let v = scan_for_token_leaks("synthetic.rs", src);
        assert_eq!(v.len(), 1, "expected one violation, got: {:?}", v);
        assert!(v[0].contains(", token,"));
    }

    #[test]
    fn catches_reference_token_arg() {
        let src = r#"
            log::info!("got {}", &token);
        "#;
        let v = scan_for_token_leaks("synthetic.rs", src);
        assert_eq!(v.len(), 1);
        assert!(v[0].contains("&token)"));
    }

    #[test]
    fn catches_bare_pat_arg() {
        let src = r#"
            log::info!("pat={}", pat);
        "#;
        let v = scan_for_token_leaks("synthetic.rs", src);
        assert_eq!(v.len(), 1);
        assert!(v[0].contains(", pat)"));
    }

    #[test]
    fn catches_quoted_token_type_prefix() {
        let src = r#"
            log::info!("prefix=\"gho_abc123\"");
        "#;
        // synthetic file path does NOT end with mod.rs, so the
        // quoted-prefix branch fires.
        let v = scan_for_token_leaks("synthetic.rs", src);
        assert_eq!(v.len(), 1);
        assert!(v[0].contains("quoted token prefix"));
    }

    #[test]
    fn catches_multi_line_macro() {
        // The merged call should still trigger the scanner even
        // when the leaking arg is on a different line than the
        // macro invocation.
        let src = r#"
            log::info!(
                "host={} account={} repo={} token={}",
                host,
                account,
                repo,
                token
            );
        "#;
        let v = scan_for_token_leaks("synthetic.rs", src);
        assert_eq!(v.len(), 1, "got: {:?}", v);
    }

    // -----------------------------------------------------------
    // Happy-path tests - confirm the scanner does NOT flag
    // legitimate uses. Without these, a future refactor could
    // make the scanner over-eager and start failing on clean
    // code.
    // -----------------------------------------------------------

    #[test]
    fn allows_token_len_arg() {
        let src = r#"
            log::info!("token_len={}", token.len());
        "#;
        assert!(scan_for_token_leaks("synthetic.rs", src).is_empty());
    }

    #[test]
    fn allows_token_prefix_call() {
        let src = r#"
            log::info!("prefix={}", token_prefix(&token));
        "#;
        assert!(scan_for_token_leaks("synthetic.rs", src).is_empty());
    }

    #[test]
    fn allows_documentation_mentioning_forbidden() {
        // Comments are stripped before scanning, so a comment that
        // names a forbidden pattern does not falsely fire the lint.
        let src = r#"
            // The pattern ", token)" must not appear in real logs.
            log::info!("safe");
        "#;
        assert!(scan_for_token_leaks("synthetic.rs", src).is_empty());
    }

    #[test]
    fn allows_token_outside_log_macro() {
        // The intended GH_TOKEN injection uses `&token` outside any
        // log macro; the lint must not flag the env setter.
        let src = r#"
            cmd.env("GH_TOKEN", &token);
            log::info!("injected token_len={}", token.len());
        "#;
        assert!(scan_for_token_leaks("synthetic.rs", src).is_empty());
    }
}
