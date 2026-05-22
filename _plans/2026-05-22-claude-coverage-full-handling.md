# Claude Coverage — full handling

**Date:** 2026-05-22
**Parent plan:** [2026-05-20-claude-harness-coverage-infrastructure.md](2026-05-20-claude-harness-coverage-infrastructure.md)
**Status:** Approved by Yoav 2026-05-22 — design choices Q1–Q4 locked, ready to execute.

---

## Why now

Yoav opened **Settings → Claude Coverage** and saw a list of items tagged "New" with a dropdown next to each (`Bash`, `assistant/-/text/-`, `result/success/-/-`, `system/init/-/-`, `rate_limit_event/-/-/-`, six `mcp__claude_ai_*__authenticate` tools, three `claude.ai *` MCP servers). The labelling read as "these are broken" and his ask was *"I want all of these working 100%."*

The audit (2026-05-22) found that the labelling is misleading. "New" is the drift detector's *first-sight* status — it tells you the snapshot has never seen that key before, not that Glyph fails to render it. Most of the items on the list already render. A few don't. And the **What's new in Claude (manual check)** button fails with "Failed to fetch" because the CSP blocks the renderer-side fetch to `code.claude.com`.

This plan fixes the four genuine gaps and the misleading badge in one pass.

## Goals

1. Make the **Check now** changelog button work end-to-end.
2. Ship dedicated UX for the three real rendering gaps: MCP auth tools, connected MCP server list, `rate_limit_event`.
3. Stop showing handled items as "New" so the Coverage panel becomes a real inbox of *unhandled* events instead of a fog of false alarms.
4. Keep the CSP intact. No cross-origin fetches from the renderer.

## Non-goals

- Per-service branded MCP auth cards (Gmail-pink, Calendar-blue, etc.). Pattern detection scales when claude adds Notion / Linear / Slack later; bespoke cards do not.
- A full MCP server detail panel with per-server stats. The chip row is enough for v1.
- Rebuilding the drift detector's data model. The KNOWN_HANDLED registry is a thin filter, not a refactor.
- Touching the auth flow itself. Claude handles MCP OAuth; Glyph only renders status.

## Audit summary (what renders today)

