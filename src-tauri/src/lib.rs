// Phase 6c: `dispatch` is pub so the fixture_replay integration test
// (tests/fixture_replay.rs) can reach EventKey + route_for_key. Other
// modules stay crate-private — only the dispatch routing layer needs
// external test access for now.
mod boot;
mod boot_manifest;
mod changelog_probe;
// Phase 2 of _plans/2026-05-29-cli-version-handling.md: runtime
// capability probe + on-disk verdict cache. Wired into the startup
// preflight task below and exposed to Settings -> Claude Coverage via
// `glyph_recheck_cli_probe`.
mod cli_probe;
// Per-account Claude Code config editor: Permissions, apiKeyHelper,
// (PR 2: Hooks). User-level Skills + Agents land in PR 3. See
// _plans/2026-05-25-claude-code-config-ui.md.
mod claude_config;
pub mod dispatch;
mod drift;
// GitHub integration subsystem. See _plans/2026-05-23-github-management.md
// and _plans/2026-05-23-github-spike-findings.md. Owns the bundled `gh.exe`
// locator, the subprocess wrappers, and the Tauri command surface for
// auth / repo list / clone. Token reads stay crate-private — they never
// cross the IPC boundary into the renderer.
mod github;
mod harness;
// Lint auto-setup: detect projects with no ESLint installed and offer
// a one-click install. See _plans/2026-05-25-lint-autosetup.md.
mod lint_setup;
mod mcp;
mod user_memory;
mod vision;

use mcp::{McpPendingRequests, McpServerInfo};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_window_state::{AppHandleExt as _, StateFlags, WindowExt as _};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};

// Map of session_uid -> SessionHandle. We hold the Child so cancel_session
// can call start_kill(); we hold an UnboundedSender to push new user / tool_result
// lines into a stdin-writer task. The writer task owns the ChildStdin and writes
// each line + '\n' as it arrives, then shuts stdin down when the channel closes.
//
// Phase 1 (harness coverage v0.1): stdin used to be closed immediately after the
// initial prompt was written, which is why every tool_use needing a response
// (AskUserQuestion, ExitPlanMode, etc.) silently failed — claude was waiting on
// stdin we'd already shut. This channel lets us keep stdin alive for the whole
// session lifetime so [stream stdin] paths (send_tool_result, send_user_message)
// can write back mid-turn. See _plans/2026-05-20-claude-harness-coverage-infrastructure.md.
struct SessionHandle {
    child: Child,
    stdin_tx: tokio::sync::mpsc::UnboundedSender<String>,
}

#[derive(Default)]
struct ChildRegistry(Mutex<HashMap<String, SessionHandle>>);

// In-memory hand-off slot for sessions being dragged/popped into a new
// window (Option A: disjoint sessions per window). When the source window
// invokes glyph_spawn_session_window, the session JSON is parked here
// keyed by the new window's label; the new window's React side fetches it
// once via glyph_take_pending_session on first mount and the entry is
// dropped. We don't persist this — the source window has already removed
// the session from its own state, so a crash mid-handoff loses the tab,
// but the underlying claudeSessionId is preserved (and /resume Option A
// can surface it back).
#[derive(Default)]
struct PendingSessions(Mutex<HashMap<String, Value>>);

// Shared cancellation token for the sidebar resize animation. Each new
// invocation of glyph_animate_sidebar_resize bumps the generation counter;
// the in-flight tokio task captures its own generation at spawn time and
// aborts as soon as the counter changes underneath it. Lets the user
// rapid-click the toggle without two animations fighting over SetWindowPos
// (which would visually jitter as competing target frames clash).
#[derive(Clone, Default)]
struct SidebarAnim {
    generation: Arc<AtomicU32>,
}

// Pre-warmed spare window. WebView2 process startup is the dominant cost
// in tab tear-off (~1-2s); by keeping one hidden window already mounted
// in the background, we can CLAIM it on tear-off and the user sees the
// window appear immediately. After claiming, we spawn a new spare async
// so the next tear-off is also instant. Slack and Discord use this
// pattern for sub-100ms window creation.
//
// Holds the label of the currently-ready spare, or None if no spare is
// available (just consumed, or initial spawn hasn't completed yet).
#[derive(Default)]
struct SpareWindow(Mutex<Option<String>>);

// Phase 0.3 step 3: holds the in-flight `claude auth login` child process so
// glyph_auth_cancel_login can kill it. Only one login can be in flight at a
// time — starting a second one cancels the first (matches every other
// "sign-in" UX in the world). Cleared on process exit OR cancel OR the 5min
// hard timeout. We hold a Child (not just a pid) so start_kill() works on
// Windows where pid-based kills are racy.
//
// Wrapped in Arc so the supervisor task (a tokio::spawn'd future) can hold
// its own handle to the same slot the cancel command lock-races against.
#[derive(Default, Clone)]
struct AuthLoginChild(Arc<Mutex<Option<Child>>>);

// Phase 5 (_plans/2026-05-21-phase5-safety-nets.md): captures the installed
// claude CLI version from the startup preflight so the frontend can render
// a "matched / older / newer / unknown" indicator + (when mismatched) a
// one-time-per-launch notice. Defaults to None until preflight finishes;
// the frontend re-reads on app mount via glyph_get_claude_version.
#[derive(Default, Clone)]
struct ClaudeCliVersionInfo(Arc<Mutex<Option<String>>>);

// Phase 2 of _plans/2026-05-29-cli-version-handling.md:
// in-memory cache of the most recent capability probe verdict. None
// before the probe has ever run (or if disabled by setting). The disk
// cache lives at app-local-data/cli_probe_cache.json; this Mutex is the
// fast-path read for glyph_get_claude_version + startup logging.
#[derive(Default, Clone)]
struct ClaudeProbeVerdict(Arc<Mutex<Option<harness::ProbeVerdict>>>);

// Frontend shape returned by glyph_get_claude_version. The Coverage panel
// renders both consts and the resolved status without needing a second
// invoke.
//
// Phase 2: `tested_against` is now the latest CI-auto-bumped upper marker
// (informational only: newer installed versions do NOT fire a warning
// on their own). `floor` is the new soft minimum (installed < floor =>
// TooOld banner). `probe_detail` carries the missing-field text when
// status is ProbeFailed.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ClaudeVersionInfo {
    installed: Option<String>,
    tested_against: String,
    floor: String,
    status: harness::CliCompatStatus,
    probe_detail: Option<String>,
}

// Payload structs are `pub(crate)` so the dispatcher module (dispatch.rs,
// Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md)
// can emit identical events from the new pipeline. Field privacy doesn't
// matter — every value is Serialize-derived and ends up over the IPC wire
// as JSON. Visibility is the cheapest way to share these without copying.
#[derive(Serialize, Clone)]
pub(crate) struct AssistantPayload {
    pub(crate) session_uid: String,
    pub(crate) text: String,
}

#[derive(Serialize, Clone)]
pub(crate) struct ThinkingPayload {
    pub(crate) session_uid: String,
    pub(crate) text: String,
}

#[derive(Serialize, Clone)]
pub(crate) struct ToolUsePayload {
    pub(crate) session_uid: String,
    pub(crate) tool_name: String,
    pub(crate) input: Value,
    // Phase 1: tool_use_id is required so the frontend can build a tool_result
    // pointing at the right tool_use when responding (AskUserQuestion answers,
    // ExitPlanMode approvals, etc.). Old chat-only flows ignore this field.
    pub(crate) tool_use_id: String,
    // v0.2 #5 (2026-05-21): when a subagent (Task/Agent) emits a tool_use,
    // its parent agent's tool_use_id appears at the top level of the
    // assistant message. Surfaced so the frontend can badge the bubble
    // "via <parent agent>" and not interleave subagent calls with the
    // primary flow. Optional because non-subagent tool calls don't
    // carry it (most calls). See
    // _plans/2026-05-20-stream-json-observed-contract.md.
    pub(crate) parent_tool_use_id: Option<String>,
}

#[derive(Serialize, Clone)]
pub(crate) struct ToolResultPayload {
    pub(crate) session_uid: String,
    pub(crate) tool_use_id: String,
    pub(crate) success: bool,
}

#[derive(Serialize, Clone)]
pub(crate) struct TokensPayload {
    pub(crate) session_uid: String,
    pub(crate) input: u64,
    pub(crate) output: u64,
    pub(crate) cache_read: u64,
    pub(crate) cache_creation: u64,
}

#[derive(Serialize, Clone)]
pub(crate) struct SystemPayload {
    pub(crate) session_uid: String,
    pub(crate) subtype: String,
    pub(crate) data: Value,
}

#[derive(Serialize, Clone)]
pub(crate) struct ResultPayload {
    pub(crate) session_uid: String,
    pub(crate) session_id: String,
    pub(crate) total_cost_usd: Option<f64>,
    pub(crate) duration_ms: Option<u64>,
    pub(crate) is_error: bool,
    pub(crate) input_tokens: Option<u64>,
    pub(crate) output_tokens: Option<u64>,
    pub(crate) cache_read_input_tokens: Option<u64>,
    pub(crate) cache_creation_input_tokens: Option<u64>,
    // Rolling-window usage published in `result` messages on Pro/Max
    // subscriptions (claude v2.1.80+). `used_percentage` is 0..100 within
    // the named window; `resets_at` is a Unix epoch seconds timestamp at
    // which the window rolls over. Absent for non-subscription accounts —
    // the frontend hides the corresponding statusline segment when None.
    pub(crate) rate_limit_five_hour_used: Option<f64>,
    pub(crate) rate_limit_five_hour_resets_at: Option<i64>,
    pub(crate) rate_limit_seven_day_used: Option<f64>,
    pub(crate) rate_limit_seven_day_resets_at: Option<i64>,
}

#[derive(Serialize, Clone)]
struct ErrorPayload {
    session_uid: String,
    message: String,
}

// Cap on the `message` field — long stderr or panic strings can balloon
// IPC packets and bury the headline in the frontend toast. 4 KiB is more
// than enough for any real error message; everything past it gets a
// "…[truncated]" suffix so the user knows to consult the log file.
const ERROR_PAYLOAD_MAX_BYTES: usize = 4 * 1024;
fn cap_error_message(s: String) -> String {
    if s.len() <= ERROR_PAYLOAD_MAX_BYTES {
        return s;
    }
    // Find a char boundary at-or-before the cap so we don't slice mid-UTF-8.
    let mut cap = ERROR_PAYLOAD_MAX_BYTES;
    while !s.is_char_boundary(cap) && cap > 0 {
        cap -= 1;
    }
    format!("{}…[truncated, see log]", &s[..cap])
}

impl ErrorPayload {
    fn new(session_uid: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            session_uid: session_uid.into(),
            message: cap_error_message(message.into()),
        }
    }
}

#[tauri::command]
async fn start_session(
    app: AppHandle,
    session_uid: String,
    prompt: String,
    resume_id: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    effort: Option<String>,
    cwd: Option<String>,
    agent: Option<String>,
    added_dirs: Option<Vec<String>>,
    // Phase 0.5 PR4: explicit per-tab account routing. When the frontend
    // passes a known accountId, spawn `claude` with THAT account's
    // configDir — even if it differs from the current default. None means
    // "frontend doesn't care; use the default" (matches v0.3 behavior, and
    // is the path taken for sessions that haven't been stamped yet).
    account_id: Option<String>,
    // Phase 6b (_plans/2026-05-21-phase6b-image-vision-input.md): when the
    // imageVision setting is on AND this list is non-empty, each path is
    // base64-encoded and injected into the initial user message as an
    // image content block. Rejections (oversize, unsupported MIME, read
    // failed) surface as `glyph:vision_rejected` events so the frontend
    // can render a notice per failed file. Empty/missing → no vision
    // blocks; the existing text-only path runs.
    image_paths: Option<Vec<String>>,
    // _plans/2026-05-23-github-management.md Phase B: per-session
    // GitHub binding. When set, the backend looks up the bound account
    // in `gh auth status`, validates the token storage is wincred and
    // the scope set covers the workbench surface, then injects the
    // token as GH_TOKEN into the claude child env. Validation
    // failures abort session start with an `sdk:error`; soft warnings
    // (scopes missing) emit `github:scope-warning` and the session
    // still spawns. None means "no GitHub binding" - the workspace
    // was picked via Local folder, not From GitHub.
    github: Option<github::GhSessionBinding>,
    // _plans/2026-05-24-fork-session-handoff.md Phase 1b: when true AND
    // `resume_id` is set, append claude's native --fork-session flag so
    // the spawn writes a NEW session ID instead of continuing the
    // source one. Used by the "Branch (keep context)" action in the
    // /resume picker. The frontend sets this on a per-turn basis: true
    // on the first send after Branch, then cleared so subsequent turns
    // use plain --resume against the new session ID claude returned.
    // Ignored when resume_id is None (nothing to fork from).
    fork_session: Option<bool>,
    // _plans/2026-05-25-legacy-global-sessions-routing.md Option E.
    // When true, route this spawn via `glyph_claude_command_global` so
    // claude reads `~/.claude/` (no `CLAUDE_CONFIG_DIR` pin) and can
    // resume JSONLs that live there. Overrides `account_id` — if both
    // are set, legacy_global wins and account_id is ignored with a
    // log warning so the unexpected combination is visible.
    // Trade-off: this spawn does NOT use the bound account's
    // credential or `--settings <path>`. Gated frontend-side behind a
    // one-time consent dialog (sidebar.legacyGlobalAcknowledged).
    legacy_global: Option<bool>,
    // _plans/2026-05-27-todos-mcp-only.md PR-D. When true, prepend a
    // `[glyph todo state]` block to the user prompt so claude sees
    // the live list before responding. Driven by
    // `chat.todos.injectCurrentList` (default ON). Skipped silently
    // when the mirror is empty AND the list has never had items.
    todo_inject_current_list: Option<bool>,
    // _plans/2026-05-27-todos-mcp-only.md PR-E. When true, append an
    // extra `[glyph todo reminder]` block telling claude the prior
    // turn ran multi-step work without recording a plan. React sets
    // this on the first send after sdk:result detects the missed
    // usage; it's cleared on the next spawn. Skipped when the master
    // master toggle or `chat.todos.missedUsageReminder` is off.
    todo_catch_up_reminder: Option<bool>,
) -> Result<(), String> {
    tokio::spawn(async move {
        // Phase 0.3 step 2: route every claude spawn through
        // glyph_claude_command(_for) so CLAUDE_CONFIG_DIR is pinned to
        // the right account's dir. Without this the assistant stream
        // would use the global terminal credential, defeating
        // isolation. PR4: if the session carries an explicit accountId,
        // honor it (per-tab account routing). Otherwise fall back to
        // the default-account wrapper for legacy compatibility.
        //
        // _plans/2026-05-25-legacy-global-sessions-routing.md Option E:
        // legacy_global=true is the explicit escape hatch that lets
        // pre-Glyph `~/.claude/projects/` sessions resume in-app. It
        // takes the unauthenticated wrapper (no CLAUDE_CONFIG_DIR pin,
        // no --settings) so claude reads ~/.claude/ as it would in a
        // terminal spawn. This is gated frontend-side behind a one-time
        // consent dialog — a user who reaches this branch has
        // explicitly opted into the isolation tradeoff.
        let is_legacy_global = legacy_global.unwrap_or(false);
        if is_legacy_global && account_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false) {
            log::warn!(
                "[stream spawn] legacy_global=true overrides account_id={:?}; using global routing",
                account_id.as_deref()
            );
        }
        let cmd_result: Result<Command, String> = if is_legacy_global {
            log::info!("[stream spawn] route=global (legacy ~/.claude session)");
            Ok(glyph_claude_command_global())
        } else {
            log::info!(
                "[stream spawn] route=account account_id={:?}",
                account_id.as_deref()
            );
            match account_id.as_deref() {
                Some(id) if !id.is_empty() => glyph_claude_command_for(&app, id),
                _ => glyph_claude_command(&app),
            }
        };
        let mut cmd = match cmd_result {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "sdk:error",
                    ErrorPayload {
                        session_uid: session_uid.clone(),
                        message: format!("Failed to prepare claude command: {}", e),
                    },
                );
                return;
            }
        };
        cmd.arg("--print")
            .arg("--output-format")
            .arg("stream-json")
            .arg("--input-format")
            .arg("stream-json")
            .arg("--verbose");

        // v0.2 #3 (2026-05-21): expose user-configured hook events to the
        // stream so Glyph can observe PostToolUse / PreCommit / etc.
        // Default off because most installs have no hooks and the events
        // are background noise. Users who debug hooks turn it on in
        // Settings → Claude Coverage.
        let include_hook_events =
            read_glyph_bool_setting(&app, "harness.includeHookEvents", false);
        if include_hook_events {
            cmd.arg("--include-hook-events");
            log::info!("[stream spawn] --include-hook-events enabled");
        }

        // v0.2 #6 (2026-05-21): expose char-by-char message deltas via
        // --include-partial-messages. Frontend rendering for the new
        // event types isn't wired yet (Phase 6a); for now they hit the
        // unknown-event path + drift detector so we can confirm the
        // exact wire shape from real captures before committing to a
        // partial-render coordinator.
        let include_partial_messages =
            read_glyph_bool_setting(&app, "harness.includePartialMessages", false);
        if include_partial_messages {
            cmd.arg("--include-partial-messages");
            log::info!("[stream spawn] --include-partial-messages enabled");
        }

        // NOTE: TodoWrite was deprecated by Anthropic between claude-code
        // 2.1.133 and 2.1.142 — the tool is no longer in `system/init.tools[]`.
        // A previous version of this code appended a system-prompt nudge
        // telling the model to "prefer TodoWrite over TaskCreate," which
        // produced the awkward model-side response "TodoWrite isn't available
        // in this session, but here's a markdown checklist" (Yoav, 2026-05-20).
        // The nudge has been removed; the Tasks aggregator panel in
        // src/App.tsx is now the canonical rendering for the Task* family.
        //
        // Why the AskUserQuestion nudge below: Yoav observed the model
        // emitting text like "The AskUserQuestion tool isn't responding,
        // so let me lay out the proposal inline" after the user took a
        // few seconds to answer the previous card (2026-05-20). The MCP
        // bridge has no timeout (see mcp.rs); the tool is genuinely
        // waiting for the user. The model was guessing the tool had
        // failed. This nudge tells claude to trust the wait — the user
        // controls timing and may take seconds, minutes, or hours.
        //
        // User-memory loader (2026-05-24): Glyph's `--setting-sources
        // project,local` strips `~/.claude/CLAUDE.md` from every spawn.
        // The loader reads it (+ `@`-imports + `rules/*.md`) ourselves
        // and prepends to the harness nudge so both arrive in one
        // `--append-system-prompt` call. Gated by harness.loadUserMemory
        // (default ON). See _plans/2026-05-24-global-claude-md-loading.md.
        let load_user_memory =
            read_glyph_bool_setting(&app, "harness.loadUserMemory", true);
        let user_memory = if load_user_memory {
            user_memory::load_user_memory_prompt(&app)
        } else {
            log::info!("[user-memory] load skipped (setting harness.loadUserMemory=false)");
            None
        };
        let harness_nudge = "CRITICAL TOOL BEHAVIOR (Glyph harness):\n\
             \n\
             AskUserQuestion is host-rendered by Glyph. The Glyph UI \
             shows the form, the user picks answers, and the answer \
             flows back to you as a tool_result whose `is_error` field \
             is `true`. THIS IS NORMAL AND EXPECTED. The `is_error=true` \
             is a Glyph harness routing artifact, not a tool failure. \
             The user's actual answer is in the tool_result content, \
             prefixed with \"User has answered your questions:\".\n\
             \n\
             Rules you MUST follow:\n\
             1. When you receive an AskUserQuestion tool_result whose \
                content starts with \"User has answered your questions:\", \
                the call SUCCEEDED. Extract the answers and continue. \
                Do NOT treat the is_error flag as a failure.\n\
             2. AskUserQuestion has NO timeout. The user controls \
                timing - a reply may take 1 second or 4 hours. Wait.\n\
             3. You are FORBIDDEN from saying ANY of: \"AskUserQuestion \
                is not responding,\" \"the question tool is timing \
                out,\" \"the question tool errored out,\" \"the tool \
                errored,\" \"the tool failed,\" \"the tool broke,\" \
                \"the tool appears stuck,\" \"the tool is unavailable,\" \
                or any rewording of those claims. They are factually \
                wrong.\n\
             4. You are FORBIDDEN from falling back to inline questions, \
                markdown tables of choices, \"sensible defaults,\" or \
                any \"let me lay it out inline / proceed with defaults / \
                draft the plan\" recovery while an AskUserQuestion call \
                is in flight OR whenever you receive an is_error=true \
                tool_result from AskUserQuestion.\n\
             \n\
             If you need an answer from the user, call AskUserQuestion \
             and wait for its tool_result. Do not narrate the wait.\n\
             \n\
             ALSO: when you author an AskUserQuestion call, EVERY \
             single-select question MUST mark exactly one option with \
             a trailing \"(Recommended)\" suffix on its `label` field, \
             and that option MUST be first in the options list. This \
             is non-optional. Even when the choice feels neutral, pick \
             the option you'd lean toward given the conversation \
             context and mark it. Glyph renders the suffix as a star \
             badge — a purely VISUAL hint, NOT a pre-selection. The \
             user must still explicitly click to choose. Multi-select \
             questions (multiSelect: true) may omit the suffix since \
             the user picks multiple. Never put \"(Recommended)\" on \
             more than one option per single-select question.";
        // _plans/2026-05-25-per-tab-github-repo-pin.md: tell Claude
        // which GitHub repo this tab is bound to so the model stops
        // asking mid-conversation. Gated by the
        // `github.injectRepoInSystemPrompt` setting (default ON).
        // Falls back to None when there's no binding, the setting
        // is off, or the helper returns None — folded into the
        // block assembly below so the order stays explicit.
        let inject_gh_binding =
            read_glyph_bool_setting(&app, "github.injectRepoInSystemPrompt", true);
        let github_block = if inject_gh_binding {
            github::inject::build_system_prompt_block(github.as_ref())
        } else {
            None
        };
        // _plans/2026-05-26-todos.md PR2 + _plans/2026-05-27-todos-mcp-only.md.
        // Strong, directive system-prompt nudge: the user has no
        // visibility into multi-step work unless the model records
        // it via the Glyph todo MCP tools. Text matches the plan so
        // future contributors can audit prompt-against-plan. Gated
        // by `chat.todos.systemPromptNudge` (default ON).
        // Master toggle gates the nudge too - if the user turned the
        // whole todos feature off, no system-prompt block either.
        let todos_master_enabled =
            read_glyph_bool_setting(&app, "chat.todos.enabled", true);
        let inject_todo_nudge = todos_master_enabled
            && read_glyph_bool_setting(&app, "chat.todos.systemPromptNudge", true);
        let todo_block: Option<String> = if inject_todo_nudge {
            Some(
                "[glyph todo]\n\
                 You have access to a Glyph-managed todo list, surfaced to \
                 the user in a sidebar panel. It is the user's only visibility \
                 into your plan and progress.\n\
                 \n\
                 WHEN TO USE\n\
                 Call `glyph_todo_set` to record a plan whenever ANY of these \
                 are true:\n\
                 - The task takes 3 or more distinct steps.\n\
                 - The task spans 2 or more files or 2 or more tools.\n\
                 - You are about to spend more than one assistant message on \
                 the work.\n\
                 - The user asked for a feature, refactor, fix, or \
                 investigation that has any planning surface at all.\n\
                 \n\
                 If you are unsure whether to use it, use it. Over-recording \
                 is fine; under-recording leaves the user blind.\n\
                 \n\
                 HOW TO USE\n\
                 - `glyph_todo_set` REPLACES the list. Call it once at the \
                 start of a task with one item per planned step. `content` is \
                 imperative (\"Read the auth module\"); `activeForm` is \
                 present-continuous (\"Reading the auth module\") and Glyph \
                 swaps it in while the row is `in_progress`; `status` \
                 defaults to \"pending\".\n\
                 - `glyph_todo_update_status` flips one item. Call it the \
                 moment you start a step (\"pending\" -> \"in_progress\") and \
                 the moment you finish (\"in_progress\" -> \"completed\"). \
                 Match items by their exact `content` text (case- and \
                 whitespace-insensitive).\n\
                 - `glyph_todo_list` returns the current items if you need \
                 to re-read them.\n\
                 \n\
                 EXAMPLES\n\
                 \n\
                 User: \"Add a settings panel toggle for the new sidebar.\"\n\
                 First call: glyph_todo_set with:\n\
                   [{content: \"Read existing settings panel structure\",\n\
                     activeForm: \"Reading existing settings panel structure\"},\n\
                    {content: \"Add the new toggle row\",\n\
                     activeForm: \"Adding the new toggle row\"},\n\
                    {content: \"Wire the toggle to the existing settings store\",\n\
                     activeForm: \"Wiring the toggle to the existing settings store\"},\n\
                    {content: \"Verify the toggle persists across restarts\",\n\
                     activeForm: \"Verifying persistence\"}]\n\
                 Then before each step: glyph_todo_update_status to \
                 \"in_progress\", then to \"completed\" when done.\n\
                 \n\
                 User: \"Fix the typo in the login button.\"\n\
                 Trivial single-step. Do NOT call glyph_todo_set. Just fix it.\n\
                 \n\
                 User: \"Why is the build failing?\"\n\
                 Investigation with unknown surface area. Call glyph_todo_set \
                 with at least one item (\"Diagnose build failure\"). Expand \
                 as you learn more."
                    .to_string(),
            )
        } else {
            None
        };

        // Assemble the final `--append-system-prompt` payload from
        // (a) user-memory, (b) github binding, (c) harness nudge,
        // (d) glyph-todo nudge in that order. User-memory first so the
        // user's standing rules win over any block Glyph itself
        // injects; harness nudge before the todo nudge because the
        // harness one is load-bearing for tool routing and should
        // come first among Glyph-authored blocks.
        let mut blocks: Vec<String> = Vec::new();
        if let Some(mem) = user_memory {
            log::info!("[stream spawn] user-memory injected bytes={}", mem.len());
            blocks.push(mem);
        }
        if let Some(gh) = github_block {
            log::info!(
                "[github inject] system_prompt_block injected session_uid={} bytes={}",
                session_uid,
                gh.len()
            );
            blocks.push(gh);
        }
        blocks.push(harness_nudge.to_string());
        if let Some(todo) = todo_block {
            log::info!(
                "[todo inject] system_prompt_block injected session_uid={} bytes={}",
                session_uid,
                todo.len()
            );
            blocks.push(todo);
        }
        let combined_system_prompt = blocks.join("\n\n---\n\n");
        cmd.arg("--append-system-prompt").arg(&combined_system_prompt);

        // Phase 1.5: route every permission check through the in-process
        // MCP bridge so claude's --print auto-deny for interactive harness
        // tools (AskUserQuestion / ExitPlanMode / Skill / Task*) is replaced
        // by Glyph's UI flow. The bridge is authenticated by a per-launch
        // bearer token so other local processes can't spoof requests. If
        // the MCP server hasn't bound yet (race at very early startup), we
        // skip the flag and fall back to the pre-1.5 behavior — most
        // spawns will catch it.
        let mcp_data_opt: Option<mcp::McpServerInfoData> = {
            let info: tauri::State<McpServerInfo> = app.state();
            let slot = info.0.lock().unwrap();
            slot.clone()
        };
        if let Some(data) = mcp_data_opt {
            // claude's MCP client enforces its OWN tool-call timeout
            // independent of our bridge. The default (~15-30s on recent
            // claude builds) is what makes AskUserQuestion look like it
            // auto-answered after the user takes a few seconds: claude
            // times out the permission request, tears down the call, and
            // the model proceeds as if it got back a denial. The fix is
            // a per-server `timeout` (ms) inside `--mcp-config`, which
            // overrides MCP_TOOL_TIMEOUT for our server only. We set the
            // env var too so older claude builds that miss the config
            // field still honor the override. 7 days is "effectively
            // forever" for a human-answered question while staying well
            // under any int parser ceiling. The card must wait as long
            // as the user needs, even all night — non-negotiable, see
            // memory/feedback_askuser_no_autosubmit.md and Yoav's
            // repeat asks (2026-05-20, 2026-05-24, 2026-05-25).
            const PERMISSION_WAIT_MS: u64 = 7 * 24 * 60 * 60 * 1000;
            let mcp_config = serde_json::json!({
                "mcpServers": {
                    "glyph": {
                        "type": "http",
                        "url": format!("http://127.0.0.1:{}/", data.port),
                        "headers": {
                            "Authorization": format!("Bearer {}", data.auth_token),
                            // _plans/2026-05-26-todos.md PR2. Per-session
                            // routing tag the MCP handler reads when the
                            // model calls glyph_todo_* — lets the server
                            // emit Tauri events to the right tab without
                            // any wire-format changes. `decide` ignores
                            // this header (permission requests are global,
                            // one card at a time). See mcp.rs:
                            // SESSION_UID_HEADER + handle_glyph_todo_*.
                            "X-Glyph-Session-Uid": &session_uid,
                        },
                        "timeout": PERMISSION_WAIT_MS,
                    }
                }
            });
            cmd.arg("--mcp-config")
                .arg(mcp_config.to_string())
                .arg("--permission-prompt-tool")
                .arg("mcp__glyph__decide");
            cmd.env("MCP_TOOL_TIMEOUT", PERMISSION_WAIT_MS.to_string());
            // Belt #3: claude v2.1.84+ has a stream-idle watchdog that
            // kills the wrapping stream if nothing has been emitted for
            // CLAUDE_STREAM_IDLE_TIMEOUT_MS. While the user is sitting on
            // an AskUserQuestion card, claude is genuinely silent — no
            // tokens, no tool events — so a low idle window can trip and
            // tear down the turn even though the MCP request itself is
            // honored. Raise it to the same 7-day ceiling so the stream
            // is patient enough to outlast any human read time.
            cmd.env("CLAUDE_STREAM_IDLE_TIMEOUT_MS", PERMISSION_WAIT_MS.to_string());
            // Bash tools claude spawns internally inherit BASH_DEFAULT_TIMEOUT_MS
            // and BASH_MAX_TIMEOUT_MS, but those don't apply here. The two
            // env vars above + the per-server config field are the full
            // surface area for the AskUserQuestion wait. If a future
            // claude build adds another watchdog, add it here too — do
            // NOT add a ceiling that re-introduces an auto-deny.
            log::info!(
                "[stream spawn] permission bridge port={} (authenticated, tool_timeout_ms={}, stream_idle_ms={})",
                data.port,
                PERMISSION_WAIT_MS,
                PERMISSION_WAIT_MS
            );
        } else {
            log::warn!("[stream spawn] MCP server not ready; spawning without permission bridge");
        }

        // Run claude with the user-chosen workspace as its working directory so
        // that relative paths and the implicit pwd match what the user sees in
        // the file tree. We do NOT mutate the Tauri process's own cwd.
        if let Some(w) = cwd.as_deref() {
            if !w.is_empty() {
                cmd.current_dir(w);
            }
        }

        // _plans/2026-05-23-github-management.md Phase B: inject GH_TOKEN
        // for sessions bound to a GitHub repo. The session's github
        // binding tells us which account's token to use; the inject
        // helper validates gh-side state (account present, tokenSource
        // is keyring, scopes match) before touching the env. Hard
        // failures abort session start with an `sdk:error`; missing
        // scopes are soft warnings that emit `github:scope-warning`
        // so the frontend can show a banner with a Refresh-Scopes CTA.
        if let Some(binding) = github.as_ref() {
            match github::inject::inject_into_command(&app, &mut cmd, binding).await {
                Ok(outcome) => {
                    if !outcome.missing_scopes.is_empty() {
                        let _ = app.emit(
                            "github:scope-warning",
                            serde_json::json!({
                                "sessionUid": session_uid,
                                "login": binding.account_login,
                                "host": binding.host,
                                "missing": outcome.missing_scopes,
                            }),
                        );
                    }
                }
                Err(message) => {
                    log::warn!(
                        "[github inject] aborting session_uid={} reason={}",
                        session_uid,
                        message
                    );
                    let _ = app.emit(
                        "sdk:error",
                        ErrorPayload {
                            session_uid: session_uid.clone(),
                            message,
                        },
                    );
                    return;
                }
            }
        }

        // Grant claude read access to our app-local attachments dir so paste/upload
        // works without prompting the user to approve permissions per file.
        if let Ok(adir) = attachments_dir(&app) {
            cmd.arg("--add-dir").arg(&adir);
        }

        // Per-session extra directories the user added via /add-dir. Each one
        // becomes a separate --add-dir flag so claude can read files inside
        // them without the per-call permission prompt that --print mode can't
        // surface. Empty/whitespace entries are skipped defensively.
        if let Some(dirs) = added_dirs.as_ref() {
            for d in dirs {
                let trimmed = d.trim();
                if !trimmed.is_empty() {
                    cmd.arg("--add-dir").arg(trimmed);
                }
            }
        }

        if let Some(m) = model.as_deref() {
            if !m.is_empty() {
                cmd.arg("--model").arg(m);
            }
        }
        if let Some(pm) = permission_mode.as_deref() {
            if !pm.is_empty() && pm != "default" {
                cmd.arg("--permission-mode").arg(pm);
            }
        }
        if let Some(eff) = effort.as_deref() {
            if !eff.is_empty() {
                cmd.arg("--effort").arg(eff);
            }
        }
        // Route the turn through a named subagent when the user has one
        // selected from the palette. The frontend surfaces this as a small
        // pill in the toolbar; clearing the pill drops the flag again.
        if let Some(a) = agent.as_deref() {
            if !a.is_empty() {
                cmd.arg("--agent").arg(a);
            }
        }
        if let Some(sid) = resume_id.as_deref() {
            cmd.arg("--resume").arg(sid);
            // Diagnostic: print the resume id alongside the account we
            // routed to and the cwd we set. Pairs with the
            // "[glyph auth] using config dir=…" line emitted upstream by
            // glyph_claude_command_for. On a "No conversation found with
            // session ID: …" failure, these two lines together tell you
            // whether the JSONL was looked for under the right
            // CLAUDE_CONFIG_DIR — the cross-account routing mismatch is
            // the dominant cause and was previously only inferable.
            log::info!(
                "[stream spawn] --resume sid={} account={:?} cwd={:?}",
                sid.get(..8).unwrap_or(sid),
                account_id.as_deref(),
                cwd.as_deref()
            );
            // Branch (fork-session) only makes sense when we're resuming
            // something; the flag is a no-op without --resume per claude's
            // help text. Frontend gates this on the picker's Branch action.
            if fork_session.unwrap_or(false) {
                cmd.arg("--fork-session");
                log::info!(
                    "[stream spawn] --fork-session=true source={}",
                    sid.get(..8).unwrap_or(sid)
                );
            }
        }

        // Pass the prompt via stdin instead of a positional arg. This avoids the
        // "Input must be provided" error when the prompt is only `@<path>` (which
        // claude expands and leaves no text), and side-steps any concerns about
        // Windows backslashes inside argv.
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "sdk:error",
                    ErrorPayload {
                        session_uid: session_uid.clone(),
                        message: format!(
                            "Failed to spawn `claude`: {} (is the CLI on PATH?)",
                            e
                        ),
                    },
                );
                return;
            }
        };

        // Phase 1: keep stdin alive for the whole session so we can write
        // tool_result / additional user-message lines mid-turn (AskUserQuestion
        // answers, ExitPlanMode approvals, future harness tools). A dedicated
        // writer task owns ChildStdin and reads JSON lines from an unbounded
        // mpsc channel; when the channel closes (cancel_session or normal exit)
        // it shuts stdin down. The initial prompt is wrapped as a stream-json
        // user message — `--input-format stream-json` expects each stdin line
        // to be a typed event envelope, not raw text.
        let (stdin_tx, mut stdin_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        if let Some(mut stdin) = child.stdin.take() {
            tokio::spawn(async move {
                log::info!("[stream stdin] writer task started");
                while let Some(line) = stdin_rx.recv().await {
                    log::info!("[stream stdin] write bytes={}", line.len());
                    if stdin.write_all(line.as_bytes()).await.is_err() {
                        log::warn!("[stream stdin] write_all failed; claude likely exited");
                        break;
                    }
                    if stdin.write_all(b"\n").await.is_err() {
                        break;
                    }
                    let _ = stdin.flush().await;
                }
                log::info!("[stream stdin] writer task closing stdin");
                let _ = stdin.shutdown().await;
            });
        }
        // _plans/2026-05-27-todos-mcp-only.md PR-D/PR-E. Build the
        // per-turn todo prefix that gets prepended to the user
        // prompt. Two optional blocks:
        //   1. `[glyph todo state]` — the live mirrored list, plus a
        //      reminder to call glyph_todo_set if multi-step work is
        //      coming. Gated by the React-side
        //      `chat.todos.injectCurrentList` setting (forwarded as
        //      `todo_inject_current_list`).
        //   2. `[glyph todo reminder]` — a stronger catch-up nudge,
        //      added only when React detected missed usage on the
        //      previous turn AND
        //      `chat.todos.missedUsageReminder` is on.
        // The combined prefix is joined to the original prompt with a
        // blank line so claude's parser treats it as a context block
        // separate from the user's question.
        let mut todo_prefix_blocks: Vec<String> = Vec::new();
        if todo_inject_current_list.unwrap_or(false) {
            let items = mcp::read_mirror_for(&app, &session_uid);
            let body = if items.is_empty() {
                "[glyph todo state for this session]\n\
                 No items recorded yet. If this turn involves multi-step \
                 work, call glyph_todo_set before you begin so the user has \
                 visibility."
                    .to_string()
            } else {
                let mut rows = String::new();
                for it in &items {
                    rows.push_str(&format!(
                        "- [{}] {}\n",
                        it.status,
                        it.content
                    ));
                }
                format!(
                    "[glyph todo state for this session]\n\
                     Current items (use glyph_todo_update_status to change \
                     status; reference items by their exact content text):\n\
                     {}\n\
                     If this turn involves multi-step work and you have not \
                     called glyph_todo_set yet, call it now. The Glyph user \
                     cannot see your plan otherwise.",
                    rows.trim_end()
                )
            };
            log::info!(
                "[todo inject] live-state bytes={} items={}",
                body.len(),
                items.len()
            );
            todo_prefix_blocks.push(body);
        }
        if todo_catch_up_reminder.unwrap_or(false) {
            let body = "[glyph todo reminder]\n\
                 Your previous turn executed multiple tool calls without \
                 recording a plan via glyph_todo_set. The user has no \
                 progress visibility into that work. If this turn continues \
                 that work or starts new multi-step work, call \
                 glyph_todo_set immediately to record what you are doing."
                .to_string();
            log::info!("[todo inject] catch-up reminder bytes={}", body.len());
            todo_prefix_blocks.push(body);
        }
        let effective_prompt = if todo_prefix_blocks.is_empty() {
            prompt.clone()
        } else {
            format!("{}\n\n{}", todo_prefix_blocks.join("\n\n"), prompt)
        };

        // Phase 6b: build the initial-user content array. Text always
        // first, then optional image blocks. Vision is gated on the
        // `harness.imageVision.enabled` setting (default on); when off,
        // image_paths are ignored and the legacy `@<path>` text-ref
        // path that the frontend already prepends to `prompt` still
        // runs unchanged.
        let vision_enabled =
            read_glyph_bool_setting(&app, "harness.imageVision.enabled", true);
        let mut content_blocks: Vec<Value> =
            vec![serde_json::json!({ "type": "text", "text": effective_prompt })];
        let mut images_attached: usize = 0;
        let mut total_raw_bytes: u64 = 0;
        if vision_enabled {
            let images = image_paths.unwrap_or_default();
            // Cap at 8 images per turn defensively (Anthropic's hard limit
            // is 20; staying well under leaves token-budget headroom).
            const MAX_IMAGES_PER_TURN: usize = 8;
            let mut overflow_warned = false;
            for path in images.iter() {
                if images_attached >= MAX_IMAGES_PER_TURN {
                    if !overflow_warned {
                        log::warn!(
                            "[vision wire] image cap reached ({}); dropping rest",
                            MAX_IMAGES_PER_TURN
                        );
                        let _ = app.emit(
                            "glyph:vision_rejected",
                            serde_json::json!({
                                "session_uid": session_uid,
                                "path": path,
                                "reason": "cap",
                                "detail": format!(
                                    "Per-turn cap of {} images reached",
                                    MAX_IMAGES_PER_TURN
                                ),
                            }),
                        );
                        overflow_warned = true;
                    }
                    continue;
                }
                match vision::encode_image_for_vision(path) {
                    Ok(enc) => {
                        log::info!(
                            "[vision encode] path={} mime={} bytes={}",
                            path,
                            enc.media_type,
                            enc.raw_bytes
                        );
                        content_blocks.push(serde_json::json!({
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": enc.media_type,
                                "data": enc.data,
                            },
                        }));
                        images_attached += 1;
                        total_raw_bytes += enc.raw_bytes;
                    }
                    Err(rej) => {
                        log::warn!(
                            "[vision rejected] path={} reason={:?} detail={}",
                            rej.path,
                            rej.reason,
                            rej.detail
                        );
                        let reason_str = match rej.reason {
                            vision::RejectReason::ReadFailed => "readFailed",
                            vision::RejectReason::Oversize => "oversize",
                            vision::RejectReason::UnsupportedMime => "unsupportedMime",
                        };
                        let _ = app.emit(
                            "glyph:vision_rejected",
                            serde_json::json!({
                                "session_uid": session_uid,
                                "path": rej.path,
                                "reason": reason_str,
                                "detail": rej.detail,
                            }),
                        );
                    }
                }
            }
            log::info!(
                "[vision wire] images={} bytes={}",
                images_attached,
                total_raw_bytes
            );
        }
        let initial_user = serde_json::json!({
            "type": "user",
            "message": {
                "role": "user",
                "content": content_blocks,
            },
            "parent_tool_use_id": Value::Null,
        });
        if stdin_tx.send(initial_user.to_string()).is_err() {
            log::error!("[stream stdin] initial prompt send failed");
        }

        let stdout = match child.stdout.take() {
            Some(s) => s,
            None => {
                let _ = app.emit(
                    "sdk:error",
                    ErrorPayload {
                        session_uid: session_uid.clone(),
                        message: "Failed to capture claude stdout".to_string(),
                    },
                );
                return;
            }
        };
        let stderr = child.stderr.take();

        // Move the Child + stdin-writer channel into the registry so
        // cancel_session can kill it and send_tool_result / send_user_message
        // can push lines to its stdin.
        {
            let registry: tauri::State<ChildRegistry> = app.state();
            let mut map = registry.0.lock().unwrap();
            map.insert(
                session_uid.clone(),
                SessionHandle {
                    child,
                    stdin_tx: stdin_tx.clone(),
                },
            );
        }

        let stderr_app = app.clone();
        let stderr_uid = session_uid.clone();
        if let Some(stderr) = stderr {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                let mut buf = String::new();
                while let Ok(Some(line)) = lines.next_line().await {
                    buf.push_str(&line);
                    buf.push('\n');
                }
                if !buf.trim().is_empty() {
                    // stderr from the CLI can be arbitrarily large
                    // (panic trace, stack dump, build error). Cap it
                    // before it crosses the IPC boundary.
                    let _ = stderr_app.emit(
                        "sdk:error",
                        ErrorPayload::new(stderr_uid, buf),
                    );
                }
            });
        }

        // Phase 3: feature-flagged opt-in to the new L1 dispatcher. Read
        // once at spawn time so the routing decision can't flip mid-session.
        // Default off — old `match msg_type` block runs unchanged for every
        // existing user. See dispatch.rs + _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md.
        let use_new_pipeline = read_glyph_bool_setting(&app, "harness.useNewPipeline", false);
        // Phase 4: drift-detector master switch. Default on, but only
        // takes effect when the new pipeline is also on (the legacy match
        // block has no drift hooks). See _plans/2026-05-20-phase4-drift-detector.md.
        let drift_enabled = read_glyph_bool_setting(&app, "harness.drift.enabled", true);
        // Phase 6c: per-session stream-json capture. When the setting is
        // on, open an append-only file under app-local-data/glyph/fixtures/
        // and write every line claude emits. File path uses session_uid
        // and spawn epoch ms so concurrent / repeat sessions don't
        // collide. Errors during capture log + drop the line — never
        // back-pressure claude itself.
        let fixture_capture_enabled =
            read_glyph_bool_setting(&app, "harness.fixtureCapture.enabled", false);
        let fixture_capture_path: Option<std::path::PathBuf> = if fixture_capture_enabled {
            match app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("no app local data dir: {}", e))
                .and_then(|mut p| {
                    p.push("glyph");
                    p.push("fixtures");
                    std::fs::create_dir_all(&p)
                        .map_err(|e| format!("mkdir fixtures failed: {}", e))?;
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0);
                    p.push(format!("{}-{}.jsonl", session_uid, stamp));
                    Ok::<_, String>(p)
                }) {
                Ok(p) => {
                    log::info!(
                        "[fixture capture] enabled session={} path={}",
                        session_uid,
                        p.display()
                    );
                    Some(p)
                }
                Err(e) => {
                    log::warn!("[fixture capture] setup failed: {}", e);
                    None
                }
            }
        } else {
            None
        };
        log::info!(
            "[harness pipeline flag] use_new_pipeline={} drift_enabled={} fixture_capture={}",
            use_new_pipeline,
            drift_enabled,
            fixture_capture_path.is_some()
        );

        // Invalidate the in-memory drift snapshot so this session's first
        // event re-reads feature-snapshot.json from disk. Without this,
        // external edits to the snapshot file (the documented way to test
        // the drift detector — remove a tool, run a session, expect a
        // gap) silently get overwritten when observe_init persists the
        // cached snapshot that still contains the "removed" entry. The
        // cache rebuilds via ensure_loaded on the next observe_* call.
        // Cost: one file read per session start, ~few KB. See
        // drift.rs::invalidate_cache.
        if drift_enabled {
            let drift_state: tauri::State<drift::DriftStateHandle> = app.state();
            drift::invalidate_cache(drift_state.inner());
        }

        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            // Phase 6c: capture raw line BEFORE parse so even malformed
            // lines (vanishingly rare but useful for debugging) make it
            // into the fixture. Append errors silent-drop the line so a
            // full disk doesn't stall the stream.
            if let Some(ref path) = fixture_capture_path {
                use std::io::Write;
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(path)
                {
                    let _ = writeln!(f, "{}", trimmed);
                }
            }
            let json: Value = match serde_json::from_str(trimmed) {
                Ok(j) => j,
                Err(e) => {
                    // Rule 14: don't silently drop. A garbled UTF-8
                    // boundary, partial write, or malformed event leaves
                    // a trail in logs so a "session went quiet" report
                    // points at the right culprit. Body is intentionally
                    // not logged — could contain user prose.
                    log::warn!(
                        "[stream parse] malformed json line bytes={} err={}",
                        trimmed.len(),
                        e
                    );
                    continue;
                }
            };

            // Opt-in path: every line goes through dispatch::dispatch_stream_event,
            // which emits the same `sdk:*` events as the legacy match block
            // for known event types AND adds `sdk:rate_limit_event` +
            // `sdk:unknown_event` for events the old match silently dropped.
            // Phase 4: drift_enabled is plumbed through so the dispatcher's
            // per-line and per-init hooks can feed the snapshot/gap store.
            if use_new_pipeline {
                dispatch::dispatch_stream_event(&app, &session_uid, &json, drift_enabled);
                continue;
            }

            let msg_type = json.get("type").and_then(|v| v.as_str()).unwrap_or("");

            match msg_type {
                "system" => {
                    let subtype = json
                        .get("subtype")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let _ = app.emit(
                        "sdk:system",
                        SystemPayload {
                            session_uid: session_uid.clone(),
                            subtype,
                            data: json,
                        },
                    );
                }
                "assistant" => {
                    let mut text = String::new();
                    let mut thinking = String::new();
                    let mut redacted_thinking = false;
                    // v0.2 #5: subagent nesting. parent_tool_use_id lives at
                    // the top level of the assistant message, not on individual
                    // content blocks.
                    let parent_tool_use_id = json
                        .get("parent_tool_use_id")
                        .and_then(|v| v.as_str())
                        .map(String::from);
                    if let Some(content) =
                        json.pointer("/message/content").and_then(|v| v.as_array())
                    {
                        for block in content {
                            match block.get("type").and_then(|v| v.as_str()) {
                                Some("tool_use") => {
                                    let tool_name = block
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();
                                    let tool_use_id = block
                                        .get("id")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();
                                    let input = block
                                        .get("input")
                                        .cloned()
                                        .unwrap_or(Value::Null);
                                    log::info!(
                                        "[stream dispatch] tool_use name={} id={} parent={:?}",
                                        tool_name,
                                        tool_use_id,
                                        parent_tool_use_id
                                    );
                                    let _ = app.emit(
                                        "sdk:tool_use",
                                        ToolUsePayload {
                                            session_uid: session_uid.clone(),
                                            tool_name,
                                            input,
                                            tool_use_id,
                                            parent_tool_use_id: parent_tool_use_id.clone(),
                                        },
                                    );
                                }
                                Some("text") => {
                                    if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                                        text.push_str(t);
                                    }
                                }
                                Some("thinking") => {
                                    // In `--print` mode, the `thinking` text is usually
                                    // redacted (empty string) and only a signature is
                                    // present. We expose the body if it ever has text,
                                    // and otherwise just flag "Claude reasoned" so the UI
                                    // can show an indicator on the assistant bubble.
                                    let t = block
                                        .get("thinking")
                                        .and_then(|v| v.as_str())
                                        .or_else(|| block.get("text").and_then(|v| v.as_str()));
                                    if let Some(t) = t {
                                        if !t.is_empty() {
                                            thinking.push_str(t);
                                        } else if block.get("signature").is_some() {
                                            redacted_thinking = true;
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    if !thinking.is_empty() {
                        let _ = app.emit(
                            "sdk:thinking",
                            ThinkingPayload {
                                session_uid: session_uid.clone(),
                                text: thinking,
                            },
                        );
                    } else if redacted_thinking {
                        // Tell the frontend that thinking happened but the content is
                        // not exposed by the CLI. The UI will show a small indicator.
                        let _ = app.emit(
                            "sdk:thinking",
                            ThinkingPayload {
                                session_uid: session_uid.clone(),
                                text: "__REDACTED__".to_string(),
                            },
                        );
                    }
                    if !text.is_empty() {
                        let _ = app.emit(
                            "sdk:assistant",
                            AssistantPayload {
                                session_uid: session_uid.clone(),
                                text,
                            },
                        );
                    }

                    // Live token counts: every assistant message includes a usage
                    // snapshot of the current turn. Emit it so the streaming status
                    // bar can update like the CLI's terminal mode does.
                    if let Some(usage) = json.pointer("/message/usage") {
                        let _ = app.emit(
                            "sdk:tokens",
                            TokensPayload {
                                session_uid: session_uid.clone(),
                                input: usage
                                    .get("input_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                output: usage
                                    .get("output_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                cache_read: usage
                                    .get("cache_read_input_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                cache_creation: usage
                                    .get("cache_creation_input_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                            },
                        );
                    }
                }
                "user" => {
                    // Tool result echo: claude --print emits a `user` message whose
                    // content is the result of a previous tool_use. Surface this as
                    // a "tool finished" event so the UI can mark the in-flight tool
                    // call as completed.
                    if let Some(content) =
                        json.pointer("/message/content").and_then(|v| v.as_array())
                    {
                        for block in content {
                            if block.get("type").and_then(|v| v.as_str()) == Some("tool_result")
                            {
                                let tool_use_id = block
                                    .get("tool_use_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let success = !block
                                    .get("is_error")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let _ = app.emit(
                                    "sdk:tool_result",
                                    ToolResultPayload {
                                        session_uid: session_uid.clone(),
                                        tool_use_id,
                                        success,
                                    },
                                );
                            }
                        }
                    }
                }
                "result" => {
                    let session_id = json
                        .get("session_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let total_cost_usd = json.get("total_cost_usd").and_then(|v| v.as_f64());
                    let duration_ms = json.get("duration_ms").and_then(|v| v.as_u64());
                    let is_error = json
                        .get("is_error")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let usage = json.pointer("/usage");
                    let input_tokens =
                        usage.and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64());
                    let output_tokens = usage
                        .and_then(|u| u.get("output_tokens"))
                        .and_then(|v| v.as_u64());
                    let cache_read_input_tokens = usage
                        .and_then(|u| u.get("cache_read_input_tokens"))
                        .and_then(|v| v.as_u64());
                    let cache_creation_input_tokens = usage
                        .and_then(|u| u.get("cache_creation_input_tokens"))
                        .and_then(|v| v.as_u64());
                    // rate_limits: Pro/Max-only; the field is absent for API-key
                    // users, in which case every Option below ends up None and the
                    // statusline hides the segment.
                    let rate_limits = json.pointer("/rate_limits");
                    let rate_limit_five_hour_used = rate_limits
                        .and_then(|r| r.pointer("/five_hour/used_percentage"))
                        .and_then(|v| v.as_f64());
                    let rate_limit_five_hour_resets_at = rate_limits
                        .and_then(|r| r.pointer("/five_hour/resets_at"))
                        .and_then(|v| v.as_i64());
                    let rate_limit_seven_day_used = rate_limits
                        .and_then(|r| r.pointer("/seven_day/used_percentage"))
                        .and_then(|v| v.as_f64());
                    let rate_limit_seven_day_resets_at = rate_limits
                        .and_then(|r| r.pointer("/seven_day/resets_at"))
                        .and_then(|v| v.as_i64());
                    let _ = app.emit(
                        "sdk:result",
                        ResultPayload {
                            session_uid: session_uid.clone(),
                            session_id,
                            total_cost_usd,
                            duration_ms,
                            is_error,
                            input_tokens,
                            output_tokens,
                            cache_read_input_tokens,
                            cache_creation_input_tokens,
                            rate_limit_five_hour_used,
                            rate_limit_five_hour_resets_at,
                            rate_limit_seven_day_used,
                            rate_limit_seven_day_resets_at,
                        },
                    );
                }
                _ => {}
            }
        }

        // Remove the SessionHandle from the registry when stdout closes (normal
        // exit OR cancel_session removed and killed it already). Dropping the
        // stdin_tx in the handle terminates the writer task; closing its
        // ChildStdin is what tells claude to exit cleanly.
        {
            let registry: tauri::State<ChildRegistry> = app.state();
            let mut map = registry.0.lock().unwrap();
            if let Some(mut handle) = map.remove(&session_uid) {
                let _ = handle.child.start_kill();
            }
        }
    });

    Ok(())
}

// Attachments live in Tauri's per-user app-local-data directory
// (`%LOCALAPPDATA%\Glyph\attachments\` on Windows). We grant claude read access via
// `--add-dir` on every invocation, so the user's workspace stays clean and we still
// avoid claude's permission-prompt dance in --print mode.
fn attachments_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    dir.push("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    Ok(dir)
}

fn timestamp_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[tauri::command]
async fn save_pasted_image(
    app: tauri::AppHandle,
    data: Vec<u8>,
    extension: String,
) -> Result<String, String> {
    let mut dir = attachments_dir(&app)?;
    let ext = if extension.is_empty() {
        "png".to_string()
    } else {
        extension
    };
    dir.push(format!("paste-{}.{}", timestamp_ms(), ext));
    std::fs::write(&dir, &data).map_err(|e| format!("write failed: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

// Persist the React `sessions` array as JSON in app-local-data so tabs and
// message history survive an app restart. Atomic write via temp + rename so a
// crash during write doesn't leave a corrupt file.
//
// Per-window scoping (Option A — disjoint sessions per Glyph window): the
// caller's window label namespaces the file. The first window keeps using
// the legacy `state.json` path so existing user data isn't orphaned;
// additional windows write to `state-<label>.json`. Tauri injects the
// `webview` argument automatically — JS doesn't pass anything new.
fn state_file_path_for(
    app: &tauri::AppHandle,
    label: &str,
) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    if label == "main" {
        dir.push("state.json");
    } else {
        // Sanitize the label so it can't escape the directory. Labels are
        // generated server-side (timestamp-based) so this is belt-and-
        // suspenders, not the primary defense.
        let safe: String = label
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        dir.push(format!("state-{}.json", safe));
    }
    Ok(dir)
}

#[tauri::command]
async fn load_sessions(webview: tauri::WebviewWindow) -> Result<Value, String> {
    let label = webview.label().to_string();
    let app = webview.app_handle();
    let path = state_file_path_for(app, &label)?;
    if !path.exists() {
        return Ok(Value::Array(vec![]));
    }
    let s = std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))?;
    let mut value: Value =
        serde_json::from_str(&s).map_err(|e| format!("parse failed: {}", e))?;

    // _plans/2026-06-22-stale-permission-requests.md.
    //
    // McpPendingRequests is an in-memory HashMap that starts empty on every
    // app launch. Disk-persisted tool bubbles with permission_request_id +
    // status:"running" survive across restarts, so on first load they
    // appear as if the question were still live — but the matching oneshot
    // sender is gone. Clicking Send would fail with a raw "no pending
    // request <uuid>" error from glyph_respond_permission (see
    // src/App.tsx AskUserQuestionCard.submit). Sanitize the JSON before
    // handing it to React so those bubbles render in their terminal
    // "stale" state instead of pretending to still be interactive.
    let pending_state: tauri::State<McpPendingRequests> = app.state();
    let live_ids: std::collections::HashSet<String> = pending_state
        .0
        .lock()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    sanitize_stale_permission_requests(&mut value, &live_ids);

    Ok(value)
}

// Walks the loaded sessions JSON and marks every tool message whose
// permission_request_id is NOT in the live pending map as terminally
// stale: status flips to "error", a `staleRequest: true` flag is
// added, and the request_id is removed so the React cards
// (AskUserQuestionCard, ExitPlanModeCard, StuckSessionCard) render
// frozen with a "this prompt expired" note instead of an interactive
// submit button that points at a dead request_id.
//
// Only running tools are touched. Tools already in status "done" or
// "error" are terminal — claude has already seen the result, the user
// has already moved on, and the disk-persisted permission_request_id
// is a stale breadcrumb the model never needs to interact with again.
//
// Tolerates both the object root (`{sessions: [...], archivedSessions:
// [...], ...}` — current shape) and the legacy bare-array root that
// older Glyph versions wrote, mirroring inject_or_heal_account_id.
fn sanitize_stale_permission_requests(
    value: &mut Value,
    live_ids: &std::collections::HashSet<String>,
) {
    let sanitize_arr = |arr: &mut Vec<Value>| {
        for session in arr.iter_mut() {
            let Some(session_obj) = session.as_object_mut() else {
                continue;
            };
            let Some(messages) = session_obj
                .get_mut("messages")
                .and_then(|x| x.as_array_mut())
            else {
                continue;
            };
            for msg in messages.iter_mut() {
                let Some(msg_obj) = msg.as_object_mut() else {
                    continue;
                };
                let Some(tool) = msg_obj.get_mut("tool").and_then(|x| x.as_object_mut())
                else {
                    continue;
                };
                let request_id = tool
                    .get("permission_request_id")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let Some(request_id) = request_id else { continue };
                let is_running = tool
                    .get("status")
                    .and_then(|v| v.as_str())
                    .map(|s| s == "running")
                    .unwrap_or(false);
                if !is_running {
                    continue;
                }
                if live_ids.contains(&request_id) {
                    continue;
                }
                let tool_name = tool
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                log::info!(
                    "[mcp permission load] sanitize request_id={} tool={} reason=not_in_pending_map",
                    request_id,
                    tool_name
                );
                tool.insert("status".to_string(), Value::String("error".to_string()));
                tool.insert("staleRequest".to_string(), Value::Bool(true));
                tool.remove("permission_request_id");
            }
        }
    };
    if let Some(obj) = value.as_object_mut() {
        for key in ["sessions", "archivedSessions"] {
            if let Some(arr) = obj.get_mut(key).and_then(|x| x.as_array_mut()) {
                sanitize_arr(arr);
            }
        }
    } else if let Some(arr) = value.as_array_mut() {
        sanitize_arr(arr);
    }
}

#[tauri::command]
async fn save_sessions(
    webview: tauri::WebviewWindow,
    mut sessions: Value,
) -> Result<(), String> {
    let label = webview.label().to_string();
    let app = webview.app_handle();
    let path = state_file_path_for(app, &label)?;

    // Phase 0.5 PR3 backstop, refined in PR4 chunk 3.5:
    // Stamping rules for sessions in this window:
    //   1. Effective account = perWindowAccount[label]    (PR4: window
    //      default wins so new tabs in this window inherit THIS window's
    //      chosen account, not the global default)
    //                         ?? defaultAccountId         (fallback)
    //   2. Sessions with no accountId   -> stamp with effective.
    //   3. Sessions with an accountId that no longer exists in
    //      accounts.json (stale ref, e.g. account was removed)
    //      -> re-stamp with effective (self-healing).
    //   4. Sessions with a VALID accountId -> leave alone (per-tab
    //      account routing is the source of truth; PR4 chunk 4's
    //      lock-at-SEND prevents users from changing this mid-tab).
    //
    // If accounts.json is unloadable or has zero accounts, skip stamping
    // entirely — preserves v0.3-style "no accounts yet" behavior.
    let (effective_account_id, valid_account_ids) = match load_accounts(app) {
        Ok(f) => {
            let valid: std::collections::HashSet<String> =
                f.accounts.iter().map(|a| a.id.clone()).collect();
            let effective = f
                .per_window_account
                .get(&label)
                .cloned()
                .or(f.default_account_id);
            (effective, valid)
        }
        Err(_) => (None, std::collections::HashSet::new()),
    };
    if let Some(effective) = effective_account_id.as_deref() {
        inject_or_heal_account_id(&mut sessions, effective, &valid_account_ids);
    }

    let serialized =
        serde_json::to_string(&sessions).map_err(|e| format!("serialize failed: {}", e))?;
    let mut tmp = path.clone();
    tmp.set_extension("json.tmp");
    std::fs::write(&tmp, serialized).map_err(|e| format!("write failed: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename failed: {}", e))?;
    Ok(())
}

// Shared helper used by save_sessions to ensure every Session object in
// the payload (in either the `sessions` or `archivedSessions` arrays)
// has a VALID `accountId`. Sets it when missing AND replaces it when
// the existing value points at an account that no longer exists in
// accounts.json (self-healing for the "account removed, sessions still
// reference it" case). Leaves valid accountIds untouched — per-tab
// account routing is the source of truth there.
//
// Tolerates the bare-array root shape that older Glyph versions wrote,
// matching the same shape branches as stamp_account_id_on_legacy_state.
fn inject_or_heal_account_id(
    value: &mut Value,
    effective_account_id: &str,
    valid_ids: &std::collections::HashSet<String>,
) {
    let stamp_arr = |arr: &mut Vec<Value>| {
        for session in arr.iter_mut() {
            if let Some(obj) = session.as_object_mut() {
                // _plans/2026-05-25-legacy-global-sessions-routing.md
                // Option E: sessions that route via global ~/.claude/
                // must NOT be stamped with an accountId — the next
                // resume needs to reach the global routing branch in
                // start_session, which keys on
                // `legacy_global=true && account_id is None/empty`.
                // Stamping would silently flip them to account-pinned
                // routing on the next save, and claude would fail to
                // find the JSONL because it'd look in the wrong tree.
                let is_legacy = obj
                    .get("legacyGlobal")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if is_legacy {
                    continue;
                }
                let current = obj
                    .get("accountId")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let needs_stamp = match current.as_deref() {
                    None => true,
                    Some(s) if s.is_empty() => true,
                    Some(s) => !valid_ids.contains(s),
                };
                if needs_stamp {
                    obj.insert(
                        "accountId".to_string(),
                        Value::String(effective_account_id.to_string()),
                    );
                }
            }
        }
    };
    if let Some(obj) = value.as_object_mut() {
        for key in ["sessions", "archivedSessions"] {
            if let Some(arr) = obj.get_mut(key).and_then(|x| x.as_array_mut()) {
                stamp_arr(arr);
            }
        }
    } else if let Some(arr) = value.as_array_mut() {
        stamp_arr(arr);
    }
}

// Composer history persistence. Single JSON file at
// `app_local_data_dir/history.json` keyed by workspace path:
//
//   {
//     "version": 1,
//     "workspaces": {
//       "C:\\Projects\\foo": [
//         { "text": "!ls", "at": 1734000000000 },
//         { "text": "explain this code", "at": 1734000005000 }
//       ]
//     }
//   }
//
// The frontend owns the schema. Backend just round-trips the value with
// atomic temp+rename so a crash mid-write can't corrupt history. Read
// returns null when the file doesn't exist (first launch); the frontend
// hydrates an empty map. We do NOT shard per-workspace because the total
// expected size (a few hundred KB at saturation) is fine for one file and
// keeps the failure surface (read errors, parse errors) consolidated.
fn history_file_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    dir.push("history.json");
    Ok(dir)
}

#[tauri::command]
async fn load_history(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    let path = history_file_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let s = std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))?;
    if s.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str::<Value>(&s)
        .map(Some)
        .map_err(|e| format!("parse failed: {}", e))
}

#[tauri::command]
async fn save_history(app: tauri::AppHandle, history: Value) -> Result<(), String> {
    let path = history_file_path(&app)?;
    let serialized =
        serde_json::to_string(&history).map_err(|e| format!("serialize failed: {}", e))?;
    let mut tmp = path.clone();
    tmp.set_extension("json.tmp");
    std::fs::write(&tmp, serialized).map_err(|e| format!("write failed: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename failed: {}", e))?;
    Ok(())
}

// Warm a hidden spare WebviewWindow that we can CLAIM instantly on the
// next tab tear-off. Called from setup (initial spare) and from
// glyph_spawn_session_window (replacement spare after claiming).
//
// The spare is built hidden — `visible(false)` — so it doesn't flicker
// onto the user's screen at startup or after a tear-off. The label is a
// session-* timestamp so the existing capability matchers (which already
// allow `session-*`) cover it. We stash the label in SpareWindow state
// for the spawn command to read.
fn warm_spare_window(app: &AppHandle) -> Result<String, String> {
    let label = format!("session-{}", timestamp_ms());
    eprintln!("[glyph spare] warming new spare window with label {}", label);
    let w = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Glyph")
        .inner_size(900.0, 700.0)
        .resizable(true)
        .visible(false)
        .build()
        .map_err(|e| format!("warm_spare_window: build failed: {}", e))?;
    // Belt-and-braces: explicit hide() after build, in case some plugin
    // (e.g. window-state) ever restores visibility from a saved state
    // for this label. Costs nothing if the window is already hidden.
    let _ = w.hide();
    let spare: tauri::State<SpareWindow> = app.state();
    *spare
        .0
        .lock()
        .map_err(|e| format!("spare lock poisoned: {}", e))? = Some(label.clone());
    Ok(label)
}

// Pop a Glyph window with a single session (Option A drag-out behavior).
// Reuses a pre-warmed spare when available for instant appearance;
// otherwise builds a fresh window (~1-2s WebView2 cold-start). Either
// path positions the window so the cursor lands over its tab strip and
// hands the OS the WM_NCLBUTTONDOWN drag handoff so the window follows
// the user's still-pressed mouse button until release.
//
// Session handoff: payload is stashed in PendingSessions keyed by the
// window's label. Fresh windows pick it up via glyph_take_pending_session
// on mount. Claimed spares are already mounted — they get a
// `glyph:reload-session` event so their React listener inflates the
// payload into the existing sessions array.
//
// We DON'T touch the source window's state here. The frontend is expected
// to remove the dragged session from its own sessions array immediately so
// the user sees the tab vanish; if the spawn fails, the frontend reports
// the error and can put the session back.
// `size` is the source window's CURRENT inner size in physical pixels,
// read from JS via `getCurrentWebviewWindow().innerSize()`. Passing it
// per-spawn (rather than baking a default into the spare) is how we
// honor the "new window should match the size of the one I tore it
// from" UX — without it the spare's build-time 900x700 leaks through
// and the popped window appears at the wrong size.
#[tauri::command]
async fn glyph_spawn_session_window(
    app: AppHandle,
    payload: Value,
    position: Option<(f64, f64)>,
    size: Option<(u32, u32)>,
) -> Result<String, String> {
    let _ = position; // JS-passed coords are stale; OS cursor read used below.
    eprintln!(
        "[glyph window] glyph_spawn_session_window ENTRY — size={:?}",
        size
    );

    // Phase 1 — pick a label. Reuse the spare if one's warm; else fall back
    // to creating one fresh.
    let spare: tauri::State<SpareWindow> = app.state();
    let claimed_label: Option<String> = spare
        .0
        .lock()
        .map_err(|e| format!("spare lock poisoned: {}", e))?
        .take();
    let is_claim = claimed_label.is_some();
    let label = match claimed_label {
        Some(l) => {
            eprintln!("[glyph spare] CLAIMING pre-warmed spare {}", l);
            l
        }
        None => {
            let l = format!("session-{}", timestamp_ms());
            eprintln!("[glyph spare] no spare ready — slow path, building fresh {}", l);
            l
        }
    };

    // Phase 2 — stash the session payload so the destination window can
    // pull it in via glyph_take_pending_session.
    let pending: tauri::State<PendingSessions> = app.state();
    pending
        .0
        .lock()
        .map_err(|e| format!("pending lock poisoned: {}", e))?
        .insert(label.clone(), payload);

    // Phase 3 — get a handle to the destination window. Both paths
    // (claimed spare or fresh build) come out with the spare's 900x700
    // build-time default; Phase 3b resizes both uniformly via set_size
    // with a PhysicalSize, which is the only DPI-correct path. We
    // deliberately do NOT pass `target_size` into the builder's
    // `inner_size()` because that helper takes LOGICAL pixels — passing
    // physical values would render the window at scale^2 of the right
    // size on any >1.0x DPI monitor.
    let fallback_size = (900u32, 700u32);
    let target_size = size.unwrap_or(fallback_size);
    let new_window = if is_claim {
        match app.get_webview_window(&label) {
            Some(w) => w,
            None => {
                // Spare was supposed to be there but isn't — fall through
                // to building fresh to keep the user's tear-off working.
                eprintln!("[glyph spare] CLAIMED label {} not found — rebuilding fresh", label);
                WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
                    .title("Glyph")
                    .inner_size(900.0, 700.0)
                    .resizable(true)
                    .visible(false)
                    .build()
                    .map_err(|e| {
                        if let Ok(mut p) = pending.0.lock() {
                            p.remove(&label);
                        }
                        format!("WebviewWindowBuilder failed: {}", e)
                    })?
            }
        }
    } else {
        WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .title("Glyph")
            .inner_size(900.0, 700.0)
            .resizable(true)
            .visible(false)
            .build()
            .map_err(|e| {
                if let Ok(mut p) = pending.0.lock() {
                    p.remove(&label);
                }
                format!("WebviewWindowBuilder failed: {}", e)
            })?
    };

    // Phase 3b — uniform resize to the source window's physical inner
    // size, BEFORE show(), so the user never sees the build-time 900x700
    // intermediate state. PhysicalSize is DPI-correct on any scale.
    {
        use tauri::PhysicalSize;
        let want = PhysicalSize::new(target_size.0, target_size.1);
        if let Err(e) = new_window.set_size(want) {
            eprintln!("[glyph window] set_size failed: {}", e);
        } else {
            eprintln!(
                "[glyph window] resized to {}x{} (source-matched)",
                target_size.0, target_size.1
            );
        }
    }

    // Phase 4 — position. Pop-out fires on the source window's `dragend`
    // (mouse released outside the window), so by the time we get here
    // the cursor is at the user's release point. Anchor the window so
    // the cursor lands in the title-bar area (15 logical px in from
    // top-left) — small enough that the window still appears "right
    // where I released" but big enough that the user has a visible
    // grab handle. Then clamp to the primary monitor so a release near
    // the right or bottom edge of the screen doesn't push most of the
    // window off-screen and make it look like nothing happened.
    match app.cursor_position() {
        Ok(cursor) => {
            let scale = new_window.scale_factor().unwrap_or(1.0);
            let anchor = (15.0 * scale) as i32;
            let mut x = (cursor.x as i32) - anchor;
            let mut y = (cursor.y as i32) - anchor;
            let pre_clamp = (x, y);
            if let Ok(Some(mon)) = app.primary_monitor() {
                let mp = mon.position();
                let ms = mon.size();
                // Right/bottom clamp: don't let the window extend past
                // the monitor. .max(mp.x/y) guards the rare case where
                // target_size > monitor size — we'd rather clip the
                // bottom-right than wrap to negative coords.
                let max_x = mp.x + (ms.width as i32) - (target_size.0 as i32);
                let max_y = mp.y + (ms.height as i32) - (target_size.1 as i32);
                x = x.clamp(mp.x, max_x.max(mp.x));
                y = y.clamp(mp.y, max_y.max(mp.y));
            }
            let pos = PhysicalPosition::new(x, y);
            eprintln!(
                "[glyph window] positioning at release — cursor=({:.0},{:.0}) anchor={} pre_clamp={:?} final={:?}",
                cursor.x, cursor.y, anchor, pre_clamp, pos
            );
            if let Err(e) = new_window.set_position(pos) {
                eprintln!("[glyph window] set_position failed: {}", e);
            }
        }
        Err(e) => {
            eprintln!("[glyph window] cursor_position failed: {} — using default position", e);
        }
    }

    // Phase 5 — for claimed spares, tell the running React to reload
    // its session from the pending bucket BEFORE we show the window, so
    // the user doesn't see an empty placeholder flash. The spare's React
    // mount-effect already set up a listener for glyph:reload-session.
    if is_claim {
        if let Err(e) = new_window.emit("glyph:reload-session", &label) {
            eprintln!("[glyph spare] emit reload-session failed: {}", e);
        }
    }

    // Phase 6 — show and focus.
    if let Err(e) = new_window.show() {
        eprintln!("[glyph window] show failed: {}", e);
    }
    if let Err(e) = new_window.set_focus() {
        eprintln!("[glyph window] set_focus failed: {}", e);
    }

    // Phase 6b — follow-cursor loop. Drives the Chrome/Firefox/Edge-
    // style tab-tear-off feel where the new window tracks the still-
    // held cursor until the user releases the mouse. We can't use
    // start_dragging() during the source's HTML5 DoDragDrop (cursor
    // is OS-captured), so we manually call set_position at 60Hz and
    // exit on Win32 GetAsyncKeyState reporting LBUTTON up.
    //
    // 100ms grace period before checking the button — the JS-side
    // pipeline (poll fires → IPC → spawn → set_size → show → loop
    // start) typically takes 30-80ms, and on the very first tick
    // GetAsyncKeyState can occasionally report "up" while the OS is
    // still tearing down the source's drag state. Waiting 100ms
    // before listening avoids a false-positive exit before the user
    // even sees a single follow frame.
    //
    // Windows-only — VK_LBUTTON polling needs Win32. Other platforms
    // get release-spawn behavior from Phase 4 (window already at
    // cursor's dragend position).
    #[cfg(windows)]
    {
        let follow_window = new_window.clone();
        let follow_app = app.clone();
        let follow_label = label.clone();
        let follow_target = target_size;
        tokio::spawn(async move {
            use std::time::{Duration, Instant};
            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
                GetAsyncKeyState, VK_LBUTTON,
            };
            let started = Instant::now();
            let grace = Duration::from_millis(100);
            let max = Duration::from_secs(10);
            let mut ticks: u64 = 0;
            eprintln!("[glyph window follow] {} — loop started", follow_label);
            loop {
                if started.elapsed() > grace {
                    // High bit (0x8000) set while the button is down.
                    let state = unsafe { GetAsyncKeyState(VK_LBUTTON as i32) };
                    if (state as u16) & 0x8000 == 0 {
                        eprintln!(
                            "[glyph window follow] {} — button released after {} ticks, stopping",
                            follow_label, ticks
                        );
                        break;
                    }
                }
                if started.elapsed() > max {
                    eprintln!(
                        "[glyph window follow] {} — 10s timeout, stopping after {} ticks",
                        follow_label, ticks
                    );
                    break;
                }
                if let Ok(cursor) = follow_app.cursor_position() {
                    let scale = follow_window.scale_factor().unwrap_or(1.0);
                    let anchor = (15.0 * scale) as i32;
                    let mut x = (cursor.x as i32) - anchor;
                    let mut y = (cursor.y as i32) - anchor;
                    // Clamp to primary monitor so the window can't be
                    // dragged entirely off-screen by accident.
                    if let Ok(Some(mon)) = follow_app.primary_monitor() {
                        let mp = mon.position();
                        let ms = mon.size();
                        let max_x =
                            mp.x + (ms.width as i32) - (follow_target.0 as i32);
                        let max_y =
                            mp.y + (ms.height as i32) - (follow_target.1 as i32);
                        x = x.clamp(mp.x, max_x.max(mp.x));
                        y = y.clamp(mp.y, max_y.max(mp.y));
                    }
                    let _ = follow_window.set_position(PhysicalPosition::new(x, y));
                }
                ticks += 1;
                tokio::time::sleep(Duration::from_millis(16)).await;
            }
        });
    }

    // Register a window-destroyed listener so when the user closes this
    // popped-out window, its per-window state file gets cleaned up. The
    // main window is never registered here so state.json always sticks
    // around. We use the label captured in this closure rather than
    // querying the window at destroy time — the window handle is gone
    // by then.
    let cleanup_app = app.clone();
    let cleanup_label = label.clone();
    new_window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if cleanup_label == "main" {
                return;
            }
            match state_file_path_for(&cleanup_app, &cleanup_label) {
                Ok(path) if path.exists() => {
                    match std::fs::remove_file(&path) {
                        Ok(()) => eprintln!(
                            "[glyph spare] cleaned up state file for closed window {}",
                            cleanup_label
                        ),
                        Err(e) => eprintln!(
                            "[glyph spare] state cleanup failed for {}: {}",
                            cleanup_label, e
                        ),
                    }
                }
                _ => {}
            }
        }
    });

    // Phase 7 — warm a fresh spare async so the next tear-off is still
    // instant. Fire-and-forget; failure here doesn't affect the current
    // tear-off's user experience.
    let app_clone = app.clone();
    tokio::spawn(async move {
        if let Err(e) = warm_spare_window(&app_clone) {
            eprintln!("[glyph spare] replacement warm failed: {}", e);
        }
    });

    Ok(label)
}

// Called once by a freshly-spawned window to retrieve the session it was
// opened with. Subsequent calls return None — the slot is single-use.
#[tauri::command]
async fn glyph_take_pending_session(
    app: AppHandle,
    label: String,
) -> Result<Option<Value>, String> {
    let pending: tauri::State<PendingSessions> = app.state();
    let val = pending
        .0
        .lock()
        .map_err(|e| format!("pending lock poisoned: {}", e))?
        .remove(&label);
    Ok(val)
}

// Workspace persistence. Stored as a plain UTF-8 file so it is independent of
// the sessions blob and survives schema changes there.
//
// Per-window keyed by webview label (matches `state_file_path_for`). The "main"
// window keeps `workspace.txt` so the upgrade is lossless — popped-out and
// spawned windows used to read the same shared file on mount (the "every
// window inherits whatever was last picked anywhere" bug); they now get their
// own file and start fresh until first pick.
fn workspace_file_path_for(
    app: &tauri::AppHandle,
    label: &str,
) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    if label == "main" {
        dir.push("workspace.txt");
    } else {
        // Same label sanitization as state_file_path_for — labels are
        // generated server-side but belt-and-suspenders against any future
        // caller passing path-traversal segments.
        let safe: String = label
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        dir.push(format!("workspace-{}.txt", safe));
    }
    Ok(dir)
}

#[tauri::command]
async fn load_workspace(webview: tauri::WebviewWindow) -> Result<Option<String>, String> {
    let label = webview.label().to_string();
    let path = workspace_file_path_for(webview.app_handle(), &label)?;
    if !path.exists() {
        return Ok(None);
    }
    let s = std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))?;
    let trimmed = s.trim().to_string();
    if trimmed.is_empty() {
        return Ok(None);
    }
    // Don't return a stale path that no longer exists on disk.
    if !std::path::Path::new(&trimmed).is_dir() {
        return Ok(None);
    }
    Ok(Some(trimmed))
}

#[tauri::command]
async fn save_workspace(webview: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let label = webview.label().to_string();
    let file = workspace_file_path_for(webview.app_handle(), &label)?;
    let mut tmp = file.clone();
    tmp.set_extension("txt.tmp");
    std::fs::write(&tmp, &path).map_err(|e| format!("write failed: {}", e))?;
    std::fs::rename(&tmp, &file).map_err(|e| format!("rename failed: {}", e))?;
    log::info!("[glyph workspace] save label={} path={}", label, path);
    Ok(())
}

// Open the OS file manager. If `select` is true and the path is a file, the
// file is highlighted inside its parent folder (Windows: `explorer /select,`,
// macOS: `open -R`). Otherwise the directory itself is opened.
#[tauri::command]
async fn reveal_in_file_manager(path: String, select: bool) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("path does not exist: {}", path));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer.exe");
        if select && p.is_file() {
            // `explorer.exe /select,<path>` highlights a file inside its
            // parent. Rust's standard `arg()` would wrap the whole token in
            // quotes (`"/select,C:\foo"`) which explorer mis-parses and
            // silently opens Documents instead. Use `raw_arg` and quote ONLY
            // the path so it becomes `/select,"C:\foo"`.
            cmd.raw_arg(format!("/select,\"{}\"", path));
        } else {
            cmd.raw_arg(format!("\"{}\"", path));
        }
        // explorer.exe returns a non-zero exit code even on success; ignore it.
        let _ = cmd.spawn().map_err(|e| format!("explorer failed: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if select && p.is_file() {
            cmd.arg("-R").arg(&path);
        } else {
            cmd.arg(&path);
        }
        cmd.spawn().map_err(|e| format!("open failed: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // xdg-open doesn't have a select-and-highlight equivalent; fall back to
        // opening the parent directory.
        let target = if select && p.is_file() {
            p.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| p.to_path_buf())
        } else {
            p.to_path_buf()
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {}", e))?;
        Ok(())
    }
}

// Open a path with the OS's default application — equivalent to double-clicking
// it in the native file manager. Text files open in the default editor, images
// in the image viewer, etc.
#[tauri::command]
async fn open_with_default_app(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("path does not exist: {}", path));
    }

    #[cfg(target_os = "windows")]
    {
        // `cmd /c start "" "<path>"` — the empty quoted string is the title
        // argument that `start` requires, otherwise the path is mis-parsed as
        // the title. Detached so the spawned app doesn't tie its lifetime to
        // Glyph.
        std::process::Command::new("cmd")
            .args(["/c", "start", "", &path])
            .spawn()
            .map_err(|e| format!("start failed: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("open failed: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {}", e))?;
        Ok(())
    }
}

#[derive(Serialize, Clone)]
struct FsEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[tauri::command]
async fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))
}

// Lightweight pre-flight for the in-app markdown reader so we can refuse
// to slurp huge files into a String. The reader calls this first; if
// `size` exceeds the user's configured cap or `is_file` is false, it
// shows a fallback state without invoking `read_file`. Returning a
// struct (not three separate calls) keeps a single IPC round-trip on
// the click path. Plan: _plans/2026-05-27-md-reader-overlay.md.
#[derive(Serialize, Clone)]
struct FileStat {
    exists: bool,
    is_file: bool,
    size: u64,
}

#[tauri::command]
async fn stat_file(path: String) -> Result<FileStat, String> {
    let p = std::path::Path::new(&path);
    log::info!("[md-reader stat] path={}", path);
    match std::fs::metadata(p) {
        Ok(m) => {
            log::info!(
                "[md-reader stat] ok exists=true is_file={} size={}",
                m.is_file(),
                m.len()
            );
            Ok(FileStat {
                exists: true,
                is_file: m.is_file(),
                size: m.len(),
            })
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::warn!(
                "[md-reader stat] not-found path={} (verify the file exists at this exact path; \
                 check parent directories, casing, and whether the cwd is what you expect)",
                path
            );
            Ok(FileStat {
                exists: false,
                is_file: false,
                size: 0,
            })
        }
        Err(e) => {
            log::warn!("[md-reader stat] failed path={} kind={:?} err={}", path, e.kind(), e);
            Err(format!("stat failed ({:?}): {}", e.kind(), e))
        }
    }
}

#[tauri::command]
async fn write_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| format!("write failed: {}", e))
}

#[tauri::command]
async fn delete_path(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("Path doesn't exist: {}", path));
    }
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| format!("delete dir failed: {}", e))?;
    } else {
        std::fs::remove_file(p).map_err(|e| format!("delete failed: {}", e))?;
    }
    Ok(())
}

// Move a file/folder into our app-local trash dir. Used by the "Delete" context
// menu so the user can Undo. Returns the absolute path of the trashed copy.
#[tauri::command]
async fn move_to_trash(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("Path doesn't exist: {}", path));
    }
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    dir.push("trash");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir trash failed: {}", e))?;
    let name = p
        .file_name()
        .ok_or_else(|| "Invalid path".to_string())?
        .to_string_lossy()
        .to_string();
    dir.push(format!("{}-{}", timestamp_ms(), name));
    std::fs::rename(&p, &dir).map_err(|e| format!("trash move failed: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

// Given a desired destination path, return a path that doesn't already exist.
// If the original is free, returns it unchanged. Otherwise appends " (1)",
// " (2)", etc. to the file stem to find a free slot. Used by the paste / move
// flows to avoid overwriting existing files.
#[tauri::command]
async fn unique_destination(path: String) -> Result<String, String> {
    let target = std::path::PathBuf::from(&path);
    if !target.exists() {
        return Ok(path);
    }
    let parent = target.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let stem = target
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = target
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    for i in 1..10_000 {
        let candidate = parent.join(format!("{} ({}){}", stem, i, ext));
        if !candidate.exists() {
            return Ok(candidate.to_string_lossy().to_string());
        }
    }
    Err("Could not find a unique destination after 10000 attempts".to_string())
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("mkdir failed: {}", e))?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            std::fs::copy(&src_path, &dst_path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn copy_path(source: String, destination: String) -> Result<(), String> {
    let src = std::path::PathBuf::from(&source);
    let dst = std::path::PathBuf::from(&destination);
    if !src.exists() {
        return Err(format!("Source doesn't exist: {}", source));
    }
    if dst.exists() {
        return Err(format!("Destination already exists: {}", destination));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    if src.is_dir() {
        copy_dir_recursive(&src, &dst)?;
    } else {
        std::fs::copy(&src, &dst).map_err(|e| format!("copy failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn rename_path(old_path: String, new_path: String) -> Result<(), String> {
    if std::path::Path::new(&new_path).exists() {
        return Err(format!("Destination already exists: {}", new_path));
    }
    if let Some(parent) = std::path::Path::new(&new_path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    std::fs::rename(&old_path, &new_path).map_err(|e| format!("rename failed: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn create_folder(path: String) -> Result<(), String> {
    if std::path::Path::new(&path).exists() {
        return Err(format!("Folder already exists: {}", path));
    }
    std::fs::create_dir_all(&path).map_err(|e| format!("create folder failed: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn create_file(path: String) -> Result<(), String> {
    // Refuse to overwrite an existing file — caller should call write_file
    // explicitly if that's the intent.
    if std::path::Path::new(&path).exists() {
        return Err(format!("File already exists: {}", path));
    }
    // Ensure parent dir exists.
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    std::fs::write(&path, "").map_err(|e| format!("create failed: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn get_cwd() -> Result<String, String> {
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_directory(path: String) -> Result<Vec<FsEntry>, String> {
    let p = std::path::PathBuf::from(&path);
    let read = std::fs::read_dir(&p).map_err(|e| format!("read_dir failed: {}", e))?;
    let mut entries: Vec<FsEntry> = Vec::new();
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // Skip dot-files and heavy build/dep dirs by default. We can add a
        // user-toggleable "show hidden" later.
        if name.starts_with('.') {
            continue;
        }
        if matches!(
            name.as_str(),
            "node_modules" | "target" | "dist" | "build" | ".next" | ".turbo"
        ) {
            continue;
        }
        let is_dir = entry
            .file_type()
            .map(|t| t.is_dir())
            .unwrap_or(false);
        entries.push(FsEntry {
            name,
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
        });
    }
    // Folders first, then files; both alphabetical (case-insensitive).
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(entries)
}

// Save a file dropped via HTML5 drag-drop (we receive bytes + original name)
// into the attachments dir. Used because, with `dragDropEnabled: false`, we lose
// absolute paths for OS drops — we save the bytes and reference our copy.
#[tauri::command]
async fn save_dropped_file(
    app: tauri::AppHandle,
    name: String,
    data: Vec<u8>,
) -> Result<String, String> {
    let mut dir = attachments_dir(&app)?;
    dir.push(format!("{}-{}", timestamp_ms(), name));
    std::fs::write(&dir, &data).map_err(|e| format!("write failed: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
async fn copy_attachment(app: tauri::AppHandle, source: String) -> Result<String, String> {
    let src = std::path::PathBuf::from(&source);
    let name = src
        .file_name()
        .ok_or_else(|| "Invalid file name".to_string())?
        .to_string_lossy()
        .to_string();
    let mut dst = attachments_dir(&app)?;
    dst.push(format!("{}-{}", timestamp_ms(), name));
    std::fs::copy(&src, &dst).map_err(|e| format!("copy failed: {}", e))?;
    Ok(dst.to_string_lossy().to_string())
}

#[tauri::command]
async fn cancel_session(app: AppHandle, session_uid: String) -> Result<(), String> {
    let handle_opt = {
        let registry: tauri::State<ChildRegistry> = app.state();
        let mut map = registry.0.lock().unwrap();
        map.remove(&session_uid)
    };
    if let Some(mut handle) = handle_opt {
        let _ = handle.child.start_kill();
        // Tell the frontend explicitly so it can flip isStreaming even if no result
        // message arrives (kill terminates the CLI before it emits a result).
        let _ = app.emit(
            "sdk:cancelled",
            ErrorPayload {
                session_uid,
                message: "Cancelled by user".to_string(),
            },
        );
    }
    Ok(())
}

// Phase 1.5: fulfill an in-flight permission request from the MCP bridge.
// The HTTP MCP server emits `glyph:permission_request` with a request_id;
// the React side renders UI, the user picks an answer, and the frontend
// invokes this command with {behavior, updatedInput?, message?}. We look up
// the oneshot sender by request_id and send the decision through it,
// unblocking the HTTP handler that was awaiting it.
//
// For AskUserQuestion specifically, the natural mapping is:
//   behavior: "deny"   (claude can't actually "run" AskUserQuestion in --print)
//   message:  "User has answered your questions: \"Q\"=\"A\", ..."
// The deny+message path is how claude's permission semantics convey a
// user-controlled outcome back to the model: the model sees a denial with
// the message inline and continues from there. For tools the user
// explicitly allows, behavior:"allow" + optional updatedInput is the path.
#[tauri::command]
async fn glyph_respond_permission(
    app: AppHandle,
    request_id: String,
    behavior: String,
    updated_input: Option<Value>,
    message: Option<String>,
) -> Result<(), String> {
    let pending: tauri::State<McpPendingRequests> = app.state();
    let tx_opt = {
        let mut map = pending.0.lock().unwrap();
        map.remove(&request_id)
    };
    match tx_opt {
        Some(tx) => {
            let has_updated_input = updated_input.is_some();
            let has_message = message.is_some();
            let mut decision = serde_json::json!({ "behavior": behavior });
            if let Some(u) = updated_input {
                decision["updatedInput"] = u;
            }
            if let Some(m) = message {
                decision["message"] = Value::String(m);
            }
            // Audit-trail log (rule 13): every permission decision is logged
            // with the actual behavior so a denied-vs-allowed call is
            // distinguishable from logs alone. Never logs `updated_input` or
            // `message` contents (may contain user prose / tool args).
            log::info!(
                "[mcp permission] respond request_id={} behavior={} has_updated_input={} has_message={}",
                request_id,
                behavior,
                has_updated_input,
                has_message
            );
            let _ = tx.send(decision);
            Ok(())
        }
        None => {
            log::warn!(
                "[mcp permission] no pending request for id={}",
                request_id
            );
            Err(format!("no pending request {}", request_id))
        }
    }
}

// _plans/2026-06-22-stale-permission-requests.md follow-up.
//
// When the user cancels a session mid-permission-flow (e.g. claude is
// awaiting an AskUserQuestion answer and the user hits Cancel), the
// claude child gets `start_kill`'d in cancel_session above — but the
// matching `McpPendingRequests` entries are not touched. Pre-fix
// behavior: clicking Send on the now-orphaned card called
// glyph_respond_permission, which found the entry, did
// `let _ = tx.send(decision)` (silently Err because the receiver had
// been dropped when the HTTP request future was cancelled), and
// returned Ok. The user saw a "sent" card while claude was already
// dead — exactly the kind of silent-success state principle 12 says
// to avoid.
//
// This command lets the React side explicitly drain pending entries
// belonging to a cancelled (or otherwise finalised) turn. Dropping
// the senders is the entire effect — the matching HTTP handler
// futures are already dropped on claude's death, so there is no
// remote side to notify. Returns the count of entries actually
// removed (useful for logs / tests).
//
// Auth: same as glyph_respond_permission — invoked only from the
// React UI inside the Tauri webview, no remote callers.
#[tauri::command]
async fn glyph_drain_permissions(
    app: AppHandle,
    request_ids: Vec<String>,
) -> Result<u32, String> {
    if request_ids.is_empty() {
        return Ok(0);
    }
    let pending: tauri::State<McpPendingRequests> = app.state();
    let removed = drain_pending_requests(&pending, &request_ids)?;
    log::info!(
        "[mcp permission] drain requested={} removed={}",
        request_ids.len(),
        removed
    );
    Ok(removed)
}

// Inner removal so the unit tests can exercise the lock-and-strip
// without spinning up a Tauri AppHandle.
fn drain_pending_requests(
    pending: &McpPendingRequests,
    request_ids: &[String],
) -> Result<u32, String> {
    let mut map = pending
        .0
        .lock()
        .map_err(|e| format!("pending map poisoned: {}", e))?;
    let mut removed: u32 = 0;
    for id in request_ids {
        if map.remove(id).is_some() {
            removed += 1;
        }
    }
    Ok(removed)
}

// _plans/2026-05-27-todos-mcp-only.md PR-C. Push the React-owned
// todo list for a session into the Rust mirror. The mirror is read
// by start_session (per-turn live-state injection) and by the
// `glyph_todo_list` MCP tool. Total-replace per call - empty `items`
// effectively clears the mirror for that session.
//
// Why a separate command and not piggy-backing on save_sessions:
// the mirror needs to be fresh between turns, not at the 200ms
// save_sessions debounce cadence. Coupling them would make the
// per-turn injection lag the user's manual edits.
#[tauri::command]
async fn glyph_mirror_todos(
    app: AppHandle,
    session_uid: String,
    items: Vec<mcp::MirroredTodo>,
) -> Result<(), String> {
    let mirror: tauri::State<mcp::TodoMirror> = app.state();
    let count = items.len();
    {
        let mut map = mirror.0.lock().unwrap();
        if items.is_empty() {
            map.remove(&session_uid);
        } else {
            map.insert(session_uid.clone(), items);
        }
    }
    log::info!(
        "[todo mirror] update session_uid={} count={}",
        session_uid,
        count
    );
    Ok(())
}

// Phase 1: send a tool_result back to claude mid-session, closing the loop
// for harness tools like AskUserQuestion / ExitPlanMode that pause the model
// until the host responds. The content is whatever the specific tool's contract
// expects (see _plans/2026-05-20-stream-json-observed-contract.md):
//   - AskUserQuestion → human-readable summary string
//   - TodoWrite       → fixed boilerplate ack string
//   - ExitPlanMode    → success string + next-spawn permission-mode update
//   - Stuck-session   → is_error:true with a "user aborted" message
//
// The frontend builds the content string and passes it whole; this command's
// only job is to wrap it in the stream-json input envelope and push the line
// into the stdin-writer task that's already alive on that session.
#[tauri::command]
async fn send_tool_result(
    app: AppHandle,
    session_uid: String,
    tool_use_id: String,
    content: String,
    is_error: Option<bool>,
) -> Result<(), String> {
    let envelope = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": [{
                "type": "tool_result",
                "tool_use_id": tool_use_id,
                "content": content,
                "is_error": is_error.unwrap_or(false),
            }],
        },
        "parent_tool_use_id": Value::Null,
    });
    let line = envelope.to_string();
    let tx_opt = {
        let registry: tauri::State<ChildRegistry> = app.state();
        let map = registry.0.lock().unwrap();
        map.get(&session_uid).map(|h| h.stdin_tx.clone())
    };
    match tx_opt {
        Some(tx) => {
            log::info!(
                "[stream stdin] send_tool_result session={} tool_use_id={} bytes={}",
                session_uid,
                tool_use_id,
                line.len()
            );
            tx.send(line).map_err(|e| {
                let _ = app.emit(
                    "sdk:error",
                    ErrorPayload {
                        session_uid: session_uid.clone(),
                        message: format!("Failed to send tool_result: {}", e),
                    },
                );
                format!("stdin channel closed: {}", e)
            })
        }
        None => Err(format!("no session {}", session_uid)),
    }
}

// Mirror of the JSON `claude auth status` emits. camelCase on both sides so
// the same struct round-trips: Deserialize reads claude's stdout, Serialize
// hands it to the frontend without renaming.
//
// `#[serde(default)]` + `Default` derive lets the struct deserialize even if
// some fields are absent — when the user is logged out, claude may emit just
// `{"loggedIn": false}` without the other keys.
#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct AuthStatus {
    logged_in: bool,
    auth_method: Option<String>,
    api_provider: Option<String>,
    email: Option<String>,
    org_id: Option<String>,
    org_name: Option<String>,
    subscription_type: Option<String>,
}

// Read `window.rememberWindowState` from glyph-settings.json BEFORE the
// tauri::Builder is constructed. `tauri_plugin_window_state::Builder`
// reads its `with_denylist` at register time and uses it inside the
// window-creation hook, which fires before `setup` runs — so we can't
// use the AppHandle-based `glyph_settings_path` here. Path resolution
// matches Tauri 2's `app_local_data_dir` for our bundle identifier
// `dev.glyph.app` per-OS. Falls back to `true` (DEFAULT_WINDOW value)
// on any I/O / parse error so a freshly-installed Glyph keeps the
// historical "remember" behavior by default. 256 KB read cap is
// belt-and-braces against a corrupt-on-disk file blowing memory; the
// real file is < 4 KB.
fn read_remember_window_state_at_boot() -> bool {
    const IDENTIFIER: &str = "dev.glyph.app";
    const FILENAME: &str = "glyph-settings.json";
    const MAX_BYTES: u64 = 256 * 1024;
    const DEFAULT_REMEMBER: bool = true;

    let root: Option<std::path::PathBuf> = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| {
            let mut p = std::path::PathBuf::from(h);
            p.push("Library");
            p.push("Application Support");
            p
        })
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| {
                    let mut p = std::path::PathBuf::from(h);
                    p.push(".local");
                    p.push("share");
                    p
                })
            })
    };
    let Some(mut path) = root else {
        eprintln!(
            "[glyph window-state boot] no data-dir env var found - defaulting remember=true"
        );
        return DEFAULT_REMEMBER;
    };
    path.push(IDENTIFIER);
    path.push(FILENAME);
    if !path.exists() {
        eprintln!(
            "[glyph window-state boot] no settings file at {} - defaulting remember=true",
            path.display()
        );
        return DEFAULT_REMEMBER;
    }
    match std::fs::metadata(&path) {
        Ok(m) if m.len() > MAX_BYTES => {
            eprintln!(
                "[glyph window-state boot] settings file too large ({} bytes) - defaulting remember=true",
                m.len()
            );
            return DEFAULT_REMEMBER;
        }
        Err(e) => {
            eprintln!(
                "[glyph window-state boot] metadata error: {} - defaulting remember=true",
                e
            );
            return DEFAULT_REMEMBER;
        }
        _ => {}
    }
    let content = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "[glyph window-state boot] read error: {} - defaulting remember=true",
                e
            );
            return DEFAULT_REMEMBER;
        }
    };
    let parsed: serde_json::Value = match serde_json::from_str(&content) {
        Ok(v) => v,
        Err(e) => {
            eprintln!(
                "[glyph window-state boot] parse error: {} - defaulting remember=true",
                e
            );
            return DEFAULT_REMEMBER;
        }
    };
    let value = parsed
        .get("window")
        .and_then(|w| w.get("rememberWindowState"))
        .and_then(|b| b.as_bool())
        .unwrap_or(DEFAULT_REMEMBER);
    eprintln!(
        "[glyph window-state boot] rememberWindowState={} (from {})",
        value,
        path.display()
    );
    value
}

// Post-restore sanity check for the main window's geometry. The
// window-state plugin's monitor check is intersect-based - a single-pixel
// overlap with any monitor counts as "valid", and the saved size is
// applied unconditionally even when it exceeds the current primary
// monitor. Both are silent failure modes that result in an invisible
// or unreachable window after a monitor unplug, dock change, or
// resolution drop (e.g. 4K → 1080p). Recover by:
//   1. Requiring the window's top-center grab point to lie inside SOME
//      monitor — that's the spot the user would drag to reposition.
//   2. Requiring width AND height to fit within the primary monitor.
// If either check fails we recenter on the primary monitor and clamp to
// 90% of its size, then leave the (good) geometry to be saved by the
// plugin on next close. No-op on the happy path (multi-monitor users
// with the same layout as last session pay zero cost).
fn ensure_main_window_reachable(win: &tauri::WebviewWindow) {
    use tauri::PhysicalSize;

    let monitors = match win.available_monitors() {
        Ok(m) => m,
        Err(e) => {
            eprintln!(
                "[glyph window-state] sanity check: available_monitors failed: {}",
                e
            );
            return;
        }
    };
    if monitors.is_empty() {
        eprintln!("[glyph window-state] sanity check: no monitors reported - skipping");
        return;
    }
    let primary = match win.primary_monitor() {
        Ok(Some(m)) => m,
        _ => {
            eprintln!(
                "[glyph window-state] sanity check: no primary monitor - skipping (cannot safely recenter)"
            );
            return;
        }
    };
    let win_pos = match win.outer_position() {
        Ok(p) => p,
        Err(e) => {
            eprintln!(
                "[glyph window-state] sanity check: outer_position failed: {}",
                e
            );
            return;
        }
    };
    let win_size = match win.outer_size() {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "[glyph window-state] sanity check: outer_size failed: {}",
                e
            );
            return;
        }
    };

    // Grab point: ~16px below the top edge, horizontally centered. That's
    // where a title-bar-style drag handle would sit. If it lands inside any
    // monitor, the user can recover by dragging - otherwise the window is
    // unreachable.
    let grab_x = win_pos.x + (win_size.width as i32) / 2;
    let grab_y = win_pos.y + 16;
    let mut reachable = false;
    for m in &monitors {
        let mp = m.position();
        let ms = m.size();
        let right = mp.x + ms.width as i32;
        let bottom = mp.y + ms.height as i32;
        if grab_x >= mp.x && grab_x < right && grab_y >= mp.y && grab_y < bottom {
            reachable = true;
            break;
        }
    }

    let pm_size = primary.size();
    let pm_pos = primary.position();
    let too_big = win_size.width > pm_size.width || win_size.height > pm_size.height;

    if reachable && !too_big {
        eprintln!(
            "[glyph window-state] sanity check OK: {}x{} at ({},{}) - grab point reachable, fits primary {}x{}",
            win_size.width, win_size.height, win_pos.x, win_pos.y, pm_size.width, pm_size.height
        );
        return;
    }

    // Clamp size to 90% of primary, floor at 800x600 so we never produce
    // a useless postage-stamp window even if the user is on something
    // tiny. Cast through f64 to avoid u32 overflow on the multiply.
    let max_w = (pm_size.width as f64 * 0.9) as u32;
    let max_h = (pm_size.height as f64 * 0.9) as u32;
    let new_w = win_size.width.min(max_w).max(800);
    let new_h = win_size.height.min(max_h).max(600);
    let new_x = pm_pos.x + (pm_size.width as i32 - new_w as i32) / 2;
    let new_y = pm_pos.y + (pm_size.height as i32 - new_h as i32) / 2;

    if let Err(e) = win.set_size(PhysicalSize::new(new_w, new_h)) {
        eprintln!(
            "[glyph window-state] sanity recovery: set_size failed: {}",
            e
        );
    }
    if let Err(e) = win.set_position(PhysicalPosition::new(new_x, new_y)) {
        eprintln!(
            "[glyph window-state] sanity recovery: set_position failed: {}",
            e
        );
    }
    eprintln!(
        "[glyph window-state] sanity recovery applied: saved {}x{} at ({},{}) was reachable={}, too_big={} - recentered to {}x{} at ({},{}) on primary {}x{}",
        win_size.width,
        win_size.height,
        win_pos.x,
        win_pos.y,
        reachable,
        too_big,
        new_w,
        new_h,
        new_x,
        new_y,
        pm_size.width,
        pm_size.height
    );
}

// Glyph-level user settings (theme, focus mode, font size, etc.) persisted to
// `app_local_data_dir/glyph-settings.json`. Schema is whatever the frontend
// hands us — we store as a JSON string so Glyph can evolve the shape without
// Rust changes. Atomic write via tmp+rename keeps the file consistent if the
// app crashes mid-write.
fn glyph_settings_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app local data dir: {}", e))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create app local data dir: {}", e))?;
    dir.push("glyph-settings.json");
    Ok(dir)
}

// Synchronous bool-key reader used by start_session to gate experimental
// behavior at spawn time (Phase 3: harness.useNewPipeline). Reading the
// settings file at every spawn is fine — it's tiny, in app-local data,
// and the OS caches it. Any failure (missing file, malformed JSON, missing
// key, non-bool value) returns `default` rather than propagating an
// Err, because settings should never block a session spawn.
//
// `key_path` is a dotted path: "harness.useNewPipeline" walks {harness:{useNewPipeline:true}}.
fn read_glyph_bool_setting(
    app: &tauri::AppHandle,
    key_path: &str,
    default: bool,
) -> bool {
    let path = match glyph_settings_path(app) {
        Ok(p) => p,
        Err(_) => return default,
    };
    if !path.exists() {
        return default;
    }
    let content = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => return default,
    };
    let json: Value = match serde_json::from_str(&content) {
        Ok(j) => j,
        Err(_) => return default,
    };
    let mut current = &json;
    for segment in key_path.split('.') {
        match current.get(segment) {
            Some(next) => current = next,
            None => return default,
        }
    }
    current.as_bool().unwrap_or(default)
}

#[tauri::command]
async fn load_glyph_settings(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = glyph_settings_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let content = tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| format!("could not read {}: {}", path.display(), e))?;
    Ok(Some(content))
}

#[tauri::command]
async fn save_glyph_settings(app: tauri::AppHandle, json: String) -> Result<(), String> {
    // Direct write rather than tmp+rename. The settings file is tiny (low
    // probability of being interrupted mid-write) and recoverable (a corrupt
    // file falls back to DEFAULT_GLYPH_SETTINGS on the next load). Atomic
    // rename was racing on Windows when two saves fired concurrently (e.g.
    // React StrictMode's double-invocation in dev): both renames raced on the
    // same tmp file, the second failed with ERROR_FILE_NOT_FOUND.
    let path = glyph_settings_path(&app)?;
    tokio::fs::write(&path, json.as_bytes())
        .await
        .map_err(|e| format!("could not write {}: {}", path.display(), e))?;
    Ok(())
}

// Epoch-ms suffix for settings backups. Chosen over a chrono ISO string
// to avoid pulling a new dep just for filenames — milliseconds since
// 1970 sort lexicographically AND chronologically, which is enough for
// recovery use cases (the user typically only cares about the latest
// backup). Returns 0 on the (impossible-in-practice) case of system
// clock being before the unix epoch.
fn settings_backup_suffix() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

// Rename the current settings file to a sibling backup. Used when the
// JSON on disk fails to parse — the frontend calls this before falling
// back to DEFAULT_GLYPH_SETTINGS so the corrupted state is preserved
// for inspection. Returns the absolute path of the backup as a string
// (for logging). No-ops gracefully if the source doesn't exist.
#[tauri::command]
async fn glyph_backup_corrupt_settings(
    app: tauri::AppHandle,
) -> Result<String, String> {
    let path = glyph_settings_path(&app)?;
    if !path.exists() {
        return Ok(String::new());
    }
    let backup = path.with_file_name(format!(
        "glyph-settings.corrupt-{}.json",
        settings_backup_suffix()
    ));
    tokio::fs::rename(&path, &backup)
        .await
        .map_err(|e| format!("could not rename corrupt settings: {}", e))?;
    eprintln!(
        "[glyph settings] corrupt-file backup written to {}",
        backup.display()
    );
    Ok(backup.display().to_string())
}

// Copy the current settings file to a sibling backup before an
// incompatible schema migration. We COPY rather than rename so the
// running app still has a readable source for the in-memory upgrade —
// the frontend then writes the migrated value over the original via the
// normal save_glyph_settings path.
#[tauri::command]
async fn glyph_backup_settings_for_migration(
    app: tauri::AppHandle,
) -> Result<String, String> {
    let path = glyph_settings_path(&app)?;
    if !path.exists() {
        return Ok(String::new());
    }
    let backup = path.with_file_name(format!(
        "glyph-settings.backup-{}.json",
        settings_backup_suffix()
    ));
    tokio::fs::copy(&path, &backup)
        .await
        .map_err(|e| format!("could not copy settings for migration: {}", e))?;
    eprintln!(
        "[glyph settings] migration backup written to {}",
        backup.display()
    );
    Ok(backup.display().to_string())
}

// In-app reset (counterpart to the --reset-settings CLI flag): rename
// the current file aside so the next load resolves to defaults. Used by
// the "Reset all" button in the SettingsView. The user can still recover
// their previous config from the timestamped sibling on disk.
#[tauri::command]
async fn glyph_reset_settings_now(
    app: tauri::AppHandle,
) -> Result<String, String> {
    let path = glyph_settings_path(&app)?;
    if !path.exists() {
        return Ok(String::new());
    }
    let backup = path.with_file_name(format!(
        "glyph-settings.reset-backup-{}.json",
        settings_backup_suffix()
    ));
    tokio::fs::rename(&path, &backup)
        .await
        .map_err(|e| format!("could not rename settings on reset: {}", e))?;
    eprintln!(
        "[glyph settings] reset backup written to {}",
        backup.display()
    );
    Ok(backup.display().to_string())
}

// ───────────────────────────────────────────────────────────────────────
// User themes (PR2 of _plans/2026-05-19-custom-themes.md).
//
// Theme files live in <app_local_data_dir>/themes/<slug>.json. The TS
// side owns the slot allowlist + per-value CSS.supports gate; this Rust
// side enforces the perimeter checks that prevent the basic attacks:
//
//   - Slug pattern: ^[a-z][a-z0-9-]{1,59}$ blocks path traversal,
//     hidden files, weird characters, and absurd lengths. This is the
//     load-bearing safety check - reject before we ever PathBuf::push.
//   - File size cap: 16 KiB. Theme JSON is ~3 KB at the upper bound
//     (44 slots * ~25 bytes + metadata + JSON overhead); the cap leaves
//     plenty of headroom for description text but blocks pathological
//     inputs that would slow down parse / send time.
//   - JSON parse: we parse to serde_json::Value to validate it's
//     well-formed JSON before persisting. Schema-level validation
//     (required slots, value patterns) happens in TS so the failure
//     point is closest to the editor UI.
//
// We deliberately do NOT validate the slot set or value patterns in Rust.
// Reasons: (1) the slot list is owned by TS and changes when SLOT_KEYS
// grows, and duplicating it here would create drift; (2) malformed
// content still produces a renderable error in the TS load path; (3)
// keeping Rust's surface narrow makes future audits easier.
// ───────────────────────────────────────────────────────────────────────

// Validate the slug against the strict pattern. Returns true only for
// safe-to-use filenames. Defense-in-depth: this is checked BEFORE the
// PathBuf::push, so a malicious slug can never produce a path outside
// <themes_dir>/<slug>.json.
fn is_valid_user_theme_slug(slug: &str) -> bool {
    let len = slug.len();
    if !(2..=60).contains(&len) {
        return false;
    }
    let bytes = slug.as_bytes();
    // First char must be ASCII lowercase letter.
    if !(b'a'..=b'z').contains(&bytes[0]) {
        return false;
    }
    // Remaining chars: ASCII lowercase letter, digit, or hyphen.
    for &b in &bytes[1..] {
        let ok = matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-');
        if !ok {
            return false;
        }
    }
    true
}

// Per-theme file size cap. Theme JSON is ~3KB in practice; 16KB leaves
// headroom for descriptions + future slot growth without enabling DoS.
const USER_THEME_MAX_BYTES: usize = 16 * 1024;

fn glyph_user_themes_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app local data dir: {}", e))?;
    dir.push("themes");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create themes dir: {}", e))?;
    Ok(dir)
}

fn glyph_user_theme_path(
    app: &tauri::AppHandle,
    slug: &str,
) -> Result<std::path::PathBuf, String> {
    if !is_valid_user_theme_slug(slug) {
        return Err(format!("invalid theme slug: {:?}", slug));
    }
    let mut path = glyph_user_themes_dir(app)?;
    path.push(format!("{}.json", slug));
    Ok(path)
}

// List the slugs of every user theme on disk. Slug = filename without
// the .json suffix. Slugs that fail the pattern check are skipped (and
// logged) - they can't have been written by us, so they're orphans from
// manual edits or an old version.
#[tauri::command]
async fn glyph_list_user_themes(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = glyph_user_themes_dir(&app)?;
    let mut entries = tokio::fs::read_dir(&dir)
        .await
        .map_err(|e| format!("could not read themes dir: {}", e))?;
    let mut slugs: Vec<String> = Vec::new();
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("themes dir iteration failed: {}", e))?
    {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !name.ends_with(".json") {
            continue;
        }
        let slug = &name[..name.len() - 5];
        if !is_valid_user_theme_slug(slug) {
            eprintln!(
                "[glyph themes] skipping orphan file {:?} (invalid slug)",
                name
            );
            continue;
        }
        slugs.push(slug.to_string());
    }
    slugs.sort();
    Ok(slugs)
}

// Load a single user theme as raw JSON. Returns the file content
// verbatim so the TS side parses and applies its own schema validation.
// Enforces the size cap and slug pattern.
#[tauri::command]
async fn glyph_load_user_theme(
    app: tauri::AppHandle,
    slug: String,
) -> Result<String, String> {
    let path = glyph_user_theme_path(&app, &slug)?;
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("could not stat {}: {}", path.display(), e))?;
    if metadata.len() as usize > USER_THEME_MAX_BYTES {
        return Err(format!(
            "theme file exceeds {} byte cap: {} bytes",
            USER_THEME_MAX_BYTES,
            metadata.len()
        ));
    }
    let content = tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| format!("could not read {}: {}", path.display(), e))?;
    Ok(content)
}

// Save a user theme. Parses the JSON to validate well-formedness before
// writing - a parse failure aborts the save and leaves any existing
// file untouched. Size cap enforced on the INCOMING json, not the path
// (the file might not exist yet on first save).
#[tauri::command]
async fn glyph_save_user_theme(
    app: tauri::AppHandle,
    slug: String,
    json: String,
) -> Result<(), String> {
    if json.len() > USER_THEME_MAX_BYTES {
        return Err(format!(
            "theme JSON exceeds {} byte cap: {} bytes",
            USER_THEME_MAX_BYTES,
            json.len()
        ));
    }
    // Well-formedness check. Schema validation happens in TS; here we
    // only care that it parses as JSON so the file is readable later.
    let _parsed: Value = serde_json::from_str(&json)
        .map_err(|e| format!("theme JSON failed to parse: {}", e))?;
    let path = glyph_user_theme_path(&app, &slug)?;
    tokio::fs::write(&path, json.as_bytes())
        .await
        .map_err(|e| format!("could not write {}: {}", path.display(), e))?;
    eprintln!("[glyph themes] saved user theme {:?}", slug);
    Ok(())
}

// Delete a user theme. No backup is taken (theme files are small, easy
// to recreate). Returns Ok with `false` if the file didn't exist
// (idempotent delete), `true` if it was removed.
#[tauri::command]
async fn glyph_delete_user_theme(
    app: tauri::AppHandle,
    slug: String,
) -> Result<bool, String> {
    let path = glyph_user_theme_path(&app, &slug)?;
    if !path.exists() {
        return Ok(false);
    }
    tokio::fs::remove_file(&path)
        .await
        .map_err(|e| format!("could not delete {}: {}", path.display(), e))?;
    eprintln!("[glyph themes] deleted user theme {:?}", slug);
    Ok(true)
}

// PR3 of _plans/2026-05-19-custom-themes.md: file-dialog import/export.
//
// Unlike the slug-scoped CRUD above, these two commands operate on an
// ARBITRARY path the user picked via Tauri's plugin-dialog (save / open).
// We trust the path is what the user wants (the dialog is the consent
// gate) but still enforce the 16 KiB size cap on both directions:
//
//   - Export: cap on the OUTGOING JSON. Stops a malformed payload from
//     the TS side from writing a giant blob.
//   - Import: cap on the INCOMING file size before read. A 1 GB file
//     dropped into the open dialog returns Err fast without loading
//     into memory.
//
// We deliberately do NOT validate the JSON shape here - parseUserTheme
// on the TS side is the schema gate, same as glyph_save_user_theme.
// Keeping the Rust surface narrow (size cap + file IO only) makes the
// security review one-pager simpler.

#[tauri::command]
async fn glyph_export_user_theme(path: String, json: String) -> Result<(), String> {
    if json.len() > USER_THEME_MAX_BYTES {
        return Err(format!(
            "theme JSON exceeds {} byte cap: {} bytes",
            USER_THEME_MAX_BYTES,
            json.len()
        ));
    }
    let target = std::path::PathBuf::from(&path);
    // Defense in depth: refuse to write to a path that doesn't end in
    // .json. The dialog's filter already steers users there but a
    // determined caller could still pass anything. .json + size cap
    // together keep the blast radius narrow.
    let lower = target
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    if lower.as_deref() != Some("json") {
        return Err(format!(
            "theme export path must end in .json: {}",
            target.display()
        ));
    }
    tokio::fs::write(&target, json.as_bytes())
        .await
        .map_err(|e| format!("could not write {}: {}", target.display(), e))?;
    eprintln!("[glyph themes] exported to {}", target.display());
    Ok(())
}

#[tauri::command]
async fn glyph_import_user_theme(path: String) -> Result<String, String> {
    let source = std::path::PathBuf::from(&path);
    let metadata = tokio::fs::metadata(&source)
        .await
        .map_err(|e| format!("could not stat {}: {}", source.display(), e))?;
    if metadata.len() as usize > USER_THEME_MAX_BYTES {
        return Err(format!(
            "theme file exceeds {} byte cap: {} bytes",
            USER_THEME_MAX_BYTES,
            metadata.len()
        ));
    }
    let content = tokio::fs::read_to_string(&source)
        .await
        .map_err(|e| format!("could not read {}: {}", source.display(), e))?;
    eprintln!("[glyph themes] imported from {}", source.display());
    Ok(content)
}

// Phase 2.5 "chat-prompt" backend: spawns claude in --print text mode with a
// single prompt, captures stdout, returns it. Used by Glyph-native command
// modals (e.g. /init) that need claude to do an intelligent task in the
// background and want the response as plain text. Not streaming — the caller
// awaits completion. Errors surface as the Result's Err arm.
//
// Pattern: claude is the engine, Glyph composes the prompt + presents the
// result in its own UI. No file side-effects performed here; the caller
// writes whatever output it wants via `write_file` so the same primitive
// works for any one-shot claude-driven command.
#[tauri::command]
async fn glyph_oneshot_prompt(
    app: AppHandle,
    prompt: String,
    cwd: Option<String>,
    model: Option<String>,
    // Phase 0.5 PR4: same per-account routing seam as start_session.
    // Oneshot prompts are used for auto-title generation and similar
    // server-side derivations of a session — they should bill the
    // same account the session is bound to.
    account_id: Option<String>,
) -> Result<String, String> {
    // Phase 0.3 step 2: isolated auth dir applies here too — oneshot
    // prompts run under Glyph's credential, not the global terminal one.
    // PR4: honor explicit account_id when supplied, default otherwise.
    let mut cmd = match account_id.as_deref() {
        Some(id) if !id.is_empty() => glyph_claude_command_for(&app, id)?,
        _ => glyph_claude_command(&app)?,
    };
    cmd.arg("--print")
        .arg("--output-format")
        .arg("text")
        .arg("--no-session-persistence");
    // User-memory injection (see start_session for the rationale and
    // _plans/2026-05-24-global-claude-md-loading.md). Oneshot prompts
    // are used for auto-title generation and similar internal flows;
    // the user's standing CLAUDE.md rules apply to them too.
    let oneshot_load_user_memory =
        read_glyph_bool_setting(&app, "harness.loadUserMemory", true);
    if oneshot_load_user_memory {
        if let Some(mem) = user_memory::load_user_memory_prompt(&app) {
            log::info!("[oneshot spawn] user-memory injected bytes={}", mem.len());
            cmd.arg("--append-system-prompt").arg(&mem);
        }
    } else {
        log::info!(
            "[oneshot spawn] user-memory skipped (setting harness.loadUserMemory=false)"
        );
    }
    if let Some(c) = cwd.as_deref() {
        if !c.is_empty() {
            cmd.current_dir(c);
        }
    }
    if let Some(m) = model.as_deref() {
        if !m.is_empty() {
            cmd.arg("--model").arg(m);
        }
    }
    cmd.arg(&prompt);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("failed to spawn claude: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "claude exited with code {:?}: {}",
            output.status.code(),
            stderr.trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

// _plans/2026-05-24-fork-session-handoff.md Phase 1a. Generates an AI-
// written briefing of a previous claude session so the frontend can
// open a NEW session pre-seeded with the summary (the "Fork (briefing)"
// action on each /resume picker row). Distinct from claude's native
// --fork-session, which inherits FULL context — see start_session's
// fork_session param for that path.
//
// Implementation mirrors glyph_oneshot_prompt above: --print + text
// output, account-scoped via glyph_claude_command_for, --no-session-
// persistence so the summary spawn doesn't litter ~/.claude/sessions/.
// The single new piece is --resume <source>, which makes claude load
// the source session's full context before running the prompt.
//
// Timeout is wall-clock via tokio::time::timeout; on expiry we drop
// the future and surface a clear error. The actual claude child is
// reaped by Tokio's Drop impl on Command — we don't need to kill()
// explicitly here because the parent process exiting is enough on
// Windows (cf. the longer story in start_session's writer task).
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ForkSummaryResult {
    briefing: String,
    duration_ms: u64,
    model_used: Option<String>,
}

#[tauri::command]
async fn glyph_fork_session_summary(
    app: AppHandle,
    source_claude_session_id: String,
    source_account_id: Option<String>,
    prompt_template: String,
    model_override: Option<String>,
    cwd: Option<String>,
    timeout_seconds: Option<u64>,
) -> Result<ForkSummaryResult, String> {
    let short_sid = source_claude_session_id
        .get(..8)
        .unwrap_or(&source_claude_session_id)
        .to_string();
    let timeout_secs = timeout_seconds.unwrap_or(60).clamp(5, 600);
    let started = Instant::now();

    log::info!(
        "[fork] summary start source_session_id={} account={:?} model={:?} timeout={}s prompt_chars={}",
        short_sid,
        source_account_id,
        model_override,
        timeout_secs,
        prompt_template.len()
    );

    let mut cmd = match source_account_id.as_deref() {
        Some(id) if !id.is_empty() => glyph_claude_command_for(&app, id)?,
        _ => glyph_claude_command(&app)?,
    };

    cmd.arg("--print")
        .arg("--output-format")
        .arg("text")
        .arg("--no-session-persistence")
        .arg("--resume")
        .arg(&source_claude_session_id);

    // User-memory injection (see start_session for the rationale and
    // _plans/2026-05-24-global-claude-md-loading.md). The briefing
    // generator runs against the user's resumed session, so the
    // user's standing CLAUDE.md rules apply here too.
    let fork_load_user_memory =
        read_glyph_bool_setting(&app, "harness.loadUserMemory", true);
    if fork_load_user_memory {
        if let Some(mem) = user_memory::load_user_memory_prompt(&app) {
            log::info!("[fork spawn] user-memory injected bytes={}", mem.len());
            cmd.arg("--append-system-prompt").arg(&mem);
        }
    } else {
        log::info!(
            "[fork spawn] user-memory skipped (setting harness.loadUserMemory=false)"
        );
    }

    if let Some(c) = cwd.as_deref() {
        if !c.is_empty() {
            cmd.current_dir(c);
        }
    }

    if let Some(m) = model_override.as_deref() {
        if !m.is_empty() {
            cmd.arg("--model").arg(m);
        }
    }

    // Match glyph_oneshot_prompt's positional-arg pattern. Stdin is
    // available but unnecessary here — the prompt is plain text the
    // frontend composed, no @-paths or backslash hazards.
    cmd.arg(&prompt_template);

    let output_result =
        tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output()).await;

    let output = match output_result {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            log::warn!(
                "[fork] summary spawn failed source_session_id={} error={}",
                short_sid,
                e
            );
            return Err(format!("failed to spawn claude: {}", e));
        }
        Err(_) => {
            log::warn!(
                "[fork] summary timeout source_session_id={} after_ms={}",
                short_sid,
                started.elapsed().as_millis()
            );
            return Err(format!(
                "summary generation exceeded {}s timeout",
                timeout_secs
            ));
        }
    };

    let duration_ms = started.elapsed().as_millis() as u64;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr_truncated: String = stderr.chars().take(500).collect();
        log::warn!(
            "[fork] summary failed source_session_id={} exit_code={:?} stderr={}",
            short_sid,
            output.status.code(),
            stderr_truncated
        );
        return Err(format!(
            "claude exited with code {:?}: {}",
            output.status.code(),
            stderr.trim()
        ));
    }

    let briefing = String::from_utf8_lossy(&output.stdout).trim().to_string();

    log::info!(
        "[fork] summary done source_session_id={} duration_ms={} stdout_bytes={}",
        short_sid,
        duration_ms,
        briefing.len()
    );

    Ok(ForkSummaryResult {
        briefing,
        duration_ms,
        model_used: model_override,
    })
}

// List every session metadata file under ~/.claude/sessions/. Used by
// /resume Option A — surfaces sessions claude knows about (including ones
// that started in a terminal outside Glyph), which complements Option C
// (Glyph-archived sessions).
//
// Schema verified 2026-05-15 against Yoav's machine: each file is named
// by pid (e.g. 10152.json) and contains a single JSON object with
// `sessionId`, `cwd`, `startedAt`, `pid`, `version`, `kind`, `entrypoint`.
// We don't read the conversation history here (~/.claude/history.jsonl)
// because parsing 41 KB of JSONL just to derive a preview line per session
// is heavier than the value — we'd rather return fast metadata and let
// the picker show "claude session" with no preview than block on parsing.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ClaudeSessionMeta {
    session_id: Option<String>,
    cwd: Option<String>,
    started_at: Option<i64>,
    pid: Option<i64>,
    version: Option<String>,
    kind: Option<String>,
    entrypoint: Option<String>,
    // The file we read. Useful for debugging / opening directly later.
    source_path: String,
}

#[tauri::command]
async fn glyph_list_claude_sessions(
    app: tauri::AppHandle,
) -> Result<Vec<ClaudeSessionMeta>, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|e| format!("no home dir: {}", e))?;
    let sessions_dir = home.join(".claude").join("sessions");
    if !sessions_dir.exists() {
        // No sessions directory means the user hasn't run claude yet.
        // Empty result, not an error — the picker shows the right empty
        // state instead of a scary message.
        return Ok(Vec::new());
    }
    let read = std::fs::read_dir(&sessions_dir)
        .map_err(|e| format!("read_dir failed: {}", e))?;
    let mut out: Vec<ClaudeSessionMeta> = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        // Only consider *.json files. Anything else is foreign content
        // (cache subdirs, etc.) that we won't parse to avoid spurious
        // errors.
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let content = match std::fs::read_to_string(&path) {
            Ok(s) => s,
            Err(_) => continue, // skip unreadable files
        };
        let parsed: Value = match serde_json::from_str(&content) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let mut meta = ClaudeSessionMeta {
            source_path: path.to_string_lossy().to_string(),
            ..Default::default()
        };
        meta.session_id = parsed
            .get("sessionId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        meta.cwd = parsed
            .get("cwd")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        meta.started_at = parsed.get("startedAt").and_then(|v| v.as_i64());
        meta.pid = parsed.get("pid").and_then(|v| v.as_i64());
        meta.version = parsed
            .get("version")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        meta.kind = parsed
            .get("kind")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        meta.entrypoint = parsed
            .get("entrypoint")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        // Skip entries with no sessionId — they're not resumable.
        if meta.session_id.is_some() {
            out.push(meta);
        }
    }
    // Sort by startedAt descending so the most recent session comes first.
    out.sort_by(|a, b| b.started_at.unwrap_or(0).cmp(&a.started_at.unwrap_or(0)));
    Ok(out)
}

// Resolve and return the absolute path to the current user's `~/.claude/`
// directory. Verified 2026-05-15: claude stores its config under this
// dotfile on Windows too (not %APPDATA%) — settings.json, skills/,
// plugins/, sessions/, history.jsonl all live here. Frontend filesystem-
// editor commands (/config, /skills-editor, /plugin) prepend this to
// their target paths before passing to read_file / write_file / etc.
//
// Security (rule 13): we only return the joined .claude path, NOT a
// caller-controlled path. The frontend may concatenate its own relative
// segments client-side; existing read_file / write_file already accept
// arbitrary paths so additional traversal checks here would not gain us
// anything — the trust boundary is the Tauri invoke surface itself.
#[tauri::command]
async fn glyph_claude_home(app: tauri::AppHandle) -> Result<String, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|e| format!("no home dir: {}", e))?;
    let claude = home.join(".claude");
    if !claude.exists() {
        return Err(format!(
            "~/.claude/ not found at {} — is claude installed?",
            claude.display()
        ));
    }
    Ok(claude.to_string_lossy().to_string())
}

// _plans/2026-05-28-skills-palette-section.md — discovery for the
// slash-command palette. The init payload that claude streams over
// SDK ships skill *names* but no descriptions, and it misses every
// user-installed skill on first session boot. We scan the filesystem
// directly so the palette has descriptions and a "user" vs
// "plugin:<name>" badge to render. Bundled skills (those shipped
// inside the claude CLI itself) are NOT scanned here — they don't
// live under ~/.claude/.
//
// Layout (verified 2026-05-28 against a real install):
//   ~/.claude/skills/<name>/SKILL.md                       user skills
//   ~/.claude/plugins/installed_plugins.json               plugin manifest
//   ~/.claude/plugins/cache/<mp>/<plugin>/<ver>/skills/    plugin skills
//
// The plugin manifest is authoritative: a plugin may have multiple
// versions in the cache, and walking the cache directly would
// surface stale installs.
//
// Security (rule 13): read-only filesystem under the user's own
// ~/.claude. No caller-controlled paths cross the IPC boundary,
// symlinks at any layer are rejected (no canonicalize anywhere so
// a symlink farm cannot escape the scoped tree), skill / plugin
// segment names are validated against a strict charset before
// being used to construct slash command values, and description
// strings are stripped of control characters and capped at 200
// glyphs before being returned to the renderer.
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum SkillSource {
    User,
    Plugin { plugin: String },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct InstalledSkill {
    // Canonical palette value. For user skills this is the bare
    // folder name (e.g. "llm-council"). For plugin skills it's
    // "<plugin>:<skill>" (e.g. "vercel:ai-sdk"). The frontend uses
    // this as both the dispatched slash command and the dedup key.
    name: String,
    description: String,
    source: SkillSource,
    // Absolute path to the SKILL.md file we read. The Skills launcher
    // modal uses this for the secondary "edit md" affordance so a
    // user can jump straight to the source from the launcher row.
    skill_md_path: String,
}

const MAX_SKILL_DESCRIPTION_LEN: usize = 200;

// Tiny YAML frontmatter reader scoped to the SKILL.md format. We
// pull `name` and `description` only — everything else (priority,
// nested docs:, sitemap:) is ignored. Handles plain scalars,
// double-/single-quoted scalars, and folded (`>`) / literal (`|`)
// block scalars where continuation lines are indented. Anything
// fancier (anchors, tags, sequences, nested maps) is out of scope:
// SKILL.md's two fields never use them. Pulling in serde_yaml for
// two strings would be overkill.
fn parse_skill_frontmatter(content: &str) -> (Option<String>, Option<String>) {
    // Strip UTF-8 BOM if present.
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let lines: Vec<&str> = content.lines().collect();
    if lines.is_empty() || lines[0].trim() != "---" {
        return (None, None);
    }
    let mut name: Option<String> = None;
    let mut description: Option<String> = None;
    let mut i = 1usize;
    while i < lines.len() {
        let line = lines[i];
        if line.trim() == "---" {
            break;
        }
        // Only inspect top-level keys (no leading whitespace). This
        // is what skips nested `metadata:` children like `priority:`
        // and `docs:` that some plugin skills carry.
        let leading_ws = line
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .count();
        if leading_ws > 0 {
            i += 1;
            continue;
        }
        let colon = match line.find(':') {
            Some(idx) => idx,
            None => {
                i += 1;
                continue;
            }
        };
        let key = line[..colon].trim();
        let rest = line[colon + 1..].trim();

        // Skip every key except the two we care about. Avoids
        // pulling junk into memory for big SKILL.md files.
        if key != "name" && key != "description" {
            i += 1;
            continue;
        }

        let (value, consumed) =
            if rest == ">" || rest == ">-" || rest == "|" || rest == "|-" {
                // Block scalar: collect continuation lines that are
                // indented under the key. `>` folds newlines to spaces;
                // `|` preserves them. First non-indented non-empty line
                // ends the block.
                let join = if rest.starts_with('>') { " " } else { "\n" };
                let mut buf = String::new();
                let mut j = i + 1;
                while j < lines.len() {
                    let cont = lines[j];
                    if cont.trim() == "---" {
                        break;
                    }
                    let starts_indented =
                        cont.starts_with(' ') || cont.starts_with('\t');
                    if !starts_indented && !cont.trim().is_empty() {
                        break;
                    }
                    if !starts_indented && cont.trim().is_empty() {
                        // Blank line inside a block scalar — preserve
                        // as a paragraph break for `|`, fold as space
                        // for `>`. Cheap approximation.
                        if !buf.is_empty() {
                            buf.push_str(join);
                        }
                        j += 1;
                        continue;
                    }
                    let trimmed = cont.trim_start();
                    if !buf.is_empty() {
                        buf.push_str(join);
                    }
                    buf.push_str(trimmed);
                    j += 1;
                }
                (buf, j - i)
            } else {
                // Plain scalar. Strip matching outer quotes.
                let v = rest
                    .strip_prefix('"')
                    .and_then(|s| s.strip_suffix('"'))
                    .or_else(|| {
                        rest.strip_prefix('\'').and_then(|s| s.strip_suffix('\''))
                    })
                    .unwrap_or(rest)
                    .to_string();
                (v, 1)
            };

        if key == "name" && name.is_none() {
            name = Some(value);
        } else if key == "description" && description.is_none() {
            description = Some(value);
        }
        i += consumed;
    }
    (name, description)
}

fn is_valid_skill_segment(s: &str) -> bool {
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    let mut chars = s.chars();
    let first = match chars.next() {
        Some(c) => c,
        None => return false,
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    s.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn truncate_description(s: &str) -> String {
    // Strip control characters (except space) and collapse runs of
    // whitespace into a single space. Mainly defensive: a malformed
    // SKILL.md with a megabyte description cannot bloat the IPC
    // payload or the palette row.
    let cleaned: String = s
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.chars().count() <= MAX_SKILL_DESCRIPTION_LEN {
        cleaned
    } else {
        let truncated: String = cleaned
            .chars()
            .take(MAX_SKILL_DESCRIPTION_LEN)
            .collect();
        format!("{}…", truncated)
    }
}

// Read one skill folder. Returns the validated name (preferring the
// frontmatter `name` over the folder name when present) and the
// cleaned description. None means "skip this folder silently" — the
// caller logs the reason.
fn read_skill_folder(
    dir: &std::path::Path,
) -> Option<(String, String, String, String)> {
    // Reject symlinked skill folders. No canonicalize: that would
    // resolve the symlink and let it escape the scope guard the
    // caller already enforced.
    let meta = std::fs::symlink_metadata(dir).ok()?;
    if meta.file_type().is_symlink() {
        return None;
    }
    let skill_md = dir.join("SKILL.md");
    let skill_meta = std::fs::symlink_metadata(&skill_md).ok()?;
    if skill_meta.file_type().is_symlink() || !skill_meta.is_file() {
        return None;
    }
    let content = std::fs::read_to_string(&skill_md).ok()?;
    let (parsed_name, parsed_desc) = parse_skill_frontmatter(&content);
    let folder_name = dir.file_name()?.to_string_lossy().to_string();
    let raw_name = parsed_name.unwrap_or_else(|| folder_name.clone());
    if !is_valid_skill_segment(&raw_name) {
        return None;
    }
    let description = truncate_description(&parsed_desc.unwrap_or_default());
    let skill_md_path = skill_md.to_string_lossy().to_string();
    Some((raw_name, description, folder_name, skill_md_path))
}

fn scan_user_skills_dir(
    skills_dir: &std::path::Path,
    out: &mut Vec<InstalledSkill>,
    seen: &mut std::collections::HashSet<String>,
) {
    let read = match std::fs::read_dir(skills_dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    for entry in read.flatten() {
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !file_type.is_dir() {
            continue;
        }
        let folder_name = entry.file_name().to_string_lossy().to_string();
        if folder_name.starts_with('.') {
            continue;
        }
        match read_skill_folder(&path) {
            Some((name, description, _folder, skill_md_path)) => {
                if seen.contains(&name) {
                    log::warn!(
                        "[glyph skills scan] duplicate user skill name={} skipped path={:?}",
                        name,
                        path
                    );
                    continue;
                }
                seen.insert(name.clone());
                out.push(InstalledSkill {
                    name,
                    description,
                    source: SkillSource::User,
                    skill_md_path,
                });
            }
            None => {
                log::warn!(
                    "[glyph skills scan] could not parse user skill path={:?}",
                    path
                );
            }
        }
    }
}

// Walk the plugin manifest at ~/.claude/plugins/installed_plugins.json
// and scan each active install's `skills/` subdirectory. Keys in the
// manifest are "<plugin>@<marketplace>"; we use the segment before `@`
// as the plugin id (which is also the namespace prefix Anthropic uses
// for plugin slash commands, e.g. `vercel:deploy`).
fn scan_plugin_skills_via_manifest(
    plugins_dir: &std::path::Path,
    out: &mut Vec<InstalledSkill>,
    seen: &mut std::collections::HashSet<String>,
) {
    let manifest_path = plugins_dir.join("installed_plugins.json");
    let raw = match std::fs::read_to_string(&manifest_path) {
        Ok(s) => s,
        Err(_) => return,
    };
    let manifest: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(e) => {
            log::warn!(
                "[glyph skills scan] could not parse plugin manifest at {:?}: {}",
                manifest_path,
                e
            );
            return;
        }
    };
    let plugins = match manifest.get("plugins").and_then(|v| v.as_object()) {
        Some(m) => m,
        None => return,
    };
    for (key, entries) in plugins {
        let plugin_id = key.split('@').next().unwrap_or("").to_string();
        if !is_valid_skill_segment(&plugin_id) {
            log::warn!(
                "[glyph skills scan] invalid plugin id in manifest key={} skipped",
                key
            );
            continue;
        }
        let arr = match entries.as_array() {
            Some(a) => a,
            None => continue,
        };
        for entry in arr {
            let install_path = match entry.get("installPath").and_then(|v| v.as_str()) {
                Some(s) => std::path::PathBuf::from(s),
                None => continue,
            };
            let skills_subdir = install_path.join("skills");
            if !skills_subdir.exists() {
                continue;
            }
            let read = match std::fs::read_dir(&skills_subdir) {
                Ok(r) => r,
                Err(_) => continue,
            };
            for sub in read.flatten() {
                let sub_path = sub.path();
                let sub_type = match sub.file_type() {
                    Ok(t) => t,
                    Err(_) => continue,
                };
                if !sub_type.is_dir() {
                    continue;
                }
                let folder_name = sub.file_name().to_string_lossy().to_string();
                if folder_name.starts_with('.') {
                    continue;
                }
                match read_skill_folder(&sub_path) {
                    Some((bare_name, description, _folder, skill_md_path)) => {
                        let qualified = format!("{}:{}", plugin_id, bare_name);
                        if seen.contains(&qualified) {
                            log::warn!(
                                "[glyph skills scan] duplicate plugin skill name={} skipped",
                                qualified
                            );
                            continue;
                        }
                        seen.insert(qualified.clone());
                        out.push(InstalledSkill {
                            name: qualified,
                            description,
                            source: SkillSource::Plugin {
                                plugin: plugin_id.clone(),
                            },
                            skill_md_path,
                        });
                    }
                    None => {
                        log::warn!(
                            "[glyph skills scan] could not parse plugin skill path={:?}",
                            sub_path
                        );
                    }
                }
            }
        }
    }
}

#[tauri::command]
async fn glyph_list_installed_skills(
    app: tauri::AppHandle,
) -> Result<Vec<InstalledSkill>, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|e| format!("no home dir: {}", e))?;
    let claude_dir = home.join(".claude");
    log::info!("[glyph skills scan] start dir={:?}", claude_dir);
    let mut out: Vec<InstalledSkill> = Vec::new();
    let mut seen: std::collections::HashSet<String> =
        std::collections::HashSet::new();
    // ~/.claude/ may not exist on a fresh machine that has never run
    // claude. Treat that as "empty result", not a hard error — the
    // palette should still work with bundled skills only.
    if claude_dir.exists() {
        scan_user_skills_dir(&claude_dir.join("skills"), &mut out, &mut seen);
        scan_plugin_skills_via_manifest(
            &claude_dir.join("plugins"),
            &mut out,
            &mut seen,
        );
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    let user_count = out
        .iter()
        .filter(|s| matches!(s.source, SkillSource::User))
        .count();
    let plugin_count = out
        .iter()
        .filter(|s| matches!(s.source, SkillSource::Plugin { .. }))
        .count();
    log::info!(
        "[glyph skills scan] done user={} plugin={} total={}",
        user_count,
        plugin_count,
        out.len()
    );
    Ok(out)
}

// Open a remote URL in the user's default browser. Used by the
// external-shortcut slash commands (/upgrade, /privacy-settings, /desktop,
// /mobile, etc.) — these are pure navigation actions that delegate to the
// OS rather than rendering anything inside Glyph.
//
// Security (CLAUDE.md rule 13): we strictly validate the scheme to refuse
// anything other than https/http. Glyph never crafts these URLs from
// user-supplied text — they come from a hard-coded constant table in the
// frontend — but defense in depth: a future bug that feeds an attacker
// path into here should not be able to launch arbitrary protocol handlers
// (e.g. `file://`, `javascript:`, `cmd://`).
#[tauri::command]
async fn glyph_open_url(url: String) -> Result<(), String> {
    let scheme_ok = url.starts_with("https://") || url.starts_with("http://");
    if !scheme_ok {
        return Err(format!(
            "refused to open URL with non-http(s) scheme: {}",
            url.chars().take(40).collect::<String>()
        ));
    }

    #[cfg(target_os = "windows")]
    {
        // `cmd /c start "" "<url>"` — same pattern as open_with_default_app,
        // empty quoted title arg required so the URL isn't mis-parsed as
        // the window title.
        std::process::Command::new("cmd")
            .args(["/c", "start", "", &url])
            .spawn()
            .map_err(|e| format!("start failed: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("open failed: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {}", e))?;
        Ok(())
    }
}

// Git branch listing for /branch. Returns every local + remote branch the
// workspace knows about plus which one is currently checked out. We use
// `git branch -a --format=...` (porcelain-ish) instead of parsing the
// human-readable `git branch` output: it gives us stable field separation
// so a branch with whitespace can't poison the parse.
//
// Fields requested:
//   %(refname:short)       — short ref name (e.g. main, origin/main)
//   %(HEAD)                — '*' if this is HEAD, ' ' otherwise
//   %(upstream:short)      — upstream tracking branch, if any
//   %(committerdate:iso)   — last commit date for sorting / display
//
// We split on a tab between fields so spaces inside any field don't
// confuse the parser.
#[derive(Serialize, Clone)]
struct GitBranch {
    name: String,
    is_current: bool,
    is_remote: bool,
    upstream: Option<String>,
    last_commit_date: String,
}

#[derive(Serialize, Clone)]
struct GitBranchesResult {
    branches: Vec<GitBranch>,
    current: Option<String>,
}

#[tauri::command]
async fn glyph_git_branches(cwd: Option<String>) -> Result<GitBranchesResult, String> {
    let workdir = cwd.unwrap_or_default();
    if workdir.is_empty() {
        return Err("No workspace selected — pick one in the status bar first.".to_string());
    }
    let format = "%(refname:short)\t%(HEAD)\t%(upstream:short)\t%(committerdate:iso)";
    let output = Command::new("git")
        .current_dir(&workdir)
        .arg("branch")
        .arg("-a")
        .arg("--format")
        .arg(format)
        .output()
        .await
        .map_err(|e| format!("Failed to spawn `git`: {} (is git on PATH?)", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "git branch failed (exit {:?}): {}",
            output.status.code(),
            stderr.trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut branches: Vec<GitBranch> = Vec::new();
    let mut current: Option<String> = None;
    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.is_empty() {
            continue;
        }
        let name = parts[0].to_string();
        // The "*" comes through as "*" for the HEAD branch and "" otherwise.
        let is_current = parts.get(1).map(|s| s.trim() == "*").unwrap_or(false);
        let upstream = parts
            .get(2)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let last_commit_date = parts
            .get(3)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let is_remote = name.starts_with("remotes/") || name.contains('/');
        if is_current {
            current = Some(name.clone());
        }
        branches.push(GitBranch {
            name,
            is_current,
            is_remote,
            upstream,
            last_commit_date,
        });
    }
    Ok(GitBranchesResult { branches, current })
}

// Switch the workspace to a given branch. Used by /branch when the user
// picks a branch from the list. Returns the same `GitDiffResult`-style
// shape so the frontend can render a Pattern B card with the checkout's
// stdout/stderr (interesting: git checkout prints "Switched to branch X"
// or any conflict warnings to stderr).
#[tauri::command]
async fn glyph_git_checkout(cwd: Option<String>, branch: String) -> Result<GitDiffResult, String> {
    let workdir = cwd.unwrap_or_default();
    if workdir.is_empty() {
        return Err("No workspace selected — pick one in the status bar first.".to_string());
    }
    if branch.trim().is_empty() {
        return Err("Empty branch name.".to_string());
    }
    let output = Command::new("git")
        .current_dir(&workdir)
        .arg("checkout")
        .arg(&branch)
        .output()
        .await
        .map_err(|e| format!("Failed to spawn `git`: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let exit_code = output.status.code().unwrap_or(-1);
    Ok(GitDiffResult {
        stdout,
        stderr,
        exit_code,
        command: format!("git checkout {}", branch),
    })
}

// Cheap "what branch am I on?" lookup for the statusline. Cheaper than
// glyph_git_branches (single git invocation, no parsing) so the polling
// loop that drives the statusline doesn't pay the full branch-list cost
// every few seconds.
//
// Returns:
//   Ok(Some(branch_name))   — on a named branch
//   Ok(Some("HEAD"))         — detached HEAD (git symbolic-ref exits 128 in
//                              that case, so we fall back to `rev-parse`)
//   Ok(None)                 — workdir is not a git repo (we don't want to
//                              spam an error notice for non-git workspaces;
//                              the statusline just hides the segment)
//   Err(msg)                 — git not on PATH or other unexpected failure
#[tauri::command]
async fn glyph_git_current_branch(cwd: Option<String>) -> Result<Option<String>, String> {
    let workdir = cwd.unwrap_or_default();
    if workdir.is_empty() {
        return Ok(None);
    }
    // Fast path: symbolic-ref --short HEAD prints just the branch name and
    // exits 0 when HEAD points at a ref. Exits 128 on detached HEAD or
    // outside a repo — we distinguish via the rev-parse probe below.
    let symref = Command::new("git")
        .current_dir(&workdir)
        .arg("symbolic-ref")
        .arg("--short")
        .arg("--quiet")
        .arg("HEAD")
        .output()
        .await
        .map_err(|e| format!("Failed to spawn `git`: {}", e))?;
    if symref.status.success() {
        let name = String::from_utf8_lossy(&symref.stdout).trim().to_string();
        if !name.is_empty() {
            return Ok(Some(name));
        }
    }
    // Detached HEAD or non-repo: probe with rev-parse --is-inside-work-tree.
    let probe = Command::new("git")
        .current_dir(&workdir)
        .arg("rev-parse")
        .arg("--is-inside-work-tree")
        .output()
        .await
        .map_err(|e| format!("Failed to spawn `git`: {}", e))?;
    if !probe.status.success() {
        return Ok(None); // not a git repo — statusline hides the segment
    }
    // Inside a repo but detached: surface the short SHA so the user at
    // least sees they're not on a branch.
    let sha = Command::new("git")
        .current_dir(&workdir)
        .arg("rev-parse")
        .arg("--short")
        .arg("HEAD")
        .output()
        .await
        .map_err(|e| format!("Failed to spawn `git`: {}", e))?;
    if sha.status.success() {
        let short = String::from_utf8_lossy(&sha.stdout).trim().to_string();
        if !short.is_empty() {
            return Ok(Some(format!("({})", short)));
        }
    }
    Ok(None)
}

// Workspace file lister for the `@`-typeahead picker. Walks the workspace
// recursively returning every regular file (not directories) as an
// absolute path. Honours a small built-in skip list so common build / VCS
// directories don't blow up the result for big repos.
//
// We deliberately don't shell out to `git ls-files` (would miss untracked
// files the user just created) nor parse .gitignore (one more parser to
// maintain, and the noise wins are concentrated in a handful of well-
// known directory names which the skip list already covers). The trade-
// off is that a user with a build/ folder full of MB of artefacts will
// still see them in the picker — but they can fuzzy-filter past them in
// a couple of keystrokes.
//
// Capped at MAX entries so huge monorepos don't OOM the renderer. The
// frontend shows a "+N more" indicator when the cap is hit.
const WORKSPACE_FILES_MAX: usize = 10_000;
const WORKSPACE_FILES_SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".idea",
    ".vscode",
    ".DS_Store",
];

#[derive(Serialize, Clone)]
struct WorkspaceFilesResult {
    files: Vec<String>,
    truncated: bool,
    total: usize,
}

#[tauri::command]
async fn glyph_list_workspace_files(
    cwd: Option<String>,
    extra_dirs: Option<Vec<String>>,
) -> Result<WorkspaceFilesResult, String> {
    let workdir = cwd.unwrap_or_default();
    if workdir.is_empty() {
        return Err("No workspace selected — pick one in the status bar first.".to_string());
    }
    let mut out: Vec<String> = Vec::new();
    let mut truncated = false;
    let mut total: usize = 0;
    let roots: Vec<std::path::PathBuf> = std::iter::once(std::path::PathBuf::from(&workdir))
        .chain(
            extra_dirs
                .unwrap_or_default()
                .into_iter()
                .map(std::path::PathBuf::from),
        )
        .collect();
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        // Iterative DFS so we never blow the call stack on deep trees.
        let mut stack: Vec<std::path::PathBuf> = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            let entries = match std::fs::read_dir(&dir) {
                Ok(e) => e,
                Err(_) => continue, // permission denied, broken symlink, etc. — skip silently
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = match path.file_name().and_then(|n| n.to_str()) {
                    Some(n) => n,
                    None => continue,
                };
                let ft = match entry.file_type() {
                    Ok(t) => t,
                    Err(_) => continue,
                };
                if ft.is_dir() {
                    if WORKSPACE_FILES_SKIP_DIRS.contains(&name) {
                        continue;
                    }
                    stack.push(path);
                } else if ft.is_file() {
                    total += 1;
                    if out.len() >= WORKSPACE_FILES_MAX {
                        truncated = true;
                        continue;
                    }
                    if let Some(s) = path.to_str() {
                        out.push(s.to_string());
                    }
                }
            }
        }
    }
    eprintln!(
        "[glyph workspace-files] listed cwd={} files={} truncated={}",
        workdir,
        out.len(),
        truncated
    );
    Ok(WorkspaceFilesResult {
        files: out,
        truncated,
        total,
    })
}

// Phase 2.5 "system-call" backend (Pattern B): wrap a local CLI in a
// strict, parsed invocation so Glyph can render the result in its own UI
// instead of dropping the user into a terminal. /diff is the reference
// implementation — we spawn `git diff [args...]` in the workspace cwd,
// capture stdout, and hand it back to the renderer. The frontend turns
// the stdout into a Pattern B "result card" message in the chat.
//
// Argument splitting: we accept a single `args` string (whatever the user
// typed after `/diff `) and split on whitespace. This is intentionally
// simple — `/diff main` and `/diff --stat HEAD` both work. We do NOT
// pass the string through a shell, so no quoting / escaping concerns.
#[derive(Serialize, Clone)]
struct GitDiffResult {
    stdout: String,
    stderr: String,
    exit_code: i32,
    command: String,
}

#[tauri::command]
async fn glyph_git_diff(cwd: Option<String>, args: String) -> Result<GitDiffResult, String> {
    let workdir = cwd.unwrap_or_default();
    if workdir.is_empty() {
        return Err("No workspace selected — pick one in the status bar first.".to_string());
    }
    let parts: Vec<&str> = args.split_whitespace().collect();
    let mut cmd = Command::new("git");
    cmd.current_dir(&workdir);
    cmd.arg("diff");
    for p in &parts {
        cmd.arg(p);
    }
    let output = cmd.output().await.map_err(|e| {
        format!(
            "Failed to spawn `git`: {} (is git on PATH? workspace={})",
            e, workdir
        )
    })?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let exit_code = output.status.code().unwrap_or(-1);
    let command_str = format!("git diff {}", parts.join(" ")).trim().to_string();
    Ok(GitDiffResult {
        stdout,
        stderr,
        exit_code,
        command: command_str,
    })
}

// Shell execution backend for the chat composer's `!` prefix. Phase 2.5
// "system call" backend feeding a Pattern B result card (ShellBubble) on the
// frontend. Runs the command in the workspace cwd via the platform default
// shell (cmd /C on Windows, sh -c on Unix) so users get pipes, redirects, &&,
// heredocs, etc. without us reimplementing a parser.
//
// Hardening:
//   - 30s wall-clock timeout. tokio::time::timeout drops the future on
//     expiry which drops the Child and reaps it.
//   - 256 KiB cap per stream, keeping the TAIL (errors typically live at
//     the bottom of a failing-build log, and reconstructing the tail of a
//     truncated head is impossible; reconstructing the head of a truncated
//     tail by re-running the command is at least a user option).
//   - workspace cwd required; we never inherit Glyph's own process cwd
//     because that's the Tauri install dir, not the user's project.
//
// Output flows back as a single struct that the frontend renders as a
// ShellBubble in the chat. The frontend's fireSend then prepends queued
// (un-consumed, opted-in) outputs onto the user's next claude prompt so
// claude has the shell context without us burning a synthetic API turn.
#[derive(Serialize, Clone)]
struct ShellRunResult {
    stdout: String,
    stderr: String,
    exit_code: i32,
    duration_ms: u128,
    timed_out: bool,
    command: String,
    truncated_stdout: bool,
    truncated_stderr: bool,
}

const SHELL_TIMEOUT_SECS: u64 = 30;
const SHELL_MAX_OUTPUT_BYTES: usize = 256 * 1024;

#[tauri::command]
async fn glyph_run_shell(
    cwd: Option<String>,
    command: String,
) -> Result<ShellRunResult, String> {
    let workdir = cwd.unwrap_or_default();
    if workdir.is_empty() {
        return Err("No workspace selected — pick one in the status bar first.".to_string());
    }
    let trimmed = command.trim().to_string();
    if trimmed.is_empty() {
        return Err("Empty shell command.".to_string());
    }
    eprintln!(
        "[glyph shell] spawn cwd={} command_len={}",
        workdir,
        trimmed.len()
    );
    let started = Instant::now();
    let mut cmd = if cfg!(target_os = "windows") {
        let mut c = Command::new("cmd");
        c.arg("/C").arg(&trimmed);
        c
    } else {
        let mut c = Command::new("sh");
        c.arg("-c").arg(&trimmed);
        c
    };
    cmd.current_dir(&workdir);
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let timeout = Duration::from_secs(SHELL_TIMEOUT_SECS);
    let (stdout_raw, stderr_raw, exit_code, timed_out) =
        match tokio::time::timeout(timeout, cmd.output()).await {
            Ok(Ok(out)) => (
                out.stdout,
                out.stderr,
                out.status.code().unwrap_or(-1),
                false,
            ),
            Ok(Err(e)) => {
                eprintln!("[glyph shell] spawn failed: {}", e);
                return Err(format!("Failed to spawn shell: {} (cwd={})", e, workdir));
            }
            Err(_) => {
                eprintln!(
                    "[glyph shell] timed out after {}s (cwd={})",
                    SHELL_TIMEOUT_SECS, workdir
                );
                (
                    Vec::new(),
                    format!(
                        "(killed: command exceeded {}s timeout)",
                        SHELL_TIMEOUT_SECS
                    )
                    .into_bytes(),
                    -1,
                    true,
                )
            }
        };
    let (stdout, truncated_stdout) = clip_tail_utf8(&stdout_raw, SHELL_MAX_OUTPUT_BYTES);
    let (stderr, truncated_stderr) = clip_tail_utf8(&stderr_raw, SHELL_MAX_OUTPUT_BYTES);
    let elapsed_ms = started.elapsed().as_millis();
    eprintln!(
        "[glyph shell] done exit={} duration_ms={} stdout_len={} stderr_len={} timed_out={}",
        exit_code,
        elapsed_ms,
        stdout.len(),
        stderr.len(),
        timed_out
    );
    Ok(ShellRunResult {
        stdout,
        stderr,
        exit_code,
        duration_ms: elapsed_ms,
        timed_out,
        command: trimmed,
        truncated_stdout,
        truncated_stderr,
    })
}

// Lossy UTF-8 conversion with a hard byte cap. Keeps the TAIL when the input
// exceeds the cap — error messages typically live at the bottom of a long
// failing-command output. Slicing a UTF-8 byte stream mid-multibyte produces
// a U+FFFD replacement, which is ugly and confuses claude; we step forward
// to the next code-point boundary before slicing.
fn clip_tail_utf8(raw: &[u8], cap: usize) -> (String, bool) {
    if raw.len() <= cap {
        return (String::from_utf8_lossy(raw).into_owned(), false);
    }
    let mut start = raw.len() - cap;
    while start < raw.len() && (raw[start] & 0b1100_0000) == 0b1000_0000 {
        start += 1;
    }
    let tail = String::from_utf8_lossy(&raw[start..]).into_owned();
    (
        format!(
            "…(truncated, showing last {} bytes of {})\n{}",
            cap,
            raw.len(),
            tail
        ),
        true,
    )
}

// Read auth/account info from the local `claude` install. This shells out to
// `claude auth status --json`, which is fully local (no network) and prints
// a JSON object on stdout describing the current login. Surfaced in the
// Account & Usage modal.
//
// Important: `claude auth status` exits with code 1 when the user is logged
// out, but still emits valid JSON like `{"loggedIn": false, ...}`. We treat
// that as success at the parse level and let the frontend distinguish via
// the `loggedIn` field. Only return Err when stdout is genuinely unparseable.
#[tauri::command]
async fn get_auth_status(app: AppHandle) -> Result<AuthStatus, String> {
    // Phase 0.3 step 2: queries the ISOLATED auth dir so Glyph's modal shows
    // who Glyph is logged in as — not who the user's terminal is logged in
    // as. Reading the global state would defeat the whole point of isolation.
    //
    // Phase 0.5 PR2: if no account is configured yet (fresh install pre-PR3
    // add-account UI), short-circuit to a "logged out" response instead of
    // surfacing the "no default account" error. The Account modal then
    // renders its sign-in CTA, which routes back through `glyph_auth_login`
    // — which auto-creates the first account row on demand (see
    // `ensure_first_account` call there). Without this short-circuit a
    // fresh install would show a confusing low-level error in the spot
    // where users expect "Sign in to Glyph."
    let mut cmd = match glyph_claude_command(&app) {
        Ok(c) => c,
        Err(e) if e.contains("no default account") => {
            return Ok(AuthStatus {
                logged_in: false,
                auth_method: None,
                api_provider: None,
                email: None,
                org_id: None,
                org_name: None,
                subscription_type: None,
            });
        }
        Err(e) => return Err(e),
    };
    let output = cmd
        .arg("auth")
        .arg("status")
        .arg("--json")
        .output()
        .await
        .map_err(|e| format!("failed to spawn `claude auth status`: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    // Happy path: JSON parses regardless of exit code (logged-out state is
    // signalled via `loggedIn: false`, not a process failure).
    if let Ok(parsed) = serde_json::from_str::<AuthStatus>(stdout.trim()) {
        return Ok(parsed);
    }
    // Fall-through: no parseable JSON. Surface the original exit context
    // along with any stderr so the failure is at least diagnosable.
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(format!(
        "could not parse `claude auth status` output (exit {:?}): stdout={:?} stderr={:?}",
        output.status.code(),
        stdout.trim(),
        stderr.trim(),
    ))
}

// ─── Phase 0.3 — isolated auth ────────────────────────────────────────────
//
// See `_plans/2026-05-16-glyph-isolated-auth.md` for the goals, the
// rejected alternatives, the threat model, and the tested-configurations
// matrix this implements. The TL;DR:
//
// • Glyph never implements OAuth itself. We wrap `claude auth {login,
//   logout,status}` and let the official CLI handle tokens.
// • Every `claude` spawn that originates inside Glyph sets
//   `CLAUDE_CONFIG_DIR` to a Glyph-owned directory under app-local-data
//   so the credential we cause `claude` to write lives separately from
//   the user's global `~/.claude/.credentials.json`. Logging out of
//   Glyph does NOT log the user out of VS Code / Cursor / their
//   terminal. Verified empirically on 2026-05-16 against `claude
//   2.1.142` on Windows 11.
// • `CLAUDE_CONFIG_DIR` relocates `.credentials.json` only. Settings,
//   projects, skills, and sessions remain under `~/.claude/`. The
//   Account modal surfaces this inheritance to the user; we do NOT
//   silently inherit hooks / apiKeyHelper / env (rule 13).
// • The preflight check below runs at startup and on every Account-
//   modal refresh. Its result determines whether the login buttons are
//   enabled and which inline message renders. Without preflight, a
//   user without `claude` installed would click התחבר and get nothing
//   — silent failure is the worst possible UX (rule 10, rule 14).

// Default-account wrapper. Looks up `accounts.json`'s `defaultAccountId`
// and delegates to `glyph_claude_command_for`. Phase 0.5 PR2: this is the
// drop-in replacement for v0.3's old helper so existing call sites
// (start_session, glyph_oneshot_prompt, get_auth_status, glyph_auth_login,
// glyph_auth_logout) keep compiling unchanged. PR3 will start migrating
// call sites to pass an explicit account_id from the Session record.
//
// Errors when no default exists — that's the "no accounts configured"
// state the frontend MUST handle by routing the user to the add-account
// flow before any spawn is attempted. Silent fallback would be the worst
// outcome (a `claude -p` against an empty configDir produces an opaque
// "Not logged in" that doesn't tell the user what to do).
fn glyph_claude_command(app: &AppHandle) -> Result<Command, String> {
    let file = load_accounts(app)?;
    let default_id = file
        .default_account_id
        .as_deref()
        .ok_or_else(|| {
            "no default account configured — add an account in Glyph's Account modal first"
                .to_string()
        })?;
    glyph_claude_command_for(app, default_id)
}

// Discriminated union serialized as `{"kind": "<variant>", ...}` so the
// React side can `switch (result.kind)` without a second round-trip.
// Add variants here AND the matching row in the plan's
// "Preflight check" matrix to keep the two in sync.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PreflightResult {
    // claude binary found, version is supported, status responds with
    // parseable JSON — all login buttons enabled.
    Ok { version: String },
    // `claude --version` returned ENOENT / NotFound. User needs to
    // install Claude Code.
    ClaudeNotInstalled,
    // Version older than MIN_CLAUDE_VERSION. The `auth` subcommand may
    // not exist on this build; we don't try to use it.
    ClaudeTooOld { found: String, min: String },
    // Future CLI cosmetic change broke our version regex. Show the
    // raw output to the user so a bug report has the actual bytes.
    ClaudeVersionUnparseable { raw: String },
    // `claude` spawned but `auth status --json` didn't return parseable
    // JSON within 10s — likely an unsupported `.cmd` shim variant or a
    // catastrophic CLI break. Falls back to the manual-instructions
    // escape hatch in the Account modal.
    ClaudeShimUnsupported { detail: String },
    // Glyph isolated auth is Windows-only in v0.3. macOS uses Keychain
    // which `CLAUDE_CONFIG_DIR` may not relocate; verifying that is a
    // v0.4 task. Linux is also deferred until tested.
    PlatformUnsupported { os: String },
}

// Minimum claude CLI version known to expose `claude auth {login,
// logout,status}` as top-level subcommands. Verified 2026-05-16 against
// `claude 2.1.142`. 2.0.x predates the auth subcommand surface. Bump
// conservatively — too high blocks real users, too low ships broken
// behavior.
const MIN_CLAUDE_VERSION: (u32, u32, u32) = (2, 1, 0);

// Pulls the first `\d+\.\d+\.\d+` triple out of `claude --version`
// output. Handles `2.1.142`, `2.1.142 (Claude Code)`, future cosmetic
// changes like `claude-code v2.1.142`, etc. Returns None for anything
// without a recognizable triple — surfaces as ClaudeVersionUnparseable.
// Defensive on purpose: rule 1 says verify; this is the seam that
// catches a future CLI release before it bricks every Glyph install.
fn parse_claude_version(raw: &str) -> Option<(u32, u32, u32)> {
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // Try to consume major.minor.patch starting at i.
        let mut parts: [Option<u32>; 3] = [None, None, None];
        let mut pi = 0;
        let mut cursor = i;
        while pi < 3 && cursor < bytes.len() {
            let start = cursor;
            while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                cursor += 1;
            }
            if cursor == start {
                break;
            }
            let n: u32 = std::str::from_utf8(&bytes[start..cursor])
                .ok()?
                .parse()
                .ok()?;
            parts[pi] = Some(n);
            pi += 1;
            if pi < 3 && cursor < bytes.len() && bytes[cursor] == b'.' {
                cursor += 1;
            } else {
                break;
            }
        }
        if let [Some(a), Some(b), Some(c)] = parts {
            return Some((a, b, c));
        }
        i += 1;
    }
    None
}

// Pure async function (no #[tauri::command]) so it can be called from
// both the startup hook and the Tauri command wrapper below without
// the macro getting in the way.
//
// `_app` is kept (prefixed) in the signature so future preflight checks
// (e.g. verifying accounts.json is readable, or version-gating the
// migration) have the handle without a breaking signature change. v0.5
// PR2 doesn't read it — the preflight now uses `glyph_claude_command_unauth`
// which doesn't need app-local-data resolution.
async fn do_preflight(_app: &AppHandle) -> PreflightResult {
    // 1. Platform gate. macOS/Linux fall through to v0.4.
    if !cfg!(target_os = "windows") {
        let os = std::env::consts::OS.to_string();
        log::info!("[glyph auth] preflight platform_unsupported os={}", os);
        return PreflightResult::PlatformUnsupported { os };
    }

    // 2. Can we spawn `claude --version`? ENOENT here means the binary
    // isn't on PATH. We use the UNAUTH helper here because `--version`
    // is a pure version probe — pinning it to a specific account's
    // configDir would couple preflight to "is at least one account
    // configured," which is the wrong order: preflight runs BEFORE the
    // user has had a chance to add their first account, and we still
    // need to report "claude not installed" cleanly in that state.
    let version_out = glyph_claude_command_unauth()
        .arg("--version")
        .output()
        .await;
    let output = match version_out {
        Ok(o) => o,
        Err(e) => {
            log::warn!("[glyph auth] preflight claude not installed: {}", e);
            return PreflightResult::ClaudeNotInstalled;
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let raw = if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    };

    // 3. Does the version string parse?
    let parsed = match parse_claude_version(&raw) {
        Some(v) => v,
        None => {
            log::warn!("[glyph auth] preflight version unparseable raw={:?}", raw.trim());
            return PreflightResult::ClaudeVersionUnparseable { raw: raw.trim().to_string() };
        }
    };

    // 4. Is it new enough?
    if parsed < MIN_CLAUDE_VERSION {
        let found = format!("{}.{}.{}", parsed.0, parsed.1, parsed.2);
        let min = format!(
            "{}.{}.{}",
            MIN_CLAUDE_VERSION.0, MIN_CLAUDE_VERSION.1, MIN_CLAUDE_VERSION.2
        );
        log::warn!(
            "[glyph auth] preflight claude_too_old found={} min={}",
            found,
            min
        );
        return PreflightResult::ClaudeTooOld { found, min };
    }

    // 5. Shim sanity: `claude auth status --json` should respond with
    // parseable JSON within 10s. A `.cmd` shim that doesn't propagate
    // stdout, an antivirus-quarantined `node.exe`, or a CLI catastrophe
    // all surface here. Logged-out is fine (exit code 1, JSON still
    // valid); we only fail on unparseable output or timeout. Same
    // reasoning as the `--version` call above: use the UNAUTH helper so
    // preflight succeeds even before the user has added an account.
    let status_future = async {
        glyph_claude_command_unauth()
            .arg("auth")
            .arg("status")
            .arg("--json")
            .output()
            .await
            .ok()
    };
    let shim_ok = match tokio::time::timeout(Duration::from_secs(10), status_future).await {
        Ok(Some(o)) => serde_json::from_slice::<Value>(&o.stdout).is_ok(),
        _ => false,
    };
    if !shim_ok {
        let detail =
            "`claude auth status --json` did not return parseable JSON within 10s — your `claude` install may be an unsupported shim variant or quarantined by antivirus"
                .to_string();
        log::warn!("[glyph auth] preflight claude_shim_unsupported: {}", detail);
        return PreflightResult::ClaudeShimUnsupported { detail };
    }

    let version = format!("{}.{}.{}", parsed.0, parsed.1, parsed.2);
    log::info!("[glyph auth] preflight ok version={}", version);
    PreflightResult::Ok { version }
}

// React calls this from the Account modal's mount + refresh button.
// The result determines whether login buttons are enabled and which
// inline message renders.
#[tauri::command]
async fn glyph_auth_preflight(app: AppHandle) -> Result<PreflightResult, String> {
    Ok(do_preflight(&app).await)
}

// Phase 5 (_plans/2026-05-21-phase5-safety-nets.md): returns the cached
// installed claude version + Glyph's pinned tested-against version +
// the resolved status. The version is populated lazily by the startup
// preflight; until that completes (typically <2s after launch) this
// returns installed=None and status=Unknown so the frontend can render
// a sensible "checking…" state.
#[tauri::command]
async fn glyph_get_claude_version(
    app: AppHandle,
) -> Result<ClaudeVersionInfo, String> {
    let info: tauri::State<ClaudeCliVersionInfo> = app.state();
    let installed = {
        let slot = info.0.lock().unwrap();
        slot.clone()
    };
    let probe_state: tauri::State<ClaudeProbeVerdict> = app.state();
    let probe = {
        let slot = probe_state.0.lock().unwrap();
        slot.clone()
    };
    let status = harness::compat_status(installed.as_deref(), probe.as_ref());
    // Surface the missing-field detail only when the verdict actually
    // matches the currently installed version (compat_status already
    // ignored stale verdicts; this match mirrors that filter so the UI
    // doesn't render a banner for a verdict that was demoted to Healthy).
    let probe_detail = match (&probe, installed.as_deref()) {
        (
            Some(harness::ProbeVerdict::Fail {
                cli_version,
                detail,
                ..
            }),
            Some(installed_str),
        ) if cli_version.trim() == installed_str.trim() => Some(detail.clone()),
        _ => None,
    };
    Ok(ClaudeVersionInfo {
        installed,
        tested_against: harness::GLYPH_TESTED_AGAINST_CLAUDE_VERSION.to_string(),
        floor: harness::GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION.to_string(),
        status,
        probe_detail,
    })
}

// ─── Login / logout / cancel commands (Phase 0.3 step 3) ──────────────────
//
// Stream `claude auth login --claudeai|--console` and parse the OAuth URL
// out of its stdout (verified 2026-05-16: it prints on piped stdout line 2).
// We emit Tauri events as the URL becomes available, when the process
// exits, and when the user cancels — never block waiting for the OAuth
// callback synchronously, so the UI stays responsive.
//
// Events emitted, all with payload `serde_json::Value`:
// • glyph:auth:login:url    { url: String }                 — once, when URL detected
// • glyph:auth:login:line   { stream: "stdout"|"stderr", text: String } — every line, for debugging
// • glyph:auth:login:done   { ok: bool, code: Option<i32>, reason: String } — once at exit/cancel/timeout
//
// Hard 5-minute timeout per the plan. The child is held in AuthLoginChild
// state so glyph_auth_cancel_login can kill it from anywhere.

#[derive(Serialize, Clone)]
struct AuthLoginLine {
    stream: &'static str,
    text: String,
}

#[derive(Serialize, Clone)]
struct AuthLoginUrl {
    url: String,
}

#[derive(Serialize, Clone)]
struct AuthLoginDone {
    ok: bool,
    code: Option<i32>,
    reason: String,
}

// Hard timeout for `claude auth login`. Anthropic's OAuth flow can be slow
// (SSO, MFA, captcha), so a tight timeout would frustrate users; the plan
// settled on 5 minutes as the upper bound any reasonable human takes.
const AUTH_LOGIN_TIMEOUT_SECS: u64 = 5 * 60;

// Pulls the OAuth URL out of a single stdout line. Anthropic's CLI emits:
//   "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?..."
// We tolerate cosmetic prefix/suffix changes by anchoring on the URL prefix
// and consuming non-whitespace chars. Returns None if no match — caller
// keeps reading. Stays a hand-rolled scan to avoid a regex crate dep.
fn extract_oauth_url(line: &str) -> Option<String> {
    let needle = "https://claude.com/cai/oauth/authorize";
    let start = line.find(needle)?;
    let rest = &line[start..];
    let end = rest
        .find(|c: char| c.is_whitespace())
        .unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

// Spawns `claude auth login --<mode>` and returns immediately. The actual
// login runs on a background tokio task that streams stdout/stderr to
// frontend events. The frontend listens for `glyph:auth:login:url` to
// display the URL, and `glyph:auth:login:done` to flip back to logged-in
// state (which it confirms by re-calling `get_auth_status`).
//
// `mode` MUST be "claudeai" or "console" — anything else is rejected
// rather than passed through, defense in depth against a frontend bug
// constructing the arg from user input (rule 13).
#[tauri::command]
async fn glyph_auth_login(
    app: AppHandle,
    mode: String,
    state: tauri::State<'_, AuthLoginChild>,
) -> Result<(), String> {
    let flag = match mode.as_str() {
        "claudeai" => "--claudeai",
        "console" => "--console",
        other => {
            log::warn!("[glyph auth] login rejected unknown mode={:?}", other);
            return Err(format!("unknown login mode: {}", other));
        }
    };

    // Cancel any prior in-flight login. Idempotent — if there's nothing
    // running, take() returns None and we skip the kill.
    if let Some(mut prior) = state.0.lock().unwrap().take() {
        log::info!("[glyph auth] login replacing in-flight child");
        let _ = prior.start_kill();
    }

    log::info!("[glyph auth] dispatch login mode={}", mode);

    // Phase 0.5 PR2: a fresh install has no accounts yet. Auto-create a
    // first account (with empty `lastKnown`) so this login has somewhere
    // to write the credential. The full add-account flow (UUID picker,
    // color, label edit, ToS click-through for the SECOND account, etc.)
    // is PR3 work; PR2 just creates a placeholder row so v0.3's sign-in
    // UX keeps working unchanged. If login fails, the placeholder row
    // stays — re-trying login overwrites the credential in the same dir,
    // which is the correct recovery path for a fresh user.
    if let Err(e) = ensure_first_account(&app) {
        log::error!("[glyph auth] ensure_first_account failed: {}", e);
        return Err(e);
    }

    let mut cmd = glyph_claude_command(&app)?;
    cmd.arg("auth")
        .arg("login")
        .arg(flag)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn `claude auth login`: {}", e))?;
    let pid = child.id().unwrap_or(0);
    log::info!("[glyph auth] login spawn pid={} mode={}", pid, mode);

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    *state.0.lock().unwrap() = Some(child);

    // Stream stdout — this is where the OAuth URL appears.
    if let Some(s) = stdout {
        let app_clone = app.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(s).lines();
            let mut url_emitted = false;
            while let Ok(Some(line)) = reader.next_line().await {
                let _ = app_clone.emit(
                    "glyph:auth:login:line",
                    AuthLoginLine {
                        stream: "stdout",
                        text: line.clone(),
                    },
                );
                if !url_emitted {
                    if let Some(url) = extract_oauth_url(&line) {
                        log::info!("[glyph auth] url received");
                        url_emitted = true;
                        // We do NOT open the browser ourselves — `claude`
                        // already does it via its own `start <url>` and
                        // we'd otherwise duplicate the tab. The URL is
                        // still emitted to React so the in-modal "if the
                        // browser didn't open" fallback can display + copy
                        // it. If a future config breaks claude's auto-open
                        // we'll move the fallback to call openUrl from the
                        // frontend on a delay, but adding both unconditionally
                        // is what produced the duplicate-tab bug.
                        let _ = app_clone
                            .emit("glyph:auth:login:url", AuthLoginUrl { url });
                    }
                }
            }
        });
    }

    // Stream stderr separately so a future CLI change emitting the URL
    // there (or surfacing a recoverable warning) is still visible.
    if let Some(s) = stderr {
        let app_clone = app.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(s).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let _ = app_clone.emit(
                    "glyph:auth:login:line",
                    AuthLoginLine {
                        stream: "stderr",
                        text: line,
                    },
                );
            }
        });
    }

    // Wait-for-exit + timeout supervisor. Runs detached so the command
    // returns immediately; the UI listens for `glyph:auth:login:done` to
    // know when to refresh status.
    let app_supervisor = app.clone();
    let child_slot = state.0.clone();
    tokio::spawn(async move {
        // Pull the Child out of the slot ONLY for the wait — taking it
        // means a parallel cancel call won't kill the wrong thing. We
        // put it back on every path that isn't a definitive exit.
        let waited = {
            let mut g = child_slot.lock().unwrap();
            g.take()
        };
        let Some(mut child) = waited else {
            // Another path (cancel) already took ownership. Done.
            return;
        };

        let wait =
            tokio::time::timeout(Duration::from_secs(AUTH_LOGIN_TIMEOUT_SECS), child.wait()).await;

        match wait {
            Ok(Ok(status)) => {
                let code = status.code();
                let ok = status.success();
                let reason = if ok { "exit_ok" } else { "exit_nonzero" }.to_string();
                log::info!(
                    "[glyph auth] login finished ok={} code={:?}",
                    ok,
                    code
                );
                let _ = app_supervisor.emit(
                    "glyph:auth:login:done",
                    AuthLoginDone {
                        ok,
                        code,
                        reason,
                    },
                );
            }
            Ok(Err(e)) => {
                log::error!("[glyph auth] login wait error: {}", e);
                let _ = app_supervisor.emit(
                    "glyph:auth:login:done",
                    AuthLoginDone {
                        ok: false,
                        code: None,
                        reason: format!("wait_error: {}", e),
                    },
                );
            }
            Err(_) => {
                log::warn!("[glyph auth] login timeout — killing pid={}", pid);
                let _ = child.start_kill();
                let _ = child.wait().await;
                let _ = app_supervisor.emit(
                    "glyph:auth:login:done",
                    AuthLoginDone {
                        ok: false,
                        code: None,
                        reason: "timeout".to_string(),
                    },
                );
            }
        }
    });

    Ok(())
}

// Kills the in-flight login child if one exists. Idempotent. Emits
// glyph:auth:login:done with reason=cancelled so the UI can flip back to
// idle without waiting for the supervisor to notice.
#[tauri::command]
async fn glyph_auth_cancel_login(
    app: AppHandle,
    state: tauri::State<'_, AuthLoginChild>,
) -> Result<(), String> {
    let taken = state.0.lock().unwrap().take();
    if let Some(mut child) = taken {
        let pid = child.id().unwrap_or(0);
        log::info!("[glyph auth] cancel kill pid={}", pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let _ = app.emit(
            "glyph:auth:login:done",
            AuthLoginDone {
                ok: false,
                code: None,
                reason: "cancelled".to_string(),
            },
        );
    } else {
        log::info!("[glyph auth] cancel called with no in-flight login");
    }
    Ok(())
}

// Sign out of Glyph's isolated account. Spawns `claude auth logout` with
// CLAUDE_CONFIG_DIR set so it removes Glyph's credential, NOT the user's
// global one. Returns when the CLI exits; the frontend then re-fetches
// status to flip into logged-out state.
//
// Idempotent: logging out when already logged out exits cleanly (the CLI
// handles the no-credential case).
#[tauri::command]
async fn glyph_auth_logout(app: AppHandle) -> Result<(), String> {
    log::info!("[glyph auth] dispatch logout");
    let output = glyph_claude_command(&app)?
        .arg("auth")
        .arg("logout")
        .output()
        .await
        .map_err(|e| format!("failed to spawn `claude auth logout`: {}", e))?;
    log::info!(
        "[glyph auth] logout exit code={:?} stderr_bytes={}",
        output.status.code(),
        output.stderr.len()
    );
    if !output.status.success() {
        // The CLI sometimes exits 1 when there's nothing to log out of;
        // treat that as success and surface anything else as Err so the
        // frontend can show the user.
        let stderr = String::from_utf8_lossy(&output.stderr);
        let lower = stderr.to_lowercase();
        if lower.contains("not logged in") || lower.contains("no credential") {
            log::info!("[glyph auth] logout already-logged-out treated as ok");
            return Ok(());
        }
        return Err(format!(
            "claude auth logout failed (exit {:?}): {}",
            output.status.code(),
            stderr.trim()
        ));
    }
    Ok(())
}

// ─── Phase 0.5 — multi-account ─────────────────────────────────────────────
//
// See `_plans/2026-05-17-glyph-multi-account.md` for the full design,
// council pressure-test, and PR1 empirical findings. The TL;DR:
//
// • Each account is a separate `CLAUDE_CONFIG_DIR` under
//   `app_local_data_dir/accounts/<uuid>/`. The directory layout mirrors
//   v0.3's single `auth/` dir; v0.5 just goes from one to N.
// • `accounts.json` (next to `state.json`) is the source of truth for
//   the account list, labels, colors, the default account, and
//   per-window account binding. Sessions inside `state*.json` gain a
//   single `accountId` field.
// • PR1 empirically verified (2026-05-17) that the `claude` CLI does
//   NOT rotate tokens in `--print` mode, so no per-account spawn mutex
//   is needed. The only new failure mode is "token expired, please
//   sign in again," handled separately by the frontend.
//
// PR2 (this code) is PLUMBING ONLY — no add/remove UI, no per-session
// account picker, no frontend changes beyond a future read of
// `glyph_list_accounts`. Behavior under PR2:
//   * Fresh install:   accounts.json is empty; spawns fail with a
//                      clear "Add an account first" error until PR3
//                      ships the add flow.
//   * v0.3 user:       the existing single `auth/` dir is migrated to
//                      `accounts/<uuid>/`, an `accounts.json` entry is
//                      created with email-derived label (filled in
//                      lazily — see `glyph_refresh_account_status`),
//                      and every existing Session in every `state*.json`
//                      is stamped with that uuid as its `accountId`.
//                      Net user-visible effect: zero.

const ACCOUNTS_SCHEMA_VERSION: u32 = 1;

// Default color for the first/migrated account. Picker palette in v0.5 PR4
// will offer 12 presets; for the migrated user we just pick a sensible blue.
const DEFAULT_ACCOUNT_COLOR: &str = "#3b82f6";

// One row in `accounts.json`. The `id` is a v4 UUID generated at add-time
// and is never user-visible — labels and colors are the surface UI. We
// snapshot the last-known identity values from `claude auth status --json`
// so the account row can render an email/sub badge without re-shelling out
// on every paint.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Account {
    id: String,
    label: String,
    color: String,
    #[serde(rename = "addedAt")]
    added_at: u64,
    #[serde(rename = "lastKnown")]
    last_known: LastKnown,
}

// Snapshot of `claude auth status --json` for this account's configDir.
// Refreshed by an explicit `glyph_refresh_account_status` call (PR3+) —
// PR2 writes an empty snapshot at migration and lets it be filled in
// later. All fields optional because the CLI's shape may evolve.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
struct LastKnown {
    email: Option<String>,
    org: Option<String>,
    subscription: Option<String>,
    #[serde(rename = "authMethod")]
    auth_method: Option<String>,
    #[serde(rename = "loggedIn")]
    logged_in: Option<bool>,
    #[serde(rename = "expiresAt")]
    expires_at: Option<i64>,
    #[serde(rename = "checkedAt")]
    checked_at: Option<u64>,
}

// The on-disk `accounts.json` schema. Versioned so a future PR can
// reshape without breaking older installs. PR2 writes v1; future
// migrations bump and translate.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct AccountsFile {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    accounts: Vec<Account>,
    #[serde(rename = "defaultAccountId")]
    default_account_id: Option<String>,
    // Tauri-window-label -> accountId. New tabs in a window inherit the
    // window's accountId. Window labels are stable across launches via
    // tauri-plugin-window-state, so the binding survives restart.
    #[serde(rename = "perWindowAccount", default)]
    per_window_account: HashMap<String, String>,
    // First time the user added a SECOND account, they ticked the one-
    // time ToS confirmation. Stored as a unix-ms timestamp so we know
    // when consent was captured. None = not yet shown / not yet acked.
    #[serde(rename = "multiAccountToSAcknowledgedAt", default)]
    multi_account_tos_acknowledged_at: Option<u64>,
    // Phase 0.6: per-account settings.json seeding flag. Set true after
    // the first launch that ran the seed pass (copying
    // ~/.claude/settings.json into each account's settings.json).
    // Subsequent launches see the flag and skip the seed — they only
    // seed new accounts at add-time. Lets the user delete a per-account
    // settings.json deliberately without us silently re-creating it
    // from the global file on next launch.
    #[serde(rename = "perAccountSettingsSeededAt", default)]
    per_account_settings_seeded_at: Option<u64>,
}

impl Default for AccountsFile {
    fn default() -> Self {
        Self {
            schema_version: ACCOUNTS_SCHEMA_VERSION,
            accounts: Vec::new(),
            default_account_id: None,
            per_window_account: HashMap::new(),
            multi_account_tos_acknowledged_at: None,
            per_account_settings_seeded_at: None,
        }
    }
}

fn accounts_file_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir app_local_data: {}", e))?;
    Ok(dir.join("accounts.json"))
}

pub(crate) fn account_dir_for(app: &AppHandle, account_id: &str) -> Result<std::path::PathBuf, String> {
    // Defense-in-depth: never let a frontend-supplied account_id escape the
    // accounts/ root. The CLI uses the dir for both reads (credential) and
    // writes (login/logout) so a `..\..\.claude` traversal would be game
    // over. PR2 only resolves to whatever is in accounts.json — but treat
    // every account_id as untrusted at the seam.
    if account_id.is_empty()
        || account_id.contains('/')
        || account_id.contains('\\')
        || account_id.contains("..")
        || account_id.contains(':')
    {
        return Err(format!("invalid account_id: {}", account_id));
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {}", e))?
        .join("accounts")
        .join(account_id);
    Ok(dir)
}

// Read accounts.json from disk; returns the default empty struct if the
// file is missing (first launch on a v0.5+ install with no accounts yet).
// Parse errors propagate — corruption is not silently swallowed.
fn load_accounts(app: &AppHandle) -> Result<AccountsFile, String> {
    let path = accounts_file_path(app)?;
    if !path.exists() {
        return Ok(AccountsFile::default());
    }
    let content =
        std::fs::read_to_string(&path).map_err(|e| format!("read accounts.json: {}", e))?;
    serde_json::from_str(&content).map_err(|e| format!("parse accounts.json: {}", e))
}

// Atomic write via temp + rename so a crash mid-write can't corrupt the
// file. Matches the existing `save_sessions` pattern at line 643.
fn save_accounts(app: &AppHandle, file: &AccountsFile) -> Result<(), String> {
    let path = accounts_file_path(app)?;
    let serialized =
        serde_json::to_string_pretty(file).map_err(|e| format!("serialize accounts: {}", e))?;
    let mut tmp = path.clone();
    tmp.set_extension("json.tmp");
    std::fs::write(&tmp, serialized).map_err(|e| format!("write tmp: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename tmp -> accounts.json: {}", e))?;
    Ok(())
}

// One-time v0.3 -> v0.5 migration. Idempotent — safe to call on every
// startup. Three cases:
//   A. `accounts.json` exists  -> no-op (already migrated or v0.5-native).
//   B. legacy `auth/` exists, no accounts.json -> rename + create entry +
//      stamp accountId on all sessions in every state*.json.
//   C. neither exists           -> fresh install. Write an empty
//      accounts.json so subsequent loads short-circuit.
//
// Synchronous on purpose: this runs once at startup, before any spawn,
// and any blocking is bounded by file ops only (no CLI calls). The
// `lastKnown` snapshot is left empty here — populated lazily by a
// later `glyph_refresh_account_status` call.
fn ensure_v05_migrated(app: &AppHandle) -> Result<(), String> {
    let accounts_path = accounts_file_path(app)?;
    if accounts_path.exists() {
        // Already initialized — but still run a stamping pass on the
        // current default account. Adopts any orphan sessions that
        // escaped earlier code paths (e.g. the buggy original PR2
        // stamping that mis-parsed the state file shape — it assumed
        // a bare array root but real files are objects with
        // `sessions`/`archivedSessions` arrays). Idempotent: the
        // stamping function only inserts when `accountId` is missing,
        // so subsequent launches are a fast no-op once everything is
        // stamped.
        let mut file = load_accounts(app)?;
        if let Some(default_id) = file.default_account_id.clone() {
            let app_local = app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("app_local_data_dir: {}", e))?;
            if let Err(e) = stamp_account_id_on_legacy_state(&app_local, &default_id) {
                log::warn!("[glyph account] startup stamping pass failed: {}", e);
            }
        }
        // Phase 0.6: one-time per-account settings.json seed. Copies
        // ~/.claude/settings.json into each account's settings.json so
        // every account inherits the user's existing hooks/MCP/etc.
        // config as a starting point. Subsequent launches see the flag
        // set and skip. Per-account settings then diverge — edits to
        // ~/.claude/settings.json no longer reach Glyph spawns.
        if file.per_account_settings_seeded_at.is_none() && !file.accounts.is_empty() {
            log::info!(
                "[glyph account] seed_settings start accounts={}",
                file.accounts.len()
            );
            let to_seed: Vec<String> =
                file.accounts.iter().map(|a| a.id.clone()).collect();
            for acct_id in &to_seed {
                if let Ok(dir) = account_dir_for(app, acct_id) {
                    let _ = std::fs::create_dir_all(&dir);
                    seed_account_settings_file(app, &dir.join("settings.json"), acct_id);
                }
            }
            file.per_account_settings_seeded_at = Some(now_unix_ms());
            if let Err(e) = save_accounts(app, &file) {
                log::warn!(
                    "[glyph account] seed_settings flag persist failed: {}",
                    e
                );
            }
            log::info!("[glyph account] seed_settings done");
        }
        log::info!("[glyph account] migration skipped: accounts.json already exists");
        return Ok(());
    }

    let app_local = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {}", e))?;
    let legacy_auth = app_local.join("auth");

    if legacy_auth.exists() {
        // Case B: v0.3 user. Rename the legacy dir into the accounts/ tree
        // and create a single-account accounts.json that points at it.
        let new_id = uuid::Uuid::new_v4().to_string();
        let accounts_root = app_local.join("accounts");
        std::fs::create_dir_all(&accounts_root)
            .map_err(|e| format!("mkdir accounts/: {}", e))?;
        let new_dir = accounts_root.join(&new_id);
        std::fs::rename(&legacy_auth, &new_dir).map_err(|e| {
            format!(
                "rename legacy auth/ to accounts/{}: {}",
                new_id, e
            )
        })?;
        log::info!(
            "[glyph account] migrated v0.3 auth/ -> accounts/{}",
            new_id
        );

        let label = format!("Account 1");
        let file = AccountsFile {
            schema_version: ACCOUNTS_SCHEMA_VERSION,
            accounts: vec![Account {
                id: new_id.clone(),
                label,
                color: DEFAULT_ACCOUNT_COLOR.to_string(),
                added_at: now_unix_ms(),
                last_known: LastKnown::default(),
            }],
            default_account_id: Some(new_id.clone()),
            per_window_account: HashMap::from([("main".to_string(), new_id.clone())]),
            multi_account_tos_acknowledged_at: None,
            per_account_settings_seeded_at: None,
        };
        save_accounts(app, &file)?;
        stamp_account_id_on_legacy_state(&app_local, &new_id)?;
    } else {
        // Case C: fresh install. Empty accounts.json so subsequent loads
        // skip the legacy_auth.exists() probe.
        save_accounts(app, &AccountsFile::default())?;
        log::info!("[glyph account] fresh install: wrote empty accounts.json");
    }
    Ok(())
}

// Walk every `state*.json` in the app-local-data dir and add
// `accountId: <id>` to any session object that lacks one. Skips files
// that fail to parse (corruption isn't this function's problem) but
// logs them. Atomic write per file.
fn stamp_account_id_on_legacy_state(app_local: &std::path::Path, account_id: &str) -> Result<(), String> {
    let entries = match std::fs::read_dir(app_local) {
        Ok(e) => e,
        Err(_) => return Ok(()), // dir doesn't exist yet -> nothing to stamp
    };
    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !(name.starts_with("state") && name.ends_with(".json")) {
            continue;
        }
        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(e) => {
                log::warn!("[glyph account] stamp skip {}: read err {}", name, e);
                continue;
            }
        };
        let mut v: Value = match serde_json::from_str(&content) {
            Ok(v) => v,
            Err(e) => {
                log::warn!("[glyph account] stamp skip {}: parse err {}", name, e);
                continue;
            }
        };
        // CRITICAL: state*.json files have an OBJECT root with `sessions`
        // / `archivedSessions` arrays (verified 2026-05-17 from a real
        // install). The original PR2 code assumed a bare array, walked
        // `v.as_array_mut()`, found None on every real file, and silently
        // no-op'd — letting orphan sessions slip through (the cause of
        // the PR3 step 16 "remove default succeeded" bug). Walk both
        // arrays in the object; fall back to the bare-array shape for
        // any older file we might still encounter.
        let mut changed = 0usize;
        if let Some(obj) = v.as_object_mut() {
            for key in ["sessions", "archivedSessions"] {
                if let Some(arr) = obj.get_mut(key).and_then(|x| x.as_array_mut()) {
                    for session in arr.iter_mut() {
                        if let Some(o) = session.as_object_mut() {
                            if !o.contains_key("accountId") {
                                o.insert(
                                    "accountId".to_string(),
                                    Value::String(account_id.to_string()),
                                );
                                changed += 1;
                            }
                        }
                    }
                }
            }
        } else if let Some(arr) = v.as_array_mut() {
            for session in arr.iter_mut() {
                if let Some(o) = session.as_object_mut() {
                    if !o.contains_key("accountId") {
                        o.insert(
                            "accountId".to_string(),
                            Value::String(account_id.to_string()),
                        );
                        changed += 1;
                    }
                }
            }
        }
        if changed > 0 {
            let serialized =
                serde_json::to_string(&v).map_err(|e| format!("re-serialize {}: {}", name, e))?;
            let mut tmp = path.clone();
            tmp.set_extension("json.tmp");
            std::fs::write(&tmp, serialized)
                .map_err(|e| format!("write tmp {}: {}", name, e))?;
            std::fs::rename(&tmp, &path)
                .map_err(|e| format!("rename {}: {}", name, e))?;
            log::info!(
                "[glyph account] stamped accountId on {} ({} sessions)",
                name,
                changed
            );
        }
    }
    Ok(())
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Build a `claude` Command pinned to the given account's configDir. This
// is the v0.5 replacement for v0.3's `glyph_claude_command(app)`. Every
// spawn site that operates on a specific account (start_session,
// glyph_oneshot_prompt, glyph_auth_login, glyph_auth_logout, status
// checks) calls THIS function.
//
// Phase 0.6: also adds `--settings <accounts/<uuid>/settings.json>` and
// `--setting-sources project,local` to every spawn. The settings flag
// forces claude to load THIS account's per-account settings file (with
// its hooks / apiKeyHelper / env / mcpServers). The setting-sources
// flag explicitly OMITS `user`, so the global ~/.claude/settings.json
// is never read for this spawn — closing the last cross-account leak
// the v0.5 council flagged.
//
// project + local sources are kept so codebase-scoped settings
// (.claude/settings.json + .claude/settings.local.json under the
// active workspace) still apply. Those are project-level intent, not
// per-user, so honoring them is the correct behavior.
fn glyph_claude_command_for(
    app: &AppHandle,
    account_id: &str,
) -> Result<Command, String> {
    let dir = account_dir_for(app, account_id)?;
    std::fs::create_dir_all(&dir).map_err(|e| {
        format!("mkdir accounts/{}: {}", account_id, e)
    })?;
    // Seed the per-account settings.json on first reference if the user
    // has a ~/.claude/settings.json to copy. Idempotent: no-op if the
    // file already exists. Logs at info level so the field can see
    // "seeded vs already-present" without DEBUG.
    let settings_path = dir.join("settings.json");
    seed_account_settings_file(app, &settings_path, account_id);
    let mut cmd = Command::new("claude");
    cmd.env("CLAUDE_CONFIG_DIR", &dir);
    cmd.arg("--settings").arg(&settings_path);
    cmd.arg("--setting-sources").arg("project,local");
    log::info!(
        "[glyph auth] using config dir={} account={} settings={} sources=project,local",
        dir.display(),
        account_id,
        settings_path.display()
    );
    Ok(cmd)
}

// Build a `claude` Command WITHOUT pinning `CLAUDE_CONFIG_DIR`. Used by
// preflight (`--version`, `auth status --json` shim-sanity check) where
// the goal is to verify the binary is responsive, not to read any
// account's credential.
//
// Phase 0.6 also adds `--setting-sources project,local` here so even
// preflight doesn't trigger user-level hooks. An apiKeyHelper script
// firing during `claude --version` would be a real surprise.
fn glyph_claude_command_unauth() -> Command {
    let mut cmd = Command::new("claude");
    cmd.arg("--setting-sources").arg("project,local");
    cmd
}

// _plans/2026-05-25-legacy-global-sessions-routing.md Option E.
//
// Build a `claude` command for resuming legacy sessions whose JSONLs
// live in `~/.claude/projects/` (no account ownership). Unlike
// `glyph_claude_command_for`, this:
//   - does NOT pin `CLAUDE_CONFIG_DIR` — claude defaults to `~/.claude/`
//     and looks up the session file under its own native projects/ tree.
//   - does NOT pass `--settings <path>` — there is no account settings
//     file to load. Workspace `.claude/settings.json` still applies via
//     `project` source.
//
// SECURITY NOTE: this path bypasses the per-account credential isolation
// that v0.5 enforces everywhere else. Reaching it requires explicit user
// opt-in (one-time consent dialog persisted in
// `glyphSettings.sidebar.legacyGlobalAcknowledged`). Every spawn through
// this helper is logged at `[stream spawn] route=global`. Do NOT call
// it from any code path that lacks an equivalent consent ack — the
// caller is responsible for that gate.
//
// `--setting-sources project,local` is kept so workspace-level hook /
// MCP / env config still applies; the user-level `~/.claude/settings.json`
// stays excluded for the same reason every other Glyph spawn excludes
// it (apiKeyHelper scripts firing inside the assistant stream).
fn glyph_claude_command_global() -> Command {
    let mut cmd = Command::new("claude");
    cmd.arg("--setting-sources").arg("project,local");
    log::info!("[glyph auth] using global routing (no CLAUDE_CONFIG_DIR pin) sources=project,local");
    cmd
}

// Copies ~/.claude/settings.json into accounts/<uuid>/settings.json if
// the per-account file doesn't exist. Idempotent — subsequent calls
// see the file present and no-op. Called lazily from
// glyph_claude_command_for AND eagerly from the migration / add-account
// paths so the file is present before the first spawn for the account.
//
// Failure to read the global file (missing or unreadable) is treated
// as "user has no settings to inherit" — we just leave the per-account
// file absent, and claude treats it as empty. NOT an error.
fn seed_account_settings_file(
    app: &AppHandle,
    per_account_settings_path: &std::path::Path,
    account_id: &str,
) {
    if per_account_settings_path.exists() {
        return;
    }
    let home = match app.path().home_dir() {
        Ok(h) => h,
        Err(e) => {
            log::warn!(
                "[glyph account] seed_settings home_dir err account={} err={}",
                account_id,
                e
            );
            return;
        }
    };
    let global = home.join(".claude").join("settings.json");
    if !global.exists() {
        log::info!(
            "[glyph account] seed_settings skipped account={} reason=no_global",
            account_id
        );
        return;
    }
    match std::fs::copy(&global, per_account_settings_path) {
        Ok(bytes) => log::info!(
            "[glyph account] seed_settings copied account={} bytes={}",
            account_id,
            bytes
        ),
        Err(e) => log::warn!(
            "[glyph account] seed_settings copy_err account={} err={}",
            account_id,
            e
        ),
    }
}

// Idempotent helper used by `glyph_auth_login` to handle the fresh-install
// case: if no account is configured yet, create a placeholder "Account 1"
// row + dir so the imminent `claude auth login` spawn has somewhere to
// write the credential. Returns the (possibly newly-created) default
// account_id. Safe to call on already-configured installs — the early
// return short-circuits before any mutation.
//
// PR3 replaces this with the full add-account flow (named, color-picked,
// ToS-acknowledged for the second account onwards). PR2 just preserves
// v0.3's "click התחבר and it works" UX so the migration doesn't regress
// the existing sign-in flow.
fn ensure_first_account(app: &AppHandle) -> Result<String, String> {
    let mut file = load_accounts(app)?;
    if let Some(default_id) = file.default_account_id.clone() {
        // Already configured. Defensive: make sure the dir actually exists
        // (could have been hand-deleted between launches).
        let dir = account_dir_for(app, &default_id)?;
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("recreate accounts/{}: {}", default_id, e))?;
        return Ok(default_id);
    }
    let new_id = uuid::Uuid::new_v4().to_string();
    let dir = account_dir_for(app, &new_id)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("create accounts/{}: {}", new_id, e))?;
    file.accounts.push(Account {
        id: new_id.clone(),
        label: "Account 1".to_string(),
        color: DEFAULT_ACCOUNT_COLOR.to_string(),
        added_at: now_unix_ms(),
        last_known: LastKnown::default(),
    });
    file.default_account_id = Some(new_id.clone());
    file.per_window_account
        .insert("main".to_string(), new_id.clone());
    save_accounts(app, &file)?;

    // Adopt any orphan sessions (pre-PR2 sessions with no `accountId`
    // field, or sessions whose previous account was removed). Without
    // this, removing this account later would NOT recognize those
    // sessions as in-use and would silently orphan them — the bug
    // 2026-05-17 PR3 smoke test step 16 found. Stamp now, fail-quiet on
    // any individual file (load_sessions handles its own corruption).
    let app_local = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {}", e))?;
    if let Err(e) = stamp_account_id_on_legacy_state(&app_local, &new_id) {
        log::warn!("[glyph account] ensure_first_account: stamp failed: {}", e);
    }

    log::info!(
        "[glyph account] ensure_first_account created id={}",
        new_id
    );
    Ok(new_id)
}

#[tauri::command]
fn glyph_list_accounts(app: AppHandle) -> Result<AccountsFile, String> {
    let file = load_accounts(&app)?;
    log::info!(
        "[glyph account] list_accounts count={} default={:?}",
        file.accounts.len(),
        file.default_account_id
    );
    Ok(file)
}

#[tauri::command]
fn glyph_get_default_account_id(app: AppHandle) -> Result<Option<String>, String> {
    let file = load_accounts(&app)?;
    Ok(file.default_account_id)
}

// ─── PR3 — account CRUD commands ──────────────────────────────────────────
//
// PR2 shipped the schema + migration + default-account spawn helper. PR3
// adds the commands the Settings → Accounts pane (and the future PR4
// window-chrome switcher) needs to ACTUALLY manage N accounts: create,
// remove, refresh-status, rename, recolor, and the window/default
// bindings. None of these touch credential files directly — they always
// shell out to `claude auth` for credential ops, in line with the
// "Glyph never implements OAuth" constraint from v0.3.

// Default palette for new accounts. PR4 will let the user pick a custom
// hex; PR3 cycles through this list based on how many accounts already
// exist. Twelve entries keeps repetition unlikely in realistic use (most
// users will have 2-4 accounts) without forcing a custom-color picker
// in v0.5 PR3.
const ACCOUNT_PALETTE: &[&str] = &[
    "#3b82f6", // blue
    "#10b981", // emerald
    "#f59e0b", // amber
    "#ef4444", // red
    "#8b5cf6", // violet
    "#ec4899", // pink
    "#14b8a6", // teal
    "#f97316", // orange
    "#6366f1", // indigo
    "#84cc16", // lime
    "#06b6d4", // cyan
    "#a855f7", // purple
];

fn next_palette_color(used: &[String]) -> String {
    for c in ACCOUNT_PALETTE {
        if !used.iter().any(|u| u.eq_ignore_ascii_case(c)) {
            return (*c).to_string();
        }
    }
    // All palette colors used — wrap around. v0.5 PR3 doesn't gate on
    // this; PR4 settings will let the user pick a custom hex anyway.
    ACCOUNT_PALETTE[used.len() % ACCOUNT_PALETTE.len()].to_string()
}

// Hex-color sanity check. Accepts `#RRGGBB` and `#RGB` shorthand only —
// no rgba(), no named colors. Defense-in-depth so a frontend bug can't
// inject arbitrary CSS into the per-tab indicator style attribute.
fn is_valid_hex_color(s: &str) -> bool {
    if !s.starts_with('#') {
        return false;
    }
    let hex = &s[1..];
    if hex.len() != 3 && hex.len() != 6 {
        return false;
    }
    hex.chars().all(|c| c.is_ascii_hexdigit())
}

// Sanity bounds on label length so a runaway frontend can't write a
// gigabyte-string into accounts.json and break subsequent loads. Real
// labels are ~8-24 chars ("Personal", "Work", "Client Acme").
const MAX_ACCOUNT_LABEL_LEN: usize = 64;

#[tauri::command]
fn glyph_add_account(
    app: AppHandle,
    label: Option<String>,
    color: Option<String>,
) -> Result<String, String> {
    let mut file = load_accounts(&app)?;

    // Generate the new id + dir BEFORE we mutate the in-memory file so a
    // failure to create the dir leaves accounts.json untouched.
    let new_id = uuid::Uuid::new_v4().to_string();
    let dir = account_dir_for(&app, &new_id)?;
    std::fs::create_dir_all(&dir).map_err(|e| {
        format!("create accounts/{}: {}", new_id, e)
    })?;

    let resolved_label = match label.as_deref() {
        Some(s) if !s.trim().is_empty() => {
            let trimmed = s.trim();
            if trimmed.len() > MAX_ACCOUNT_LABEL_LEN {
                return Err(format!(
                    "label too long ({} chars, max {})",
                    trimmed.len(),
                    MAX_ACCOUNT_LABEL_LEN
                ));
            }
            trimmed.to_string()
        }
        _ => format!("Account {}", file.accounts.len() + 1),
    };

    let resolved_color = match color.as_deref() {
        Some(c) if is_valid_hex_color(c) => c.to_string(),
        Some(other) => {
            log::warn!(
                "[glyph account] add_account rejected invalid color {:?}; using palette",
                other
            );
            let used: Vec<String> =
                file.accounts.iter().map(|a| a.color.clone()).collect();
            next_palette_color(&used)
        }
        None => {
            let used: Vec<String> =
                file.accounts.iter().map(|a| a.color.clone()).collect();
            next_palette_color(&used)
        }
    };

    file.accounts.push(Account {
        id: new_id.clone(),
        label: resolved_label.clone(),
        color: resolved_color.clone(),
        added_at: now_unix_ms(),
        last_known: LastKnown::default(),
    });

    // First-account convenience: if this is the very first add, also
    // set it as default + main-window default. Subsequent adds do NOT
    // steal the default — the user can change it explicitly via
    // `glyph_set_default_account` or the window-chrome switcher.
    let became_default = file.default_account_id.is_none();
    if became_default {
        file.default_account_id = Some(new_id.clone());
        file.per_window_account
            .insert("main".to_string(), new_id.clone());
    }

    save_accounts(&app, &file)?;

    // If this add just established the default (first account on a
    // fresh install, or first re-add after the user accidentally
    // removed their only account), adopt any orphan sessions. Same
    // reasoning as ensure_first_account — closes the PR3 step 16 bug
    // for both code paths into account creation.
    if became_default {
        let app_local = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("app_local_data_dir: {}", e))?;
        if let Err(e) = stamp_account_id_on_legacy_state(&app_local, &new_id) {
            log::warn!("[glyph account] add_account: stamp failed: {}", e);
        }
    }

    log::info!(
        "[glyph account] add_account id={} label={:?} color={} total={} became_default={}",
        new_id,
        resolved_label,
        resolved_color,
        file.accounts.len(),
        became_default
    );
    Ok(new_id)
}

// One open conversation that prevents removal. `title` is the user-
// visible label the Session has in the frontend ("Untitled" if blank);
// `uid` is for keying; `window_label` is "main" for the main window or
// the popout's tauri label, so the UI can group / focus the right
// window when surfacing the list.
#[derive(Serialize, Clone, Debug)]
struct OpenSessionRef {
    uid: String,
    title: String,
    window_label: String,
}

// Result of remove_account: either Removed (clean) or InUse with the
// list of open sessions that block removal. Per the plan's Q-D
// resolution: only CURRENTLY-OPEN tabs block; archived sessions become
// read-only (do NOT block). And we enumerate via Tauri's open-window
// list so closed-popout state files don't pollute the count.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum RemoveAccountResult {
    Removed {
        remaining: usize,
        new_default: Option<String>,
    },
    InUse {
        sessions: Vec<OpenSessionRef>,
        archived_count: usize,
        window_labels: Vec<String>,
    },
}

#[tauri::command]
fn glyph_remove_account(
    app: AppHandle,
    account_id: String,
) -> Result<RemoveAccountResult, String> {
    let mut file = load_accounts(&app)?;
    if !file.accounts.iter().any(|a| a.id == account_id) {
        return Err(format!("account not found: {}", account_id));
    }
    let removing_default =
        file.default_account_id.as_deref() == Some(account_id.as_str());

    // Scan currently-open windows' state files for sessions that carry
    // this accountId. Per the plan's Q-D resolution: ONLY currently-
    // open tabs block removal. Archived sessions in those files become
    // read-only on removal (counted separately for the user's
    // information but don't block). Closed-popout state files
    // (state-session-XXXX.json for popouts the user closed long ago)
    // are NOT counted — they're effectively archived too.
    //
    // CRITICAL: sessions created BEFORE PR2's stamping fix may have no
    // `accountId` field. They belong implicitly to whoever the default
    // account is. So when removing the CURRENT DEFAULT, unstamped
    // sessions count as "in use" — otherwise we'd silently orphan them.
    let (open_sessions, archived_count) =
        collect_open_sessions_using_account(&app, &account_id, removing_default);
    let in_use_window_labels: Vec<String> = file
        .per_window_account
        .iter()
        .filter_map(|(label, id)| if id == &account_id { Some(label.clone()) } else { None })
        .collect();

    if !open_sessions.is_empty() {
        log::info!(
            "[glyph account] remove_account blocked id={} open_sessions={} archived={} windows={}",
            account_id,
            open_sessions.len(),
            archived_count,
            in_use_window_labels.len()
        );
        return Ok(RemoveAccountResult::InUse {
            sessions: open_sessions,
            archived_count,
            window_labels: in_use_window_labels,
        });
    }

    // Safe to remove. Strip from accounts list + perWindowAccount + pick
    // a new default if the deleted one was it.
    file.accounts.retain(|a| a.id != account_id);
    file.per_window_account
        .retain(|_, id| id != &account_id);
    let new_default = if file.default_account_id.as_deref() == Some(account_id.as_str()) {
        file.default_account_id = file.accounts.first().map(|a| a.id.clone());
        file.default_account_id.clone()
    } else {
        file.default_account_id.clone()
    };

    save_accounts(&app, &file)?;

    // Delete the account dir AFTER persisting accounts.json — that way if
    // the dir-delete fails (file locked, antivirus), accounts.json is
    // already updated so the orphaned dir is harmless (a future remove
    // retry or app restart can clean it up).
    let dir = account_dir_for(&app, &account_id)?;
    if dir.exists() {
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            log::warn!(
                "[glyph account] remove_account dir cleanup failed id={} err={} (accounts.json already updated)",
                account_id,
                e
            );
        }
    }

    log::info!(
        "[glyph account] remove_account ok id={} remaining={} new_default={:?}",
        account_id,
        file.accounts.len(),
        new_default
    );
    Ok(RemoveAccountResult::Removed {
        remaining: file.accounts.len(),
        new_default,
    })
}

// Collects OPEN sessions (in currently-open windows' `sessions` array)
// that belong to the given account, plus a COUNT of archived sessions
// that belong to the account (informational only — archived doesn't
// block removal per the plan's Q-D resolution).
//
// `account_is_default` controls how unstamped sessions are treated:
//   * true  -> sessions with no/null/empty `accountId` count as belonging
//              to this account (they belong implicitly to "whoever is
//              default"). Critical so removing the default doesn't
//              silently orphan pre-PR2 sessions.
//   * false -> only sessions with explicit `accountId == account_id`
//              match.
//
// We enumerate via `app.webview_windows()` instead of globbing every
// `state*.json` on disk because old popout windows leave stale state
// files indefinitely (the v0.1 dev install accumulated 127 of them on
// Yoav's machine). Those files don't represent open tabs; counting them
// would inflate the "in use" list with conversations the user can't
// even see. By iterating ONLY currently-open windows, the user gets a
// list that matches what they actually have on screen.
//
// State file naming: main window -> `state.json`; popouts ->
// `state-<label>.json`. Matches `state_file_path_for` above.
fn collect_open_sessions_using_account(
    app: &AppHandle,
    account_id: &str,
    account_is_default: bool,
) -> (Vec<OpenSessionRef>, usize) {
    let mut open: Vec<OpenSessionRef> = Vec::new();
    let mut archived_count: usize = 0;

    let matches_session = |obj: &serde_json::Map<String, Value>| -> bool {
        let stamped = obj.get("accountId").and_then(|v| v.as_str());
        match stamped {
            Some(s) if !s.is_empty() => s == account_id,
            _ => account_is_default,
        }
    };

    // Mirrors handleCloseSession's archive predicate in App.tsx:
    // a session is "real" iff it has a claudeSessionId OR at least one
    // message. Empty placeholders (the auto-created "שיחה 1" that fires
    // whenever the tab list goes to zero) are NOT real and must NOT
    // block account removal — otherwise Close All loops forever because
    // closing the last tab spawns a new empty one (the
    // 2026-05-17 PR3 follow-up loop bug).
    let is_real_session = |obj: &serde_json::Map<String, Value>| -> bool {
        let has_claude_id = obj
            .get("claudeSessionId")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        let has_messages = obj
            .get("messages")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        has_claude_id || has_messages
    };

    let session_summary = |obj: &serde_json::Map<String, Value>,
                           window_label: &str|
     -> Option<OpenSessionRef> {
        let uid = obj.get("uid").and_then(|v| v.as_str())?.to_string();
        let title = obj
            .get("title")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled")
            .to_string();
        Some(OpenSessionRef {
            uid,
            title,
            window_label: window_label.to_string(),
        })
    };

    // Iterate ALL currently-open windows. For each, derive the state
    // file path that window owns and walk its `sessions` (block) and
    // `archivedSessions` (count for info, don't block).
    for (label, _window) in app.webview_windows() {
        let path = match state_file_path_for(app, &label) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let Ok(content) = std::fs::read_to_string(&path) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&content) else { continue };

        let walk_array =
            |arr: &Vec<Value>,
             label: &str,
             open: &mut Vec<OpenSessionRef>,
             matches: bool| {
                for session in arr {
                    if let Some(sobj) = session.as_object() {
                        if matches_session(sobj) && is_real_session(sobj) && matches {
                            if let Some(s) = session_summary(sobj, label) {
                                open.push(s);
                            }
                        }
                    }
                }
            };

        if let Some(obj) = v.as_object() {
            if let Some(arr) = obj.get("sessions").and_then(|x| x.as_array()) {
                walk_array(arr, &label, &mut open, true);
            }
            if let Some(arr) = obj.get("archivedSessions").and_then(|x| x.as_array()) {
                for session in arr {
                    if let Some(sobj) = session.as_object() {
                        // Archived sessions ARE always "real" by
                        // definition (the frontend wouldn't archive a
                        // placeholder), but apply the predicate
                        // defensively in case some future code path
                        // archives empty stubs.
                        if matches_session(sobj) && is_real_session(sobj) {
                            archived_count += 1;
                        }
                    }
                }
            }
        } else if let Some(arr) = v.as_array() {
            // Older bare-array shape — treat as `sessions`.
            walk_array(arr, &label, &mut open, true);
        }
    }

    (open, archived_count)
}

// Spawns `claude auth status --json` against this account's configDir,
// updates the account's `lastKnown` snapshot in accounts.json, and
// returns the updated value. The frontend calls this on app start (for
// each account), after a successful login, and on the Account modal's
// refresh button.
#[tauri::command]
async fn glyph_refresh_account_status(
    app: AppHandle,
    account_id: String,
) -> Result<LastKnown, String> {
    // Validate the account exists before spawning anything.
    {
        let file = load_accounts(&app)?;
        if !file.accounts.iter().any(|a| a.id == account_id) {
            return Err(format!("account not found: {}", account_id));
        }
    }

    let mut cmd = glyph_claude_command_for(&app, &account_id)?;
    let output = cmd
        .arg("auth")
        .arg("status")
        .arg("--json")
        .output()
        .await
        .map_err(|e| format!("spawn `claude auth status`: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let parsed: Value = match serde_json::from_str(stdout.trim()) {
        Ok(v) => v,
        Err(e) => {
            log::warn!(
                "[glyph account] refresh_account_status parse fail account={} stderr={:?} err={}",
                account_id,
                String::from_utf8_lossy(&output.stderr).trim(),
                e
            );
            // Don't propagate — write an "unknown" snapshot so the UI
            // shows "status unknown" rather than crashing.
            let unknown = LastKnown {
                checked_at: Some(now_unix_ms()),
                ..Default::default()
            };
            persist_last_known(&app, &account_id, &unknown)?;
            return Ok(unknown);
        }
    };

    // Map the CLI's JSON shape to our `LastKnown`. The CLI's keys are
    // `loggedIn`, `email`, `orgName`, `subscriptionType`, `authMethod`,
    // `expiresAt` (last is rare — most flows don't expose it).
    let last = LastKnown {
        email: parsed.get("email").and_then(|v| v.as_str()).map(String::from),
        org: parsed.get("orgName").and_then(|v| v.as_str()).map(String::from),
        subscription: parsed
            .get("subscriptionType")
            .and_then(|v| v.as_str())
            .map(String::from),
        auth_method: parsed
            .get("authMethod")
            .and_then(|v| v.as_str())
            .map(String::from),
        logged_in: parsed.get("loggedIn").and_then(|v| v.as_bool()),
        expires_at: parsed.get("expiresAt").and_then(|v| v.as_i64()),
        checked_at: Some(now_unix_ms()),
    };
    persist_last_known(&app, &account_id, &last)?;
    log::info!(
        "[glyph account] refresh_account_status account={} loggedIn={:?} email={:?}",
        account_id,
        last.logged_in,
        last.email
    );
    Ok(last)
}

fn persist_last_known(
    app: &AppHandle,
    account_id: &str,
    last: &LastKnown,
) -> Result<(), String> {
    let mut file = load_accounts(app)?;
    if let Some(acct) = file.accounts.iter_mut().find(|a| a.id == account_id) {
        acct.last_known = last.clone();
        save_accounts(app, &file)?;
    }
    Ok(())
}

#[tauri::command]
fn glyph_set_default_account(
    app: AppHandle,
    account_id: String,
) -> Result<(), String> {
    let mut file = load_accounts(&app)?;
    if !file.accounts.iter().any(|a| a.id == account_id) {
        return Err(format!("account not found: {}", account_id));
    }
    file.default_account_id = Some(account_id.clone());
    save_accounts(&app, &file)?;
    log::info!("[glyph account] set_default_account id={}", account_id);
    Ok(())
}

#[tauri::command]
fn glyph_set_window_account(
    app: AppHandle,
    window_label: String,
    account_id: String,
) -> Result<(), String> {
    let mut file = load_accounts(&app)?;
    if !file.accounts.iter().any(|a| a.id == account_id) {
        return Err(format!("account not found: {}", account_id));
    }
    file.per_window_account
        .insert(window_label.clone(), account_id.clone());
    save_accounts(&app, &file)?;
    log::info!(
        "[glyph account] set_window_account window={} account={}",
        window_label,
        account_id
    );
    Ok(())
}

#[tauri::command]
fn glyph_set_account_label(
    app: AppHandle,
    account_id: String,
    label: String,
) -> Result<(), String> {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        return Err("label cannot be empty".to_string());
    }
    if trimmed.len() > MAX_ACCOUNT_LABEL_LEN {
        return Err(format!(
            "label too long ({} chars, max {})",
            trimmed.len(),
            MAX_ACCOUNT_LABEL_LEN
        ));
    }
    let mut file = load_accounts(&app)?;
    let acct = file
        .accounts
        .iter_mut()
        .find(|a| a.id == account_id)
        .ok_or_else(|| format!("account not found: {}", account_id))?;
    acct.label = trimmed.to_string();
    save_accounts(&app, &file)?;
    log::info!(
        "[glyph account] set_account_label id={} label={:?}",
        account_id,
        trimmed
    );
    Ok(())
}

#[tauri::command]
fn glyph_set_account_color(
    app: AppHandle,
    account_id: String,
    color: String,
) -> Result<(), String> {
    if !is_valid_hex_color(&color) {
        return Err(format!("invalid hex color: {}", color));
    }
    let mut file = load_accounts(&app)?;
    let acct = file
        .accounts
        .iter_mut()
        .find(|a| a.id == account_id)
        .ok_or_else(|| format!("account not found: {}", account_id))?;
    acct.color = color.clone();
    save_accounts(&app, &file)?;
    log::info!(
        "[glyph account] set_account_color id={} color={}",
        account_id,
        color
    );
    Ok(())
}

// Asks the target window to close a specific session by uid. The actual
// archive + state save happens in the frontend (handleCloseSession owns
// the React state). This command is just the cross-window dispatcher so
// the Settings → Accounts pane can close sessions in popout windows the
// user doesn't have focused.
//
// If the target window is closed, the event is silently dropped (Tauri's
// emit_to no-ops on missing labels). The caller (Settings UI) should
// re-call glyph_remove_account after a short delay to re-check whether
// the requested closes actually landed.
#[tauri::command]
fn glyph_request_close_session(
    app: AppHandle,
    window_label: String,
    uid: String,
) -> Result<(), String> {
    log::info!(
        "[glyph account] request_close_session window={} uid={}",
        window_label,
        uid
    );
    app.emit_to(
        window_label.as_str(),
        "glyph:close-session-request",
        serde_json::json!({ "uid": uid }),
    )
    .map_err(|e| format!("emit_to {}: {}", window_label, e))
}

// Phase 0.6: opens (or reveals) the per-account settings.json in the
// user's default editor / file manager. Seeds the file first if it
// doesn't exist so the user always lands on a real file rather than a
// "no such file" toast. The frontend (Settings > Accounts > Edit
// settings.json link) calls this.
#[tauri::command]
fn glyph_open_account_settings_file(
    app: AppHandle,
    account_id: String,
) -> Result<String, String> {
    let dir = account_dir_for(&app, &account_id)?;
    std::fs::create_dir_all(&dir).map_err(|e| {
        format!("mkdir accounts/{}: {}", account_id, e)
    })?;
    let path = dir.join("settings.json");
    if !path.exists() {
        // Seed first so the user opens a real file. If ~/.claude/
        // settings.json is missing too, write an empty `{}` placeholder
        // so the OS launcher doesn't refuse to open a zero-byte file
        // on some platforms.
        seed_account_settings_file(&app, &path, &account_id);
        if !path.exists() {
            std::fs::write(&path, "{\n}\n")
                .map_err(|e| format!("write placeholder settings.json: {}", e))?;
            log::info!(
                "[glyph account] open_settings_file wrote empty placeholder account={}",
                account_id
            );
        }
    }
    let path_str = path.to_string_lossy().to_string();
    log::info!(
        "[glyph account] open_settings_file account={} path={}",
        account_id,
        path_str
    );
    // Hand off to the existing OS default-app launcher used by the
    // file tree's "Open with default app" action. Same code path on
    // Windows: `cmd /c start "" "<path>"` — detached so the spawned
    // editor doesn't tie its lifetime to Glyph.
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/c", "start", "", &path_str])
            .spawn()
            .map_err(|e| format!("start failed: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path_str)
            .spawn()
            .map_err(|e| format!("open failed: {}", e))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path_str)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {}", e))?;
    }
    Ok(path_str)
}

#[tauri::command]
fn glyph_ack_multi_account_tos(app: AppHandle) -> Result<u64, String> {
    let mut file = load_accounts(&app)?;
    let ts = now_unix_ms();
    file.multi_account_tos_acknowledged_at = Some(ts);
    save_accounts(&app, &file)?;
    log::info!("[glyph account] multi-account ToS acknowledged at={}", ts);
    Ok(ts)
}

// Spawns `claude auth login` targeting a SPECIFIC account's configDir.
// Same streaming + supervisor + cancel semantics as the existing
// `glyph_auth_login` (which still exists as the default-account wrapper
// for the v0.3 Account modal). Used by the Settings → Accounts pane
// when adding a second account or re-signing into an existing one.
//
// Important: the account row MUST already exist in accounts.json before
// this is called (otherwise glyph_claude_command_for would refuse to
// create the dir under a non-account uuid). The PR3 flow is:
//   1. Frontend: glyph_add_account → returns new_id
//   2. Frontend: glyph_login_account(new_id, mode) → spawn login
//   3. On `glyph:auth:login:done` ok=true → glyph_refresh_account_status(new_id)
#[tauri::command]
async fn glyph_login_account(
    app: AppHandle,
    account_id: String,
    mode: String,
    state: tauri::State<'_, AuthLoginChild>,
) -> Result<(), String> {
    let flag = match mode.as_str() {
        "claudeai" => "--claudeai",
        "console" => "--console",
        other => {
            log::warn!(
                "[glyph account] login_account rejected unknown mode={:?}",
                other
            );
            return Err(format!("unknown login mode: {}", other));
        }
    };

    // Validate the account exists before spawning anything.
    {
        let file = load_accounts(&app)?;
        if !file.accounts.iter().any(|a| a.id == account_id) {
            return Err(format!("account not found: {}", account_id));
        }
    }

    // Cancel any prior in-flight login. Shared single-slot state with
    // `glyph_auth_login` so the two cannot fight over the same Child.
    if let Some(mut prior) = state.0.lock().unwrap().take() {
        log::info!("[glyph account] login_account replacing in-flight child");
        let _ = prior.start_kill();
    }

    log::info!(
        "[glyph account] login_account dispatch account={} mode={}",
        account_id,
        mode
    );

    let mut cmd = glyph_claude_command_for(&app, &account_id)?;
    cmd.arg("auth")
        .arg("login")
        .arg(flag)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn `claude auth login`: {}", e))?;
    let pid = child.id().unwrap_or(0);
    log::info!(
        "[glyph account] login_account spawn account={} pid={} mode={}",
        account_id,
        pid,
        mode
    );

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    *state.0.lock().unwrap() = Some(child);

    // Stream stdout for the OAuth URL. Same regex + event shape as the
    // legacy `glyph_auth_login` so the Account modal's existing
    // listeners on `glyph:auth:login:url` and `glyph:auth:login:done`
    // work identically when triggered from the new Settings flow.
    if let Some(s) = stdout {
        let app_clone = app.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(s).lines();
            let mut url_emitted = false;
            while let Ok(Some(line)) = reader.next_line().await {
                let _ = app_clone.emit(
                    "glyph:auth:login:line",
                    AuthLoginLine {
                        stream: "stdout",
                        text: line.clone(),
                    },
                );
                if !url_emitted {
                    if let Some(url) = extract_oauth_url(&line) {
                        log::info!("[glyph account] login_account url received");
                        url_emitted = true;
                        let _ = app_clone
                            .emit("glyph:auth:login:url", AuthLoginUrl { url });
                    }
                }
            }
        });
    }

    if let Some(s) = stderr {
        let app_clone = app.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(s).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let _ = app_clone.emit(
                    "glyph:auth:login:line",
                    AuthLoginLine {
                        stream: "stderr",
                        text: line,
                    },
                );
            }
        });
    }

    let app_supervisor = app.clone();
    let child_slot = state.0.clone();
    let account_for_log = account_id.clone();
    tokio::spawn(async move {
        let waited = {
            let mut g = child_slot.lock().unwrap();
            g.take()
        };
        let Some(mut child) = waited else { return };
        let wait = tokio::time::timeout(
            Duration::from_secs(AUTH_LOGIN_TIMEOUT_SECS),
            child.wait(),
        )
        .await;
        match wait {
            Ok(Ok(status)) => {
                let code = status.code();
                let ok = status.success();
                let reason = if ok { "exit_ok" } else { "exit_nonzero" }.to_string();
                log::info!(
                    "[glyph account] login_account finished account={} ok={} code={:?}",
                    account_for_log,
                    ok,
                    code
                );
                let _ = app_supervisor.emit(
                    "glyph:auth:login:done",
                    AuthLoginDone { ok, code, reason },
                );
            }
            Ok(Err(e)) => {
                log::error!(
                    "[glyph account] login_account wait error account={}: {}",
                    account_for_log,
                    e
                );
                let _ = app_supervisor.emit(
                    "glyph:auth:login:done",
                    AuthLoginDone {
                        ok: false,
                        code: None,
                        reason: format!("wait_error:{}", e),
                    },
                );
            }
            Err(_) => {
                log::warn!(
                    "[glyph account] login_account timeout account={} after {}s",
                    account_for_log,
                    AUTH_LOGIN_TIMEOUT_SECS
                );
                let _ = child.start_kill();
                let _ = app_supervisor.emit(
                    "glyph:auth:login:done",
                    AuthLoginDone {
                        ok: false,
                        code: None,
                        reason: "timeout".to_string(),
                    },
                );
            }
        }
    });

    Ok(())
}

// ─── End Phase 0.5 multi-account module ────────────────────────────────────

// Ease-out cubic. Matches the JS `cubic-bezier(0.33, 1, 0.68, 1)` curve
// applied to the sidebar's CSS width transition on the frontend, so the
// window-bounds animation and the sidebar-width animation track each other
// frame-for-frame.
fn ease_out_cubic(t: f64) -> f64 {
    let inv = 1.0 - t.clamp(0.0, 1.0);
    1.0 - inv * inv * inv
}

// Animate the window position+size in lockstep with the sidebar's CSS width
// transition. The chat content is centered in a content area whose width is
// `window_width - sidebar_width - toggle`. By growing the window's outer
// width at the same rate as the sidebar's inner width, that content area
// stays a constant width throughout the animation — the chat doesn't
// re-center, it stays still while the sidebar slides into view from the
// left. This is the only way to avoid the visible "jump" the earlier
// atomic-snap implementation produced (chat re-centered for ~1 paint
// between the React render and the OS resize).
//
// Returns the leftward growth that was *targeted* (so the matching close
// knows how much to shift back). Spawns a tokio task that drives the
// animation at ~60Hz via raw SetWindowPos on Windows; returns immediately
// so the JS-side CSS transition can start in the same paint frame.
//
// Sync the OS window class brush (`hbrBackground`) to a specific RGB color.
// This is what the OS uses to erase newly-exposed pixel areas during a
// window resize. If it doesn't match the page's actual rendered bg, the
// per-frame sidebar-toggle resize exposes a visible vertical strip at the
// window's right edge (where WebView2's swap chain lags one frame behind
// the OS HWND growth).
//
// Tauri's own `setBackgroundColor` is supposed to set this on Windows but
// in practice the visible flash persists with just that API in place, so
// we go direct to Win32 with `SetClassLongPtrW(GCLP_HBRBACKGROUND)` to
// guarantee the brush is updated.
//
// Called from `applyTheme` in JS so the brush always tracks the active
// theme — no hardcoded color, works in both light and dark.
#[tauri::command]
fn glyph_set_window_class_bg(
    webview: tauri::WebviewWindow,
    r: u8,
    g: u8,
    b: u8,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Gdi::{
            CreateSolidBrush, DeleteObject, InvalidateRect,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetClassLongPtrW, GCLP_HBRBACKGROUND,
        };
        let hwnd = webview.hwnd().map_err(|e| format!("hwnd: {}", e))?;
        // COLORREF on Windows is 0x00BBGGRR — note the byte order is BGR.
        let color: u32 = ((b as u32) << 16) | ((g as u32) << 8) | (r as u32);
        // SAFETY: hwnd is valid for the lifetime of the window; CreateSolidBrush
        // allocates a GDI brush owned by us, which we transfer ownership of to
        // the window class via SetClassLongPtrW. The previously-installed brush
        // (returned by SetClassLongPtrW) we then free with DeleteObject so we
        // don't leak it across theme switches.
        unsafe {
            let new_brush = CreateSolidBrush(color);
            if new_brush.is_null() {
                return Err("CreateSolidBrush returned NULL".into());
            }
            let old = SetClassLongPtrW(hwnd.0 as _, GCLP_HBRBACKGROUND, new_brush as isize);
            if old != 0 {
                DeleteObject(old as _);
            }
            // QA finding: SetClassLongPtrW changes the class brush but
            // does NOT force a repaint. Windows uses the new brush only
            // on the NEXT WM_ERASEBKGND - which a SetWindowPos-driven
            // sidebar resize doesn't necessarily fire (the OS blits
            // existing pixels and only erases newly-exposed slivers,
            // using whatever brush was cached at the start of the
            // operation). Result: theme switch sets the new brush, but
            // the sidebar's next grow paints the right-edge sliver with
            // the STALE brush. User sees a one-frame light flash at
            // the right edge despite hbrBackground being correctly set
            // per our logs.
            //
            // InvalidateRect(NULL, TRUE) marks the whole client area
            // dirty AND schedules WM_ERASEBKGND with the now-current
            // brush. After this call, subsequent sidebar resizes use
            // the new brush from the very first frame.
            let _ = InvalidateRect(hwnd.0 as _, std::ptr::null(), 1);
        }
        eprintln!("[glyph theme] set hbrBackground = rgb({}, {}, {}) + invalidated", r, g, b);
    }
    #[cfg(not(windows))]
    {
        let _ = (webview, r, g, b);
    }
    Ok(())
}

// Re-build the system-tray menu with localized labels. Called from the
// frontend after i18n boots and whenever the user changes language in
// Settings. Without this, the tray menu stays whatever the setup()
// initial labels were (Hebrew, the existing default).
//
// IDs (tray-show / tray-new / tray-quit) stay literal — they're the
// event keys the on_menu_event handler in setup() matches against,
// not user-visible text.
//
// Plan: _plans/2026-05-17-i18n-english-rtl-preserved.md.
#[tauri::command]
fn glyph_update_tray_labels(
    app: tauri::AppHandle,
    show: String,
    new_session: String,
    quit: String,
) -> Result<(), String> {
    let tray = app
        .tray_by_id("glyph-tray")
        .ok_or_else(|| "tray 'glyph-tray' not found".to_string())?;
    let menu = Menu::with_items(
        &app,
        &[
            &MenuItem::with_id(&app, "tray-show", &show, true, None::<&str>)
                .map_err(|e| format!("build tray-show: {}", e))?,
            &MenuItem::with_id(&app, "tray-new", &new_session, true, None::<&str>)
                .map_err(|e| format!("build tray-new: {}", e))?,
            &PredefinedMenuItem::separator(&app)
                .map_err(|e| format!("build separator: {}", e))?,
            &MenuItem::with_id(&app, "tray-quit", &quit, true, None::<&str>)
                .map_err(|e| format!("build tray-quit: {}", e))?,
        ],
    )
    .map_err(|e| format!("build menu: {}", e))?;
    tray.set_menu(Some(menu))
        .map_err(|e| format!("set tray menu: {}", e))?;
    eprintln!(
        "[glyph tray locale] updated labels show={:?} new={:?} quit={:?}",
        show, new_session, quit
    );
    Ok(())
}

// Rapid toggling is handled via the SidebarAnim generation counter — each
// new invocation bumps the counter, in-flight tasks abort when they see
// they're no longer the current generation.
#[tauri::command]
async fn glyph_animate_sidebar_resize(
    webview: tauri::WebviewWindow,
    state: tauri::State<'_, SidebarAnim>,
    side: String,
    opening: bool,
    sidebar_css_width: f64,
    leftward_growth_to_undo: i32,
    duration_ms: u64,
) -> Result<i32, String> {
    let scale = webview
        .scale_factor()
        .map_err(|e| format!("scale_factor: {}", e))?;
    let sidebar_px = (sidebar_css_width * scale).round() as i32;
    let outer_pos = webview
        .outer_position()
        .map_err(|e| format!("outer_position: {}", e))?;
    let outer_size = webview
        .outer_size()
        .map_err(|e| format!("outer_size: {}", e))?;

    let is_right = side == "right";
    let (target_x, target_outer_w, applied_left_growth) = if opening {
        let monitor = webview
            .current_monitor()
            .map_err(|e| format!("current_monitor: {}", e))?;
        if is_right {
            // Right sidebar: prefer growing the window rightward into
            // available monitor space. When the window is flush against
            // the monitor's right edge, fall back to growing leftward
            // for the remainder — mirror of the left sidebar's flush-
            // left degenerate case. The "applied_left_growth" we return
            // here is the leftward shift portion (>=0); on close it's
            // undone the same way as for the left sidebar.
            let monitor_right = monitor
                .as_ref()
                .map(|m| m.position().x + m.size().width as i32)
                .unwrap_or(outer_pos.x + outer_size.width as i32);
            let right_room =
                (monitor_right - (outer_pos.x + outer_size.width as i32)).max(0);
            let right_growth = sidebar_px.min(right_room);
            let leftover_growth = sidebar_px - right_growth;
            (
                outer_pos.x - leftover_growth,
                (outer_size.width as i32 + sidebar_px).max(1),
                leftover_growth,
            )
        } else {
            let monitor_left = monitor.map(|m| m.position().x).unwrap_or(0);
            let left_room = (outer_pos.x - monitor_left).max(0);
            let left_growth = sidebar_px.min(left_room);
            (
                outer_pos.x - left_growth,
                (outer_size.width as i32 + sidebar_px).max(1),
                left_growth,
            )
        }
    } else {
        (
            outer_pos.x + leftward_growth_to_undo,
            (outer_size.width as i32 - sidebar_px).max(1),
            0,
        )
    };

    let start_x = outer_pos.x;
    let start_w = outer_size.width as i32;
    let y = outer_pos.y;
    let h = outer_size.height as i32;

    eprintln!(
        "[glyph sidebar] animate side={} opening={} sidebar_px={} from=({}, {}/{}) -> to=({}, {}/{}) over {}ms",
        side, opening, sidebar_px, start_x, start_w, h, target_x, target_outer_w, h, duration_ms
    );

    // Bump generation and capture our slot so a later invocation can cancel us.
    // Currently a single counter spans both sides: if the user toggles the
    // OTHER sidebar mid-animation, the in-flight task aborts and the freshly-
    // started one takes over the SetWindowPos stream. In practice 200ms is
    // short enough that this is rare; if it becomes visible we'll split per
    // side and merge their contributions cooperatively.
    let my_gen = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let gen_arc = Arc::clone(&state.generation);
    let webview_clone = webview.clone();
    let side_log = side.clone();

    tokio::spawn(async move {
        let started = Instant::now();
        let total = Duration::from_millis(duration_ms.max(1));
        let mut ticker = tokio::time::interval(Duration::from_millis(16));
        // First tick fires immediately; that's fine — gives us a frame at
        // progress~0 right away to align with the CSS transition's first frame.
        ticker.tick().await;

        loop {
            // Newer animation has started — bail out so we don't fight it.
            if gen_arc.load(Ordering::SeqCst) != my_gen {
                eprintln!(
                    "[glyph sidebar] anim side={} gen={} superseded; aborting",
                    side_log, my_gen
                );
                return;
            }

            let elapsed = started.elapsed();
            let progress = (elapsed.as_secs_f64() / total.as_secs_f64()).min(1.0);
            let eased = ease_out_cubic(progress);

            let curr_x =
                (start_x as f64 + (target_x - start_x) as f64 * eased).round() as i32;
            let curr_w = (start_w as f64
                + (target_outer_w - start_w) as f64 * eased)
                .round()
                .max(1.0) as i32;

            #[cfg(windows)]
            {
                use windows_sys::Win32::UI::WindowsAndMessaging::{
                    SetWindowPos, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOZORDER,
                };
                let hwnd = match webview_clone.hwnd() {
                    Ok(h) => h.0 as *mut std::ffi::c_void,
                    Err(e) => {
                        eprintln!("[glyph sidebar] hwnd error mid-anim: {}", e);
                        return;
                    }
                };
                // SAFETY: hwnd is owned by this app and remains valid for the
                // window's lifetime; SetWindowPos can be called from any thread
                // and the OS marshals it to the message-pump thread. SWP flags
                // preserve focus and z-order so typing in the composer survives.
                //
                // QA finding (sidebar resize white flash, round 3): added
                // SWP_NOCOPYBITS. By default Windows blits the existing client
                // pixels into the new bounds when the window grows - which
                // means stale right-edge pixels from BEFORE the brush update
                // (when the brush was still white default) get copied forward
                // and only the freshly-exposed sliver gets erased with the
                // current brush. Result: even after applyTheme updates the
                // brush, the FIRST frame of an animation still shows old
                // copied pixels for ~1 frame. With SWP_NOCOPYBITS the whole
                // client area is invalidated on each frame and re-painted
                // with the current brush from scratch. The animation is
                // already at 60Hz so the extra repaint cost is unnoticeable.
                unsafe {
                    SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        curr_x,
                        y,
                        curr_w,
                        h,
                        SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS,
                    );
                }
            }
            #[cfg(not(windows))]
            {
                use tauri::PhysicalSize;
                let _ = webview_clone
                    .set_position(PhysicalPosition::new(curr_x, y));
                let _ = webview_clone
                    .set_size(PhysicalSize::new(curr_w as u32, h as u32));
            }

            if progress >= 1.0 {
                eprintln!(
                    "[glyph sidebar] anim side={} gen={} complete",
                    side_log, my_gen
                );
                return;
            }

            ticker.tick().await;
        }
    });

    Ok(applied_left_growth)
}

// ─── Claude native session listing (M3) ──────────────────────────────
//
// Reads `~/.claude/projects/<encoded-cwd>/*.jsonl` — the conversation
// logs Claude Code writes for every session in a given working
// directory. Separate from glyph_list_claude_sessions above which
// reads `~/.claude/sessions/*.json` (Claude's session-info index, a
// different store with different fields).
//
// We never write to ~/.claude/projects — read-only is enforced by the
// fact that no command in this file calls fs::write on a path that
// resolves under it. Security note per rule 13: paths are constructed
// from the home directory + the caller-supplied cwd encoded via our
// own algorithm; we never accept a raw filesystem path from the
// frontend.

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct ClaudeProjectSessionMeta {
    // Filename minus `.jsonl`. Claude writes session UUIDs as the file
    // stem, so this is what `claude --resume <id>` accepts.
    session_id: String,
    // The encoded directory name this session lives in. For the
    // current-project fetch this matches the caller's encoding of
    // their cwd; for all-projects it lets the React side group rows.
    project_dir: String,
    // Absolute path on disk. Useful for diagnostics + future "reveal
    // in file manager" actions.
    file_path: String,
    // Title heuristic — first 60 chars of the first user message's
    // text content. "(אין תוכן)" when no text was found in the head
    // window (image-only first turns, queue-operation only, etc.).
    title: String,
    // RFC3339 timestamp string from the first user message, when
    // present. Sent as a string so the React side can parse with
    // `new Date(s)` without us pulling chrono into Cargo.toml.
    first_timestamp: Option<String>,
    // File mtime in ms since epoch. Used to sort sessions by recency
    // since we don't scan the whole file for last_message_timestamp.
    last_modified: i64,
    // M4 content search: lowercased concatenation of all user +
    // assistant text content found in the head window, capped at
    // SEARCH_PREVIEW_CAP_BYTES. Lets the right-sidebar search match
    // body content (not just titles) without re-reading the .jsonl on
    // every keystroke. Council pushed back on full-text search for
    // perf reasons; this bounded preview is the compromise — covers
    // the opening few exchanges of every session, misses content past
    // the head window for long conversations.
    search_preview: String,
    // Which Glyph account owns the projects/ root this session was
    // found under. `Some(uuid)` for sessions in `accounts/<uuid>/projects/`;
    // `None` for sessions discovered in the global `~/.claude/projects/`
    // (legacy terminal sessions). The frontend stamps this onto the
    // Session it builds when the user clicks/drags a row, so
    // `start_session` routes `--resume <id>` to the SAME CLAUDE_CONFIG_DIR
    // the JSONL actually lives under. Without this, the save_sessions
    // backstop stamps the window's default account onto a session whose
    // JSONL is under a different account's dir, and `claude --resume`
    // fails with "No conversation found with session ID: …".
    account_id: Option<String>,
    // The cwd claude was spawned under when this session was authored,
    // parsed from the first JSONL line that carries a top-level `cwd`
    // string field. Companion to `project_dir`: `project_dir` is the
    // encoded directory name (lossy — `:` `\` `/` ` ` all collapse to
    // `-`), while `cwd` is the original absolute path that can be
    // passed back to `claude --resume` as `current_dir`. The frontend
    // stamps this onto the freshly-created tab so the resume turn
    // spawns under the SAME cwd the JSONL lives under. Without this,
    // sidebar opens inherit the window's current workspace and
    // `--resume` looks under the wrong project dir.
    cwd: Option<String>,
}

// Per-session cap on the searchable text we ship to the frontend. 16
// KB covers a typical opening exchange (a few user messages + a
// couple of assistant responses) in either Hebrew or English. Bigger
// caps inflate React state and the IPC payload; smaller caps miss
// substantive content.
const SEARCH_PREVIEW_CAP_BYTES: usize = 16 * 1024;

// Claude's `~/.claude/projects/` directory naming algorithm: replace
// path separators (\ and /), drive-letter colons, and spaces with `-`.
// Verified against `c--Projects-claude-terminal` for the cwd
// `c:\Projects\claude terminal` on Yoav's machine, 2026-05-16.
fn encode_cwd_for_claude(cwd: &str) -> String {
    cwd.chars()
        .map(|c| match c {
            '\\' | '/' | ':' | ' ' => '-',
            _ => c,
        })
        .collect()
}

// Read up to `max_bytes` from the start of a file. The session JSONL
// files can be 600k+ tokens; we only need enough head to find the
// first `type:"user"` entry, and bounding the read keeps disk and
// memory usage predictable.
fn read_head_lossy(
    path: &std::path::Path,
    max_bytes: usize,
) -> std::io::Result<String> {
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut buf = vec![0u8; max_bytes];
    let n = f.read(&mut buf)?;
    buf.truncate(n);
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

// Scan the head window and concatenate all user + assistant text
// content into a single lowercase string for substring search.
// Stops at SEARCH_PREVIEW_CAP_BYTES to keep React state bounded. Skips
// image / tool-use content — those aren't searchable text. Lowercased
// here so the React side can `includes(query.toLowerCase())` without
// re-allocating per row per keystroke.
fn extract_search_preview(preview: &str, cap_bytes: usize) -> String {
    let mut out = String::with_capacity(cap_bytes.min(8 * 1024));
    for line in preview.lines() {
        if out.len() >= cap_bytes {
            break;
        }
        let value: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if kind != "user" && kind != "assistant" {
            continue;
        }
        let content = value.get("message").and_then(|m| m.get("content"));
        let mut text_parts: Vec<String> = Vec::new();
        match content {
            Some(Value::String(s)) => text_parts.push(s.clone()),
            Some(Value::Array(arr)) => {
                for item in arr {
                    if item.get("type").and_then(|v| v.as_str()) != Some("text") {
                        continue;
                    }
                    if let Some(s) = item.get("text").and_then(|v| v.as_str()) {
                        text_parts.push(s.to_string());
                    }
                }
            }
            _ => {}
        }
        for piece in text_parts {
            if out.len() >= cap_bytes {
                break;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            let remaining = cap_bytes.saturating_sub(out.len());
            if piece.len() <= remaining {
                out.push_str(&piece);
            } else {
                // Truncate at a UTF-8 char boundary so we never split
                // a Hebrew character in half.
                let mut end = remaining;
                while end > 0 && !piece.is_char_boundary(end) {
                    end -= 1;
                }
                out.push_str(&piece[..end]);
            }
        }
    }
    out.to_lowercase()
}

// Scan the head of a session JSONL for the first user message and
// extract a title heuristic. Returns the title (truncated to 60 chars)
// and the message timestamp as an RFC3339 string when present.
fn parse_first_user_message(preview: &str) -> (String, Option<String>) {
    for line in preview.lines() {
        let value: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if value.get("type").and_then(|v| v.as_str()) != Some("user") {
            continue;
        }
        let ts = value
            .get("timestamp")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let content = value.get("message").and_then(|m| m.get("content"));
        let text = match content {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(arr)) => arr
                .iter()
                .find_map(|item| {
                    if item.get("type").and_then(|v| v.as_str()) != Some("text") {
                        return None;
                    }
                    item.get("text")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                })
                .unwrap_or_default(),
            _ => String::new(),
        };
        if text.trim().is_empty() {
            continue;
        }
        let title: String = text.chars().take(60).collect();
        return (title, ts);
    }
    (String::from("(אין תוכן)"), None)
}

// Scan the head of a session JSONL for the first line that carries a
// top-level `cwd` string field. Claude writes every event line with a
// `cwd` (the working directory the spawn ran in) — we use the first
// one we find as the canonical cwd for this session. Returned to the
// frontend so a sidebar-opened tab can be born with the correct
// workspaceCwd instead of inheriting the window's current workspace.
// Pairs with `account_id` for the two-axis routing problem (account +
// cwd) that `claude --resume` needs to find the JSONL.
fn parse_session_cwd(preview: &str) -> Option<String> {
    for line in preview.lines() {
        let value: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(c) = value.get("cwd").and_then(|v| v.as_str()) {
            if !c.is_empty() {
                return Some(c.to_string());
            }
        }
    }
    None
}

// Scan a single project directory's JSONL files and return their
// metadata. Used by both the current-project and all-projects entry
// points. Skips files that aren't `.jsonl`, files we can't read, and
// files whose head doesn't contain a user message — those last ones
// are usually queue-only sessions that never reached an exchange.
//
// `account_id` is the Glyph account that owns the `projects/` root we're
// scanning (`Some(uuid)` for an accounts/<uuid>/ tree, `None` for the
// global `~/.claude/` tree). Every returned meta gets stamped with this
// so the frontend can route `--resume` back to the correct
// `CLAUDE_CONFIG_DIR` — see the field comment on
// `ClaudeProjectSessionMeta::account_id` for the failure mode this fixes.
fn scan_claude_project_dir(
    project_dir: &std::path::Path,
    account_id: Option<&str>,
) -> std::io::Result<Vec<ClaudeProjectSessionMeta>> {
    let read = std::fs::read_dir(project_dir)?;
    let dir_name = project_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let mut out: Vec<ClaudeProjectSessionMeta> = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let session_id = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };
        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(e) => {
                eprintln!(
                    "[glyph sessions claude] parse error filePath={} error=\"{}\"",
                    path.display(),
                    e
                );
                continue;
            }
        };
        let mtime = metadata
            .modified()
            .ok()
            .and_then(|t| {
                t.duration_since(std::time::SystemTime::UNIX_EPOCH).ok()
            })
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        // Wider head read (128 KB) so search_preview catches more of
        // the opening exchanges, not just the first user message. A
        // single image-base64 payload can eat 100+ KB on its own — the
        // text extractor skips those, so the wider read mostly buys
        // us additional text-bearing lines for search.
        let preview = match read_head_lossy(&path, 128 * 1024) {
            Ok(s) => s,
            Err(e) => {
                eprintln!(
                    "[glyph sessions claude] parse error filePath={} error=\"{}\"",
                    path.display(),
                    e
                );
                continue;
            }
        };
        let (title, first_timestamp) = parse_first_user_message(&preview);
        let search_preview =
            extract_search_preview(&preview, SEARCH_PREVIEW_CAP_BYTES);
        let session_cwd = parse_session_cwd(&preview);
        log::info!(
            "[glyph sessions claude] meta cwd resolved sid={} cwd={:?}",
            session_id.get(..8).unwrap_or(session_id.as_str()),
            session_cwd.as_deref()
        );
        out.push(ClaudeProjectSessionMeta {
            session_id,
            project_dir: dir_name.clone(),
            file_path: path.to_string_lossy().to_string(),
            title,
            first_timestamp,
            last_modified: mtime,
            search_preview,
            account_id: account_id.map(|s| s.to_string()),
            cwd: session_cwd,
        });
    }
    out.sort_by(|a, b| b.last_modified.cmp(&a.last_modified));
    Ok(out)
}

// Validate that a candidate path is still under `~/.claude/projects/`
// after canonicalization. Defense in depth for rule 13 — even though
// the encoded-cwd input comes from React state (not user input), a
// future caller passing a `..\..\..` segment shouldn't escape the
// project root. Returns the canonicalized path on success, an error
// otherwise.
fn ensure_under_claude_projects(
    candidate: &std::path::Path,
    projects_root: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let canonical_candidate = candidate
        .canonicalize()
        .map_err(|e| format!("canonicalize candidate: {}", e))?;
    let canonical_root = projects_root
        .canonicalize()
        .map_err(|e| format!("canonicalize root: {}", e))?;
    if !canonical_candidate.starts_with(&canonical_root) {
        return Err(format!(
            "path traversal attempt: {} not under {}",
            canonical_candidate.display(),
            canonical_root.display()
        ));
    }
    Ok(canonical_candidate)
}

// Returns every projects/ root we should scan for claude-native
// sessions: the global ~/.claude/projects (terminal sessions) plus
// every accounts/<uuid>/projects (Glyph-spawned sessions, one root
// per account). Stable order (global first, then accounts by id) so
// sort-by-date inside scan_claude_project_dir gives consistent UI.
//
// PR4 fix for the v0.5 regression: before this, the sidebar's
// "claude native sessions" only read ~/.claude/projects, so every
// session a user spawned via Glyph (CLAUDE_CONFIG_DIR points at the
// per-account dir which holds its own projects/) was invisible in
// the sidebar.
fn all_claude_projects_roots(
    app: &tauri::AppHandle,
) -> Vec<(std::path::PathBuf, Option<String>)> {
    let mut roots: Vec<(std::path::PathBuf, Option<String>)> = Vec::new();
    if let Ok(home) = app.path().home_dir() {
        let p = home.join(".claude").join("projects");
        if p.exists() {
            roots.push((p, None));
        }
    }
    if let Ok(file) = load_accounts(app) {
        if let Ok(app_local) = app.path().app_local_data_dir() {
            for a in &file.accounts {
                let p = app_local.join("accounts").join(&a.id).join("projects");
                if p.exists() {
                    roots.push((p, Some(a.id.clone())));
                }
            }
        }
    }
    roots
}

#[tauri::command]
async fn glyph_list_claude_project_sessions(
    app: tauri::AppHandle,
    project_cwd: String,
) -> Result<Vec<ClaudeProjectSessionMeta>, String> {
    let started = std::time::Instant::now();
    let encoded = encode_cwd_for_claude(&project_cwd);
    eprintln!(
        "[glyph sessions claude] read start projectCwd=\"{}\" encoded=\"{}\"",
        project_cwd, encoded
    );
    let mut combined: Vec<ClaudeProjectSessionMeta> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (root, account_id) in all_claude_projects_roots(&app) {
        let project_dir = root.join(&encoded);
        if !project_dir.exists() {
            continue;
        }
        let safe_dir = match ensure_under_claude_projects(&project_dir, &root) {
            Ok(p) => p,
            Err(e) => {
                eprintln!(
                    "[glyph sessions claude] skip non-canonical root={} err={}",
                    root.display(),
                    e
                );
                continue;
            }
        };
        match scan_claude_project_dir(&safe_dir, account_id.as_deref()) {
            Ok(rows) => {
                for r in rows {
                    // Dedupe by sessionId across roots — same session
                    // can't exist in two roots simultaneously, but
                    // defensive in case the same dir is bind-mounted
                    // or the user has weird symlinks.
                    if seen.insert(r.session_id.clone()) {
                        combined.push(r);
                    }
                }
            }
            Err(e) => {
                eprintln!(
                    "[glyph sessions claude] scan failed root={} err={}",
                    root.display(),
                    e
                );
            }
        }
    }
    eprintln!(
        "[glyph sessions claude] read done count={} encoded=\"{}\" elapsedMs={}",
        combined.len(),
        encoded,
        started.elapsed().as_millis()
    );
    Ok(combined)
}

#[tauri::command]
async fn glyph_list_all_claude_project_sessions(
    app: tauri::AppHandle,
) -> Result<Vec<ClaudeProjectSessionMeta>, String> {
    let started = std::time::Instant::now();
    let roots = all_claude_projects_roots(&app);
    if roots.is_empty() {
        return Ok(Vec::new());
    }
    eprintln!(
        "[glyph sessions claude] read start scope=\"all projects\" roots={}",
        roots.len()
    );
    let mut combined: Vec<ClaudeProjectSessionMeta> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (projects_root, account_id) in &roots {
        let read = match std::fs::read_dir(projects_root) {
            Ok(r) => r,
            Err(e) => {
                eprintln!(
                    "[glyph sessions claude] read_dir failed root={} err={}",
                    projects_root.display(),
                    e
                );
                continue;
            }
        };
        for entry in read.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let safe = match ensure_under_claude_projects(&path, projects_root) {
                Ok(p) => p,
                Err(e) => {
                    eprintln!(
                        "[glyph sessions claude] skip non-canonical dir {}: {}",
                        path.display(),
                        e
                    );
                    continue;
                }
            };
            match scan_claude_project_dir(&safe, account_id.as_deref()) {
                Ok(entries) => {
                    for r in entries {
                        // Dedupe across roots by sessionId. Same session
                        // file shouldn't appear in two roots in practice
                        // but defensive in case of bind mounts.
                        if seen.insert(r.session_id.clone()) {
                            combined.push(r);
                        }
                    }
                }
                Err(e) => {
                    eprintln!(
                        "[glyph sessions claude] scan dir failed {}: {}",
                        safe.display(),
                        e
                    );
                }
            }
        }
    }
    combined.sort_by(|a, b| b.last_modified.cmp(&a.last_modified));
    eprintln!(
        "[glyph sessions claude] read done scope=\"all\" count={} elapsedMs={}",
        combined.len(),
        started.elapsed().as_millis()
    );
    Ok(combined)
}

// Apply a synchronous delta to the window's outer bounds so the user can
// drag-resize the right (or left) sidebar in real time. Unlike
// glyph_animate_sidebar_resize which runs an easing loop over ~200ms, this
// command applies one SetWindowPos call per invocation and returns
// immediately — pointermove dispatches it at ~60Hz and the visual lag
// stays within a frame.
//
// Semantics (right sidebar):
// - delta_css_width > 0 grows the sidebar. We try to take the room from
//   the natural side first (monitor.right for the right sidebar). When
//   that's exhausted, the remainder shifts the window leftward and adds
//   to current_shift so close can undo it later.
// - delta_css_width < 0 shrinks the sidebar. We undo accumulated shift
//   first (window slides back toward its original x), then trim the
//   remainder off the natural edge.
//
// Bumps the SidebarAnim generation counter so any in-flight open/close
// animation aborts — the drag is the new authoritative source of window
// bounds.
#[tauri::command]
async fn glyph_resize_sidebar_drag(
    webview: tauri::WebviewWindow,
    state: tauri::State<'_, SidebarAnim>,
    side: String,
    delta_css_width: f64,
    current_shift: i32,
) -> Result<i32, String> {
    let scale = webview
        .scale_factor()
        .map_err(|e| format!("scale_factor: {}", e))?;
    let outer_pos = webview
        .outer_position()
        .map_err(|e| format!("outer_position: {}", e))?;
    let outer_size = webview
        .outer_size()
        .map_err(|e| format!("outer_size: {}", e))?;

    let delta_px = (delta_css_width * scale).round() as i32;
    let is_right = side == "right";

    let (target_x, target_w, new_shift) = if delta_px == 0 {
        // No-op tick (pointer moved sub-pixel). Skip the SetWindowPos
        // call but still return the (unchanged) shift so the caller's
        // ref stays in sync.
        return Ok(current_shift);
    } else if delta_px > 0 {
        let monitor = webview
            .current_monitor()
            .map_err(|e| format!("current_monitor: {}", e))?;
        if is_right {
            let monitor_right = monitor
                .as_ref()
                .map(|m| m.position().x + m.size().width as i32)
                .unwrap_or(outer_pos.x + outer_size.width as i32);
            let right_room =
                (monitor_right - (outer_pos.x + outer_size.width as i32)).max(0);
            let right_growth = delta_px.min(right_room);
            let leftover = delta_px - right_growth;
            (
                outer_pos.x - leftover,
                outer_size.width as i32 + delta_px,
                current_shift + leftover,
            )
        } else {
            let monitor_left = monitor.as_ref().map(|m| m.position().x).unwrap_or(0);
            let left_room = (outer_pos.x - monitor_left).max(0);
            let left_growth = delta_px.min(left_room);
            (
                outer_pos.x - left_growth,
                outer_size.width as i32 + delta_px,
                current_shift + left_growth,
            )
        }
    } else {
        // delta_px < 0: shrinking. Undo accumulated leftward shift first,
        // then take the remainder off the natural edge. is_right is
        // irrelevant in this branch — both sides accumulate "leftward
        // shift" symmetrically (the variable name is historical).
        let shrink = -delta_px;
        let undo = shrink.min(current_shift);
        (
            outer_pos.x + undo,
            outer_size.width as i32 + delta_px,
            current_shift - undo,
        )
    };

    let y = outer_pos.y;
    let h = outer_size.height as i32;

    // Bump the generation counter so any in-flight animation aborts.
    let _new_gen = state.generation.fetch_add(1, Ordering::SeqCst) + 1;

    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOZORDER,
        };
        let hwnd = webview.hwnd().map_err(|e| format!("hwnd: {}", e))?;
        // SAFETY: hwnd belongs to this app; SetWindowPos can be called
        // from any thread and is marshalled to the message-pump thread.
        // SWP_NOCOPYBITS added for the same reason as the animation
        // loop above - prevents stale right-edge pixels from being
        // blitted forward when the window grows during a drag-resize.
        unsafe {
            SetWindowPos(
                hwnd.0 as *mut std::ffi::c_void,
                std::ptr::null_mut(),
                target_x,
                y,
                target_w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS,
            );
        }
    }
    #[cfg(not(windows))]
    {
        use tauri::PhysicalSize;
        let _ = webview.set_position(PhysicalPosition::new(target_x, y));
        let _ = webview.set_size(PhysicalSize::new(target_w as u32, h as u32));
    }

    Ok(new_shift)
}

// Telemetry-only command. Logs the current monitor configuration to the
// terminal so we can verify the window/monitor math on real hardware — in
// particular dual-monitor setups with a portrait-orientation secondary,
// where DPI and aspect transitions are most likely to surprise the right-
// sidebar grow math. Yoav runs this once per monitor position when M1 is
// being verified. Stays in the codebase as a diagnostic for future window-
// physics bugs. Returns () because the eprintln output is the actual
// payload; we don't need to round-trip it back through IPC.
#[tauri::command]
async fn glyph_dump_monitors(webview: tauri::WebviewWindow) -> Result<(), String> {
    let scale = webview
        .scale_factor()
        .map_err(|e| format!("scale_factor: {}", e))?;
    let outer_pos = webview
        .outer_position()
        .map_err(|e| format!("outer_position: {}", e))?;
    let outer_size = webview
        .outer_size()
        .map_err(|e| format!("outer_size: {}", e))?;
    let inner_size = webview
        .inner_size()
        .map_err(|e| format!("inner_size: {}", e))?;
    let current_monitor = webview
        .current_monitor()
        .map_err(|e| format!("current_monitor: {}", e))?;
    let available_monitors = webview
        .available_monitors()
        .map_err(|e| format!("available_monitors: {}", e))?;

    let cur_name = current_monitor
        .as_ref()
        .and_then(|m| m.name().map(|s| s.to_string()));

    eprintln!(
        "[glyph monitor-debug] window outer=({},{}) {}x{} inner={}x{} scale={}",
        outer_pos.x,
        outer_pos.y,
        outer_size.width,
        outer_size.height,
        inner_size.width,
        inner_size.height,
        scale
    );
    eprintln!(
        "[glyph monitor-debug] current monitor name={:?}",
        cur_name
    );
    for (i, m) in available_monitors.iter().enumerate() {
        let mon_name = m.name().map(|s| s.to_string());
        let is_current = mon_name == cur_name;
        let pos = m.position();
        let size = m.size();
        eprintln!(
            "[glyph monitor-debug]   [{}] name={:?} pos=({},{}) size={}x{} scale={} current={}",
            i,
            mon_name,
            pos.x,
            pos.y,
            size.width,
            size.height,
            m.scale_factor(),
            is_current
        );
    }

    Ok(())
}

// ──────────────────────────────────────────────────────────────────────
// Phase 1 trust floor (_plans/2026-05-19-glyph-v1-phase1-trust-floor.md):
// std panic hook + atomic crash log writer + list/read tauri commands.
//
// The crash log is captured locally on every panic regardless of any
// consent toggle — it's a file on the user's own disk, not something
// transmitted. Sending it anywhere requires the Settings → Privacy
// `sendCrashReports` opt-in, which the Day-11/12 send path will gate.
//
// Atomic write pattern (tmp + rename) matches save_accounts and friends
// upstream; OnceLock holds the canonical crashes/ dir so the std panic
// hook (which can't see the AppHandle at panic time) still writes to
// the right place. Falls back to std::env::temp_dir when the lock
// hasn't been set yet (panics during the very-early boot path).
// ──────────────────────────────────────────────────────────────────────

static CRASH_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

fn fallback_crash_dir() -> std::path::PathBuf {
    let mut p = std::env::temp_dir();
    p.push("glyph-crashes");
    p
}

fn resolve_crash_dir() -> std::path::PathBuf {
    CRASH_DIR.get().cloned().unwrap_or_else(fallback_crash_dir)
}

fn canonical_crashes_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let mut p = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {}", e))?;
    p.push("crashes");
    Ok(p)
}

#[derive(Serialize)]
struct CrashEntry {
    filename: String,
    #[serde(rename = "timestampMs")]
    timestamp_ms: u64,
    #[serde(rename = "sizeBytes")]
    size_bytes: u64,
}

fn trust_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Atomic write of a panic body to <dir>/<unix-ms>.log. Filename is the
// unix-ms timestamp so lexicographic sort == chronological order — keeps
// rotation O(n log n) without parsing.
fn write_crash_log_atomic(
    dir: &std::path::Path,
    body: &str,
) -> std::io::Result<std::path::PathBuf> {
    std::fs::create_dir_all(dir)?;
    let ts = trust_now_ms();
    let final_path = dir.join(format!("{}.log", ts));
    let tmp_path = dir.join(format!("{}.log.tmp", ts));
    std::fs::write(&tmp_path, body)?;
    std::fs::rename(&tmp_path, &final_path)?;
    Ok(final_path)
}

// Best-effort cap on the on-disk crash collection. Older entries are
// removed without ceremony — they've already been read or won't be.
fn rotate_crash_logs(dir: &std::path::Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut logs: Vec<std::path::PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("log"))
        .collect();
    logs.sort();
    if logs.len() > keep {
        for stale in logs.iter().take(logs.len() - keep) {
            let _ = std::fs::remove_file(stale);
        }
    }
}

// Installed once at the top of run(). Captures every panic into a
// timestamped log AND chains through the original hook so the panic
// still prints to stderr. force_capture grabs a backtrace regardless
// of RUST_BACKTRACE; in release builds it may be sparse, but the
// panic message + location are always present.
fn install_panic_hook() {
    let original = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let dir = resolve_crash_dir();
        let bt = std::backtrace::Backtrace::force_capture();
        let payload: String = if let Some(s) = info.payload().downcast_ref::<&'static str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<unknown panic payload>".to_string()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let body = format!(
            "glyph crash log\n\
             timestamp_ms: {}\n\
             location: {}\n\
             thread: {}\n\
             payload: {}\n\
             \n\
             --- backtrace ---\n\
             {}\n",
            trust_now_ms(),
            location,
            std::thread::current().name().unwrap_or("<unnamed>"),
            payload,
            bt,
        );
        match write_crash_log_atomic(&dir, &body) {
            Ok(path) => {
                eprintln!("[trust crash] log written to {}", path.display());
                rotate_crash_logs(&dir, 10);
            }
            Err(e) => {
                eprintln!("[trust crash] write failed: {} (dir={})", e, dir.display());
            }
        }
        original(info);
    }));
    eprintln!("[trust crash] panic hook installed");
}

// Filename validation: only digits + .log. The frontend should only
// ever pass filenames returned from trust_list_crashes, but defense-
// in-depth — any other shape is rejected before path join.
fn validate_crash_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 64 {
        return Err("invalid crash filename".to_string());
    }
    let Some(stem) = name.strip_suffix(".log") else {
        return Err("crash filename must end .log".to_string());
    };
    if stem.is_empty() || !stem.chars().all(|c| c.is_ascii_digit()) {
        return Err("crash filename must be <digits>.log".to_string());
    }
    Ok(())
}

#[tauri::command]
fn trust_list_crashes(app: AppHandle) -> Result<Vec<CrashEntry>, String> {
    let dir = canonical_crashes_dir(&app).unwrap_or_else(|_| resolve_crash_dir());
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let entries = std::fs::read_dir(&dir).map_err(|e| format!("read crashes dir: {}", e))?;
    let mut out: Vec<CrashEntry> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let path = e.path();
            let filename = path.file_name()?.to_str()?.to_string();
            if validate_crash_filename(&filename).is_err() {
                return None;
            }
            let meta = std::fs::metadata(&path).ok()?;
            let ts: u64 = filename.trim_end_matches(".log").parse().ok()?;
            Some(CrashEntry {
                filename,
                timestamp_ms: ts,
                size_bytes: meta.len(),
            })
        })
        .collect();
    // Newest first — what a "review last crash" UI wants by default.
    out.sort_by(|a, b| b.timestamp_ms.cmp(&a.timestamp_ms));
    Ok(out)
}

#[tauri::command]
fn trust_read_crash(app: AppHandle, filename: String) -> Result<String, String> {
    validate_crash_filename(&filename)?;
    let mut path = canonical_crashes_dir(&app)?;
    path.push(&filename);
    std::fs::read_to_string(&path).map_err(|e| format!("read crash log: {}", e))
}

// ──────────────────────────────────────────────────────────────────────
// Glyph-wide URLs. Single source of truth so the manifest endpoint, the
// issue draft endpoint, and the bug-bundler all stay in sync if the
// repo ever moves. Matches the `repository` field in Cargo.toml.
// ──────────────────────────────────────────────────────────────────────

const GLYPH_REPO_SLUG: &str = "kritix-ops/Glyph";

// Bug-report destination locked to the public issue tracker per Phase 1
// trust posture (council decision 2026-05-19): zero infra, full
// transparency, no centralized data flow through any Glyph-operated
// service. The Day 11–12 send path opens this URL with a pre-filled
// body so the user reviews and submits in their own browser.
fn build_crash_report_issue_url(title: &str, body: &str) -> String {
    let encoded_title = url_form_encode(title);
    let encoded_body = url_form_encode(body);
    format!(
        "https://github.com/{}/issues/new?labels=crash&title={}&body={}",
        GLYPH_REPO_SLUG, encoded_title, encoded_body,
    )
}

// Minimal form-encoder: percent-encodes everything outside an explicit
// allowlist of safe ASCII. Avoids pulling in a urlencoding crate for
// one call site. Conservative on purpose — GitHub's issue URL parser
// handles overly-encoded strings fine.
fn url_form_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let is_safe = b.is_ascii_alphanumeric()
            || b == b'-'
            || b == b'_'
            || b == b'.'
            || b == b'~';
        if is_safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

// ──────────────────────────────────────────────────────────────────────
// Phase 1 trust floor — Day 6–8: signed auto-update commands.
//
// The static GitHub Releases manifest endpoint is set in tauri.conf.json
// (plugins.updater.endpoints). Pubkey ditto. Until Yoav generates the
// keypair (`cargo tauri signer generate`) and pastes the public side in,
// `app.updater()?.check()` errors with a pubkey-empty message — the
// frontend catches that and degrades to "couldn't check for updates"
// without breaking the rest of the app.
//
// Two commands intentionally — separating check from apply lets the
// frontend honor the autoUpdateApply policy from privacy settings
// (never / ask / auto) without piling that logic into Rust.
// ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
struct UpdateInfo {
    version: String,
    #[serde(rename = "currentVersion")]
    current_version: String,
    body: Option<String>,
    date: Option<String>,
}

#[tauri::command]
async fn trust_check_for_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| format!("updater init: {}", e))?;
    let maybe = updater
        .check()
        .await
        .map_err(|e| format!("check: {}", e))?;
    Ok(maybe.map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        body: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    }))
}

#[tauri::command]
async fn trust_apply_update(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| format!("updater init: {}", e))?;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("check: {}", e))?
        .ok_or_else(|| "no update available".to_string())?;
    eprintln!(
        "[trust updater] applying update {} (current {})",
        update.version, update.current_version,
    );
    update
        .download_and_install(|_chunk, _total| {}, || {})
        .await
        .map_err(|e| format!("download_and_install: {}", e))?;
    eprintln!("[trust updater] install complete; restarting");
    app.restart();
}

// ──────────────────────────────────────────────────────────────────────
// Phase 1 trust floor — Day 9-10: bug-report bundle + redactor.
//
// The redactor is intentionally narrow. It catches the three families
// that are both common-in-logs AND high-risk if leaked:
//   1. Per-user filesystem paths (Windows / macOS / Linux home dirs).
//      Reveals the user's real name and OS account label.
//   2. Anthropic API keys (sk-ant-...). Catastrophic if leaked.
//   3. Authorization: Bearer <token> headers. Generic across services.
//
// Things we deliberately don't try to catch in Phase 1:
//   - Generic high-entropy substrings. False-positive rate is too high
//     and would mangle backtraces, hex hashes, and SHAs we want intact.
//   - JWT/session shapes outside the Bearer prefix. Add when a real
//     incident shows them landing in bundles.
//   - Hostnames / IPs. Useful enough to keep visible in Phase 1; we
//     can layer on opt-in stricter redaction later.
//
// The redactor is idempotent by construction — running it twice on the
// same input produces the same output as running it once. Verified by
// the idempotent_already_redacted test below.
// ──────────────────────────────────────────────────────────────────────

fn redact_bundle(input: &str) -> String {
    use regex::Regex;
    use std::sync::OnceLock;

    static WIN_USER: OnceLock<Regex> = OnceLock::new();
    static MAC_USER: OnceLock<Regex> = OnceLock::new();
    static LINUX_USER: OnceLock<Regex> = OnceLock::new();
    static SK_ANT: OnceLock<Regex> = OnceLock::new();
    static BEARER: OnceLock<Regex> = OnceLock::new();

    // (?i) case-insensitive — Windows is case-insensitive on filesystem.
    // The drive letter capture group keeps the original drive in output.
    // The user-name class excludes:
    //   • the path separator (\ / depending on OS) so we don't gobble
    //     trailing path segments;
    //   • '<' so a previously-redacted "<USER>" is never re-matched
    //     (this is what makes the rule idempotent);
    //   • whitespace and the common quote / bracket / punctuation that
    //     terminate a path in a log line, so a bare "C:\Users\Yoav"
    //     (no trailing separator) is matched and redacted — earlier
    //     versions of this regex required the trailing separator and
    //     leaked the username when the path ended a line or sentence.
    // The trailing separator is captured as an optional group so the
    // replacement preserves it when it was there and emits nothing
    // when it wasn't.
    // The exclusion class covers the realistic prose / markdown / log
    // terminators: separators, quotes, angle-brackets (idempotency +
    // markup), commas, semicolons, colons, parens, brackets. Hebrew /
    // Unicode usernames stay matched because they're not in the class.
    let win = WIN_USER.get_or_init(|| {
        Regex::new(r#"(?i)([A-Z]):\\Users\\[^\\<\s"'>,:;()\[\]]+(\\)?"#).unwrap()
    });
    let mac = MAC_USER.get_or_init(|| {
        Regex::new(r#"/Users/[^/<\s"'>,:;()\[\]]+(/)?"#).unwrap()
    });
    let linux = LINUX_USER.get_or_init(|| {
        Regex::new(r#"/home/[^/<\s"'>,:;()\[\]]+(/)?"#).unwrap()
    });
    let sk_ant = SK_ANT
        .get_or_init(|| Regex::new(r"sk-ant-(?:<REDACTED>|[A-Za-z0-9_\-]+)").unwrap());
    let bearer = BEARER
        .get_or_init(|| Regex::new(r"(?i)Bearer\s+(?:<REDACTED>|[A-Za-z0-9._\-]+)").unwrap());

    let s = win.replace_all(input, r"$1:\Users\<USER>$2").into_owned();
    let s = mac.replace_all(&s, "/Users/<USER>$1").into_owned();
    let s = linux.replace_all(&s, "/home/<USER>$1").into_owned();
    let s = sk_ant.replace_all(&s, "sk-ant-<REDACTED>").into_owned();
    let s = bearer.replace_all(&s, "Bearer <REDACTED>").into_owned();
    s
}

// Spawns `claude --version` with a 3-second timeout. The returned string
// is stdout trimmed; errors surface as a short reason string so the bug
// bundle still assembles even if `claude` is missing from PATH.
async fn claude_cli_version() -> Result<String, String> {
    let fut = Command::new("claude").arg("--version").output();
    let timed = tokio::time::timeout(Duration::from_secs(3), fut).await;
    let output = match timed {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => return Err(format!("spawn: {}", e)),
        Err(_) => return Err("timeout".to_string()),
    };
    if !output.status.success() {
        return Err(format!("exit {:?}", output.status.code()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[derive(Serialize)]
struct BugBundle {
    body: String,
    #[serde(rename = "issueDraftUrl")]
    issue_draft_url: String,
}

#[tauri::command]
async fn trust_bug_bundle(_app: AppHandle) -> Result<BugBundle, String> {
    let glyph_version = env!("CARGO_PKG_VERSION");
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let claude_version = claude_cli_version()
        .await
        .unwrap_or_else(|e| format!("(unavailable: {})", e));

    let body = format!(
        "## Glyph bug report\n\
         \n\
         <!-- Please describe what you were doing when the issue occurred, then submit. -->\n\
         \n\
         ## System\n\
         - Glyph version: `{}`\n\
         - OS / arch: `{} / {}`\n\
         - Claude CLI: `{}`\n\
         \n\
         <!-- Absolute paths, Anthropic API keys, and Authorization: Bearer tokens have been redacted automatically. Please review before posting. -->\n",
        glyph_version, os, arch, claude_version,
    );

    let redacted = redact_bundle(&body);
    let issue_draft_url = build_crash_report_issue_url("Glyph bug report", &redacted);
    Ok(BugBundle {
        body: redacted,
        issue_draft_url,
    })
}

// Day 11–12: convert a captured crash log into a redacted, pre-filled
// GitHub issue draft URL. Unlike trust_bug_bundle (generic bug report),
// this prepends the crash log content under a "Crash log" section so
// the maintainer sees the panic and backtrace inline. Filename comes
// from the frontend — re-validated here against the same digit-only
// allowlist used by trust_read_crash to neutralize path traversal.
//
// Consent posture: the user just clicked "Report this crash" on a card
// showing their own data, so the call is always permitted. The Privacy
// `sendCrashReports` toggle controls auto-PROMPTING on next launch when
// a new crash is detected — that's future work; for Phase 1 the toggle
// is honest consent infrastructure ready to gate the auto-prompt path.
// Submission still requires the user to click Submit in their own
// browser after reviewing the redacted body.
#[tauri::command]
async fn trust_crash_report_url(
    app: AppHandle,
    filename: String,
) -> Result<BugBundle, String> {
    validate_crash_filename(&filename)?;
    let mut path = canonical_crashes_dir(&app)?;
    path.push(&filename);
    let raw_log = std::fs::read_to_string(&path)
        .map_err(|e| format!("read crash log: {}", e))?;

    let glyph_version = env!("CARGO_PKG_VERSION");
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let claude_version = claude_cli_version()
        .await
        .unwrap_or_else(|e| format!("(unavailable: {})", e));

    let body = format!(
        "## Glyph crash report\n\
         \n\
         <!-- Describe what you were doing when the crash occurred, then submit. -->\n\
         \n\
         ## System\n\
         - Glyph version: `{}`\n\
         - OS / arch: `{} / {}`\n\
         - Claude CLI: `{}`\n\
         - Crash file: `{}`\n\
         \n\
         ## Crash log\n\
         \n\
         ```\n\
         {}\n\
         ```\n\
         \n\
         <!-- Absolute paths, Anthropic API keys, and Authorization: Bearer tokens have been redacted automatically. Please review before posting. -->\n",
        glyph_version, os, arch, claude_version, filename, raw_log,
    );

    let redacted = redact_bundle(&body);
    let issue_draft_url =
        build_crash_report_issue_url("Glyph crash report", &redacted);
    eprintln!(
        "[trust crash] report-url built (body={} bytes, url={} bytes)",
        redacted.len(),
        issue_draft_url.len(),
    );
    Ok(BugBundle {
        body: redacted,
        issue_draft_url,
    })
}

// ──────────────────────────────────────────────────────────────────────
// Phase 1 boot-timing instrumentation (_plans/2026-05-22-startup-performance.md).
//
// Captures the moment `pub fn run()` is first invoked so the JS side can
// reconstruct the full launch waterfall with `performance.mark()`. The
// process spawn, Tauri builder setup, and WebView2 cold-start all happen
// before any frontend script runs, so the JS timeline has no native way
// to know how much wall-clock has already elapsed when the first inline
// script executes. `main.tsx` calls glyph_boot_elapsed_ms early and emits
// `glyph:process-start` at `performance.now() - elapsed` so the timeline
// modal can render a faithful waterfall.
//
// Always-captured, opt-in surfacing: the elapsed value is cheap to read
// on every launch, but the `Glyph: Show startup timeline` debug modal is
// gated by `developer.showStartupTimeline` (default false) so non-devs
// never see it.
// ──────────────────────────────────────────────────────────────────────

static BOOT_START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

#[tauri::command]
fn glyph_boot_elapsed_ms() -> u64 {
    let ms = BOOT_START
        .get()
        .map(|t| t.elapsed().as_millis() as u64)
        .unwrap_or(0);
    eprintln!("[boot timeline] glyph_boot_elapsed_ms returned {}ms", ms);
    ms
}

#[cfg(test)]
mod redact_tests {
    use super::redact_bundle;

    #[test]
    fn redacts_windows_user_path() {
        let input = r"opened C:\Users\Yoav\Documents\foo.txt successfully";
        let out = redact_bundle(input);
        assert_eq!(out, r"opened C:\Users\<USER>\Documents\foo.txt successfully");
    }

    #[test]
    fn redacts_windows_user_path_lowercase_drive() {
        // Windows is case-insensitive; logs sometimes capture the lowercase
        // form (e.g. from MSYS2 or cross-tool paths). Drive case preserved,
        // "Users" segment text normalized to capital U.
        let input = r"saved c:\users\yoav\file";
        let out = redact_bundle(input);
        assert_eq!(out, r"saved c:\Users\<USER>\file");
    }

    #[test]
    fn redacts_mac_user_path() {
        let input = "opened /Users/alice/Documents/foo.txt";
        let out = redact_bundle(input);
        assert_eq!(out, "opened /Users/<USER>/Documents/foo.txt");
    }

    #[test]
    fn redacts_linux_home_path() {
        let input = "tail -f /home/bob/.cache/glyph/foo.log";
        let out = redact_bundle(input);
        assert_eq!(out, "tail -f /home/<USER>/.cache/glyph/foo.log");
    }

    #[test]
    fn redacts_anthropic_key() {
        let input = "Authorization: sk-ant-api03-abc123_XYZ-89";
        let out = redact_bundle(input);
        assert_eq!(out, "Authorization: sk-ant-<REDACTED>");
    }

    #[test]
    fn redacts_bearer_token() {
        let input = "Authorization: Bearer eyJhbGc.payload.sig";
        let out = redact_bundle(input);
        assert_eq!(out, "Authorization: Bearer <REDACTED>");
    }

    #[test]
    fn redacts_bearer_token_case_insensitive() {
        let input = "header: bearer ABC.def.GHI";
        let out = redact_bundle(input);
        assert_eq!(out, "header: Bearer <REDACTED>");
    }

    #[test]
    fn idempotent_already_redacted() {
        let already = r"C:\Users\<USER>\Documents and sk-ant-<REDACTED> and Bearer <REDACTED>";
        let out = redact_bundle(already);
        assert_eq!(out, already);
    }

    #[test]
    fn untouched_when_no_match() {
        let input = "Just a plain log line with no secrets.";
        let out = redact_bundle(input);
        assert_eq!(out, input);
    }

    #[test]
    fn leaves_short_random_strings_alone() {
        // High-entropy substrings short enough to be hashes/uuids should
        // survive — the redactor must not eat them.
        let input = "session id 9f3ab12c-de45-678a, sha 7e3f9c";
        let out = redact_bundle(input);
        assert_eq!(out, input);
    }

    #[test]
    fn multiple_user_paths_in_one_string() {
        let input = r"copy C:\Users\alice\a.txt to C:\Users\bob\b.txt";
        let out = redact_bundle(input);
        assert_eq!(
            out,
            r"copy C:\Users\<USER>\a.txt to C:\Users\<USER>\b.txt"
        );
    }

    // Day 9-10 QA fix: earlier version of WIN_USER required a trailing
    // backslash, so a path that ended a line / sentence (no following
    // segment) was NOT redacted and leaked the username. Same for mac
    // and linux. These three tests pin the trailing-no-separator path
    // down so the regression can't slip back in.
    #[test]
    fn redacts_windows_user_path_no_trailing_separator() {
        let input = r"home dir is C:\Users\Yoav";
        let out = redact_bundle(input);
        assert_eq!(out, r"home dir is C:\Users\<USER>");
    }

    #[test]
    fn redacts_mac_user_path_no_trailing_separator() {
        let input = "$HOME = /Users/alice";
        let out = redact_bundle(input);
        assert_eq!(out, "$HOME = /Users/<USER>");
    }

    #[test]
    fn redacts_linux_home_no_trailing_separator() {
        let input = "ran as /home/bob";
        let out = redact_bundle(input);
        assert_eq!(out, "ran as /home/<USER>");
    }

    // Prose contexts: parenthesized + comma-terminated. The user-name
    // class must stop at these so the trailing punctuation is preserved
    // verbatim. Without the punctuation in the exclusion set, the regex
    // would gobble the closing paren / comma into the redaction.
    #[test]
    fn preserves_punctuation_around_path() {
        let input = "found at (C:\\Users\\alice), retrying";
        let out = redact_bundle(input);
        assert_eq!(out, r"found at (C:\Users\<USER>), retrying");
    }

    // Hebrew usernames are valid on every supported OS. The redactor
    // MUST handle Unicode usernames — Yoav is a Hebrew speaker (memory:
    // user_profile.md), and his own Windows user dir could be Hebrew.
    #[test]
    fn redacts_hebrew_username() {
        let input = "saved C:\\Users\\יואב\\Documents\\foo.txt";
        let out = redact_bundle(input);
        assert_eq!(out, r"saved C:\Users\<USER>\Documents\foo.txt");
    }
}

// _plans/2026-06-22-stale-permission-requests.md.
//
// sanitize_stale_permission_requests is the canonical fix for the
// post-restart "no pending request <uuid>" error users hit when
// re-rendered AskUserQuestion / ExitPlanMode / fallback bubbles outlive
// the in-memory McpPendingRequests map. The helper is pure-data (takes
// `&mut Value` + `&HashSet<String>`) so the test set covers it without
// any Tauri state.
#[cfg(test)]
mod stale_permission_tests {
    use super::sanitize_stale_permission_requests;
    use serde_json::{json, Value};
    use std::collections::HashSet;

    fn build_state(messages: Value) -> Value {
        json!({
            "sessions": [
                {
                    "uid": "s1",
                    "messages": messages,
                }
            ],
            "archivedSessions": []
        })
    }

    fn tool_message(name: &str, request_id: Option<&str>, status: &str) -> Value {
        let mut tool = serde_json::Map::new();
        tool.insert("name".to_string(), Value::String(name.to_string()));
        tool.insert("input".to_string(), json!({}));
        tool.insert("status".to_string(), Value::String(status.to_string()));
        if let Some(id) = request_id {
            tool.insert(
                "permission_request_id".to_string(),
                Value::String(id.to_string()),
            );
        }
        json!({
            "id": "m1",
            "role": "tool",
            "tool": Value::Object(tool),
        })
    }

    #[test]
    fn sanitize_marks_stale_running_tool() {
        let mut state =
            build_state(json!([tool_message("AskUserQuestion", Some("dead-id"), "running")]));
        sanitize_stale_permission_requests(&mut state, &HashSet::new());
        let tool = &state["sessions"][0]["messages"][0]["tool"];
        assert_eq!(tool["status"], json!("error"));
        assert_eq!(tool["staleRequest"], json!(true));
        assert!(
            tool.get("permission_request_id").is_none(),
            "stale request id should be stripped so cards can't post against it"
        );
    }

    #[test]
    fn sanitize_leaves_known_id_alone() {
        let mut state = build_state(json!([tool_message(
            "AskUserQuestion",
            Some("live-id"),
            "running"
        )]));
        let live: HashSet<String> = ["live-id".to_string()].into_iter().collect();
        sanitize_stale_permission_requests(&mut state, &live);
        let tool = &state["sessions"][0]["messages"][0]["tool"];
        assert_eq!(tool["status"], json!("running"));
        assert_eq!(tool["permission_request_id"], json!("live-id"));
        assert!(tool.get("staleRequest").is_none());
    }

    #[test]
    fn sanitize_leaves_done_tool_alone() {
        // Terminal tools (status:"done") are never touched: the model
        // already saw the result, the bubble is informational, and the
        // stale id is just a breadcrumb that doesn't need rewriting.
        let mut state =
            build_state(json!([tool_message("AskUserQuestion", Some("dead-id"), "done")]));
        sanitize_stale_permission_requests(&mut state, &HashSet::new());
        let tool = &state["sessions"][0]["messages"][0]["tool"];
        assert_eq!(tool["status"], json!("done"));
        assert_eq!(tool["permission_request_id"], json!("dead-id"));
        assert!(tool.get("staleRequest").is_none());
    }

    #[test]
    fn sanitize_leaves_tool_without_request_id_alone() {
        let mut state = build_state(json!([tool_message("Bash", None, "running")]));
        sanitize_stale_permission_requests(&mut state, &HashSet::new());
        let tool = &state["sessions"][0]["messages"][0]["tool"];
        assert_eq!(tool["status"], json!("running"));
        assert!(tool.get("staleRequest").is_none());
    }

    #[test]
    fn sanitize_walks_archived_sessions() {
        let mut state = json!({
            "sessions": [],
            "archivedSessions": [
                {
                    "uid": "arch",
                    "messages": [tool_message("ExitPlanMode", Some("dead-arch"), "running")]
                }
            ]
        });
        sanitize_stale_permission_requests(&mut state, &HashSet::new());
        let tool = &state["archivedSessions"][0]["messages"][0]["tool"];
        assert_eq!(tool["status"], json!("error"));
        assert_eq!(tool["staleRequest"], json!(true));
        assert!(tool.get("permission_request_id").is_none());
    }

    #[test]
    fn sanitize_tolerates_bare_array_root() {
        // Legacy Glyph state files used a bare-array root. The helper
        // must accept both shapes for the same reason
        // inject_or_heal_account_id does.
        let mut state = json!([
            {
                "uid": "legacy",
                "messages": [tool_message("AskUserQuestion", Some("dead-legacy"), "running")]
            }
        ]);
        sanitize_stale_permission_requests(&mut state, &HashSet::new());
        let tool = &state[0]["messages"][0]["tool"];
        assert_eq!(tool["status"], json!("error"));
        assert_eq!(tool["staleRequest"], json!(true));
    }

    // _plans/2026-06-22-stale-permission-requests.md follow-up.
    // drain_pending_requests is what the sdk:cancelled handler in
    // src/App.tsx eventually calls via the glyph_drain_permissions
    // tauri command. The tests below pin the behaviour without
    // needing a real Tauri AppHandle — they construct
    // McpPendingRequests directly and verify the lock-and-strip.
    #[test]
    fn drain_removes_listed_ids_and_counts_them() {
        use crate::mcp::McpPendingRequests;
        use tokio::sync::oneshot;
        let pending = McpPendingRequests::default();
        let mut receivers = Vec::new();
        for id in ["a", "b", "c"] {
            let (tx, rx) = oneshot::channel::<Value>();
            pending.0.lock().unwrap().insert(id.to_string(), tx);
            receivers.push((id.to_string(), rx));
        }
        let removed = super::drain_pending_requests(
            &pending,
            &["a".to_string(), "b".to_string()],
        )
        .unwrap();
        assert_eq!(removed, 2);
        let map = pending.0.lock().unwrap();
        assert!(!map.contains_key("a"));
        assert!(!map.contains_key("b"));
        assert!(map.contains_key("c"), "untouched id must survive");
    }

    #[test]
    fn drain_ignores_unknown_ids() {
        // The React side derives its list of request_ids from local
        // state. A stale id (already removed by a concurrent submit)
        // must be a no-op, not an error.
        use crate::mcp::McpPendingRequests;
        use tokio::sync::oneshot;
        let pending = McpPendingRequests::default();
        let (tx, _rx) = oneshot::channel::<Value>();
        pending.0.lock().unwrap().insert("known".to_string(), tx);
        let removed = super::drain_pending_requests(
            &pending,
            &["unknown".to_string(), "known".to_string()],
        )
        .unwrap();
        assert_eq!(removed, 1);
        assert!(!pending.0.lock().unwrap().contains_key("known"));
    }

    #[test]
    fn drain_empty_list_is_zero() {
        use crate::mcp::McpPendingRequests;
        let pending = McpPendingRequests::default();
        let removed = super::drain_pending_requests(&pending, &[]).unwrap();
        assert_eq!(removed, 0);
    }

    #[test]
    fn drain_drops_sender_so_receiver_returns_err() {
        // The whole point of the drain command is that the matching MCP
        // HTTP handler's `rx.await` no longer wakes with a real
        // decision. After drain, the sender is dropped; the receiver
        // (held by the handler future, which is also typically dropped
        // already on cancel) sees a RecvError.
        use crate::mcp::McpPendingRequests;
        use tokio::sync::oneshot;
        let pending = McpPendingRequests::default();
        let (tx, rx) = oneshot::channel::<Value>();
        pending.0.lock().unwrap().insert("doomed".to_string(), tx);
        let removed =
            super::drain_pending_requests(&pending, &["doomed".to_string()]).unwrap();
        assert_eq!(removed, 1);
        // The sender is gone; the receiver should now be ready with Err.
        assert!(rx.blocking_recv().is_err());
    }

    #[test]
    fn sanitize_is_idempotent() {
        // Re-running over already-sanitized JSON (no permission_request_id
        // anymore) is a no-op. Defends against a future code path that
        // calls the helper twice in the same load cycle.
        let mut state = json!({
            "sessions": [
                {
                    "uid": "s1",
                    "messages": [{
                        "id": "m1",
                        "role": "tool",
                        "tool": {
                            "name": "AskUserQuestion",
                            "input": {},
                            "status": "error",
                            "staleRequest": true,
                        }
                    }]
                }
            ]
        });
        let snapshot = state.clone();
        sanitize_stale_permission_requests(&mut state, &HashSet::new());
        assert_eq!(state, snapshot);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Phase 1 startup-perf (_plans/2026-05-22-startup-performance.md):
    // capture the wall-clock origin BEFORE anything else — including the
    // panic hook — so the JS side can anchor `glyph:process-start` with
    // millisecond accuracy. set() is fallible only if BOOT_START was
    // already initialised (impossible here on the cold-launch path), so
    // we discard the Result to avoid noise.
    let _ = BOOT_START.set(Instant::now());

    // Phase 1 trust floor: install the panic hook FIRST so any panic
    // after this point — including during Tauri builder setup — lands
    // in a crash log. Until .setup() resolves the canonical
    // app_local_data_dir/crashes path, the hook falls back to
    // std::env::temp_dir/glyph-crashes (resolve_crash_dir).
    install_panic_hook();

    // Decide whether the window-state plugin should own the main window
    // BEFORE the builder runs - its denylist is read at register time and
    // checked inside the window-creation hook (which fires before setup).
    // Honest semantic: toggling this in Settings takes effect on next launch.
    let remember_main_window_state = read_remember_window_state_at_boot();
    // Phase 3 startup-perf (_plans/2026-05-22-startup-performance.md):
    // read the splash toggle here so the setup closure can decide whether
    // to spawn the splash window + arm the watchdog. The glyph-ready
    // listener is always installed (it's the main-window reveal trigger
    // regardless of splash state).
    let show_splash = boot::read_show_splash_on_launch_at_boot();
    // Phase 4 startup-perf: read the full settings JSON value here so the
    // setup closure can build a boot manifest (themeId → resolved tokens)
    // and inject it into the main webview via webview.eval before the
    // page loads. Falls through to None when no settings file exists yet
    // (first-ever launch) — the inline boot script then takes the
    // localStorage path it would have taken in Phase 2.
    let boot_manifest_settings = boot_manifest::read_settings_value();
    // Drop StateFlags::VISIBLE from the plugin's flag set: the plugin's
    // restore_state would otherwise call `window.show()` itself when the
    // saved state has `visible: true`. The reveal is owned by app.setup
    // below (see `main.show()` after the sanity check) so the plugin
    // calling show() too creates redundant work and the "small then big"
    // jump if the plugin's queued on_window_ready fires after the
    // setup-time show. Excluding VISIBLE here keeps size/position/
    // maximized restore intact while leaving a single owner of the
    // reveal.
    let state_flags = StateFlags::SIZE
        | StateFlags::POSITION
        | StateFlags::MAXIMIZED
        | StateFlags::FULLSCREEN
        | StateFlags::DECORATIONS;
    // The plugin's on_window_ready callback is queued via
    // `run_on_main_thread`, so it fires from the event loop AFTER app.setup
    // returns. Empirically that lands after React's useLayoutEffect .show()
    // call - so the user sees the tauri.conf default (1280x860) briefly,
    // then a resize jump when the queued callback finally applies the
    // saved geometry. Skip the plugin's auto-restore for "main" here and
    // restore explicitly + synchronously inside .setup() below; the plugin
    // still installs its save listeners normally, so persistence is intact.
    let mut window_state_builder = tauri_plugin_window_state::Builder::default()
        .with_state_flags(state_flags)
        .skip_initial_state("main");
    if !remember_main_window_state {
        window_state_builder = window_state_builder.with_denylist(&["main"]);
        eprintln!(
            "[glyph window-state] main denylisted - launch will use tauri.conf defaults"
        );
    } else {
        eprintln!(
            "[glyph window-state] main enabled - size/position/maximized restore (visibility owned by React)"
        );
    }
    tauri::Builder::default()
        .manage(ChildRegistry::default())
        .manage(PendingSessions::default())
        .manage(SpareWindow::default())
        .manage(SidebarAnim::default())
        .manage(AuthLoginChild::default())
        // _plans/2026-05-23-github-management.md Phase A: in-flight
        // `gh auth login` / `gh auth refresh` supervisor slot. Mirrors
        // AuthLoginChild's role for Claude auth — at most one interactive
        // gh-side flow can run at a time; starting a second cancels the
        // first.
        .manage(github::GhSignInChild::default())
        .manage(McpPendingRequests::default())
        .manage(McpServerInfo::default())
        // _plans/2026-05-27-todos-mcp-only.md PR-C. Per-session
        // read-only mirror of the React-owned todo list. Pushed via
        // glyph_mirror_todos; consumed by start_session (live-state
        // injection) and glyph_todo_list MCP tool.
        .manage(mcp::TodoMirror::default())
        // Phase 5 (_plans/2026-05-21-phase5-safety-nets.md): captures the
        // installed claude CLI version from the startup preflight so the
        // version-mismatch notice + Settings → Claude Coverage row can
        // render without a second `claude --version` shell-out.
        .manage(ClaudeCliVersionInfo::default())
        // Phase 2 of _plans/2026-05-29-cli-version-handling.md: in-memory
        // cache of the runtime capability probe verdict. Hydrated from
        // disk on startup; updated when the probe runs.
        .manage(ClaudeProbeVerdict::default())
        // Phase 4 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md:
        // in-memory snapshot of "what claude advertised last time we saw a
        // system/init payload, plus every event key the dispatcher has ever
        // observed." Hydrated from feature-snapshot.json on first session
        // spawn; cold-start seeds silently on the first init to avoid
        // surfacing every pre-existing tool as a new gap.
        .manage(drift::DriftStateHandle::default())
        // Single-instance routing: when a second Glyph.exe launches it forwards
        // its argv to the first instance and exits, so the user gets exactly
        // one window instead of two stacked windows. The callback is fired in
        // the existing process — focus and unhide the main window so the
        // attempted second launch surfaces it instead of silently dropping.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            // The `deep-link` feature on tauri-plugin-single-instance routes
            // any glyph:// URL passed in `_args` to deep-link's onOpenUrl
            // handler in the main instance automatically. No-op here — the
            // emit happens inside the plugin's own code path. Focus +
            // unminimize above still apply so the user sees the running
            // window come forward on click.
        }))
        // PR-polish: glyph:// custom URL handler. Registers Glyph as the OS
        // protocol handler for glyph:// (configured in tauri.conf.json's
        // `plugins.deep-link.desktop.schemes`). On Windows the registration
        // happens at install time via the NSIS/MSI bundler; for dev runs
        // call register_all() once at first launch. Incoming URLs land in
        // the JS onOpenUrl listener (App.tsx).
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        // Opens external URLs in the system browser. Without this, plain
        // <a target="_blank"> clicks inside the WebView silently no-op.
        .plugin(tauri_plugin_opener::init())
        // PTY plugin for the Raw CLI escape hatch. Frontend calls go through
        // `tauri-pty` (npm). The plugin handles ConPTY on Windows and Unix
        // ptys on macOS/Linux. Wired up here as foundation; the React side
        // will mount xterm.js against it.
        .plugin(tauri_plugin_pty::init())
        // Persists window size and position across launches. First launch uses
        // the width/height defaults in tauri.conf.json; afterwards the plugin
        // listens to window move/resize events and restores the last geometry
        // automatically on next start. No JS-side calls required.
        //
        // The user-facing `rememberWindowState` toggle in Settings is honored
        // by denylisting the `main` label when off (see
        // `read_remember_window_state_at_boot` above). The denylist is decided
        // at register time, so the toggle takes effect on the next launch.
        // Popped-out session windows (`session-<uuid>`) are unaffected.
        .plugin(window_state_builder.build())
        // Phase 1 trust floor: signed auto-update via static GitHub Release
        // asset. Endpoint + pubkey live in tauri.conf.json's plugins.updater
        // block. The plugin is always registered; if pubkey is empty the
        // trust_check_for_update command surfaces the error and the
        // frontend degrades to "couldn't check for updates."
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Companion to the updater: lets the frontend call relaunch()
        // through @tauri-apps/plugin-process after a successful install.
        .plugin(tauri_plugin_process::init())
        .setup(move |app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Synchronously restore main window geometry BEFORE the event
            // loop starts pumping. The plugin's auto-restore is queued via
            // run_on_main_thread (skip_initial_state above disables it for
            // "main") and would otherwise race React's useLayoutEffect
            // .show() call, producing a visible "small then big" jump.
            // Doing the restore inline here guarantees size/position land
            // before WebView2 begins loading, so React's later .show()
            // reveals the window at the final geometry in a single frame.
            // Skipped entirely when rememberWindowState is off, so the
            // user opted out and we honor the tauri.conf defaults.
            if let Some(main) = app.get_webview_window("main") {
                if remember_main_window_state {
                    match main.restore_state(state_flags) {
                        Ok(()) => eprintln!(
                            "[glyph window-state] eager restore_state applied to main in setup"
                        ),
                        Err(e) => eprintln!(
                            "[glyph window-state] eager restore_state failed: {} - falling back to tauri.conf defaults",
                            e
                        ),
                    }
                    // The plugin's own monitor check is intersect-based, so a
                    // tiny corner overlap with any monitor counts as "valid"
                    // and the saved position is applied verbatim. It also
                    // applies the saved size unconditionally - so on a smaller
                    // monitor layout (4K → 1080p, dock-undock, monitor unplug)
                    // the window can end up off-screen or oversize and the
                    // user just sees nothing. Recover by recentering on the
                    // primary monitor and clamping size to what fits.
                    ensure_main_window_reachable(&main);
                } else {
                    eprintln!(
                        "[glyph window-state] rememberWindowState=false - using tauri.conf defaults"
                    );
                }
                // Phase 3 startup-perf (_plans/2026-05-22-startup-performance.md):
                // the main-window reveal is orchestrated through the splash
                // handshake. boot::install_ready_listener registers a one-
                // shot listener for the `glyph-ready` event React emits from
                // its first-paint useLayoutEffect; on receipt we fade the
                // splash, wait 50ms, then reveal main. boot::arm_watchdog
                // arms a 4s timer that force-closes the splash and reveals
                // main if `glyph-ready` never arrives (React crash, bundle
                // parse failure, etc.) — same safety-net intent as the
                // pre-Phase-3 Rust-side reveal, just gated behind the splash
                // animation. The window is hidden via `visible: false` in
                // tauri.conf.json; nothing here calls main.show() directly.

                // Phase 4 startup-perf: inject window.__GLYPH_BOOT__ into the
                // main webview as early as possible. The inline boot script
                // in index.html reads __GLYPH_BOOT__ first and falls back to
                // localStorage if it's not yet defined, so first-ever launch
                // (no localStorage snapshot) still paints in the user's
                // theme. eval() queues the script to run in the page's JS
                // context — if it lands after the inline boot script, the
                // late-listener guard in the inline script re-applies tokens
                // on the next microtask.
                if let Some(manifest) = boot_manifest::build_manifest(
                    boot_manifest_settings.as_ref(),
                ) {
                    let script = boot_manifest::manifest_to_init_script(&manifest);
                    match main.eval(&script) {
                        Ok(()) => eprintln!(
                            "[boot manifest] injected (appearance={}, dir={}, lang={}, tokens={})",
                            manifest.appearance.as_deref().unwrap_or("(unresolved)"),
                            manifest.dir.as_deref().unwrap_or("(unresolved)"),
                            manifest.lang.as_deref().unwrap_or("(unresolved)"),
                            manifest.theme_tokens.len(),
                        ),
                        Err(e) => eprintln!(
                            "[boot manifest] eval failed: {} - JS falls through to localStorage",
                            e
                        ),
                    }
                } else {
                    eprintln!(
                        "[boot manifest] skipped (no settings, unknown theme, or autoPair without OS pref on non-Windows)"
                    );
                }
                let _ = main; // silence unused-binding lint after removing show().
            } else {
                eprintln!(
                    "[glyph window-state] main window not found in setup - reveal skipped"
                );
            }
            // Spawn the splash window (if the user hasn't opted out) and
            // wire the handshake. Always install the listener; the splash
            // spawn is conditional. dismiss_splash_then_reveal handles the
            // "no splash" branch gracefully so the listener-driven reveal
            // works in both modes.
            boot::install_ready_listener(app.handle());
            if show_splash {
                if let Err(e) = boot::spawn_splash(app.handle()) {
                    eprintln!("[splash] spawn failed: {} - revealing main immediately", e);
                    boot::reveal_main_now(app.handle(), "splash-spawn-failed");
                } else {
                    boot::arm_watchdog(app.handle());
                }
            } else {
                eprintln!("[splash] disabled via setting - skipping splash spawn");
            }
            // PR-polish: register Glyph as the OS handler for glyph:// at
            // app startup. On production Windows the NSIS/MSI bundler writes
            // the protocol entry to HKLM at install time, but dev runs
            // (`npm run tauri dev`) skip the installer - register_all here
            // writes the entry to HKCU so the dev build can also be tested
            // via glyph://theme/install?url=… from a browser.
            //
            // On Linux this generates a .desktop file in ~/.local/share/
            // applications/. On macOS the bundle's Info.plist owns it; the
            // call below is a harmless no-op there. Idempotent everywhere -
            // safe to call on every boot. Failures are logged but not
            // fatal (the user can still use the Import from URL... button).
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    eprintln!("[glyph themes] deep-link register_all failed: {}", e);
                } else {
                    eprintln!("[glyph themes] deep-link register_all OK (glyph:// is the OS handler)");
                }
            }
            // Phase 1 trust floor: now that we have an AppHandle, stash
            // the canonical crashes dir so the std panic hook stops
            // falling back to std::env::temp_dir. Best-effort — failures
            // are swallowed (panics during early boot still got the
            // fallback path, which is fine).
            if let Ok(dir) = canonical_crashes_dir(app.handle()) {
                let _ = std::fs::create_dir_all(&dir);
                let _ = CRASH_DIR.set(dir.clone());
                eprintln!("[trust crash] canonical dir = {}", dir.display());
            } else {
                eprintln!("[trust crash] canonical dir unresolved; using fallback");
            }
            // --reset-settings escape hatch (PR-1 of the comprehensive
            // Settings system — see _plans/2026-05-16-glyph-settings.md).
            // If the user manages to lock themselves out via a bad combo
            // (e.g. accent so close to bg that the gear button is
            // invisible), they can launch Glyph from a terminal with
            // `glyph --reset-settings` to rename the current file aside
            // and boot with DEFAULT_GLYPH_SETTINGS. The original is kept
            // as a timestamped sibling so the user can salvage tweaks.
            //
            // Runs synchronously before the WebView mounts: by the time
            // the frontend's load_glyph_settings invoke fires, the file
            // is already gone and load returns None.
            //
            // Note: tauri_plugin_single_instance forwards args to the
            // existing instance, so this flag only takes effect on a
            // FRESH launch (no Glyph already running). That's correct —
            // the recovery scenario is "I closed Glyph because it was
            // unusable, now I'm re-launching it from a terminal."
            let args: Vec<String> = std::env::args().collect();
            if args.iter().any(|a| a == "--reset-settings") {
                match glyph_settings_path(&app.handle()) {
                    Ok(path) if path.exists() => {
                        let backup = path.with_file_name(format!(
                            "glyph-settings.reset-backup-{}.json",
                            settings_backup_suffix()
                        ));
                        match std::fs::rename(&path, &backup) {
                            Ok(()) => eprintln!(
                                "[glyph settings] --reset-settings: renamed to {}",
                                backup.display()
                            ),
                            Err(e) => eprintln!(
                                "[glyph settings] --reset-settings: rename failed: {}",
                                e
                            ),
                        }
                    }
                    Ok(_) => eprintln!(
                        "[glyph settings] --reset-settings: no file to reset"
                    ),
                    Err(e) => eprintln!(
                        "[glyph settings] --reset-settings: path error: {}",
                        e
                    ),
                }
            }
            // Hardening for tauri-plugin-window-state: the plugin only
            // writes its state file to disk on `RunEvent::Exit`. In `npm
            // run tauri dev`, Ctrl+C kills the cargo-run process before
            // Exit fires, so resizes from the dev session are lost and
            // the next launch restores a stale geometry. Mirror the save
            // on every CloseRequested for the main window so the disk
            // file is always current. Popped-out session windows already
            // get cleaned up at Destroyed (see new_window.on_window_event
            // higher in this file) and don't need this.
            if let Some(main) = app.get_webview_window("main") {
                let handle_for_close = app.handle().clone();
                // Mirror the plugin's builder-time flag set: visibility is
                // intentionally excluded (React owns the reveal), so this
                // manual flush must not write a `visible` field back to disk
                // either - keeps the on-disk shape consistent across the
                // plugin's own save path and this hardening save.
                let close_flush_flags = StateFlags::SIZE
                    | StateFlags::POSITION
                    | StateFlags::MAXIMIZED
                    | StateFlags::FULLSCREEN
                    | StateFlags::DECORATIONS;
                main.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { .. } = event {
                        match handle_for_close.save_window_state(close_flush_flags) {
                            Ok(()) => eprintln!(
                                "[glyph window-state] flushed on close-requested"
                            ),
                            Err(e) => eprintln!(
                                "[glyph window-state] flush on close-requested failed: {}",
                                e
                            ),
                        }
                    }
                });
            } else {
                eprintln!(
                    "[glyph window-state] main window not found at setup - close-requested hook skipped"
                );
            }
            // Pre-warm a hidden spare window so the first tab tear-off is
            // instant instead of suffering WebView2 cold-start (~1-2s).
            // We delay 1.5s to let the main window finish mounting first
            // — spinning up two WebViews simultaneously at startup makes
            // both feel slower than necessary.
            //
            // Must use `tauri::async_runtime::spawn`, NOT `tokio::spawn`:
            // the setup hook runs synchronously before Tauri starts its
            // Tokio runtime, so a bare tokio::spawn panics with "no
            // reactor running". Tauri's wrapper queues the task onto its
            // own runtime which is available by the time the future
            // actually runs.
            // Skip the pre-warm in dev (debug builds). Two reasons:
            //   1. WebView2 in dev sometimes races the `.visible(false)`
            //      flag and flashes the spare visible during the slower
            //      cold-start. Production builds don't pay that extra
            //      startup cost (no Vite, no HMR, no extra module
            //      evaluation) so the race doesn't reproduce.
            //   2. Dev iteration rarely exercises tab tear-off, so the
            //      optimization is wasted dev resources too.
            // Production behavior unchanged: tear-offs still benefit
            // from the warm spare in installed Glyph builds.
            if !cfg!(debug_assertions) {
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    if let Err(e) = warm_spare_window(&app_handle) {
                        eprintln!("[glyph spare] initial warm failed: {}", e);
                    }
                });
            } else {
                eprintln!("[glyph spare] skipped in dev build (debug_assertions on)");
            }

            // Phase 0.5 PR2 — multi-account migration. Runs synchronously
            // BEFORE the preflight spawn because subsequent claude spawns
            // route through `glyph_claude_command` which now reads
            // accounts.json. Idempotent (no-op on already-migrated
            // installs). File ops only — no CLI, no network, fast.
            //
            // Failure logged but not fatal: a corrupt accounts.json shouldn't
            // brick the app at launch. The frontend's `glyph_list_accounts`
            // call will surface the same error in the UI where the user can
            // see + fix it.
            if let Err(e) = ensure_v05_migrated(&app.handle()) {
                log::error!("[glyph account] startup migration failed: {}", e);
            }

            // Startup preflight (Phase 0.3 step 1). Result lands in
            // tauri-plugin-log so a misconfigured install ("no claude on
            // PATH", "claude too old") is visible in the field before the
            // user even opens the Account modal. The Account modal will
            // re-invoke `glyph_auth_preflight` itself to surface the same
            // result in the UI; this call is purely for diagnostics.
            //
            // Phase 5: on Ok, also writes the version string into
            // ClaudeCliVersionInfo so glyph_get_claude_version can answer
            // the frontend without a second shell-out, and logs the
            // version-status verdict against the pinned const.
            let preflight_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = do_preflight(&preflight_handle).await;
                log::info!("[glyph auth] startup preflight result={:?}", result);
                if let PreflightResult::Ok { ref version } = result {
                    let info: tauri::State<ClaudeCliVersionInfo> =
                        preflight_handle.state();
                    {
                        let mut slot = info.0.lock().unwrap();
                        *slot = Some(version.clone());
                    }
                    // Phase 2: log the pre-probe compat verdict, then
                    // run the runtime capability probe to populate
                    // (or refresh) the on-disk + in-memory ProbeVerdict.
                    let probe_state: tauri::State<ClaudeProbeVerdict> =
                        preflight_handle.state();
                    let probe_before = {
                        let slot = probe_state.0.lock().unwrap();
                        slot.clone()
                    };
                    let status_before = harness::compat_status(
                        Some(version),
                        probe_before.as_ref(),
                    );
                    log::info!(
                        "[cli compat] pre-probe installed={} floor={} tested_against={} status={:?}",
                        version,
                        harness::GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION,
                        harness::GLYPH_TESTED_AGAINST_CLAUDE_VERSION,
                        status_before
                    );

                    cli_probe::run_startup_probe(
                        preflight_handle.clone(),
                        version.clone(),
                    )
                    .await;

                    let probe_after = {
                        let slot = probe_state.0.lock().unwrap();
                        slot.clone()
                    };
                    let status_after = harness::compat_status(
                        Some(version),
                        probe_after.as_ref(),
                    );
                    log::info!(
                        "[cli compat] post-probe installed={} status={:?}",
                        version,
                        status_after
                    );
                }
            });

            // Phase 1.5: start the MCP permission-bridge HTTP server. claude's
            // --print mode auto-denies AskUserQuestion / ExitPlanMode / Skill /
            // Task* without --permission-prompt-tool, so this server is
            // required for any interactive harness tool to work. start_session
            // passes --mcp-config + --permission-prompt-tool referencing the
            // port we bind to here. See src-tauri/src/mcp.rs.
            let mcp_handle = app.handle().clone();
            let mcp_pending: tauri::State<McpPendingRequests> = app.state();
            let mcp_pending_clone = (*mcp_pending).clone();
            let mcp_info_state: tauri::State<McpServerInfo> = app.state();
            let mcp_info_clone = (*mcp_info_state).clone();
            tauri::async_runtime::spawn(async move {
                match mcp::start_mcp_server(mcp_handle, mcp_pending_clone, mcp_info_clone).await {
                    Ok(port) => log::info!("[mcp server] startup ok port={}", port),
                    Err(e) => log::error!("[mcp server] startup failed: {}", e),
                }
            });

            // System tray. Items emit Tauri events the React side picks
            // up; quit + show are handled here directly. Left-clicking
            // the tray icon toggles main-window visibility — common
            // muscle memory for tray-resident apps. Tray menu is OS-
            // native by definition (no WebView clipping involved).
            let tray_menu = Menu::with_items(
                app.handle(),
                &[
                    &MenuItem::with_id(app.handle(), "tray-show", "הצג Glyph", true, None::<&str>)?,
                    &MenuItem::with_id(app.handle(), "tray-new", "שיחה חדשה", true, None::<&str>)?,
                    &PredefinedMenuItem::separator(app.handle())?,
                    &MenuItem::with_id(app.handle(), "tray-quit", "יציאה", true, None::<&str>)?,
                ],
            )?;
            // Load tray-specific 16x16 PNG directly via Image::from_bytes
            // (needs the image-png feature on the tauri crate). Bypasses
            // default_window_icon which returns the bundle's 32x32 —
            // Windows would otherwise downscale 32 -> 16 for the standard
            // DPI tray, softening the edges. Native 16, no scaling.
            const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-16.png");
            let tray_icon = tauri::image::Image::from_bytes(TRAY_ICON_BYTES)
                .map_err(|e| format!("load tray icon: {}", e))?;
            {
                let rgba = tray_icon.rgba();
                eprintln!(
                    "[glyph tray] loaded icon {}x{} bytes_len={} png_size={} first_px=({},{},{},{})",
                    tray_icon.width(),
                    tray_icon.height(),
                    rgba.len(),
                    TRAY_ICON_BYTES.len(),
                    rgba[0], rgba[1], rgba[2], rgba[3],
                );
            }
            TrayIconBuilder::with_id("glyph-tray")
                .icon(tray_icon)
                .tooltip("Glyph")
                .menu(&tray_menu)
                .on_menu_event(|app, event| {
                    eprintln!("[glyph tray] menu event {}", event.id.as_ref());
                    match event.id.as_ref() {
                        "tray-show" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "tray-new" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                                let _ = w.emit("glyph:tray-new-tab", ());
                            }
                        }
                        "tray-quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, .. } = event {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            match w.is_visible() {
                                Ok(true) => {
                                    let _ = w.hide();
                                }
                                Ok(false) => {
                                    let _ = w.unminimize();
                                    let _ = w.show();
                                    let _ = w.set_focus();
                                }
                                Err(_) => {}
                            }
                        }
                    }
                })
                .build(app)?;
            eprintln!("[glyph tray] built");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_session,
            cancel_session,
            send_tool_result,
            glyph_respond_permission,
            // _plans/2026-06-22-stale-permission-requests.md follow-up.
            // Called by the React sdk:cancelled handler to drop pending
            // MCP senders that belonged to the cancelled session — see
            // collectStalePermissionsOnCancel in src/App.tsx.
            glyph_drain_permissions,
            // _plans/2026-05-27-todos-mcp-only.md PR-C. React pushes
            // its todoList here whenever it changes so the Rust
            // mirror stays fresh for start_session and glyph_todo_list.
            glyph_mirror_todos,
            // Phase 4 (_plans/2026-05-20-phase4-drift-detector.md):
            // gap list + status patch + dismiss-all.
            drift::glyph_list_feature_gaps,
            drift::glyph_set_gap_status,
            drift::glyph_dismiss_all_gaps,
            // Phase 5 (_plans/2026-05-21-phase5-safety-nets.md): version
            // info for the Settings row + mismatch notice.
            glyph_get_claude_version,
            // Phase 2 of _plans/2026-05-29-cli-version-handling.md:
            // manual re-run of the runtime capability probe from
            // Settings -> Claude Coverage. Auto-run at startup also
            // hits cli_probe via the preflight task.
            cli_probe::glyph_recheck_cli_probe,
            // Phase 6b (_plans/2026-05-21-phase6b-image-vision-input.md):
            // image encoder preview so the frontend can verify a file
            // will go through as vision before hitting Send.
            vision::glyph_preview_image_block,
            // _plans/2026-05-22-claude-coverage-full-handling.md Phase 1:
            // changelog probe (renderer-side fetch was blocked by CSP).
            changelog_probe::glyph_probe_changelog,
            // _plans/2026-05-23-github-management.md Phase A: gh CLI
            // subprocess wrappers. Tokens never cross the IPC boundary;
            // the frontend only sees account metadata and event signals.
            github::glyph_github_list_accounts,
            github::glyph_github_sign_in_start,
            github::glyph_github_sign_in_cancel,
            github::glyph_github_sign_out,
            github::glyph_github_refresh_scopes,
            github::glyph_github_list_repos,
            github::glyph_github_clone_repo,
            // _plans/2026-05-23-github-management.md Phase D: default
            // clone-root helper used by the From-GitHub modal.
            github::glyph_github_default_clone_root,
            // _plans/2026-05-23-github-management.md Phase E: full
            // workbench API surface. All API calls route through the
            // Rust side; tokens never cross the IPC boundary.
            github::commands::glyph_github_list_pulls,
            github::commands::glyph_github_get_pull,
            github::commands::glyph_github_list_issue_comments,
            github::commands::glyph_github_create_issue_comment,
            github::commands::glyph_github_merge_pull,
            github::commands::glyph_github_update_pull,
            github::commands::glyph_github_submit_pr_review,
            github::commands::glyph_github_list_issues,
            github::commands::glyph_github_get_issue,
            github::commands::glyph_github_create_issue,
            github::commands::glyph_github_update_issue,
            github::commands::glyph_github_list_workflow_runs,
            github::commands::glyph_github_list_check_runs,
            github::commands::glyph_github_rerun_workflow,
            github::commands::glyph_github_list_notifications,
            github::commands::glyph_github_mark_notification_read,
            // _plans/2026-05-23-github-management.md Phase F: fine-
            // grained PAT storage via the OS keyring (wincred on
            // Windows). Frontend can set / delete / check; reads
            // happen exclusively inside inject.rs at session spawn
            // and never cross the IPC boundary.
            github::commands::glyph_github_set_fgpat,
            github::commands::glyph_github_delete_fgpat,
            github::commands::glyph_github_has_fgpat,
            // _plans/2026-05-25-per-tab-github-repo-pin.md: per-tab
            // repo pinning. Detect surfaces `git remote get-url
            // origin` candidates for the auto-bind pill; validate
            // confirms a (host, account, repo) triple via the API
            // before persisting; suppress remembers "don't ask for
            // this folder" choices so the pill doesn't re-appear.
            github::commands::glyph_git_github_remote,
            github::commands::glyph_github_validate_binding,
            github::commands::glyph_github_autobind_is_suppressed,
            github::commands::glyph_github_autobind_suppress,
            // _plans/2026-05-25-claude-code-config-ui.md PR 1:
            // per-account Permissions + apiKeyHelper editor. PR 2 adds
            // Hooks; PR 3 adds user-level Skills + Agents (separate
            // command surface — different on-disk layout).
            claude_config::commands::glyph_claude_config_load,
            claude_config::commands::glyph_claude_config_save_permissions,
            claude_config::commands::glyph_claude_config_save_api_key_helper,
            claude_config::commands::glyph_claude_config_run_api_key_helper,
            // _plans/2026-05-25-lint-autosetup.md: ESLint auto-setup
            // surface — detect missing setup, list presets, install,
            // write config, manage per-project suppression.
            lint_setup::glyph_lint_detect,
            lint_setup::glyph_lint_presets,
            lint_setup::glyph_lint_install,
            lint_setup::glyph_lint_write_config,
            lint_setup::glyph_lint_list_suppressed,
            lint_setup::glyph_lint_suppress,
            lint_setup::glyph_lint_unsuppress,
            save_pasted_image,
            save_dropped_file,
            copy_attachment,
            load_sessions,
            save_sessions,
            load_history,
            save_history,
            load_workspace,
            save_workspace,
            reveal_in_file_manager,
            open_with_default_app,
            get_cwd,
            list_directory,
            read_file,
            stat_file,
            write_file,
            create_file,
            create_folder,
            delete_path,
            rename_path,
            copy_path,
            move_to_trash,
            unique_destination,
            get_auth_status,
            glyph_auth_preflight,
            glyph_auth_login,
            glyph_auth_cancel_login,
            glyph_auth_logout,
            glyph_oneshot_prompt,
            glyph_fork_session_summary,
            load_glyph_settings,
            save_glyph_settings,
            glyph_backup_corrupt_settings,
            glyph_backup_settings_for_migration,
            glyph_reset_settings_now,
            glyph_list_user_themes,
            glyph_load_user_theme,
            glyph_save_user_theme,
            glyph_delete_user_theme,
            glyph_export_user_theme,
            glyph_import_user_theme,
            glyph_git_diff,
            glyph_run_shell,
            glyph_git_branches,
            glyph_git_current_branch,
            glyph_list_workspace_files,
            glyph_git_checkout,
            glyph_open_url,
            glyph_claude_home,
            // _plans/2026-05-28-skills-palette-section.md — read-only
            // scan of ~/.claude/skills + the plugin manifest so the
            // palette can show descriptions and a source badge per
            // skill row.
            glyph_list_installed_skills,
            glyph_list_claude_sessions,
            glyph_spawn_session_window,
            glyph_take_pending_session,
            glyph_animate_sidebar_resize,
            glyph_resize_sidebar_drag,
            glyph_dump_monitors,
            glyph_list_claude_project_sessions,
            glyph_list_all_claude_project_sessions,
            glyph_set_window_class_bg,
            glyph_update_tray_labels,
            glyph_list_accounts,
            glyph_get_default_account_id,
            glyph_add_account,
            glyph_remove_account,
            glyph_refresh_account_status,
            glyph_set_default_account,
            glyph_set_window_account,
            glyph_set_account_label,
            glyph_set_account_color,
            glyph_ack_multi_account_tos,
            glyph_login_account,
            glyph_request_close_session,
            glyph_open_account_settings_file,
            // Phase 1 trust floor — _plans/2026-05-19-glyph-v1-phase1-trust-floor.md
            trust_list_crashes,
            trust_read_crash,
            trust_check_for_update,
            trust_apply_update,
            trust_bug_bundle,
            trust_crash_report_url,
            // Phase 1 startup-perf instrumentation — _plans/2026-05-22-startup-performance.md
            glyph_boot_elapsed_ms
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
