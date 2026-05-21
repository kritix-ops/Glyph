// L1 universal stream-json dispatcher.
//
// Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md
// (focused plan: _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md).
//
// What this replaces: the inline `match msg_type { ... _ => {} }` block
// inside start_session (lib.rs around the stdout loop). That block has a
// silent fall-through, which is how `rate_limit_event` and any future
// stream-json event type ship without Glyph noticing.
//
// What this does:
//   1. Normalize every event to a 4-tuple key (type, subtype, content_block,
//      tool_name) for logging and unknown-event routing.
//   2. Route known events to typed handlers that emit the exact same Tauri
//      events with the exact same payloads as before — byte-for-byte
//      identical to the old match. The frontend listener contract is
//      unchanged.
//   3. Add explicit handlers for events the old match silently dropped:
//      `rate_limit_event` (confirmed by Phase 0 wire capture) and any
//      unrecognized event.
//   4. Stay BEHIND a feature flag (`harness.useNewPipeline`) so a regression
//      can be rolled back without redeploying.
//
// Why factor it out: the old match was ~230 lines inside an async loop. The
// branches mostly bind values, walk content arrays, and call `app.emit`.
// Pulling each branch into a function makes the dispatch decision a one-screen
// affair and lets us replace it (or add a new branch) without re-reading the
// whole block. The handlers themselves stay close to the originals so any
// future audit can `git diff` the move cleanly.

use crate::drift::{self, DriftStateHandle};
use crate::{
    AssistantPayload, ResultPayload, SystemPayload, ThinkingPayload, TokensPayload,
    ToolResultPayload, ToolUsePayload,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

// Surface for any stream-json line whose type doesn't match a known handler.
// The frontend subscribes to `sdk:unknown_event`, logs a console warning,
// and (Phase 4) the drift detector consumes it as a feature-gap candidate.
//
// `event_key` is a string render of the normalized 4-tuple so the React
// side doesn't have to mirror the Rust struct. `raw` is bounded at 8 KiB
// to keep IPC channel traffic sane on event types that ship huge payloads.
#[derive(Serialize, Clone)]
pub(crate) struct UnknownEventPayload {
    pub(crate) session_uid: String,
    pub(crate) event_key: String,
    pub(crate) raw: Value,
}

// Rate-limit-event surface. The old match silently dropped this; capturing
// it now means a future statusline pill or notice doesn't need a backend
// change to start displaying. We keep the raw payload until we've seen
// enough variants to shape a typed schema.
#[derive(Serialize, Clone)]
pub(crate) struct RateLimitEventPayload {
    pub(crate) session_uid: String,
    pub(crate) raw: Value,
}

// Phase 6a (_plans/2026-05-21-phase6b-image-vision-input.md sister item).
// When --include-partial-messages is enabled, claude emits Anthropic-SDK-
// shaped stream events: message_start / content_block_start /
// content_block_delta / content_block_stop / message_delta / message_stop.
// We surface text_delta chunks as sdk:assistant_delta so the frontend can
// render a live "typing" bubble. Wire shape is documented but never
// empirically captured in this repo — the handlers below are defensive:
// they unwrap the most likely shapes (top-level type + nested delta) and
// fall through to unknown_event for anything else, which keeps the drift
// detector picking up surprises.
#[derive(Serialize, Clone)]
pub(crate) struct AssistantDeltaPayload {
    pub(crate) session_uid: String,
    pub(crate) text: String,
}

// Emitted on message_stop so the frontend can finalize the in-progress
// streaming bubble even if the canonical sdk:assistant event happens to
// be suppressed when partials are on (we don't yet know empirically).
#[derive(Serialize, Clone)]
pub(crate) struct AssistantStreamDonePayload {
    pub(crate) session_uid: String,
}

// Normalized event key. The dispatcher uses just `msg_type` to route, but
// the full tuple goes into logs and the unknown-event payload so the drift
// detector + observability surface keep one canonical answer to "what
// event was this?"
//
// Phase 6c: `pub` (not `pub(crate)`) so the fixture_replay integration
// test under tests/ can construct and inspect keys. Fields stay
// `pub(crate)` — external code only needs `from_value` + `as_string`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventKey {
    pub(crate) msg_type: String,
    pub(crate) subtype: Option<String>,
    pub(crate) content_block_type: Option<String>,
    pub(crate) tool_name: Option<String>,
}