| Item | Renders today? | Action |
|---|---|---|
| `assistant/-/text/-` | yes — chat bubble | add to KNOWN_HANDLED |
| `result/success/-/-` | yes — cost pill | add to KNOWN_HANDLED |
| `system/init/-/-` | partial — `mcp_servers` parsed at [App.tsx:17111](../src/App.tsx#L17111), never displayed | wire into chip row, then KNOWN_HANDLED |
| `rate_limit_event/-/-/-` | no listener — silently dropped | **build banner** |
| `Bash` | yes — generic command pill | add to KNOWN_HANDLED |
| `mcp__claude_ai_*__authenticate` (×6) | generic pill at [App.tsx:4859](../src/App.tsx#L4859) | **build McpAuthCard** |
| `claude.ai Gmail/Calendar/Drive` | parsed, never displayed | **build server chip row** |

---

## Design choices (Yoav-approved 2026-05-22)

- **Q1 — MCP auth tools:** one **generic** `<McpAuthCard>` with icon detection from the `mcp__<server>__` prefix. Recommended option (a).
- **Q2 — MCP server list:** **chip row above composer**. Recommended option (a).
- **Q3 — `rate_limit_event`:** **persistent banner above composer** with reset countdown. Recommended option (a).
- **Q4 — "New" badge semantics:** **auto-acknowledge handled items** via a `KNOWN_HANDLED` registry in `drift.rs`. Recommended option (a).

Rejected alternatives, with reasons:

- Per-service branded MCP cards (Q1b) — forward-incompatibility. Claude will add MCP servers; bespoke cards rot.
- Sidebar / Settings-only server display (Q2b/c) — fails rule 10 (lazy user). Connection state should be glanceable.
- Toast or status-bar pill for rate limit (Q3b/c) — rate-limit conditions last minutes. A vanishing toast is the wrong UX; a status pill is too quiet.
- Rename "New" → "Unhandled" without filtering (Q4b) — wording fix only, still floods the panel with handled-but-first-sight items.
- Leave "New" as-is (Q4c) — this is the bug that prompted the conversation.

---

## Phase 1 — Changelog fetch fix

Move the probe to a Rust Tauri command. The renderer-side `fetch()` at [SettingsView.tsx:3086](../src/SettingsView.tsx#L3086) is blocked by the CSP `connect-src` directive in [tauri.conf.json:27](../src-tauri/tauri.conf.json#L27); even with CSP loosened, `code.claude.com` would not return CORS headers for the `tauri://localhost` origin.

**Cargo:**
```toml
reqwest = { version = "=0.12.20", default-features = false, features = ["rustls-tls", "http2", "charset"] }
```
Pinned per the repo convention (`harness.rs` notes deterministic pinning).

**Rust** (`src-tauri/src/changelog_probe.rs`, new):
- `#[tauri::command] async fn probe_changelog() -> Result<String, String>`
- Hardcoded URL `https://code.claude.com/changelog` — no caller-provided URL (SSRF mitigation per rule 13).
- Builder: `reqwest::Client::builder().timeout(Duration::from_secs(10)).redirect(Policy::none()).user_agent("Glyph/0.1.0").build()`
- Read body via `response.bytes().await?` then enforce 256 KB cap; reject with `"body too large"` if exceeded.
- Map every error to a short user-readable string (`"timeout"`, `"network"`, `"http <code>"`, `"too large"`).
- Observability: `log::info!("[changelog probe] begin")` / `... ok bytes=<n>"` / `... err <message>"`.

**Registration** (`lib.rs`): add to existing `invoke_handler(generate_handler![...])` list.

**Frontend** (`SettingsView.tsx`):
- Replace `fetch(...)` block with `await invoke<string>('probe_changelog')`.
- Keep the headline-parsing logic untouched (lines 3099–3124).
- Drop `redirect: 'follow'` and `resp.ok` branches — Rust returns either body or `Err`.
- Add `console.info('[drift changelog] invoke begin / ok / err', { ... })` parity with current logs.

**Files touched:** `src-tauri/Cargo.toml`, `src-tauri/src/changelog_probe.rs` (new), `src-tauri/src/lib.rs`, `src/SettingsView.tsx`.

**QA:** click button → headlines list. Disconnect network → "network" error. Force 1 MB fixture → "too large" error.

---

## Phase 2.1 — McpAuthCard

New file: `src/components/tools/McpAuthCard.tsx`.

- Match predicate: `tool_name.startsWith('mcp__') && (endsWith '__authenticate' || endsWith '__complete_authentication')`.
- Extract `server` from `mcp__<server>__<verb>`. Map known servers to icons:
  - `claude_ai_Gmail` → `Mail` icon + "Gmail"
  - `claude_ai_Google_Calendar` → `Calendar` icon + "Google Calendar"
  - `claude_ai_Google_Drive` → `HardDrive` icon + "Google Drive"
  - fallback → `Plug` icon + humanized server name (`claude_ai_X_Y` → `X Y`)
- Three visual states driven by tool_use lifecycle:
  - tool_use seen, no result yet — spinner + "Connecting to <Service>…" (for `__authenticate`) or "Completing <Service> sign-in…" (for `__complete_authentication`)
  - tool_result with no error — green check + "Connected to <Service>"
  - tool_result with error — amber warning + claude's error string, plus a "Try again" affordance that just resends the prompt
- Wire into the existing tool renderer at [App.tsx:4727](../src/App.tsx#L4727) (TOOL_HANDLERS). Add a pattern matcher before the generic pill fallback at line 4859.
- i18n: new keys under `claudeCoverageSection.mcpAuth.*` (en + he).
- RTL: card content uses `detectDir(line)` per memory `feedback_rtl_per_line`.
- Observability: `console.info('[mcp auth render]', { tool, server, phase })`.

## Phase 2.2 — Connected MCP servers chip row

New file: `src/components/McpServerChips.tsx`.

- Reads from existing per-session state — `mcp_servers` is already extracted at [App.tsx:17111](../src/App.tsx#L17111). Lift the extracted list out of the closure-local var into session state if not already there.
- Render: horizontal row of pill chips, one per server. Each chip = small dot (green / amber / red based on `status` field if present, defaults to green) + service icon (same icon map as McpAuthCard, kept in one shared module) + name.
- Hide entirely when `mcp_servers.length === 0` (default claude session has none — don't paint dead space).
- Placement: a thin row directly above the composer (above the rate-limit banner). Both the chip row and the banner reserve height only when present; the composer's min-height isn't touched.
- Click → no-op for v1. Future: open a server detail drawer.
- i18n: localized "Connected" tooltip on hover.
- Observability: `console.info('[mcp servers chip render]', { count, servers })`.

## Phase 2.3 — RateLimitBanner

New file: `src/components/RateLimitBanner.tsx`.

- Subscribe to `sdk:rate_limit_event` in App.tsx alongside the other SDK listeners (current `result` listener block at [App.tsx:17559](../src/App.tsx#L17559) is the right neighborhood).
- Verify payload shape first (open question — see below): `{ resets_at: ISO string, retry_after_seconds?: number, model?: string }`.
- Store rate-limit state in session state with the reset timestamp. A `setInterval(1000)` updates the countdown text. Effect cleans up when reset time passes; banner unmounts.
- Visual: full-width muted amber band, single line: *"Rate limit hit on <model>. Resets in 04:32."*. Uses an `AlertTriangle` icon. No dismiss button — the limit is real, it should stay visible.
- Placement: sits directly above the McpServerChips row, both above the composer.
- Setting: `harness.rateLimit.banner` (default `true`) — Settings audit row, lets the user hide if they want.
- Observability: `console.info('[rate limit banner mount / tick / unmount]', { resetsAt, secondsLeft })`.

## Phase 2.4 — Auto-acknowledge handled items

Modify `src-tauri/src/drift.rs`.

- Add `const KNOWN_HANDLED_TOOLS: &[&str] = &["Bash", "Read", "Write", "Edit", "Grep", "Glob", "WebSearch", "WebFetch", "PowerShell", "NotebookEdit", "AskUserQuestion", "TodoWrite", "Task", "TaskCreate", "TaskOutput", "TaskStop", "Skill", "ExitPlanMode"];`
- Add `const KNOWN_HANDLED_EVENT_KEYS: &[&str] = &["assistant/-/text/-", "assistant/-/thinking/-", "result/success/-/-", "result/error/-/-", "system/init/-/-", "user/-/-/-", "rate_limit_event/-/-/-"];` (rate_limit included because Phase 2.3 ships the listener at the same time).
- Add `fn is_handled_tool(name: &str) -> bool` and `fn is_handled_event_key(key: &str) -> bool`. The tool check also returns true for `name.starts_with("mcp__")` once Phase 2.1 ships, *because we have a generic renderer*.
- In `record_event_key` and `append_gap_and_emit`: short-circuit if the predicate fires. `log::info!("[drift handled-skip] kind=<k> key=<k>")` when it does.
- One-shot migration in `init_drift_state()`: walk existing `feature-gaps.json`, mark any entry whose key matches the predicate as `Acknowledged` (preserves user intent — they can re-toggle to `WontDo` if they want).
- Settings: `harness.drift.includeHandled: bool` (default `false`). When `true`, the predicate is bypassed and every event surfaces as before (power-user inbox view).

**Files touched:** `src-tauri/src/drift.rs`, `src/SettingsView.tsx` (one new toggle row).

---

## Settings audit (rule 15)

| Setting | Group | Default | Reason |
|---|---|---|---|
| `harness.rateLimit.banner` | Claude Coverage | `true` | Let user hide if they don't want it |
| `harness.drift.includeHandled` | Claude Coverage | `false` | Power-user inbox view — see *all* event keys |

Not exposed (intentionally):
- McpAuthCard rendering — no toggle; it's a strict UX improvement over the generic pill.
- McpServerChips visibility — no toggle; hidden automatically when 0 servers.
- KNOWN_HANDLED list contents — not user-tunable; it's a code constant tied to renderer presence.

## Security (rule 13)

- `probe_changelog`: hardcoded URL, no caller-provided input, HTTPS-only via reqwest+rustls, no redirects (`Policy::none()`), 10s timeout, 256 KB cap, custom User-Agent, no cookies, no auth headers. Worst case: a compromised `code.claude.com` returns up to 256 KB of HTML; React renders headlines as text (escaped by default), no `dangerouslySetInnerHTML` anywhere in the parser.
- `McpAuthCard`: receives data from claude only (trusted boundary). React escapes; no html injection surface.
- `McpServerChips`: display only, no commands. Server names rendered as text.
- `RateLimitBanner`: display only, reset timestamp parsed with `Date.parse()` and validated finite before use.
- `KNOWN_HANDLED`: in-process constants; no IO.

## Observability (rule 14)

Required new log lines (all `console.info`-or-`log::info!`, with named values):

- `[changelog probe]` begin / ok / err
- `[mcp auth render]` per state branch
- `[mcp servers chip render]` on mount + when count changes
- `[rate limit banner]` mount / tick / unmount
- `[drift handled-skip]` per skipped gap creation
- `[drift migration]` when the one-shot ack pass runs

## QA pass (rule 6)

1. **Phase 1:**
   - Click "Check now" → headlines render.
   - Airplane mode → "network" error.
   - Stand up a local fixture serving 1 MB → "too large" error.
   - Stand up a slow fixture (12s response) → "timeout" error.
2. **Phase 2.1:** craft a fixture stream with `mcp__claude_ai_Gmail__authenticate` then `complete_authentication` then result → see Connecting card → Completing card → Connected pill. Same for Calendar, Drive, and one unknown server (verify fallback icon).
3. **Phase 2.2:** start a session with 0 MCP servers → row hidden. Start with claude.ai connectors enabled → chips render with correct icons.
4. **Phase 2.3:** craft fixture rate_limit_event with `resets_at = now + 30s` → banner shows, countdown ticks, banner unmounts at t+30s. Verify Settings toggle hides immediately.
5. **Phase 2.4:** on first run after migration, Coverage panel shows zero `Bash` / `assistant/text` / etc. entries. Toggle `harness.drift.includeHandled` ON → they reappear.
6. **Regressions:** verify per-line RTL still works in McpAuthCard, context-menu opens on right-click via `openContextMenuAt`, no new permission prompts.

## Open questions

1. `system/init.mcp_servers[]` — does each entry have a `status` field, or do we infer "connected"? Verify by capturing a real init payload from the claude CLI with claude.ai integrations enabled. Fallback: assume connected if listed.
2. `rate_limit_event` payload shape — confirm fields (`resets_at` vs `retry_after`) against current claude CLI 2.1.142 by capturing a real event in dev. If only `retry_after_seconds` is present, compute `resets_at = Date.now() + retry_after_seconds * 1000`.

Both are verifiable during Phase 2.3 dev work; doesn't block Phase 1 or 2.1.

## Risks

- Cold Rust build time +~30s on first build after adding reqwest+rustls. Acceptable.
- Two new bands (chip row + rate-limit banner) above the composer could stack. Stack height ≤64px when both present; composer min-height is unaffected; tested visually as part of QA.
- The KNOWN_HANDLED registry needs to be kept in sync with renderer additions. Mitigation: a comment in `harness.rs::classify` reminds future-Yoav to update both lists together when adding a new tool renderer.

## Execution order

1. Phase 1 (independent, ship first — unblocks changelog probe).
2. Phase 2.4 first inside Phase 2 (frees the Coverage panel of noise — easier to see real gaps in the next phases).
3. Phase 2.3 (rate_limit_event — listener needed before KNOWN_HANDLED can mark it handled).
4. Phase 2.1 (McpAuthCard).
5. Phase 2.2 (McpServerChips).
6. QA pass.
