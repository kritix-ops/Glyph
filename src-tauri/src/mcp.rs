// Glyph permission-bridge MCP server (Phase 1.5).
//
// Why this exists: claude's `--print` mode hardcodes auto-deny for
// AskUserQuestion / ExitPlanMode / TodoWrite / Skill / Task* — verified
// 2026-05-20 across every `--permission-mode` value. The ONLY override is
// `--permission-prompt-tool mcp__<server>__<tool>` plus an `--mcp-config`
// that registers the bridging MCP server. See:
//   - memory/project_glyph_permission_tool.md
//   - _plans/2026-05-20-claude-harness-coverage-infrastructure.md
//
// What it does: starts an in-process HTTP MCP server on a random localhost
// port. Implements just enough of the MCP wire protocol (initialize,
// tools/list, tools/call) for claude to use it. When claude calls our
// `decide` tool with a tool_name + input, we either:
//   - auto-allow if the tool is in AUTO_ALLOW (safe non-interactive tools)
//   - bridge to the Glyph UI: emit `glyph:permission_request`, await a
//     oneshot reply fulfilled by the `glyph_respond_permission` command,
//     and return the user's decision as the MCP tool result.
//
// The MCP wire format follows JSON-RPC 2.0 with the `content` array shape
// that claude's permission-prompt-tool path expects (a single text block
// containing the JSON-stringified PermissionResult).

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::post,
    Json, Router,
};
use axum::extract::Request;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

// Tauri-managed state: pending permission requests waiting on the UI.
// Keyed by request_id (UUID v4). Sender is consumed by
// glyph_respond_permission as soon as the user makes a decision; receiver
// is awaited by the HTTP handler.
#[derive(Clone, Default)]
pub struct McpPendingRequests(pub Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>);

// Tauri-managed state: the port the MCP server bound to AND the shared
// secret token claude must send in the Authorization header on every
// request. start_session reads both when constructing the --mcp-config
// flag. None until the setup hook finishes binding.
//
// Why the auth token: the MCP HTTP server listens on 127.0.0.1 which is
// loopback-only (no remote risk), but any process running as the same
// user could otherwise POST to our port and trigger fake permission
// cards in the UI. The token is generated fresh per app launch (32 bytes
// of UUID-derived randomness), never persisted, and included in the
// inline --mcp-config so only claude's process knows it.
#[derive(Clone, Default)]
pub struct McpServerInfo(pub Arc<Mutex<Option<McpServerInfoData>>>);

#[derive(Clone)]
pub struct McpServerInfoData {
    pub port: u16,
    pub auth_token: String,
}

// _plans/2026-05-27-todos-mcp-only.md PR-C. Rust-side read-only mirror
// of every session's React-owned todoList. The React layer pushes a
// snapshot via `glyph_mirror_todos` whenever the list changes; the
// mirror is read in two places:
//   * lib.rs `start_session`, to assemble the per-turn live-state
//     block that gets prepended to the user prompt
//   * `glyph_todo_list` MCP tool below, so the model can re-read the
//     current list mid-turn if it forgets what's there
//
// Keyed by session_uid. Value is a Vec of MirroredTodo (intentionally
// a separate shape from the React-side GlyphTodo so the mirror is
// only the fields needed for serialization, not the full domain
// model). Reset isn't needed — React's push is total-replace per
// session.
#[derive(Clone, Default)]
pub struct TodoMirror(pub Arc<Mutex<HashMap<String, Vec<MirroredTodo>>>>);

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirroredTodo {
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_form: Option<String>,
    pub status: String,
}

#[derive(Clone)]
struct AppState {
    app: AppHandle,
    pending: McpPendingRequests,
    auth_token: String,
}