impl EventKey {
    pub fn from_value(json: &Value) -> Self {
        let msg_type = json
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let subtype = json
            .get("subtype")
            .and_then(|v| v.as_str())
            .map(String::from);
        // Assistant messages carry their interesting type in the first
        // content block (text vs tool_use vs thinking). For non-assistant
        // events these stay None.
        let (content_block_type, tool_name) = if msg_type == "assistant" {
            match json.pointer("/message/content/0") {
                Some(block) => (
                    block.get("type").and_then(|v| v.as_str()).map(String::from),
                    block.get("name").and_then(|v| v.as_str()).map(String::from),
                ),
                None => (None, None),
            }
        } else {
            (None, None)
        };
        EventKey {
            msg_type,
            subtype,
            content_block_type,
            tool_name,
        }
    }

    // Stable string form used in logs + the UnknownEventPayload. Format:
    //   <type>/<subtype>/<content_block>/<tool_name>
    // Slots without a value collapse to "-" so the key stays grep-friendly.
    pub fn as_string(&self) -> String {
        format!(
            "{}/{}/{}/{}",
            self.msg_type,
            self.subtype.as_deref().unwrap_or("-"),
            self.content_block_type.as_deref().unwrap_or("-"),
            self.tool_name.as_deref().unwrap_or("-"),
        )
    }
}

// Phase 6c (_plans/2026-05-21-phase6c-fixture-replay-and-ci.md):
// single source of truth for routing decisions. `dispatch_stream_event`
// matches on the Route enum; `route_for_key` is a thin wrapper that
// converts the enum to a string for the fixture-replay test. Adding a
// new event type means one new Route variant + one new arm in the
// resolver — there's no parallel match to keep in sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Route {
    HandleSystem,
    HandleAssistant,
    HandleUser,
    HandleResult,
    HandleRateLimitEvent,
    HandleContentBlockDelta,
    HandleMessageStop,
    LogOnly,
    HandleUnknownEvent,
}

pub(crate) fn route_for(key: &EventKey) -> Route {
    match key.msg_type.as_str() {
        "system" => Route::HandleSystem,
        "assistant" => Route::HandleAssistant,
        "user" => Route::HandleUser,
        "result" => Route::HandleResult,
        "rate_limit_event" => Route::HandleRateLimitEvent,
        "content_block_delta" => Route::HandleContentBlockDelta,
        "message_start"
        | "content_block_start"
        | "content_block_stop"
        | "message_delta" => Route::LogOnly,
        "message_stop" => Route::HandleMessageStop,
        _ => Route::HandleUnknownEvent,
    }
}

// Public string form for the fixture_replay integration test. The test
// can't import the crate-private Route enum, so we expose a labelled
// projection. Strings stay stable across refactors because they're
// what the .expected.json files compare against.
pub fn route_for_key(key: &EventKey) -> &'static str {
    match route_for(key) {
        Route::HandleSystem => "handle_system",
        Route::HandleAssistant => "handle_assistant",
        Route::HandleUser => "handle_user",
        Route::HandleResult => "handle_result",
        Route::HandleRateLimitEvent => "handle_rate_limit_event",
        Route::HandleContentBlockDelta => "handle_content_block_delta",
        Route::HandleMessageStop => "handle_message_stop",
        Route::LogOnly => "log_only",
        Route::HandleUnknownEvent => "handle_unknown_event",
    }
}

