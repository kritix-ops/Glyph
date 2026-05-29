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

// ─── Version pinning (Phase 5) ───────────────────────────────────────────
//
// _plans/2026-05-21-phase5-safety-nets.md.
//
// What this is: a const naming the claude CLI version Glyph has been
// manually verified against, plus a comparison helper that returns a
// status enum the frontend renders.
//
// Why a const, not a setting: the user shouldn't be choosing what
// version Glyph "supports" — only the maintainer should. When the
// maintainer ships a new Glyph build that's been validated against a
// newer claude version, they bump this const. Users see the soft
// warning automatically vanish when their installed claude catches up
// (or falls back).
//
// Why a hand-written parse, not the `semver` crate: comparing two
// `<major>.<minor>.<patch>` strings is ten lines. Adding a dependency
// to a Tauri app raises the binary size and the audit surface; the
// `semver` crate is well-maintained but solves problems we don't have
// here (pre-release suffixes, build metadata, range queries).

pub const GLYPH_TESTED_AGAINST_CLAUDE_VERSION: &str = "2.1.156";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VersionStatus {
    /// Installed == tested-against. Everything should work.
    Match,
    /// Installed > tested-against. Glyph hasn't seen this version yet;
    /// new features may go through the unknown-event path.
    Newer,
    /// Installed < tested-against. Glyph may emit nudges or expect
    /// behavior the older CLI doesn't have.
    Older,
    /// Couldn't parse the installed version string. Bail to a soft
    /// warning so a maintainer can investigate.
    Unknown,
}

// Parse "X.Y.Z" into a (major, minor, patch) triple. Returns None on
// any malformation — leading/trailing junk, missing components,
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

// Cache the parsed pinned triple so repeated `version_status` calls
// don't re-run `parse_version` on the same const every time. OnceLock
// makes the init lazy and thread-safe with zero runtime cost after the
// first call. Wrapped in Option<…> so a malformed pinned constant
// (build bug) still resolves cleanly to None → Unknown verdict.
fn pinned_version() -> Option<(u32, u32, u32)> {
    use std::sync::OnceLock;
    static PINNED: OnceLock<Option<(u32, u32, u32)>> = OnceLock::new();
    *PINNED.get_or_init(|| parse_version(GLYPH_TESTED_AGAINST_CLAUDE_VERSION))
}

pub fn version_status(installed: &str) -> VersionStatus {
    let Some(inst) = parse_version(installed) else {
        return VersionStatus::Unknown;
    };
    let Some(pinned) = pinned_version() else {
        // If the pinned constant itself is malformed, something is
        // very wrong with the build. Surface as Unknown rather than
        // pretending Match.
        return VersionStatus::Unknown;
    };
    use std::cmp::Ordering;
    match inst.cmp(&pinned) {
        Ordering::Equal => VersionStatus::Match,
        Ordering::Greater => VersionStatus::Newer,
        Ordering::Less => VersionStatus::Older,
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

    // ─── version_status tests (Phase 5) ───────────────────────────

    #[test]
    fn version_status_match_on_exact_pinned() {
        assert_eq!(
            version_status(GLYPH_TESTED_AGAINST_CLAUDE_VERSION),
            VersionStatus::Match
        );
    }

    #[test]
    fn version_status_newer_on_higher_patch() {
        // 2.1.999 is well above any near-term pinned patch level.
        assert_eq!(version_status("2.1.999"), VersionStatus::Newer);
    }

    #[test]
    fn version_status_newer_on_higher_minor() {
        assert_eq!(version_status("2.2.0"), VersionStatus::Newer);
    }

    #[test]
    fn version_status_newer_on_higher_major() {
        assert_eq!(version_status("3.0.0"), VersionStatus::Newer);
    }

    #[test]
    fn version_status_older_on_lower_patch() {
        // 2.1.0 is the floor of the 2.1.x series, guaranteed older than
        // any pinned patch level we'll target.
        assert_eq!(version_status("2.1.0"), VersionStatus::Older);
    }

    #[test]
    fn version_status_older_on_lower_minor() {
        assert_eq!(version_status("2.0.999"), VersionStatus::Older);
    }

    #[test]
    fn version_status_unknown_on_garbage() {
        assert_eq!(version_status(""), VersionStatus::Unknown);
        assert_eq!(version_status("not.a.version"), VersionStatus::Unknown);
        assert_eq!(version_status("2.1"), VersionStatus::Unknown);
        assert_eq!(version_status("2.1.156.5"), VersionStatus::Unknown);
        // Pre-release suffixes intentionally fail to parse so the
        // maintainer sees a clear "Unknown" rather than a misleading
        // Match/Older verdict on something like 2.1.156-rc.1.
        assert_eq!(version_status("2.1.156-rc.1"), VersionStatus::Unknown);
    }

    #[test]
    fn version_status_trims_whitespace() {
        // claude --version output sometimes has a trailing newline.
        // parse_version trims at the start; verify end-to-end here.
        // Use the pinned const so this test stays correct across pin bumps.
        let padded = format!(" {} ", GLYPH_TESTED_AGAINST_CLAUDE_VERSION);
        assert_eq!(version_status(&padded), VersionStatus::Match);
    }
}