// Axum middleware: reject any request that doesn't carry our shared secret
// in the Authorization header. We accept either `Bearer <token>` (MCP HTTP
// transport convention) or a raw `<token>` value, since claude's MCP
// config supports both shapes depending on version.
async fn auth_middleware(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let auth_header = headers.get("authorization").and_then(|v| v.to_str().ok());
    let provided = auth_header
        .map(|s| s.trim_start_matches("Bearer ").trim().to_string())
        .unwrap_or_default();
    if provided != state.auth_token {
        // Rule 13/14: log enough to diagnose auth failures without leaking
        // the actual provided token. `header_present` discriminates the
        // "claude forgot the header" case from "wrong token" — both are
        // actionable in different ways.
        log::warn!(
            "[mcp server auth] reject http_method={} uri={} header_present={}",
            request.method(),
            request.uri(),
            auth_header.is_some()
        );
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(next.run(request).await)
}

// Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md
// (focused plan: _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md).
// The hardcoded AUTO_ALLOW list moved into the harness::classify() function
// so the React-side ToolHandlerRegistry, the Rust permission bridge, and
// the (eventual) drift detector all share one canonical answer to "what
// kind of tool is this?". Behavior here is byte-for-byte identical to the
// previous list — verified by harness::tests::preserves_historic_auto_allow_decisions.
use crate::harness;

// _plans/2026-05-26-todos.md PR2. Per-session header name the Glyph
// MCP config injects into every request; the handler reads it for any
// session-scoped tool (`glyph_todo_*`). The `decide` tool ignores it
// because permission requests are inherently global (one user, one
// card at a time). See start_session in lib.rs for the injection site.
const SESSION_UID_HEADER: &str = "x-glyph-session-uid";

async fn mcp_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Json<Value> {
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req
        .get("method")
        .and_then(|m| m.as_str())
        .unwrap_or("")
        .to_string();

    log::info!("[mcp server] request method={} id={:?}", method, id);

    match method.as_str() {
        // Standard MCP handshake. We declare tools capability and nothing
        // else; claude only ever calls our one decide tool.
        "initialize" => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "glyph", "version": "0.1.0" }
            }
        })),
        // Claude sends this after initialize. No response needed but the
        // protocol does expect us to accept it without erroring.
        "notifications/initialized" => Json(Value::Null),
        "tools/list" => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": [
                    {
                        "name": "decide",
                        "description": "Glyph permission decision tool. Returns PermissionResult shape ({behavior:'allow'|'deny', updatedInput?, message?}) as a JSON-encoded string in the content[0].text field.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "tool_name": { "type": "string" },
                                "input": { "type": "object" }
                            },
                            "required": ["tool_name", "input"]
                        }
                    },
                    // _plans/2026-05-26-todos.md PR2. Glyph-managed per-session
                    // todo list. Display-only on the model's side — no
                    // tool_result content is needed beyond ok status. The list
                    // lives in the Glyph UI's right-sidebar Tasks tab (PR3).
                    {
                        "name": "glyph_todo_set",
                        "description": "Set or replace the per-session Glyph todo list. Use when planning multi-step work (~3+ steps or any task where progress tracking is useful) — one row per step. `content` is the imperative form (\"Run tests\"), `activeForm` is present-continuous (\"Running tests\") and is shown by Glyph while the row is in_progress, `status` defaults to \"pending\" if omitted. Manual rows the user added survive by content match. Skip this for trivial one-step requests.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "items": {
                                    "type": "array",
                                    "maxItems": 50,
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "content": { "type": "string", "maxLength": 500 },
                                            "activeForm": { "type": "string", "maxLength": 500 },
                                            "status": {
                                                "type": "string",
                                                "enum": ["pending", "in_progress", "completed", "failed"]
                                            }
                                        },
                                        "required": ["content"]
                                    }
                                }
                            },
                            "required": ["items"]
                        }
                    },
                    {
                        "name": "glyph_todo_update_status",
                        "description": "Update the status of a single todo item identified by its content text. Use to mark progress as you work: flip \"pending\" → \"in_progress\" when you start a step, \"in_progress\" → \"completed\" when done, or any → \"failed\" if blocked. `content` must match the text of an existing item exactly (case- and whitespace-insensitive).",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "content": { "type": "string", "maxLength": 500 },
                                "status": {
                                    "type": "string",
                                    "enum": ["pending", "in_progress", "completed", "failed"]
                                }
                            },
                            "required": ["content", "status"]
                        }
                    },
                    // _plans/2026-05-27-todos-mcp-only.md PR-F. Read-back of
                    // the current per-session todo list, sourced from the
                    // Rust mirror the React app keeps fresh. Use when you
                    // need to know what items exist before calling
                    // glyph_todo_update_status, or after a long stretch
                    // where you've lost track of the plan.
                    {
                        "name": "glyph_todo_list",
                        "description": "Return the current Glyph todo list for this session. Use when you need to re-check what items exist before calling glyph_todo_update_status, or any time you've lost track of the plan. Returns a JSON object with an `items` array (each item has content, optional activeForm, and status).",
                        "inputSchema": {
                            "type": "object",
                            "properties": {},
                            "additionalProperties": false
                        }
                    }
                ]
            }
        })),
        "tools/call" => {
            let params = req.get("params").cloned().unwrap_or(Value::Null);
            let tool_called = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);

            // ─── Glyph-native todo tools (per-session) ───
            // Routed by `tool_called` so they branch off before the legacy
            // `decide` permission flow. Both require X-Glyph-Session-Uid in
            // the headers (lib.rs injects it per session); without it we
            // can't route to the right tab and refuse the call.
            if tool_called == "glyph_todo_set" {
                return handle_glyph_todo_set(&state, &headers, id, args);
            }
            if tool_called == "glyph_todo_update_status" {
                return handle_glyph_todo_update_status(&state, &headers, id, args);
            }
            if tool_called == "glyph_todo_list" {
                return handle_glyph_todo_list(&state, &headers, id);
            }

            // ─── Legacy `decide` permission-bridge path ───
            // The existing flow expects the wrapped tool_name + input from
            // the `decide` tool's arguments. Kept verbatim — the
            // refactoring above just split the dispatch.
            let tool_name = args
                .get("tool_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let tool_input = args.get("input").cloned().unwrap_or(Value::Null);

            // Fast path: trusted tools auto-allow without a UI round-trip.
            // CRITICAL: PermissionResult for `allow` must include `updatedInput`
            // even when we're not modifying the input — without it, claude's
            // permission-prompt-tool parser treats the response as a malformed
            // PermissionDecision and falls back to deny+undefined-message.
            // Symptom this fixes: Bash, Write, etc. all reporting
            // `behavior:"deny", message:undefined` errors even though they're
            // in AUTO_ALLOW. Verified empirically 2026-05-20 by Yoav.
            let meta = harness::classify(&tool_name);
            log::info!(
                "[harness classify] name={} category={:?} requires_response={} auto_allow={}",
                tool_name,
                meta.category,
                meta.requires_response,
                meta.auto_allow
            );
            if meta.auto_allow {
                log::info!("[mcp permission] auto-allow tool={}", tool_name);
                let decision = json!({
                    "behavior": "allow",
                    "updatedInput": tool_input,
                });
                return Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": decision.to_string()
                        }]
                    }
                }));
            }

            // Bridge path: emit a Tauri event to the React UI and wait
            // until glyph_respond_permission fulfills the oneshot. No
            // timeout in v0.1 — the user controls when to respond.
            let request_id = uuid::Uuid::new_v4().to_string();
            let (tx, rx) = oneshot::channel();
            {
                let mut pending = state.pending.0.lock().unwrap();
                pending.insert(request_id.clone(), tx);
            }
            log::info!(
                "[mcp permission] bridge tool={} request_id={}",
                tool_name,
                request_id
            );
            let _ = state.app.emit(
                "glyph:permission_request",
                json!({
                    "request_id": request_id,
                    "tool_name": tool_name,
                    "tool_input": tool_input,
                }),
            );

            // No timeout. Yoav has flagged auto-answering repeatedly
            // (2026-05-20, 2026-05-24, 2026-05-25) — the AskUserQuestion
            // card MUST wait as long as the user needs, including all
            // night. An earlier 30-minute ceiling here was conceptually
            // wrong: a "ceiling" is still an auto-deny, and any
            // user-perceived auto-answer (whatever the cause) erodes
            // trust in the form. claude's own MCP tool_timeout is
            // raised to multiple days in start_session, so the round
            // trip is end-to-end indefinite.
            //
            // The only failure mode remaining: the Sender getting
            // dropped without glyph_respond_permission having been
            // called. The only `.remove()` on the pending map sends
            // first, so this is a real bug if it ever fires — log
            // loudly with `error!` so it surfaces, and surface a
            // diagnostic deny so the model doesn't silently mistake a
            // dropped channel for a real user answer.
            let decision = match rx.await {
                Ok(d) => d,
                Err(_) => {
                    log::error!(
                        "[mcp permission] BUG sender dropped without responding request_id={} tool={}",
                        request_id,
                        tool_name
                    );
                    json!({
                        "behavior": "deny",
                        "message": "Glyph internal error: the permission channel closed unexpectedly. \
                                    The user did NOT answer. Please report this bug.",
                    })
                }
            };

            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "content": [{
                        "type": "text",
                        "text": decision.to_string()
                    }]
                }
            }))
        }
        _ => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {}", method) }
        })),
    }
}

