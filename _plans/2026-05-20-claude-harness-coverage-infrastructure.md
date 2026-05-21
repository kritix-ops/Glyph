# Claude Harness Coverage Infrastructure (v0.1)

**Status:** Approved (Hybrid direction). Phase 0 ready to start.
**Author:** Yoav + Claude (Opus 4.7, 1M)
**Council pass:** completed 2026-05-20 — chairman verdict incorporated
**Originating bug:** `AskUserQuestion` silently fails inside Glyph — discovered 2026-05-20

---

## Goals

1. Glyph never again silently fails on a harness tool the model calls.
2. Glyph detects when Anthropic ships a new feature Glyph hasn't handled, and surfaces it as a visible flag.
3. The infrastructure is generic — every future harness tool, stream-json event, slash command, or settings key lands in *some* graceful state, never a silent freeze.
4. The user experience is clean, polished, Hebrew-first, lazy-user-friendly.

## Non-goals (explicit, this milestone)

- Reimplementing every harness tool with a custom UI. Three priority tools get polished handlers (AskUserQuestion, ExitPlanMode, TodoWrite). Everything else gets a safe recovery state, not a custom widget.
- Drop-in replacement for Claude Code's TUI. Glyph is a desktop wrapper, not a fork.
- Plugin marketplace, public Observatory page, enterprise policy server. Parked as v0.2+ roadmap.

## Stakeholders / users

- **Primary user:** Yoav (solo, Hebrew/RTL primary, Windows 11, prefers minimal friction).
- **Eventual users:** OSS users of Glyph, Hebrew-leaning but international.

---

## Constraints (load-bearing)

- **Tauri 2 + Rust** backend; **React** frontend; Windows-first (also macOS, Linux later).
- Must spawn `claude --output-format stream-json --input-format stream-json` directly. NO `claude-agent-sdk-rs` (lags upstream). See memory: `feedback_sdk_lag_lesson.md`.
- All right-click menus go through `openContextMenuAt` + `ContextMenuShell`. See memory: `feedback_native_menus.md`.
- Multi-line text MUST use per-line `detectDir`. See memory: `feedback_rtl_per_line.md`.
- Observability-first: namespaced `console.info('[domain step] description', {values})` and `log::info!("[domain step] ...")` from day one. See memory: `feedback_observability_first.md`.
- Verify, don't guess. Live-doc checked against `code.claude.com` (docs migrated from `docs.claude.com` → `code.claude.com` May 2026).

---

## Council verdict applied

The full council transcript is summarized inline. Three pushbacks materially shaped this plan:

1. **Free-text fallback would corrupt sessions.** Tool_results are typed shapes claude validates. Stuffing arbitrary text where `{answers:{...}}` is expected either errors or makes the model hallucinate. **Dropped.** Replaced with explicit abort/skip/retry recovery UI.
2. **Daily HTML changelog scraping is fragile and unverified.** **Demoted.** Init-diff is now the primary signal; a manual opt-in "Check for new features" button is the only changelog touchpoint.
3. **MCP permission server is over-budget for v0.1.** Adds a second IPC channel, Windows + Tauri sidecar is a half-day rabbit hole. **Deferred to v0.2.** Glyph stays on `--permission-mode acceptEdits` with an in-app modal for sensitive intents.

Added from council blind-spot review:

- **Phase 0 ground truth.** Capture real transcripts and probe `claude`'s actual behavior on malformed/missing tool_result before any architecture commitment.
- **Version pinning.** Detect mismatch between Glyph's tested-against claude version and the locally installed one; warn at startup.
- **Stuck-session recovery UI.** Explicit user-visible state when claude is waiting on stdin for a response Glyph doesn't know how to produce.
- **Fixture replay regression suite.** 20+ pinned transcripts replayed through old parser AND new pipeline; diffs flagged.

---

## Architecture (4 layers, refactored from original proposal)

### L1 — Universal Event Pipeline (Rust, [src-tauri/src/lib.rs](src-tauri/src/lib.rs))

A single `dispatch(event: serde_json::Value)` function replacing the current `match event["type"]` block.

