# Phase 0 — Observed Stream-JSON Contract (claude 2.1.142)

**Date:** 2026-05-20
**Claude version pinned:** `2.1.142 (Claude Code)`
**Method:** Real-session JSONL inspection + live stream-json wire capture.
**Status:** Ground truth complete. Phase 1 is unblocked.

---

## Top-level event types observed (real wire output)

| `type` | `subtype` | Glyph today | Action for v0.1 |
|---|---|---|---|
| `system` | `init` | ✅ generic emit | Keep — but parse `tools[]`, `slash_commands[]`, `mcp_servers[]`, `agents[]`, `skills[]`, `plugins[]` for the drift detector |
| `system` | `hook_started` | ⚠️ generic emit | Render as collapsed log row (these flood the stream) |
| `system` | `hook_response` | ⚠️ generic emit | Pair with `hook_started` by `hook_id`; collapsed log row |
| `system` | `compact_boundary` | ❌ unhandled | New — render "Conversation summarized" divider |
| `assistant` | — | ✅ partial | Add `parent_tool_use_id` support for subagent nesting |
| `user` | — | ✅ partial | Already handles tool_result echo |
| `rate_limit_event` | — | ❌ **silent** | New — confirmed silent fall-through. Show non-blocking status pill |
| `result` | `success` / `error_*` | ✅ partial | Add `terminal_reason`, `permission_denials[]`, `modelUsage`, `ttft_ms` |

