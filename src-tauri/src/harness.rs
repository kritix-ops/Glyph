// Harness-tool classifier.
//
// Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md
// and the focused plan in _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md.
//
// What this is: one function (`classify`) that maps a tool name to a fixed
// metadata struct. It's the canonical answer to three orthogonal questions
// the rest of the backend keeps asking ad-hoc today:
//
//   1. Should the MCP permission bridge auto-allow this tool, or surface it
//      to the user? (Used by mcp.rs — replaces the hardcoded AUTO_ALLOW
//      list.)
//   2. Is this a built-in claude tool, a harness tool Glyph renders, an
//      MCP tool from a third-party server, or something we've never seen?
//      (Used for telemetry + the drift detector in Phase 4.)
//   3. Does the stream pause until Glyph posts a tool_result back? (Used
//      by the eventual "is the user blocking claude?" detection; the
//      React-side ToolHandlerRegistry mirrors this so the UI can know.)
//
// Why a `match` and not a HashMap: zero allocation, branch prediction
// covers it, the set of tools is small and changes maybe once a quarter.
// MCP tools have a `mcp__<server>__<name>` prefix and an unbounded number
// of names, so a function lets us pattern-match the prefix without an
// entry per server.
//
// Why preserve current AUTO_ALLOW behavior exactly in this step: Step 1's
// exit criterion in the Phase 3 plan is "MCP bridge behaves identically."
// The conceptual category (BuiltIn / Harness / Mcp / Unknown) is honest
// about what the tool *is*, while `auto_allow` matches the current
// runtime decision exactly. The two can diverge later (e.g. once we trust
// every mcp__* server, we can flip auto_allow for Mcp without touching
// any callsites).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolCategory {
    /// Claude's built-in tools (Bash, Read, Edit, Grep, Glob, Write,
    /// WebSearch, WebFetch, PowerShell, NotebookEdit). Claude executes
    /// these internally; Glyph just renders the result.
    BuiltIn,
    /// Tools that pause claude until Glyph either renders something or
    /// sends a tool_result back. Subset of these (AskUserQuestion,
    /// ExitPlanMode) actually require user UI; the rest (TodoWrite,
    /// Skill, Task*) are display-only or claude-driven.
    Harness,
    /// MCP-server-provided tools, identified by the `mcp__<server>__<name>`
    /// prefix. Their server handles execution; Glyph just observes.
    Mcp,
    /// A tool name Glyph has never seen. Surfaces in `[harness classify]`
    /// logs and (eventually) in the drift detector's gap list.
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolMeta {
    pub category: ToolCategory,
    /// True if the stream-json contract requires Glyph to post a
    /// tool_result back before claude continues. Lets the UI flag
    /// "user is holding up claude" states in future work.
    pub requires_response: bool,
    /// Runtime decision for the MCP permission bridge: when true the
    /// bridge auto-allows; when false it surfaces a UI permission
    /// request (which is then either claimed by a dedicated card —
    /// AskUserQuestionCard, ExitPlanModeCard — or falls through to
    /// StuckSessionCard).
    ///
    /// Today this matches the previous AUTO_ALLOW list byte-for-byte.
    /// Diverging from `category` is intentional: e.g. all `mcp__*`
    /// tools are categorically Mcp but `auto_allow=false` until we
    /// audit individual servers.
    pub auto_allow: bool,
}