For every stream-json line:
1. Parse to `serde_json::Value` (no struct-typed deserialize at the top — that's what fails today).
2. Compute a normalized **event key**: tuple of `(type, subtype, content_block_type, tool_name)`.
3. Look up in a known-keys table. If known, route to typed handler (emit appropriate `glyph:*` Tauri event). If unknown, route to `unknown_event` handler that emits `glyph:unknown_event` with the raw JSON AND registers as a feature-gap candidate.
4. Namespaced log at every branch: `log::info!("[stream dispatch] key={:?} known={}", key, is_known);`.

**Critical contract change vs. original proposal:** the `unknown_event` handler does NOT auto-respond to required tool_use events. It surfaces a recovery UI instead. See L2.

### L2 — Harness Tool Registry (Rust + React)

Two registries, one canonical shape per side:

**Rust side** — `HARNESS_TOOLS` const map from tool_name → `{ requires_response: bool, category: BuiltIn | Harness | Mcp | Unknown }`. Determines whether stream pause requires a response.

**React side** — `ToolHandlerRegistry` map from tool_name → `{ render(input): JSX, respond?(input, userAction): ToolResultContent }`.

**Specific handlers shipped v0.1 (3):**
- **AskUserQuestion** — inline card in message stream, per-question radio (single) or checkbox (multi), "Other" free-text per the spec, keyboard nav (digits 1–4 select, Enter submits), RTL-aware per-line detection.
- **ExitPlanMode** — plan markdown rendered, 5 approval buttons (Default / AcceptEdits / Auto / KeepPlanning / Ultraplan). Selected mode flows into the next user message's `--permission-mode`.
- **TodoWrite** — live checklist with status icons (pending/in-progress/completed), animated transitions on status change.

**Critical for unknown harness tools requiring response:**
Render a **Stuck-Session Recovery Card** instead of a free-text textarea:
- Card title (Hebrew): "Claude מבקש פעולה שגלִיף עוד לא תומך בה" / "Claude is asking Glyph for something it doesn't yet support."
- Optional "show technical details" disclosure exposing the raw `tool_use` JSON.
- Three buttons: **Abort session** / **Wait — I'll restart Glyph later** / **Mark known (advanced)** (mark in registry as known-no-handler so the session can proceed with `is_error: true` tool_result).
- The trust-contract sentence: "גלִיף מתעדכן עם Claude — חלק מהפיצ׳רים החדשים עוד בפיתוח" / "Glyph is catching up with Claude — some new features are still being added."
- This is the *real* gap-handling UX. No free-text protocol violations.

### L3 — Bidirectional stdin (Rust)

Today, Glyph only writes prompts to stdin. New API:

```rust
fn send_tool_result(session_id: &str, tool_use_id: &str, content: serde_json::Value, is_error: bool) -> Result<()>
fn send_user_message(session_id: &str, content_blocks: Vec<ContentBlock>) -> Result<()>
```

Both emit the documented stream-json input envelope:
```json
{"type":"user","message":{"role":"user","content":[
  {"type":"tool_result","tool_use_id":"toolu_...","content":[...],"is_error":false}
]},"parent_tool_use_id":null}
```

Image content blocks for vision input use the same path:
```json
{"type":"image","source":{"type":"base64","media_type":"image/png","data":"<base64>"}}
```

### L4 — Feature Drift Detector

**Snapshot store:** `<app-local-data>/glyph/feature-snapshot.json`. Captures last-seen:
- `tools[]` (from `system/init`)
- `slash_commands[]` (from `system/init`)
- `mcp_servers[]`
- `skills[]`
- `plugins[]`
- `settings_keys[]` (read from `.claude/settings.json` on session start)
- `claude_cli_version`
- `stream_event_keys_seen[]` (rolling set of normalized event keys observed)

**Live diff trigger:** every `system/init` event → compare against snapshot → new items appended to `<app-local-data>/glyph/feature-gaps.jsonl` with `{detected_at, kind, name, payload, status:"new"}`.

**Manual opt-in changelog button:** Settings → "Check for new features" → on click, WebFetch `https://code.claude.com/changelog`, naïve regex/heuristic parse, append distinct items. Clearly marked "best-effort, may break."

**UI surface:**
- **Settings → "מה חדש ב-Claude" / "What's new in Claude"** — the canonical gap list. Not a slash command (Outsider's point).
- **Top-bar pill** appears only when *new* gaps exist, **named with the most recent gap title**, not just a counter: e.g., "Claude added: ExitPlanMode → open ›".
- Per-gap status: `new` / `in-progress` / `implemented` / `wont-do`. Free-text notes. "Open docs" link.

---

## Permissions

**v0.1:** Stay on `--permission-mode acceptEdits` (current). Add an in-app modal for actions Glyph itself considers sensitive (file delete, network call, shell command outside cwd). The model's own permission asks are auto-accepted by the harness.

**v0.2 (deferred):** Bundle `mcp__glyph__decide` MCP server as `--permission-prompt-tool`. Returns SDK's `PermissionResult` shape ({behavior, updatedInput?, message?}). Enables "remember this" persistence.

---

## Observability (rule 14)

Mandatory log points, **named for the subsystem**:

**Rust (`log::info!`)**:
- `[stream dispatch]` — every parsed event with normalized key and known/unknown verdict
- `[stream stdin]` — every byte path going back: `send_tool_result`, `send_user_message`, plain prompt
- `[drift snapshot]` — every diff result with added/removed lists
- `[drift changelog]` — on manual button click, request URL and parsed-item count
- `[recovery action]` — every user choice in the stuck-session card

**React (`console.info`)**:
- `[harness tool render]` — name, input keys, requires_response flag
- `[harness tool respond]` — name, tool_use_id, content shape
- `[drift banner]` — when banner shows/hides, with gap names
- `[gaps view]` — open/close, status transitions
- `[recovery card]` — render, user choice
- `[settings drift]` — settings opened, drift section interactions

Bracketed namespace per memory `feedback_observability_first.md` so Yoav can grep.

---

## Security (rule 13)

- **Input boundary:** every tool_result content block sent back to claude is constructed by Glyph from known-typed React state, never from raw user text concatenated into JSON.
- **No free-text into typed tool_results** (council mandate). Recovery card sends `{is_error:true, content:[{type:"text", text:"User aborted: tool not supported by Glyph"}]}`.
- **No logging of credentials / `.env` / settings values.** Drift snapshot stores keys only, not values.
- **No remote calls except the opt-in changelog fetch.** That fetch is read-only, public URL, no auth, GET only, 5s timeout, follows up to 2 redirects.
- **Stuck-session recovery UI** prevents indefinite hung sessions that could mask other issues.
- **Version pinning:** detect installed `claude --version` mismatch with Glyph's tested-against version. Warn (not block) at startup with a link to /gaps.

---

## Settings audit (rule 15)

New keys under `glyph.harness.*`:

| Key | Default | UI label (he/en) | Notes |
|---|---|---|---|
| `glyph.harness.drift.enabled` | `true` | זיהוי פיצ׳רים חדשים / Detect new Claude features | Master switch for L4 |
| `glyph.harness.drift.banner` | `true` | הצג פס עליון כשיש חדש / Show top-bar pill on new gaps | Outsider's point — named pill, not counter |
| `glyph.harness.drift.changelogFetch` | `false` | בדוק changelog ידנית / Manual changelog check | Off by default. Manual button only. |
| `glyph.harness.recovery.defaultAction` | `wait` | פעולה ברירת מחדל בסשן תקוע / Default action on stuck session | `wait` / `abort` / `ask` |
| `glyph.harness.versionMismatch.warn` | `true` | אזהרה על אי-תאימות גרסה / Warn on claude version mismatch | Soft warn at startup |

Placement: Settings → "Claude" group (new), distinct from existing "Session" and "Appearance" groups. Hebrew labels primary, English fallback. All controls grouped under a single collapsible card titled "Claude Coverage" with a one-line description.

---

## Phase-by-phase plan

### Phase 0 — Ground truth (1 day) **[GATE]**

1. Pin a claude binary version (`claude --version` → record).
2. Capture 20+ real transcripts to `<app-local-data>/glyph/fixtures/`. Include at least one transcript that triggers AskUserQuestion, ExitPlanMode, TodoWrite, a subagent, MCP tool, image input, and a hook event.
3. Probe failure modes empirically:
   - Send a malformed tool_result on stdin. Does claude hang, error, exit?
   - Send a `tool_result` with `is_error:true` for a required tool. Does claude continue, retry, exit?
   - Skip a required tool entirely (close stdin without responding). Behavior?
   - Send a `tool_result` with the wrong shape (text where JSON expected).
4. Document the actual observed stream-json contract in `_plans/2026-05-20-stream-json-observed-contract.md`.

**Exit criteria:** all four probes documented with observed claude behavior. Architecture assumptions either confirmed or revised before Phase 1.

### Phase 1 — Vertical slice (1 day)

1. Add `send_tool_result(session_id, tool_use_id, content, is_error)` in [src-tauri/src/lib.rs](src-tauri/src/lib.rs). Hardcoded — no registry yet.
2. In existing `match event["type"]`, add ONE branch for `AskUserQuestion` that emits a Tauri event `glyph:harness_tool/AskUserQuestion` with the raw `tool_use` payload.
3. In [src/App.tsx](src/App.tsx), render a polished inline card (radio/checkbox + Other) and on submit call `invoke('send_tool_result', ...)`.
4. Test against real claude with a forced AskUserQuestion prompt.
5. Verify the loop closes — claude consumes the tool_result and continues.

**Exit criteria:** AskUserQuestion works end-to-end. The user picks an option, claude proceeds.

### Phase 2 — Two more hardcoded handlers (1.5 days)

1. **ExitPlanMode** — render the plan markdown and 5 approval buttons. On click, send `{plan: "..."}` as tool_result content AND update the next prompt's `--permission-mode`.
2. **TodoWrite** — render as a live checklist. The tool result is just an empty `{}` ack.

**Exit criteria:** all three priority tools work end-to-end. Three real callsites of `send_tool_result` exist; the registry's shape is now obvious.

### Phase 3 — Registry + L1 universal pipeline (1.5 days)

1. Extract the three hardcoded callsites into a `HARNESS_TOOLS` const map in Rust and a `ToolHandlerRegistry` in React.
2. Build the L1 dispatcher with normalized event key. Keep the old `match` alive **behind a feature flag** (`glyph.harness.useNewPipeline`).
3. Fixture replay: run all 20 Phase 0 transcripts through old AND new pipelines; diff outputs. Zero diffs allowed before flipping the flag.
4. Implement the **Stuck-Session Recovery Card** for unknown tools requiring response.

**Exit criteria:** new pipeline behind feature flag passes fixture diff. Recovery card renders correctly on a synthetic unknown harness tool injection.

### Phase 4 — Feature drift detector + Hebrew UI (1 day)

1. Snapshot file format + diff logic in Rust.
2. Settings → "Claude" group with all 5 keys.
3. Top-bar named pill (not counter) when `new` gaps exist.
4. Settings → "מה חדש ב-Claude" view with status dropdowns + notes + docs links.
5. Manual "Check for new features" button (opt-in, off by default).

**Exit criteria:** Synthetic init event with a fake tool produces a named banner. Status transitions persist. Manual changelog button works with timeout/error handling.

### Phase 5 — Safety nets (1 day)

1. Version pinning + startup mismatch warning.
2. Fixture replay regression suite wired to CI (`cargo test` + `npm test`).
3. Observability sweep: confirm every namespaced log point is firing.
4. QA pass per rule 6 — golden path, edge cases, error paths, regressions.

**Exit criteria:** Mismatch warning works. CI runs fixture replay. All required logs verified in console + Rust output.

---

## Alternatives rejected

| Alternative | Rejected because |
|---|---|
| Free-text textarea for unknown harness tools | Protocol violation — sends untyped content to a typed shape, corrupts session. |
| Daily WebFetch as primary drift signal | HTML, no schema, breaking changes ship unannounced. Demoted to manual opt-in. |
| MCP permission server in v0.1 | 2+ days of Windows + Tauri sidecar yak-shaving. Defer to v0.2 when there's user demand. |
| Refactor parser first, add handlers after | Council called this "guessing before three examples." Hardcoded slice → 3 callsites → THEN extract registry. |
| `/gaps` slash command | Users don't type slash commands to learn their tool is incomplete. Lives in Settings. |
| Counter banner ("7 new features") | Outsider's point — number is meaningless. Banner names the most recent gap. |
| Plugin marketplace, Observatory page, enterprise policy | Expansionist's pitch — outvoted 4-1 in peer review. Park as v0.2+ roadmap. |
| Skip Phase 0 (start coding immediately) | 5 peer reviews independently flagged this. 1 day of empirical probing prevents 2-3 days of rebuild. |

---

## Open questions

- Should the v0.1 manual changelog button do a full GitHub-releases fallback if `code.claude.com/changelog` shape changes? (Defer until first breakage.)
- Should the recovery card's "Mark known (advanced)" persist across Glyph restarts, or just per-session? (Default: per-session. Persist via Settings if user opts in.)
- Where exactly does the version-mismatch warning surface — modal at startup, in-app banner, or just the gaps view? (Lean banner; modal is too aggressive for a soft warning.)

---

## Risks acknowledged

- **Anthropic releases their own polished desktop app within 6 months** (First Principles warning). If that happens, Glyph's positioning shifts. Mitigation: stay thin enough to remain valuable as the Hebrew-first / power-user wrapper even if Anthropic ships a competitor.
- **Stream-json may not be a stable contract** between point releases. Mitigation: version pinning + fixture replay catches breakage at startup, not at user-bug-report time.
- **Realistic budget is 6.5–8 days, not 5–7.** Executor's 40% inflation call honored.

---

## What ships with v0.1

✅ AskUserQuestion, ExitPlanMode, TodoWrite working end-to-end
✅ Universal stream-json dispatcher with safe fallback (recovery card, no protocol violations)
✅ Init-diff feature drift detector + Hebrew-first UI
✅ Optional manual "Check for new features" button
✅ Version pinning + startup mismatch warning
✅ Stuck-session recovery card with Hebrew trust contract
✅ Fixture replay regression suite
✅ Settings group "Claude Coverage" with 5 keys
✅ Observability logs at every branch

## What's parked for v0.2

- MCP permission server (`mcp__glyph__decide`)
- Plugin API exposed to users
- Public Claude Code Observatory page
- Enterprise policy / org-admin features
- Model + rate-limit drift detection
- Subagent panel nesting (uses `parent_tool_use_id`)
- Image vision input via base64 content blocks
- `--include-partial-messages` token streaming
- `--include-hook-events` observation
- Compaction divider, api_retry banner
- Aggressive MCP tool name rendering (`mcp__*`)