// ─────────────────────────────────────────────────────────────────────
// _plans/2026-05-26-todos.md PR2 — todo tool handlers
// ─────────────────────────────────────────────────────────────────────
//
// Both tools are fire-and-forget from the model's perspective: validate
// the input, emit a Tauri event with the session_uid so the React side
// can route it to the right tab's state, return ok. We don't wait for
// the UI to ack — the model continues immediately.
//
// Reconciliation rules (merge logic, manual-rows-survive, etc.) live
// on the frontend in src/todoStore.ts so the parser fallback (PR4) can
// reuse the same primitives. The Rust side stays a thin pipe.

fn read_session_uid(headers: &HeaderMap) -> Option<String> {
    headers
        .get(SESSION_UID_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

// Minimal JSON-RPC error response shaped to match the rest of this
// file. Used for all glyph_todo_* validation failures so the model
// sees a structured failure instead of a generic exception.
fn jsonrpc_error(id: Value, code: i32, message: impl Into<String>) -> Json<Value> {
    let message = message.into();
    log::warn!("[mcp todo] reject code={} message={}", code, message);
    Json(json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    }))
}

// Tool-result ok shape. MCP tool responses are wrapped in a
// `content[]` array; a single text block is the convention every other
// Glyph code path uses. Body is just `"ok"` because the model doesn't
// need to read anything back — the UI is the side channel.
fn jsonrpc_ok_text(id: Value, body: impl Into<String>) -> Json<Value> {
    Json(json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "content": [{ "type": "text", "text": body.into() }]
        }
    }))
}