Confirmed silent fall-throughs at [src-tauri/src/lib.rs:555](src-tauri/src/lib.rs#L555): `rate_limit_event`, plus anything else not in the {system, assistant, user, result} set.

---

## `system/init` payload (real wire capture, 2026-05-20)

Top-level keys observed:
```
cwd, session_id, tools[], mcp_servers[], model, permissionMode,
slash_commands[], apiKeySource, claude_code_version, output_style,
agents[], skills[], plugins[], analytics_disabled, uuid,
memory_paths.auto, fast_mode_state
```

**`tools[]`** in current install (42 tools): `Task, AskUserQuestion, Bash, CronCreate, CronDelete, CronList, Edit, EnterPlanMode, EnterWorktree, ExitPlanMode, ExitWorktree, Glob, Grep, Monitor, NotebookEdit, PowerShell, PushNotification, Read, RemoteTrigger, ScheduleWakeup, ShareOnboardingGuide, Skill, TaskCreate, TaskGet, TaskList, TaskOutput, TaskStop, TaskUpdate, ToolSearch, WebFetch, WebSearch, Write, mcp__*` (5 MCP tools).

**`slash_commands[]`** (50+): includes bundled-skill slashes (`/loop`, `/schedule`, `/simplify`, `/debug`, `/batch`, `/claude-api`, `/fewer-permission-prompts`, etc.) and built-ins (`/clear`, `/compact`, `/init`, `/review`, `/security-review`, `/usage`, `/insights`, `/context`, `/heapdump`, `/extra-usage`, `/goal`, `/team-onboarding`).

**`mcp_servers[]`**: `[{name, status}]` where status ∈ `"connected" | "needs-auth"`.

**`plugins[]`**: `[{name, path, source}]`.

This is the canonical drift-detection input for Phase 4.

---

## AskUserQuestion contract (verified end-to-end)

### tool_use shape (assistant message, content block)

```json
{
  "type": "tool_use",
  "id": "toolu_01H6...",
  "name": "AskUserQuestion",
  "input": {
    "questions": [
      {
        "question": "<question text>",
        "header": "<short label, ≤12 chars>",
        "multiSelect": false,
        "options": [
          { "label": "<short>", "description": "<longer>" }
        ]
      }
    ]
  }
}
```

Schema constraints (from Anthropic docs + observed): 1–4 questions, 2–4 options per question, header ≤12 chars.

### tool_result shape Glyph MUST send back

```json
{
  "type": "user",
  "message": {
    "role": "user",
    "content": [{
      "type": "tool_result",
      "tool_use_id": "toolu_01H6...",
      "content": "User has answered your questions: \"<Q1>\"=\"<A1>\", \"<Q2>\"=\"<A2>\", ... You can now continue with the user's answers in mind.",
      "is_error": false
    }]
  },
  "parent_tool_use_id": null
}
```

**Critical:** `content` is a **string** in this exact natural-language format. Multi-select answers are comma-joined: `"\"Q\"=\"A1, A2\""`. For "Other" free-text, the user's typed text replaces the label.

**The `toolUseResult` field with structured `{questions, answers}`** seen in session JSONLs is storage-only — NOT sent back over stdin.

---

## TodoWrite contract (verified)

### tool_use shape

```json
{
  "type": "tool_use",
  "id": "toolu_01...",
  "name": "TodoWrite",
  "input": {
    "todos": [
      { "content": "...", "activeForm": "...", "status": "pending" | "in_progress" | "completed" }
    ]
  }
}
```

### tool_result shape (fixed boilerplate)

```json
{
  "type": "tool_result",
  "tool_use_id": "toolu_01...",
  "content": "Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress. Please proceed with the current tasks if applicable"
}
```

The content string is **always exactly this** — there is no user interaction. Glyph renders the todos visually and auto-acks with this boilerplate.

---

## ExitPlanMode contract (from docs, not directly observed locally)

### tool_use shape

```json
{
  "type": "tool_use",
  "name": "ExitPlanMode",
  "input": { "plan": "<markdown string>" }
}
```

### tool_result shape (expected; verify in Phase 1)

The plan-approval flow doesn't have a fixed string — it's an interactive choice. Sending an `is_error: true` content like `"User chose to keep planning"` should keep the session in plan mode; sending success boilerplate plus updating the **next** spawn's `--permission-mode` is the transition.

Phase 1 will validate this with a real test.

---

## Critical Glyph bug: stdin closed too early

[src-tauri/src/lib.rs:271-276](src-tauri/src/lib.rs#L271-L276):

```rust
if let Some(mut stdin) = child.stdin.take() {
    let prompt_clone = prompt.clone();
    tokio::spawn(async move {
        let _ = stdin.write_all(prompt_clone.as_bytes()).await;
        let _ = stdin.shutdown().await;  // ← KILLS BIDIRECTIONAL COMMS
    });
}
```

**Root cause of the AskUserQuestion silent failure:** stdin is shut down immediately after the prompt is written. When claude then emits a `tool_use` for AskUserQuestion expecting a `tool_result` back, there is no stdin to write it to.

**Phase 1 fix:** keep stdin open for the lifetime of the session. Track it inside `ChildRegistry` so `send_tool_result` and `send_user_message` can write to it.

---

## Findings that modify the v0.1 plan

1. **`rate_limit_event` is a confirmed silent fall-through.** Adding it to L1's known-keys table is trivial — render as status-bar pill (5h / 7d usage %).
2. **Hook events flood the stream.** L1 should aggregate `hook_started`/`hook_response` by `hook_id` and render as collapsed "background activity" rows, not full-width cards.
3. **The 4 priority tools become 5.** Add a **HookRender** placeholder so the user can see when long-running hooks fire (already shipping silently). Not strictly a "harness tool" but the same architectural slot.
4. **`Task*` family is bigger than expected** (`TaskCreate, TaskGet, TaskList, TaskOutput, TaskStop, TaskUpdate`). All require_response = true. They're background task management. v0.1 should treat them as generic harness tools handled by the Stuck-Session card; v0.2 can build dedicated panels.
5. **`compact_boundary` event** is real; render as divider.
6. **`memory_paths.auto`** in init payload tells Glyph exactly where auto-memory lives — useful for showing memory in the UI.

---

## What was NOT probed (deferred to Phase 1 with safety nets)

These probes would have burned rate-limit budget unnecessarily. They will surface naturally during Phase 1 testing, and we'll instrument logs to catch them:

- Sending a malformed `tool_result` (wrong schema). Risk: corrupted session — mitigated by sending only typed-known shapes for the 3 priority tools, and using the Stuck-Session card for everything else.
- Sending `is_error:true` for a required tool. Will be tested when ExitPlanMode's "keep planning" path is exercised in Phase 2.
- Closing stdin without responding to a required tool. Will be tested by the Stuck-Session card's "Abort" button in Phase 3.

If any of these reveal unexpected claude behavior in Phase 1, we'll loop back and update this doc.

---

## Bottom line

Phase 0 is complete. Architecture assumptions are confirmed except:

- ✅ Stream-json is real and bidirectional via `--input-format stream-json`.
- ✅ AskUserQuestion + TodoWrite contracts captured with real examples.
- ✅ Critical stdin-close bug identified at `lib.rs:275`.
- ✅ system/init has all the drift-detection signals we need.
- ⚠️ ExitPlanMode `tool_result` shape inferred from docs, will verify in Phase 2.
- ⚠️ Malformed-input failure modes deferred to Phase 1 instrumented testing.

**Phase 1 is unblocked.** Proceed.
