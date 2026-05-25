// Per-account Claude Code configuration editor surface. See
// `_plans/2026-05-25-claude-code-config-ui.md`.
//
// This module owns read / write / diagnostic operations against
// `<app_local_data>/accounts/<uuid>/settings.json` — the same file
// `glyph_claude_command_for` pins via `--settings` on every spawn
// (lib.rs:5007). Editing this file is what makes Permissions /
// apiKeyHelper / Hooks actually take effect inside Glyph sessions.
//
// Phase 0.6 isolation context (verified at lib.rs:4025-4028, 4978-5015):
//   • Glyph never reads `~/.claude/settings.json` — `--setting-sources
//     project,local` excludes the `user` source.
//   • `CLAUDE_CONFIG_DIR` relocates only `.credentials.json`. Settings,
//     projects, skills, sessions stay at `~/.claude/`.
// Therefore: Permissions / apiKeyHelper / Hooks are per-account here;
// Skills / Agents (PR 3) target `~/.claude/skills/` and `~/.claude/agents/`
// directly because that's where claude itself reads them from.
//
// PR 1 scope:
//   • Schema-tolerant load / save of the full settings.json (preserves
//     unknown fields verbatim — the schema has ~100+ fields Glyph
//     doesn't manage, and we MUST NOT strip them).
//   • Typed Permissions slice (allow/deny/ask/defaultMode/etc.).
//   • Typed apiKeyHelper slice (path + diagnostic "run it now").
// PR 2 adds the Hooks slice; PR 3 adds Skills + Agents (different
// filesystem layout, not part of this module's settings.json story).

pub mod api_key_helper;
pub mod commands;
pub mod permissions;
pub mod settings;

use std::fmt;

// All claude_config commands return `Result<_, String>` to match the
// rest of Glyph's Tauri command surface. This local error type carries
// structured context internally and renders into a single user-facing
// string at the IPC boundary — same pattern used by github::commands.
#[derive(Debug)]
pub enum ConfigError {
    NoSuchAccount(String),
    InvalidPath(String),
    Io(String),
    Parse(String),
    Helper(String),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::NoSuchAccount(id) => write!(f, "no such account: {}", id),
            ConfigError::InvalidPath(msg) => write!(f, "invalid path: {}", msg),
            ConfigError::Io(msg) => write!(f, "io error: {}", msg),
            ConfigError::Parse(msg) => write!(f, "parse error: {}", msg),
            ConfigError::Helper(msg) => write!(f, "helper run failed: {}", msg),
        }
    }
}

impl From<ConfigError> for String {
    fn from(e: ConfigError) -> String {
        e.to_string()
    }
}