fn handle_glyph_todo_set(
    state: &AppState,
    headers: &HeaderMap,
    id: Value,
    args: Value,
) -> Json<Value> {
    let session_uid = match read_session_uid(headers) {
        Some(s) => s,
        None => {
            return jsonrpc_error(
                id,
                -32602,
                "glyph_todo_set: missing X-Glyph-Session-Uid header (Glyph internal routing — not your fault, please retry once)",
            );
        }
    };
    let items = match args.get("items").and_then(|v| v.as_array()) {
        Some(arr) => arr.clone(),
        None => {
            return jsonrpc_error(id, -32602, "glyph_todo_set: `items` must be an array");
        }
    };
    if items.len() > 50 {
        return jsonrpc_error(
            id,
            -32602,
            format!(
                "glyph_todo_set: too many items ({}); maximum is 50",
                items.len()
            ),
        );
    }
    // Light shape validation — drop malformed rows, log loudly so a
    // future debug pass surfaces them. Anything that survives has the
    // schema the frontend's mergeMcpUpdate expects.
    let mut clean: Vec<Value> = Vec::with_capacity(items.len());
    for (idx, raw) in items.into_iter().enumerate() {
        let Some(obj) = raw.as_object() else {
            log::warn!("[mcp todo] glyph_todo_set drop non-object item idx={}", idx);
            continue;
        };
        let Some(content) = obj.get("content").and_then(|v| v.as_str()) else {
            log::warn!("[mcp todo] glyph_todo_set drop item missing content idx={}", idx);
            continue;
        };
        let content = content.chars().take(500).collect::<String>();
        let active_form = obj
            .get("activeForm")
            .and_then(|v| v.as_str())
            .map(|s| s.chars().take(500).collect::<String>());
        let status = obj
            .get("status")
            .and_then(|v| v.as_str())
            .filter(|s| {
                matches!(*s, "pending" | "in_progress" | "completed" | "failed")
            })
            .unwrap_or("pending")
            .to_string();
        let mut clean_obj = serde_json::Map::new();
        clean_obj.insert("content".into(), Value::String(content));
        if let Some(af) = active_form {
            clean_obj.insert("activeForm".into(), Value::String(af));
        }
        clean_obj.insert("status".into(), Value::String(status));
        clean.push(Value::Object(clean_obj));
    }
    log::info!(
        "[mcp todo] glyph_todo_set session_uid={} items={}",
        session_uid,
        clean.len()
    );
    let _ = state.app.emit(
        "glyph:todo_mcp_set",
        json!({
            "sessionUid": session_uid,
            "items": clean,
        }),
    );
    jsonrpc_ok_text(id, "ok")
}