// Single entry point. The caller decides whether to invoke this (new
// pipeline) or run the legacy match block (old pipeline) based on the
// `harness.useNewPipeline` setting read at session-spawn time.
//
// `drift_enabled` mirrors the harness.drift.enabled setting; when true,
// every line first hits drift::observe_event_key (cheap — one BTreeSet
// contains check after the first occurrence of each key) and every
// system/init hits drift::observe_init. The legacy match block has no
// equivalent hook; drift is a new-pipeline feature, Phase 4.
pub(crate) fn dispatch_stream_event(
    app: &AppHandle,
    session_uid: &str,
    json: &Value,
    drift_enabled: bool,
) {
    let key = EventKey::from_value(json);
    log::info!("[stream dispatch] key={}", key.as_string());

    // Drift hook: first-sight event keys flip into the snapshot's
    // stream_event_keys set and surface as gaps. Suppressed before the
    // snapshot has been bootstrapped (cold-start fresh installs would
    // otherwise emit ~10 gaps in the first second). See
    // drift.rs::observe_event_key for the gating.
    if drift_enabled {
        if let Some(state) = app.try_state::<DriftStateHandle>() {
            drift::observe_event_key(app, state.inner(), session_uid, &key.as_string(), true);
        }
    }

    match route_for(&key) {
        Route::HandleSystem => handle_system(app, session_uid, json, &key, drift_enabled),
        Route::HandleAssistant => handle_assistant(app, session_uid, json),
        Route::HandleUser => handle_user(app, session_uid, json),
        Route::HandleResult => handle_result(app, session_uid, json),
        // Phase 0 wire capture confirmed rate_limit_event is a real
        // event type the legacy match silently dropped.
        Route::HandleRateLimitEvent => handle_rate_limit_event(app, session_uid, json),
        // Phase 6a: Anthropic SDK partial-message stream events. Only
        // present when --include-partial-messages was passed at spawn.
        Route::HandleContentBlockDelta => {
            handle_content_block_delta(app, session_uid, json)
        }
        Route::HandleMessageStop => handle_message_stop(app, session_uid),
        Route::LogOnly => {
            log::info!(
                "[stream dispatch] partial-message event noted, no render impact ({})",
                key.msg_type
            );
        }
        Route::HandleUnknownEvent => handle_unknown_event(app, session_uid, json, &key),
    }
}

// Pull the inner text out of a content_block_delta. Wire shape (per
// Anthropic SDK): { type: "content_block_delta", index: N, delta: {
// type: "text_delta", text: "..." } }. We only handle text_delta for
// now — input_json_delta (streaming tool_use args) is left silent until
// we have a use case for partial tool input rendering.
fn handle_content_block_delta(app: &AppHandle, session_uid: &str, json: &Value) {
    let delta_type = json
        .pointer("/delta/type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if delta_type != "text_delta" {
        // Logged but not emitted; the drift detector already captured
        // the event_key (`content_block_delta/-/-/-`) on first sight.
        log::info!(
            "[stream dispatch] content_block_delta type={} (not text, skipping)",
            delta_type
        );
        return;
    }
    let text = json
        .pointer("/delta/text")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if text.is_empty() {
        return;
    }
    if let Err(e) = app.emit(
        "sdk:assistant_delta",
        AssistantDeltaPayload {
            session_uid: session_uid.to_string(),
            text: text.to_string(),
        },
    ) {
        log::warn!("[stream dispatch] sdk:assistant_delta emit failed: {}", e);
    }
}

fn handle_message_stop(app: &AppHandle, session_uid: &str) {
    log::info!("[stream dispatch] message_stop session={}", session_uid);
    if let Err(e) = app.emit(
        "sdk:assistant_stream_done",
        AssistantStreamDonePayload {
            session_uid: session_uid.to_string(),
        },
    ) {
        log::warn!(
            "[stream dispatch] sdk:assistant_stream_done emit failed: {}",
            e
        );
    }
}

fn handle_system(
    app: &AppHandle,
    session_uid: &str,
    json: &Value,
    key: &EventKey,
    drift_enabled: bool,
) {
    // Rule 14: log enough about each system message to diagnose
    // misclassification or missing-init issues from logs alone.
    let tools_len = json
        .pointer("/tools")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let commands_len = json
        .pointer("/slash_commands")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let mcp_len = json
        .pointer("/mcp_servers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    log::info!(
        "[stream dispatch] system subtype={:?} tools={} commands={} mcp_servers={}",
        key.subtype,
        tools_len,
        commands_len,
        mcp_len
    );
    let _ = app.emit(
        "sdk:system",
        SystemPayload {
            session_uid: session_uid.to_string(),
            subtype: key.subtype.clone().unwrap_or_default(),
            data: json.clone(),
        },
    );
    // Drift hook: only the `init` subtype carries the tool / command /
    // skill / plugin / mcp_server inventories. Other system subtypes
    // (hook_started, task_progress, compact_boundary, …) don't help
    // here — their drift signal arrives via the event-key set instead.
    if drift_enabled && key.subtype.as_deref() == Some("init") {
        if let Some(state) = app.try_state::<DriftStateHandle>() {
            drift::observe_init(app, state.inner(), session_uid, json, true);
        }
    }
}