pub fn classify(tool_name: &str) -> ToolMeta {
    match tool_name {
        // ------------------------------------------------------------
        // Built-ins: claude runs these itself; Glyph renders the result.
        // ------------------------------------------------------------
        "Bash" | "Read" | "Write" | "Edit" | "Grep" | "Glob" | "WebSearch"
        | "WebFetch" | "PowerShell" | "NotebookEdit" => ToolMeta {
            category: ToolCategory::BuiltIn,
            requires_response: false,
            auto_allow: true,
        },

        // ------------------------------------------------------------
        // Harness tools claude pauses on, waiting for Glyph to render a
        // UI and post a tool_result. Need the MCP bridge so the user
        // can actually answer.
        // ------------------------------------------------------------
        "AskUserQuestion" | "ExitPlanMode" => ToolMeta {
            category: ToolCategory::Harness,
            requires_response: true,
            auto_allow: false,
        },

        // ------------------------------------------------------------
        // Display-only harness tools: claude runs them, Glyph just
        // shows the user what's happening. No tool_result owed.
        // ------------------------------------------------------------
        "TodoWrite" | "Task" | "TaskCreate" | "TaskGet" | "TaskList"
        | "TaskOutput" | "TaskStop" | "TaskUpdate" => ToolMeta {
            category: ToolCategory::Harness,
            requires_response: false,
            auto_allow: true,
        },

        // ------------------------------------------------------------
        // Skill: needs the user's go-ahead (the bridge surfaces a card),
        // but once allowed claude runs it itself — no Glyph response.
        // ------------------------------------------------------------
        "Skill" => ToolMeta {
            category: ToolCategory::Harness,
            requires_response: false,
            auto_allow: false,
        },

        // ------------------------------------------------------------
        // MCP server tools: handled by their own server. Today they go
        // through the bridge (no auto-allow); a future audit can flip
        // this per-server.
        // ------------------------------------------------------------
        name if name.starts_with("mcp__") => ToolMeta {
            category: ToolCategory::Mcp,
            requires_response: false,
            auto_allow: false,
        },

        // ------------------------------------------------------------
        // Anything else: Glyph has never seen this tool name. Surface
        // through the bridge so StuckSessionCard catches it.
        // ------------------------------------------------------------
        _ => ToolMeta {
            category: ToolCategory::Unknown,
            requires_response: false,
            auto_allow: false,
        },
    }
}

// ─── Version pinning (Phase 5 + Phase 2 of CLI-version-handling) ─────────
//
// _plans/2026-05-21-phase5-safety-nets.md and
// _plans/2026-05-29-cli-version-handling.md.
//
// Two consts and one runtime probe verdict drive the Coverage panel:
//
//   GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION: the soft floor. Installed CLI
//     versions below this fire a yellow banner because Glyph relies on
//     subcommand surfaces (auth, mcp, etc.) that didn't exist before.
//     Bumped manually only when Glyph drops support for an older line.
//
//   GLYPH_TESTED_AGAINST_CLAUDE_VERSION: the upper marker. Records the
//     latest claude version we ran the full test suite against. Bumped
//     automatically by the weekly CI auto-bump workflow when the live
//     tests pass against a freshly published CLI. Informational only.
//     Newer installed versions do NOT fire a warning on their own.
//
//   ProbeVerdict (Phase 2): the runtime capability probe writes one of
//     these into Tauri-managed state after running a tiny session
//     against the installed CLI and validating the system/init envelope.
//     A Fail verdict fires a red banner naming the missing field.
//
// Why a hand-written parse, not the `semver` crate: comparing two
// <major>.<minor>.<patch> strings is ten lines. Adding a dependency to
// a Tauri app raises the binary size and the audit surface; the
// `semver` crate solves problems we don't have here (pre-release
// suffixes, build metadata, range queries).

pub const GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION: &str = "2.1.0";
pub const GLYPH_TESTED_AGAINST_CLAUDE_VERSION: &str = "2.1.156";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CliCompatStatus {
    /// Installed >= floor and the runtime probe successfully validated
    /// the system/init envelope against the installed CLI. The frontend
    /// renders a green "Verified" pill.
    Verified,
    /// Installed >= floor but no probe verdict for this exact version
    /// yet (probe pending, disabled, or cache miss in flight). The
    /// frontend renders a neutral "Compatible" pill.
    Healthy,
    /// The runtime probe ran against the installed version and found
    /// the system/init envelope missing a field Glyph relies on. The
    /// frontend renders a red banner with the missing-field detail.
    ProbeFailed,
    /// Installed < floor. Frontend renders a yellow banner with the
    /// manual-update tooltip ("run `claude update` in a terminal").
    TooOld,
    /// Couldn't parse the installed version string (e.g. pre-release
    /// suffix, garbage, not yet captured). Frontend renders a gray
    /// "Unknown" pill.
    Unknown,
}