fn handle_glyph_todo_update_status(
    state: &AppState,
    headers: &HeaderMap,
    id: Value,
    args: Value,
) -> Json<Value> {
    let session_uid = match read_session_uid(headers) {
        Some(s) => s,
        None => {
            return jsonrpc_error(
                id,
                -32602,
                "glyph_todo_update_status: missing X-Glyph-Session-Uid header (Glyph internal routing — not your fault, please retry once)",
            );
        }
    };
    let content = match args.get("content").and_then(|v| v.as_str()) {
        Some(c) if !c.trim().is_empty() => c.chars().take(500).collect::<String>(),
        _ => {
            return jsonrpc_error(
                id,
                -32602,
                "glyph_todo_update_status: `content` must be a non-empty string",
            );
        }
    };
    let status = match args.get("status").and_then(|v| v.as_str()) {
        Some(s) if matches!(s, "pending" | "in_progress" | "completed" | "failed") => {
            s.to_string()
        }
        _ => {
            return jsonrpc_error(
                id,
                -32602,
                "glyph_todo_update_status: `status` must be one of pending | in_progress | completed | failed",
            );
        }
    };
    log::info!(
        "[mcp todo] glyph_todo_update_status session_uid={} status={} content_len={}",
        session_uid,
        status,
        content.len()
    );
    let _ = state.app.emit(
        "glyph:todo_mcp_update_status",
        json!({
            "sessionUid": session_uid,
            "content": content,
            "status": status,
        }),
    );
    jsonrpc_ok_text(id, "ok")
}

fn handle_glyph_todo_list(
    state: &AppState,
    headers: &HeaderMap,
    id: Value,
) -> Json<Value> {
    let session_uid = match read_session_uid(headers) {
        Some(s) => s,
        None => {
            return jsonrpc_error(
                id,
                -32602,
                "glyph_todo_list: missing X-Glyph-Session-Uid header (Glyph internal routing — not your fault, please retry once)",
            );
        }
    };
    let mirror: tauri::State<TodoMirror> = state.app.state();
    let items = {
        let map = mirror.0.lock().unwrap();
        map.get(&session_uid).cloned().unwrap_or_default()
    };
    let count = items.len();
    log::info!(
        "[mcp todo] glyph_todo_list session_uid={} returned={}",
        session_uid,
        count
    );
    // Per-MCP convention, the result content is a single text block
    // carrying a JSON-stringified payload. Keep the shape narrow
    // (just `items`) so the model has a small, predictable structure
    // to consume.
    let body = serde_json::json!({ "items": items });
    jsonrpc_ok_text(id, body.to_string())
}

// Public helper for lib.rs start_session: read the current mirrored
// list for a session without exposing the lock to call sites.
// Returns an empty Vec when the session has no entry (fresh tabs,
// pre-feature sessions, etc.) so callers can treat absence and
// emptiness the same way.
pub fn read_mirror_for(app: &AppHandle, session_uid: &str) -> Vec<MirroredTodo> {
    let mirror: tauri::State<TodoMirror> = app.state();
    let map = mirror.0.lock().unwrap();
    map.get(session_uid).cloned().unwrap_or_default()
}

// Bind to a random localhost port and spawn the server. The port is
// stored in McpServerInfo so start_session can construct --mcp-config
// dynamically per spawn.
pub async fn start_mcp_server(
    app: AppHandle,
    pending: McpPendingRequests,
    info: McpServerInfo,
) -> Result<u16, String> {
    // Generate a per-launch auth token. Two concatenated UUID v4s give us
    // 256 bits of randomness — overkill for loopback but cheap, and rules
    // out any chance of guessing.
    let auth_token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );

    let state = AppState {
        app,
        pending,
        auth_token: auth_token.clone(),
    };
    let router = Router::new()
        .route("/", post(mcp_handler))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("MCP server bind failed: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("MCP server addr failed: {}", e))?
        .port();

    {
        let mut slot = info.0.lock().unwrap();
        *slot = Some(McpServerInfoData {
            port,
            auth_token,
        });
    }
    log::info!("[mcp server] listening on http://127.0.0.1:{} (auth required)", port);

    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, router).await {
            log::error!("[mcp server] crashed: {}", e);
        }
    });

    Ok(port)
}