fn handle_assistant(app: &AppHandle, session_uid: &str, json: &Value) {
    let mut text = String::new();
    let mut thinking = String::new();
    let mut redacted_thinking = false;

    // v0.2 #5: subagent nesting. The wire puts `parent_tool_use_id` at
    // the top level of the assistant message, not on individual content
    // blocks — pull it once here and attach to each tool_use we emit.
    let parent_tool_use_id = json
        .get("parent_tool_use_id")
        .and_then(|v| v.as_str())
        .map(String::from);

    if let Some(content) = json.pointer("/message/content").and_then(|v| v.as_array()) {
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
                    let input = block.get("input").cloned().unwrap_or(Value::Null);
                    log::info!(
                        "[stream dispatch] tool_use name={} id={} parent={:?}",
                        tool_name,
                        tool_use_id,
                        parent_tool_use_id
                    );
                    let _ = app.emit(
                        "sdk:tool_use",
                        ToolUsePayload {
                            session_uid: session_uid.to_string(),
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
                    // In `--print` mode the `thinking` text is usually
                    // redacted (empty string) and only a signature is
                    // present. We expose the body if it ever has text, and
                    // otherwise flag "Claude reasoned" so the UI can show
                    // an indicator on the assistant bubble.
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

    // Capture lengths BEFORE the strings get moved into the emit payloads.
    let text_len = text.len();
    let thinking_len = thinking.len();
    if !thinking.is_empty() {
        let _ = app.emit(
            "sdk:thinking",
            ThinkingPayload {
                session_uid: session_uid.to_string(),
                text: thinking,
            },
        );
    } else if redacted_thinking {
        // Tell the frontend that thinking happened but the content is not
        // exposed by the CLI. The UI shows a small indicator.
        let _ = app.emit(
            "sdk:thinking",
            ThinkingPayload {
                session_uid: session_uid.to_string(),
                text: "__REDACTED__".to_string(),
            },
        );
    }
    if !text.is_empty() {
        let _ = app.emit(
            "sdk:assistant",
            AssistantPayload {
                session_uid: session_uid.to_string(),
                text,
            },
        );
    }

    // Live token counts: every assistant message includes a usage snapshot
    // of the current turn. Emit it so the streaming status bar can update
    // like the CLI's terminal mode does.
    if let Some(usage) = json.pointer("/message/usage") {
        let _ = app.emit(
            "sdk:tokens",
            TokensPayload {
                session_uid: session_uid.to_string(),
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
    // Rule 14: per-assistant-message audit so the dispatch path is
    // observable end-to-end. Lengths (not contents) only — text and
    // thinking can include user prose.
    log::info!(
        "[stream dispatch] assistant has_text={} text_len={} has_thinking={} thinking_len={} thinking_redacted={}",
        text_len > 0,
        text_len,
        thinking_len > 0,
        thinking_len,
        redacted_thinking
    );
}

fn handle_user(app: &AppHandle, session_uid: &str, json: &Value) {
    // Tool result echo: claude --print emits a `user` message whose
    // content is the result of a previous tool_use. Surface this as a
    // "tool finished" event so the UI marks the in-flight tool call as
    // completed.
    if let Some(content) = json.pointer("/message/content").and_then(|v| v.as_array()) {
        for block in content {
            if block.get("type").and_then(|v| v.as_str()) == Some("tool_result") {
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
                        session_uid: session_uid.to_string(),
                        tool_use_id,
                        success,
                    },
                );
            }
        }
    }
}

fn handle_result(app: &AppHandle, session_uid: &str, json: &Value) {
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
    let input_tokens = usage.and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64());
    let output_tokens = usage
        .and_then(|u| u.get("output_tokens"))
        .and_then(|v| v.as_u64());
    let cache_read_input_tokens = usage
        .and_then(|u| u.get("cache_read_input_tokens"))
        .and_then(|v| v.as_u64());
    let cache_creation_input_tokens = usage
        .and_then(|u| u.get("cache_creation_input_tokens"))
        .and_then(|v| v.as_u64());
    // rate_limits: Pro/Max-only; field absent for API-key users, every
    // Option below ends up None, statusline hides the segment.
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
    // Rule 14: turn-result audit. Cost + tokens + duration land in logs
    // so a "session cost claims $X but I sent Y" report from a user is
    // diagnosable from the log file alone.
    log::info!(
        "[stream dispatch] result is_error={} duration_ms={:?} cost_usd={:?} input={:?} output={:?} cache_read={:?}",
        is_error,
        duration_ms,
        total_cost_usd,
        input_tokens,
        output_tokens,
        cache_read_input_tokens
    );
    let _ = app.emit(
        "sdk:result",
        ResultPayload {
            session_uid: session_uid.to_string(),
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

fn handle_rate_limit_event(app: &AppHandle, session_uid: &str, json: &Value) {
    log::info!(
        "[stream dispatch] rate_limit_event raw={}",
        truncate_for_log(json, 256)
    );
    let _ = app.emit(
        "sdk:rate_limit_event",
        RateLimitEventPayload {
            session_uid: session_uid.to_string(),
            raw: json.clone(),
        },
    );
}

// Cap on raw payload bytes emitted on `sdk:unknown_event`. Tauri's IPC
// channel can stream large blobs but it's wasteful for every unrecognised
// line (which can include massive tool inputs). 8 KiB keeps the drift
// detector + console useful without flooding.
const UNKNOWN_EVENT_RAW_BYTE_CAP: usize = 8 * 1024;

fn handle_unknown_event(app: &AppHandle, session_uid: &str, json: &Value, key: &EventKey) {
    let key_str = key.as_string();
    // Truncate the raw payload to avoid IPC bloat on weird events.
    let raw_serialized = serde_json::to_string(json).unwrap_or_else(|_| String::from("\"\""));
    let raw_bytes = raw_serialized.len();
    let raw_truncated = if raw_bytes > UNKNOWN_EVENT_RAW_BYTE_CAP {
        let mut cut = raw_serialized;
        cut.truncate(UNKNOWN_EVENT_RAW_BYTE_CAP);
        Value::String(format!("{}…[truncated]", cut))
    } else {
        json.clone()
    };
    log::warn!(
        "[stream dispatch] unknown event_key={} bytes={}",
        key_str,
        raw_bytes
    );
    let _ = app.emit(
        "sdk:unknown_event",
        UnknownEventPayload {
            session_uid: session_uid.to_string(),
            event_key: key_str,
            raw: raw_truncated,
        },
    );
}

fn truncate_for_log(value: &Value, max: usize) -> String {
    let s = value.to_string();
    if s.len() > max {
        format!("{}…", &s[..max])
    } else {
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn event_key_system_init() {
        let v = json!({ "type": "system", "subtype": "init" });
        let k = EventKey::from_value(&v);
        assert_eq!(k.msg_type, "system");
        assert_eq!(k.subtype.as_deref(), Some("init"));
        assert!(k.content_block_type.is_none());
        assert!(k.tool_name.is_none());
        assert_eq!(k.as_string(), "system/init/-/-");
    }

    #[test]
    fn event_key_assistant_text() {
        let v = json!({
            "type": "assistant",
            "message": { "content": [{ "type": "text", "text": "hi" }] }
        });
        let k = EventKey::from_value(&v);
        assert_eq!(k.msg_type, "assistant");
        assert_eq!(k.content_block_type.as_deref(), Some("text"));
        assert!(k.tool_name.is_none());
        assert_eq!(k.as_string(), "assistant/-/text/-");
    }

    #[test]
    fn event_key_assistant_tool_use() {
        let v = json!({
            "type": "assistant",
            "message": {
                "content": [{ "type": "tool_use", "name": "Bash", "id": "toolu_x", "input": {} }]
            }
        });
        let k = EventKey::from_value(&v);
        assert_eq!(k.msg_type, "assistant");
        assert_eq!(k.content_block_type.as_deref(), Some("tool_use"));
        assert_eq!(k.tool_name.as_deref(), Some("Bash"));
        assert_eq!(k.as_string(), "assistant/-/tool_use/Bash");
    }

    #[test]
    fn event_key_rate_limit_event() {
        let v = json!({ "type": "rate_limit_event", "used_percentage": 0.5 });
        let k = EventKey::from_value(&v);
        assert_eq!(k.msg_type, "rate_limit_event");
        // No subtype, no content block.
        assert!(k.subtype.is_none());
        assert_eq!(k.as_string(), "rate_limit_event/-/-/-");
    }

    #[test]
    fn event_key_empty_object() {
        let v = json!({});
        let k = EventKey::from_value(&v);
        assert_eq!(k.msg_type, "");
        assert_eq!(k.as_string(), "/-/-/-");
    }
}