/// Runtime probe outcome. `cli_version` is the version the probe ran
/// against. `compat_status` ignores any verdict whose `cli_version`
/// doesn't match the currently installed CLI (handles the case where
/// the user auto-updated since the cache was written).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProbeVerdict {
    /// Probe found every required field in the system/init event.
    Pass {
        cli_version: String,
        probed_at: String,
    },
    /// Probe completed but the system/init event was missing a field
    /// Glyph relies on. `detail` is a short human-readable string
    /// naming the missing field, surfaced verbatim in the banner.
    Fail {
        cli_version: String,
        probed_at: String,
        detail: String,
    },
}

impl ProbeVerdict {
    /// The CLI version this verdict was probed against. Wired into the
    /// drift detector + probe-cache invalidation in the follow-up
    /// `cli_probe` module commit; suppressed here so the intermediate
    /// build stays warning-free.
    #[allow(dead_code)]
    pub fn cli_version(&self) -> &str {
        match self {
            ProbeVerdict::Pass { cli_version, .. } => cli_version,
            ProbeVerdict::Fail { cli_version, .. } => cli_version,
        }
    }
}

// Parse "X.Y.Z" into a (major, minor, patch) triple. Returns None on
// any malformation: leading/trailing junk, missing components,
// non-numeric segments. Pre-release suffixes (e.g. "2.2.0-rc.1") fail
// to parse, which intentionally surfaces them as `Unknown` so the
// maintainer notices a non-stable claude was installed.
fn parse_version(s: &str) -> Option<(u32, u32, u32)> {
    let parts: Vec<&str> = s.trim().split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let major = parts[0].parse::<u32>().ok()?;
    let minor = parts[1].parse::<u32>().ok()?;
    let patch = parts[2].parse::<u32>().ok()?;
    Some((major, minor, patch))
}

// Cache the parsed floor triple so repeated `compat_status` calls don't
// re-run `parse_version` on the same const every time. OnceLock makes
// the init lazy and thread-safe with zero runtime cost after the first
// call. Wrapped in Option<...> so a malformed const (build bug) still
// resolves cleanly to None and the helper bails to Unknown.
fn floor_version() -> Option<(u32, u32, u32)> {
    use std::sync::OnceLock;
    static FLOOR: OnceLock<Option<(u32, u32, u32)>> = OnceLock::new();
    *FLOOR.get_or_init(|| parse_version(GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION))
}

