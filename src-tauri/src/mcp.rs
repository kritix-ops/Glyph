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
use tauri::{AppHandle, Emitter};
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

async fn mcp_handler(
    State(state): State<AppState>,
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
                "tools": [{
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
                }]
            }
        })),
        "tools/call" => {
            let params = req.get("params").cloned().unwrap_or(Value::Null);
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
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

            // Auto-deny ceiling so claude never blocks indefinitely if
            // the user walks away from the permission card (rule 6). 30
            // minutes is generous for a thinking session but bounded.
            const PERMISSION_TIMEOUT_SECS: u64 = 30 * 60;
            let decision = match tokio::time::timeout(
                std::time::Duration::from_secs(PERMISSION_TIMEOUT_SECS),
                rx,
            )
            .await
            {
                Ok(Ok(d)) => d,
                Ok(Err(_)) => json!({
                    "behavior": "deny",
                    "message": "Glyph UI cancelled the permission request",
                }),
                Err(_) => {
                    log::warn!(
                        "[mcp permission] auto-deny after {}s timeout request_id={} tool={}",
                        PERMISSION_TIMEOUT_SECS,
                        request_id,
                        tool_name
                    );
                    json!({
                        "behavior": "deny",
                        "message": "The permission card timed out without a user response.",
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
