# Phase 3 — Registry + L1 universal dispatcher

**Date:** 2026-05-20
**Parent plan:** [2026-05-20-claude-harness-coverage-infrastructure.md](2026-05-20-claude-harness-coverage-infrastructure.md)
**Status:** Draft for Yoav approval. Phase 1 (AskUserQuestion) + Phase 2 (ExitPlanMode, TodoWrite) + Stuck-Session Recovery Card already shipped. MCP permission bridge shipped early.

---

## Why now

Three harness tools (AskUserQuestion, ExitPlanMode, TodoWrite) are wired with hardcoded callsites. A fourth (Task* family, six tool names) is wired through a synthetic aggregator. A fifth (Skill) goes through the MCP permission bridge but has no dedicated card.

That's enough shape to extract a registry without speculating: there are real callsites to point at, and there's a known-unknown gap (any new harness tool Anthropic ships hits `StuckSessionCard` today, but the routing is hardcoded inside `ToolBubble`'s if-else chain rather than declarative).

Goals of this phase (carried from the master plan):

1. Replace the if-else dispatch in `ToolBubble` with a declarative `ToolHandlerRegistry`.
2. Replace the silent `_ => {}` fall-through at [src-tauri/src/lib.rs:730](../src-tauri/src/lib.rs#L730) with a normalized event-key dispatcher that emits `glyph:unknown_event` for unmapped events.
3. Behind a `glyph.harness.useNewPipeline` feature flag so the old code path stays alive until we're confident.

---

## Non-goals (explicit)

- **No new harness-tool handlers.** AskUserQuestion / ExitPlanMode / TodoWrite / Tasks / Skill stay as-is; only their *routing* changes.
- **No fixture replay this phase.** The master plan calls for "20+ pinned transcripts" replayed through old AND new pipelines. **No fixtures exist on disk** (`_plans/fixtures/`, `src-tauri/fixtures/`, `fixtures/` all absent; no `.jsonl` files anywhere). Capturing 20 transcripts is its own day of work — either we do that as a separate task before flipping the feature flag, or we accept manual verification in a new tab. **Recommend:** defer the formal replay to Phase 5 (Safety nets) and capture-as-you-go during normal usage in the meantime.
- **No abstraction beyond the 5 known tools + the unknown-event fallback.** Per CLAUDE.md "three similar lines is better than a premature abstraction" — the registry slots map 1:1 to existing callsites.
- **No removal of the old dispatcher** in this phase. Old code stays behind the flag for safe rollback.

---

## Constraints (load-bearing)

- All inherited from the master plan: Tauri 2 + Rust, React, Hebrew-first, RTL-correct, observability-first.
- The existing `sdk:tool_use` / `sdk:tool_result` / `sdk:assistant` / `sdk:result` / `sdk:system` / `sdk:thinking` / `sdk:tokens` event names must keep firing with identical payloads. The frontend listener contract at [src/App.tsx:17468](../src/App.tsx#L17468) onwards is untouched.
- The MCP permission bridge ([src-tauri/src/mcp.rs](../src-tauri/src/mcp.rs)) is orthogonal to this phase — it sits in front of `tool_use` events that need permission, not stream-json dispatch. No changes there.
- `--print` + stream-json wire format is the contract; we don't introduce new event names emitted *to* claude, only consumed *from* claude.

---

## Current state (verified by reading the code, not memory)

**Rust dispatcher** at [src-tauri/src/lib.rs:498-731](../src-tauri/src/lib.rs#L498):

```
match msg_type {
  "system"    => emit sdk:system
  "assistant" => walk content blocks: tool_use → sdk:tool_use, text → sdk:assistant,
                 thinking → sdk:thinking. Then emit sdk:tokens from usage.
  "user"      => walk content blocks: tool_result → sdk:tool_result.
  "result"    => emit sdk:result with cost/tokens/rate_limits.
  _           => {}  // silent fall-through — the bug the master plan flags
}
```

Anything else (e.g. `rate_limit_event`, `compact_boundary`, future event types) is silently dropped. The master plan's Phase 0 doc confirmed `rate_limit_event` as a real wire event that falls through today.

**React tool dispatch** at [src/App.tsx:4316-4470](../src/App.tsx#L4316) inside `ToolBubble`:

```
if tool.name === 'AskUserQuestion'  → AskUserQuestionCard
if tool.name === 'TodoWrite'         → TodoWriteCard
if tool.name === '__GlyphTasksPanel__' → TasksPanel (synthetic)
if tool.name === 'ExitPlanMode'      → ExitPlanModeCard
if (unknown harness tool requiring response) → StuckSessionCard
else                                  → generic ToolPill
```

The dispatch is correct; it's just an if-else chain instead of a map.

---

## Architecture — the two registries

### Rust side: `HARNESS_TOOLS` const map

Lives in a new module [src-tauri/src/harness.rs](../src-tauri/src/harness.rs).

```rust
pub enum ToolCategory {
    BuiltIn,   // Bash, Read, Edit, Grep, Glob, Write, WebSearch, WebFetch, ...
    Harness,   // AskUserQuestion, ExitPlanMode, TodoWrite, Skill, Task*
    Mcp,       // mcp__*
    Unknown,
}

pub struct ToolMeta {
    pub category: ToolCategory,
    pub requires_response: bool,  // true = stream pauses until Glyph sends a tool_result
}

pub fn classify(tool_name: &str) -> ToolMeta { ... }
```

The function uses a `match` (zero-cost, no HashMap allocation) so the binary stays small. `requires_response: true` for the 5 harness tools we care about; `false` for built-ins that claude resolves itself.

**Why a function not a static map:** MCP tools use a `mcp__<server>__<name>` prefix and there are an unbounded number; a function lets us pattern-match the prefix without an entry per server.

### Rust side: L1 dispatcher

New function `dispatch_stream_event(app, session_uid, json)` in a new module [src-tauri/src/dispatch.rs](../src-tauri/src/dispatch.rs).

```rust
pub fn dispatch_stream_event(app: &AppHandle, session_uid: &str, json: &Value) {
    let key = normalize_event_key(json);  // (type, subtype, content_block_type, tool_name)
    log::info!("[stream dispatch] key={:?}", key);
    match key.as_tuple() {
        ("system", _, _, _)            => handle_system(...),
        ("assistant", _, _, _)         => handle_assistant(...),
        ("user", _, _, _)              => handle_user(...),
        ("result", _, _, _)            => handle_result(...),
        ("rate_limit_event", _, _, _)  => handle_rate_limit_event(...),
        _ => handle_unknown_event(app, session_uid, json),
    }
}

fn handle_unknown_event(app: &AppHandle, session_uid: &str, json: &Value) {
    log::warn!("[stream dispatch] unknown event: {}", json);
    let _ = app.emit("sdk:unknown_event", UnknownEventPayload {
        session_uid: session_uid.to_string(),
        raw: json.clone(),
        event_key: normalize_event_key(json).to_string(),
    });
}
```

Each typed handler is a verbatim move of the current match-arm body into a function. **No behavior change** for known events.

**Feature flag in start_session:**

```rust
let use_new = read_setting("glyph.harness.useNewPipeline").unwrap_or(false);
if use_new {
    dispatch::dispatch_stream_event(&app, &session_uid, &json);
} else {
    // existing match block, untouched
}
```

### React side: `ToolHandlerRegistry`

New module [src/harness/registry.ts](../src/harness/registry.ts).

```ts
export interface ToolHandler {
  // Render the bubble. Receives the tool message + session uid for the rare
  // case the handler needs to call invoke().
  render(message: ChatMessage, sessionUid: string, findCtx: FindContext): JSX.Element
  // True if Glyph must post a tool_result back (harness tool). Used by future
  // logic that wants to know "is the user holding up claude?"
  requiresResponse: boolean
}

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  AskUserQuestion: { render: ..., requiresResponse: true },
  TodoWrite:        { render: ..., requiresResponse: false },
  ExitPlanMode:     { render: ..., requiresResponse: true },
  __GlyphTasksPanel__: { render: ..., requiresResponse: false },
}

export function resolveToolHandler(name: string): ToolHandler | null { ... }
```

`ToolBubble` becomes:

```tsx
function ToolBubble({ message, sessionUid, findHighlights, findActiveMatch }) {
  const tool = message.tool
  if (!tool) return null
  const handler = resolveToolHandler(tool.name)
  if (handler) return handler.render(message, sessionUid, { findHighlights, findActiveMatch })
  // Unknown harness tool requiring response → StuckSessionCard.
  // Built-in / completed tools → generic ToolPill.
  if (isUnknownHarnessRequiringResponse(tool)) {
    return <StuckSessionCard ... />
  }
  return <ToolPill ... />
}
```

The actual card components (AskUserQuestionCard, etc.) stay where they are — only their *entry point* moves into the registry.

---

## Phase-by-phase

### Step 1 — Extract Rust types (~30 min)

1. Create [src-tauri/src/harness.rs](../src-tauri/src/harness.rs) with `ToolCategory`, `ToolMeta`, `classify(name)`.
2. Add `mod harness;` to `lib.rs`.
3. Replace the hardcoded `AUTO_ALLOW` list in [src-tauri/src/mcp.rs:100-126](../src-tauri/src/mcp.rs#L100) with a call to `harness::classify(tool_name).category` — `BuiltIn` and `Mcp` map to allow, `Harness` and `Unknown` go through the bridge. Verifies the classifier on a live path before we trust it.

**Exit:** `cargo check` green. MCP bridge behaves identically. Old and new auto-allow lists produce the same decisions in the existing logs.

### Step 2 — Extract Rust dispatcher (~1h)

1. Create [src-tauri/src/dispatch.rs](../src-tauri/src/dispatch.rs) with `dispatch_stream_event` + four handlers (`handle_system`, `handle_assistant`, `handle_user`, `handle_result`) that are byte-for-byte the existing match-arm bodies.
2. Add `handle_rate_limit_event` — emits new `sdk:rate_limit_event` payload (statusline opportunity later, but for this phase just log + emit so it's no longer silent).
3. Add `handle_unknown_event` — `log::warn!` + emit `sdk:unknown_event`.
4. Wire the feature flag: read `glyph.harness.useNewPipeline` from settings on session start. Default `false`. When `true`, route every parsed line through `dispatch_stream_event`; when `false`, the existing match block runs untouched.

**Exit:** With the flag off, behavior is identical (manual sanity check: one session, AskUserQuestion + Bash + ExitPlanMode all work). With the flag on, same session works identically. `[stream dispatch]` logs appear for every line.

### Step 3 — Extract React tool registry (~1h)

1. Create [src/harness/registry.ts](../src/harness/registry.ts) with `ToolHandler` interface + `TOOL_HANDLERS` map + `resolveToolHandler`.
2. Each existing card (`AskUserQuestionCard`, `ExitPlanModeCard`, `TodoWriteCard`, `TasksPanel`) gets a thin render wrapper that adapts to the `ToolHandler.render(message, sessionUid, findCtx)` signature.
3. `ToolBubble` body shrinks to: resolve handler → if found, render; if not, fall through to the existing `StuckSessionCard` / `ToolPill` branches.

**Exit:** All four cards render identically. The if-else chain in `ToolBubble` is replaced by one map lookup + two fallback branches.

### Step 4 — Listen for `sdk:unknown_event` (~30 min)

1. Subscribe in the same useEffect that handles the other `sdk:*` events ([src/App.tsx:17233](../src/App.tsx#L17233)).
2. On receipt: `console.warn('[harness unknown event]', { event_key, raw })` and push a small `notice` message into the session (using the existing notice infrastructure) saying "Glyph saw a stream-json event it doesn't recognize yet: `<event_key>`. Open the console for the raw payload."
3. **Why a notice, not silent:** the master plan's drift detector (Phase 4) needs this signal. Emitting it now means Phase 4 just consumes an existing event instead of bolting on new code.

**Exit:** Force-trigger an unknown event by injecting a fake `{"type":"compact_boundary"}` line in a debug path — a `notice` bubble shows. No crash.

### Step 5 — Settings flag (~30 min)

1. Add `glyph.harness.useNewPipeline: false` (default off) to [src/glyphSettings.ts](../src/glyphSettings.ts) and the settings UI under a new "Claude Coverage" group (placeholder for Phase 4's other keys).
2. Hebrew + English labels.
3. Restart-required notice — the dispatcher choice is read at session-spawn time.

**Exit:** Toggle in Settings, restart, verify `[stream dispatch]` logs appear/disappear. Default-off means real users see zero change until they opt in.

### Step 6 — Manual validation pass (~30 min)

Per CLAUDE.md rule 6 (QA pass): one session each with the flag off and on. Exercise: send a prompt, call a tool that uses Bash, force an AskUserQuestion via "ask me 3 things about X," accept an ExitPlanMode, run a TodoWrite-heavy task. Inspect `[stream dispatch]` + `[harness tool render]` + `[harness unknown event]` logs.

**Exit:** No console errors. No regressions in the existing harness flow. Logs read cleanly.

---

## Risks / honest tradeoffs

- **This phase is pure refactor.** Zero new user-visible features. The wins are: easier to add the 4th-Nth harness tool, no silent fall-through, drift detector (Phase 4) has a hook to consume. If you'd rather skip Phase 3 and do Phase 4 directly on top of the hardcoded handlers, the master plan still works — Phase 4's snapshot diff doesn't strictly require the new dispatcher.
- **Feature flag adds two code paths to maintain.** Plan is to delete the old `match` block once Phase 4 ships and we've used the new pipeline for a week without issues. If you'd rather not carry a flag, the alternative is "big bang" cutover with rollback via `git revert`.
- **Fixture replay is deferred.** Without 20+ pinned transcripts, we can't catch regressions automatically. Manual testing in Step 6 is the substitute. If a regression slips, we'll catch it via observation, not CI. Acceptable for v0.1.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Skip Phase 3, go straight to Phase 4 (drift detector) | The drift detector can hang off the existing dispatcher. Phase 3 unblocks the "5th harness tool ships" scenario cleanly, but it's not strictly required for Phase 4. **Trade-off:** 3h of refactor vs. 5h of "next time we add a tool we'll be back here." Up to you. |
| Big-bang cutover (no feature flag) | Faster (~2h), but every claude session immediately runs through the new path. If something subtle breaks, it breaks for every user / every session. Recommended against. |
| Capture 20 fixtures first, then Phase 3 | Strict adherence to master plan. Adds ~1 day. Recommended against because we have zero shipping pressure on automated regression — Glyph is one user. |
| Use a HashMap instead of `match` in `classify()` | Slower (allocations on startup, lookup vs. branch prediction) and forces a static initializer pattern that doesn't fit Rust idiomatically. Recommended against. |

## Open questions

- Should the `sdk:unknown_event` notice be dismissable per-event or per-session? (Default: per-session, dismissable. Phase 4's drift view is the long-term home.)
- Where does `[stream dispatch]` log volume become a problem? At >100 events/sec it'll spam the console. Currently we see ~5–20/sec during streaming, well under the threshold. Worth re-checking on long sessions.

## Security (rule 13)

- No new IPC, no new network calls. Pure refactor of internal state machines.
- `sdk:unknown_event` payload contains the raw JSON line, which could include large content. Cap the emitted payload at 8 KiB per event to avoid flooding the Tauri IPC channel.
- Settings flag is local-only, never transmitted off-device.

## Observability (rule 14)

New log points:

**Rust (`log::info!` / `log::warn!`):**
- `[stream dispatch] key={...}` — every parsed line, with normalized event key (replaces the per-arm logs that exist today)
- `[stream dispatch] unknown event_key={...} bytes={...}` — every fall-through
- `[harness classify] name={...} category={...} requires_response={...}` — on every `classify()` call from the MCP bridge

**React (`console.info` / `console.warn`):**
- `[harness tool render] name={...} requires_response={...}` — replaces the existing `tool.name === 'X'` checks
- `[harness unknown event] event_key={...}` — when an `sdk:unknown_event` arrives
- `[harness pipeline flag]` — on app load, indicates whether the new pipeline is on

## Settings (rule 15)

| Key | Default | UI label (he/en) | Notes |
|---|---|---|---|
| `glyph.harness.useNewPipeline` | `false` | צנרת חדשה (ניסיוני) / New pipeline (experimental) | Restart required. Off by default. Settings → Claude Coverage. |

Phase 4 will add more keys to the same group.

---

## What ships at end of Phase 3

✅ `HARNESS_TOOLS` classifier in Rust ([harness.rs](../src-tauri/src/harness.rs))
✅ L1 dispatcher with normalized event key ([dispatch.rs](../src-tauri/src/dispatch.rs))
✅ `glyph:unknown_event` fired for any unrecognized stream-json line
✅ `rate_limit_event` no longer a silent fall-through (`sdk:rate_limit_event` emitted)
✅ React `TOOL_HANDLERS` registry replacing the if-else chain in `ToolBubble`
✅ Settings flag `glyph.harness.useNewPipeline` (Hebrew + English labels)
✅ Observability logs at every branch
✅ Manual validation pass per CLAUDE.md rule 6

## What's deferred (out of scope)

- Fixture replay regression suite (master plan calls it Phase 3 step 3 — moved to Phase 5 because no fixtures exist)
- New harness tool handlers (none planned in v0.1 beyond the 5 we already have)
- Removing the old `match` block (kept behind the flag for a week's burn-in before deletion)