/// Resolve the compatibility status the Coverage panel renders.
///
/// `installed` is the version string captured by the preflight (None
/// before preflight runs or if `claude --version` failed). `probe` is
/// the cached runtime probe verdict from disk (None if the cache is
/// empty or has been invalidated).
///
/// A probe verdict whose `cli_version` doesn't match `installed` is
/// treated as no verdict at all. The user upgraded the CLI since the
/// cache was written and the previous verdict is no longer authoritative.
pub fn compat_status(installed: Option<&str>, probe: Option<&ProbeVerdict>) -> CliCompatStatus {
    let Some(installed_str) = installed else {
        return CliCompatStatus::Unknown;
    };
    let Some(installed_triple) = parse_version(installed_str) else {
        return CliCompatStatus::Unknown;
    };
    let Some(floor) = floor_version() else {
        // Malformed floor const = build bug. Bail to Unknown rather
        // than pretending Healthy.
        return CliCompatStatus::Unknown;
    };
    if installed_triple < floor {
        return CliCompatStatus::TooOld;
    }
    // Above floor. Promote to Verified or demote to ProbeFailed only
    // if the probe verdict matches the currently installed version.
    match probe {
        Some(ProbeVerdict::Pass { cli_version, .. })
            if cli_version.trim() == installed_str.trim() =>
        {
            CliCompatStatus::Verified
        }
        Some(ProbeVerdict::Fail { cli_version, .. })
            if cli_version.trim() == installed_str.trim() =>
        {
            CliCompatStatus::ProbeFailed
        }
        _ => CliCompatStatus::Healthy,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Frozen list of the tools the pre-Phase-3 AUTO_ALLOW const carried.
    // If a future edit accidentally removes one, this test catches the
    // regression — preserving exact compatibility is Step 1's exit
    // criterion.
    const HISTORIC_AUTO_ALLOW: &[&str] = &[
        "Bash",
        "Read",
        "Write",
        "Edit",
        "Grep",
        "Glob",
        "WebSearch",
        "WebFetch",
        "PowerShell",
        "NotebookEdit",
        "TodoWrite",
        "Task",
        "TaskCreate",
        "TaskGet",
        "TaskList",
        "TaskOutput",
        "TaskStop",
        "TaskUpdate",
    ];

    #[test]
    fn preserves_historic_auto_allow_decisions() {
        for name in HISTORIC_AUTO_ALLOW {
            let meta = classify(name);
            assert!(
                meta.auto_allow,
                "{} used to be auto-allowed; classify() changed the decision",
                name
            );
        }
    }

    #[test]
    fn known_bridge_tools_still_bridge() {
        for name in ["AskUserQuestion", "ExitPlanMode", "Skill"] {
            let meta = classify(name);
            assert!(
                !meta.auto_allow,
                "{} must go through the MCP bridge",
                name
            );
        }
    }

    #[test]
    fn mcp_prefix_classified_as_mcp() {
        let meta = classify("mcp__glyph__decide");
        assert_eq!(meta.category, ToolCategory::Mcp);
        assert!(!meta.auto_allow);
    }

    #[test]
    fn unknown_tool_classified_as_unknown() {
        let meta = classify("SomeBrandNewToolAnthropicShipped");
        assert_eq!(meta.category, ToolCategory::Unknown);
        assert!(!meta.auto_allow);
    }

    #[test]
    fn askuserquestion_requires_response() {
        assert!(classify("AskUserQuestion").requires_response);
        assert!(classify("ExitPlanMode").requires_response);
    }

    #[test]
    fn display_only_harness_does_not_require_response() {
        for name in [
            "TodoWrite",
            "Task",
            "TaskCreate",
            "TaskUpdate",
            "TaskStop",
            "Skill",
        ] {
            assert!(
                !classify(name).requires_response,
                "{} should be display-only",
                name
            );
        }
    }

    // ─── compat_status tests (Phase 2 of CLI-version-handling) ─────

    fn pass_verdict(cli_version: &str) -> ProbeVerdict {
        ProbeVerdict::Pass {
            cli_version: cli_version.to_string(),
            probed_at: "2026-05-29T12:00:00Z".to_string(),
        }
    }

    fn fail_verdict(cli_version: &str) -> ProbeVerdict {
        ProbeVerdict::Fail {
            cli_version: cli_version.to_string(),
            probed_at: "2026-05-29T12:00:00Z".to_string(),
            detail: "missing field: tools".to_string(),
        }
    }

    #[test]
    fn compat_status_unknown_when_no_installed_version() {
        assert_eq!(compat_status(None, None), CliCompatStatus::Unknown);
    }

    #[test]
    fn compat_status_unknown_on_garbage_version() {
        assert_eq!(compat_status(Some(""), None), CliCompatStatus::Unknown);
        assert_eq!(
            compat_status(Some("not.a.version"), None),
            CliCompatStatus::Unknown
        );
        assert_eq!(compat_status(Some("2.1"), None), CliCompatStatus::Unknown);
        assert_eq!(
            compat_status(Some("2.1.156.5"), None),
            CliCompatStatus::Unknown
        );
        // Pre-release suffixes intentionally fail to parse.
        assert_eq!(
            compat_status(Some("2.1.156-rc.1"), None),
            CliCompatStatus::Unknown
        );
    }

    #[test]
    fn compat_status_too_old_below_floor() {
        // Floor is 2.1.0; anything 2.0.x or lower is below it.
        assert_eq!(
            compat_status(Some("2.0.999"), None),
            CliCompatStatus::TooOld
        );
        assert_eq!(
            compat_status(Some("1.5.0"), None),
            CliCompatStatus::TooOld
        );
    }

    #[test]
    fn compat_status_floor_is_inclusive() {
        // 2.1.0 itself is the floor. Not below it.
        assert_eq!(
            compat_status(Some(GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION), None),
            CliCompatStatus::Healthy
        );
    }

    #[test]
    fn compat_status_healthy_above_floor_without_probe() {
        assert_eq!(
            compat_status(Some("2.1.156"), None),
            CliCompatStatus::Healthy
        );
        assert_eq!(
            compat_status(Some("2.5.0"), None),
            CliCompatStatus::Healthy
        );
        assert_eq!(
            compat_status(Some("3.0.0"), None),
            CliCompatStatus::Healthy
        );
    }

    #[test]
    fn compat_status_verified_when_probe_passes_for_installed() {
        let verdict = pass_verdict("2.1.156");
        assert_eq!(
            compat_status(Some("2.1.156"), Some(&verdict)),
            CliCompatStatus::Verified
        );
    }

    #[test]
    fn compat_status_probe_failed_when_probe_fails_for_installed() {
        let verdict = fail_verdict("2.1.156");
        assert_eq!(
            compat_status(Some("2.1.156"), Some(&verdict)),
            CliCompatStatus::ProbeFailed
        );
    }

    #[test]
    fn compat_status_ignores_stale_probe() {
        // User updated CLI 2.1.156 -> 2.1.158 since the probe ran.
        // The stale Pass verdict from 2.1.156 must NOT promote 2.1.158
        // to Verified; it must fall back to Healthy.
        let stale = pass_verdict("2.1.156");
        assert_eq!(
            compat_status(Some("2.1.158"), Some(&stale)),
            CliCompatStatus::Healthy
        );
        // Same for a stale Fail verdict. Don't punish the new version
        // for an old failure that may no longer apply.
        let stale_fail = fail_verdict("2.1.156");
        assert_eq!(
            compat_status(Some("2.1.158"), Some(&stale_fail)),
            CliCompatStatus::Healthy
        );
    }

    #[test]
    fn compat_status_trims_whitespace_when_matching_verdict() {
        // claude --version output sometimes has a trailing newline; the
        // probe verdict's stored cli_version may or may not. compat_status
        // trims both sides before comparison.
        let verdict = pass_verdict(" 2.1.156\n");
        assert_eq!(
            compat_status(Some(" 2.1.156 "), Some(&verdict)),
            CliCompatStatus::Verified
        );
    }

    #[test]
    fn compat_status_too_old_overrides_probe() {
        // Even if a (stale) probe verdict exists for some other version,
        // an installed version below the floor is TooOld. Probe verdict
        // is irrelevant because the floor check runs first.
        let verdict = pass_verdict("2.1.156");
        assert_eq!(
            compat_status(Some("2.0.5"), Some(&verdict)),
            CliCompatStatus::TooOld
        );
    }

    #[test]
    fn probe_verdict_exposes_cli_version() {
        assert_eq!(pass_verdict("2.1.156").cli_version(), "2.1.156");
        assert_eq!(fail_verdict("2.1.158").cli_version(), "2.1.158");
    }
}
