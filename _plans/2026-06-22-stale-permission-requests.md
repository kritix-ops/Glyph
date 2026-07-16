# 2026-06-22 — Sanitize stale permission_request_id on session load

## Problem

Screenshot 2026-06-22 23:24 (Hebrew AskUserQuestion card, "קנס בביטול"
question): user picked an option, clicked **שלח תשובה ל-Claude**, got the
red error `שגיאה בשליחה: no pending request 1d5469f1-af71-4fb8-8dfc-2d76c61459c0`.

### Root cause

`McpPendingRequests` ([src-tauri/src/mcp.rs:44](../src-tauri/src/mcp.rs#L44))
is `Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>` — in-memory only.
Senders are inserted by the HTTP MCP bridge ([src-tauri/src/mcp.rs:329](../src-tauri/src/mcp.rs#L329))
and consumed by `glyph_respond_permission` ([src-tauri/src/lib.rs:2566](../src-tauri/src/lib.rs#L2566)).
There is no other code path that mutates the map.

On the React side, the matching tool bubble carries the `permission_request_id`
on `ChatMessage.tool.permission_request_id` and is saved to disk by
`save_sessions` ([src-tauri/src/lib.rs:1552](../src-tauri/src/lib.rs#L1552))
inside the standard sessions blob. On the next app launch:

1. The Tauri process is brand new → `McpPendingRequests` is empty.
2. `load_sessions` returns the saved blob verbatim → the bubble appears with
   its old `permission_request_id` + `status: 'running'`.
3. `AskUserQuestionCard` / `ExitPlanModeCard` / `StuckSessionCard` render as
   if the question were still pending (`frozen` is `false` because
   `submitted` is a non-persisted local state and `status === 'running'`).
4. The user picks an answer and clicks Send. `glyph_respond_permission`
   looks up the (now-missing) entry and returns the raw error string,
   which `submitError` renders to the user.

## Goals

- A reopened app never shows an interactive permission card whose underlying
  request is no longer in the pending map.
- If the sanitization ever misses one (e.g. a future code path that drops the
  entry mid-session), the submit failure renders as a clear human-language
  "this prompt expired" message instead of `no pending request <uuid>`.
- The fix is observable: namespaced logs surface every sanitization decision
  on load and every defensive catch on submit.
- Existing healthy flows (live AskUserQuestion within the same session)
  remain untouched.

## Plan

### Backend (canonical fix)

[src-tauri/src/lib.rs](../src-tauri/src/lib.rs):
- New helper `sanitize_stale_permission_requests(value: &mut Value, pending: &McpPendingRequests)`:
  walks the `sessions` and `archivedSessions` arrays in the loaded JSON.
  For every message with `tool.permission_request_id` set and
  `tool.status == "running"`, if the request_id is **not** in the pending
  map, flips `tool.status` → `"error"`, sets `tool.staleRequest = true`,
  and removes `permission_request_id`.
- `load_sessions` calls the helper after parse, before returning the JSON.
- Pure-data, fully unit-testable: the helper takes `&mut Value` + the
  pending state (a tiny wrapper around a `HashSet<String>` snapshot we can
  fabricate in tests).
- Refactor so the helper takes a `&HashSet<String>` of live request_ids
  instead of `&McpPendingRequests`, then `load_sessions` snapshots
  `pending.0.lock().unwrap().keys().cloned().collect()` and passes that.
  Keeps the unit test free of Tauri state.

### Frontend

[src/App.tsx](../src/App.tsx):
- Add `staleRequest?: boolean` to the `tool` shape on `ChatMessage` so
  TypeScript sees the new field.
- `AskUserQuestionCard`: when `tool.staleRequest`, render with the standard
  frozen styling and the new `askUser.statusStale` text instead of the
  interactive grid. The header switches to `askUser.headerStale`.
- `ExitPlanModeCard`: same treatment with `exitPlanMode.statusStale` /
  `exitPlanMode.headerStale`.
- `StuckSessionCard`: when stale, the three action buttons are disabled and
  a stale-message banner replaces the action row.
- In all four submit handlers (`AskUserQuestionCard.submit`,
  `ExitPlanModeCard.submit`, the explicit-deny handler at App.tsx:5848,
  and `StuckSessionCard.choose`), wrap the `invoke('glyph_respond_permission')`
  call so a returned error matching `/^no pending request /` flips the
  card into the stale state instead of surfacing the raw string. This is
  the defensive backup if the backend sanitization ever misses one.

### i18n

- `src/i18n/locales/en.ts`: add `askUser.headerStale`,
  `askUser.statusStale`, `exitPlanMode.headerStale`,
  `exitPlanMode.statusStale` under the `modals` namespace.
- `src/i18n/locales/he.ts`: matching Hebrew strings.

### Observability (rule 14)

- Every sanitization decision logs `[mcp permission load] sanitize request_id=<id> tool=<name> reason=not_in_pending_map` on the Rust side.
- Every defensive catch logs `[harness tool respond] stale-request fallback request_id=<id>` on the React side.
- The existing `glyph_respond_permission` warn log already covers the
  "user clicked Send with stale id" case from the backend side.

### Tests (rule 18)

- `redact_tests`-style mod in [src-tauri/src/lib.rs](../src-tauri/src/lib.rs):
  - `sanitize_marks_stale_running_tool`: tool with `running` + unknown id →
    becomes `error` + `staleRequest: true` + `permission_request_id` gone.
  - `sanitize_leaves_known_id_alone`: tool whose id IS in the live set
    stays `running` with id intact.
  - `sanitize_leaves_done_tool_alone`: tool with `status: "done"` is never
    touched even if id is stale (already terminal — model already saw the
    result).
  - `sanitize_walks_archived_sessions`: stale tool in `archivedSessions`
    is also flipped.
  - `sanitize_tolerates_bare_array_root`: legacy bare-array JSON shape
    is handled (mirrors `inject_or_heal_account_id` tolerance).

### Follow-up shipped same day: in-session cancel drain

The initial fix only covered the app-restart case (sanitize on load).
The in-session "user cancels while AskUserQuestion is pending" path was
silently equivalent: `cancel_session` killed the claude child but left
the `McpPendingRequests` sender in place. Clicking Send on the card
called `glyph_respond_permission`, which removed the entry, did
`let _ = tx.send(decision)` (silently Err because the receiver had been
dropped on HTTP cancellation), and returned Ok. The user saw a "sent"
card while claude was already dead — exactly the silent-success state
principle 12 calls out.

Shipped:

- New Tauri command [`glyph_drain_permissions`](../src-tauri/src/lib.rs)
  removes a caller-supplied list of `request_id`s from the pending map.
  Dropping the senders is the entire effect — the matching HTTP handler
  futures are already dropped on claude's death.
- Inner helper `drain_pending_requests` factored out so unit tests can
  hit it without spinning up a Tauri AppHandle.
- 4 new tests in `stale_permission_tests`:
  - `drain_removes_listed_ids_and_counts_them`
  - `drain_ignores_unknown_ids` (concurrent submit safety)
  - `drain_empty_list_is_zero`
  - `drain_drops_sender_so_receiver_returns_err` (the actual
    cancel-side behavior: receiver wakes with RecvError, not a
    silent success)
- New `staleRunningToolsOnCancel` helper in [src/App.tsx](../src/App.tsx)
  alongside the existing `sweepOrphanedRunningTools`. Cancel-specific
  contract: tools with `permission_request_id` get the same stale
  treatment as the load-time sanitizer (`status: 'error'`,
  `staleRequest: true`, id removed); other running tools still get the
  plain "done" treatment. Returns the new messages array AND the list
  of stale request_ids so the caller can dispatch the drain.
- `sdk:cancelled` handler in [src/App.tsx](../src/App.tsx) now uses
  `staleRunningToolsOnCancel`, captures the request_ids out of the
  setSessions updater closure, and fires
  `glyph_drain_permissions` once after the React commit. The catch
  logs a warning rather than surfacing to the user — drain failure is
  cosmetic (small memory leak), and the UI side of the cancel has
  already completed.

### Out of scope

- We do not retroactively rescue the stale request (i.e. there's no
  "re-send this answer as a new prompt" affordance). Reason: claude has
  no longer-running session that's waiting for the answer; the right next
  step is for the user to start a new turn.
- `sdk:result` and `sdk:error` paths still use
  `sweepOrphanedRunningTools`, not the cancel-specific variant. In
  practice neither path should observe a pending permission_request_id
  (the model can't reach a terminal turn-end while blocked on a
  permission round-trip), so the simpler sweep is fine. If a future
  contract change changes that, switch those callers to the cancel
  variant too.

## Settings audit (rule 15)

No new user-facing knob. The behavior is unconditionally correct: a stale
request can never be answered, so there's nothing for the user to toggle.

## Security note (rule 13)

The pending map already holds opaque request_ids; the sanitization helper
treats them as strings. No new attack surface.
