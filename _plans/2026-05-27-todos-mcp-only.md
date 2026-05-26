# Todos: MCP-only, with belt-and-braces so Claude never forgets

Date: 2026-05-27
Status: drafted, awaiting approval
Supersedes the parser portion of `_plans/2026-05-26-todos.md` (PR4).

## The ask

> "do option c and make sure glyph never forgets to call it when needed"

Yoav approved dropping the parser entirely. The list will be MCP-only.
The new constraint is that Claude must reliably call `glyph_todo_set`
whenever it takes on multi-step work, and call `glyph_todo_update_status`
as it progresses, without the user having to nudge it.

## Why this matters (the bug we are fixing)

The current parser captures things like Claude's QA recap ("1. The
toggle is visible. 2. Tapping switches he/en. ...") as todos. The
items get stuck at `pending` forever because:
1. They are not real tasks. They are past-tense assertions.
2. Even if they were tasks, the parser has no status-update path. The
   model would have to write a checkbox checklist in a later turn for
   the row to flip to completed, which it almost never does.
3. The system prompt does not tell the model what is in the list, and
   `--append-system-prompt` is a one-shot anyway, so the model has
   zero visibility into existing items and cannot update them.

Net effect for the user: the Tasks panel looks frozen and broken even
when Claude is working productively. Worse than no panel at all.

## Decision

1. Rip the parser out completely. No more heuristic capture.
2. Make MCP the only source of model-authored items (manual still works).
3. Reinforce the model with three layers so it does not forget:
   a. Stronger first-turn system-prompt nudge with directive language
      and concrete triggers.
   b. Per-turn live-state injection that prepends the current list to
      the user message before claude sees it.
   c. Missed-usage detection that adds a stronger catch-up reminder to
      the next turn when the model did multi-step work without calling
      `glyph_todo_set`.
4. Add a `glyph_todo_list` MCP tool so the model can self-check mid-
   turn if it loses track.

## Why three reinforcement layers, not one

The model can ignore any single signal. Layering removes the failure
modes one by one:
- The system prompt covers turn 1.
- The per-turn injection covers turns 2+ and refreshes the model's
  awareness so it does not forget the capability exists across long
  conversations.
- The missed-usage nudge catches the case where the model started a
  multi-step task without recording it, and prompts it to record on
  the next turn so the user still gets visibility (one turn late, but
  recoverable).

We cannot intercept mid-turn because `claude --print` runs as a one-
shot spawn per user turn. The "catch on next turn" is the strongest
guarantee the architecture supports. Document the limit, do not
pretend otherwise.

## Architecture

### Wire model changes

`GlyphTodoSource` shrinks to `'mcp' | 'manual'`. The `'parsed'`
variant is gone. Existing persisted lists with `source: 'parsed'`
items get migrated to `'manual'` on load (one-shot, no flag) so the
user does not lose anything visible.

### Rust-side mirror of the list

Today the list lives only in React state. The MCP server is in Rust.
For `glyph_todo_list` to return the current items, Rust needs a
read-only mirror.

- Add `TodoMirror = Arc<Mutex<HashMap<SessionUid, Vec<MirroredItem>>>>`
  to AppState.
- Add Tauri command `glyph_mirror_todos(session_uid, items)` that
  React calls in a `useEffect` whenever a session's `todoList` changes.
- `glyph_todo_list` reads from the mirror, returns
  `{ items: [{content, activeForm, status}] }`.
- Per-turn injection (below) also reads from this mirror.

This keeps React the source of truth for mutations while giving Rust
the snapshot it needs for serialization and tool reads.

### Strengthened system-prompt nudge

Replace the soft existing block in `lib.rs:484-509` with directive
language, explicit triggers, and three concrete usage examples. Keep
the gate at `chat.todos.systemPromptNudge` (default ON).

New text:

```
[glyph todo]
You have access to a Glyph-managed todo list, surfaced to the user in
a sidebar panel. It is the user's only visibility into your plan.

WHEN TO USE
Call `glyph_todo_set` to record a plan whenever ANY of these are true:
- The task takes 3 or more distinct steps.
- The task spans 2 or more files or 2 or more tools.
- You are about to spend more than one assistant message on the work.
- The user asked for a feature, refactor, fix, or investigation that
  has any planning surface at all.

If you are unsure whether to use it, use it. Over-recording is fine;
under-recording leaves the user blind.

HOW TO USE
- `glyph_todo_set` REPLACES the list. Call it once at the start of a
  task with one item per planned step. `content` is imperative
  ("Read the auth module"); `activeForm` is present-continuous
  ("Reading the auth module") and Glyph swaps it in while the row is
  `in_progress`; `status` defaults to "pending".
- `glyph_todo_update_status` flips one item. Call it the moment you
  start a step ("pending" -> "in_progress") and the moment you finish
  ("in_progress" -> "completed"). Match items by their exact `content`
  text (case- and whitespace-insensitive).
- `glyph_todo_list` returns the current items if you need to re-read
  them.

EXAMPLES

User: "Add a settings panel toggle for the new sidebar."
First call: glyph_todo_set with:
  [{content: "Read existing settings panel structure",
    activeForm: "Reading existing settings panel structure"},
   {content: "Add the new toggle row",
    activeForm: "Adding the new toggle row"},
   {content: "Wire the toggle to the existing settings store",
    activeForm: "Wiring the toggle to the existing settings store"},
   {content: "Verify the toggle persists across restarts",
    activeForm: "Verifying persistence"}]
Then before each step: glyph_todo_update_status to "in_progress",
then to "completed" when done.

User: "Fix the typo in the login button."
Trivial single-step. Do NOT call glyph_todo_set. Just fix it.

User: "Why is the build failing?"
Investigation with unknown surface area. Call glyph_todo_set with at
least one item ("Diagnose build failure"). Expand as you learn more.
```

### Per-turn live-state injection

Where: at the point in Rust where the user's prompt is written to
claude's stdin (need to find the exact site, but it is the message-
send path).

Behavior: read the mirror for this session_uid. Build a small block
and prepend it to the user's prompt, separated by a blank line:

```
[glyph todo state for this session]
Current items (use glyph_todo_update_status to change status; reference
items by their exact content text):
- [in_progress] Reading the auth module
- [pending] Add the new toggle row
- [pending] Wire the toggle to the existing settings store
- [completed] Verify the toggle persists across restarts

If this turn involves multi-step work and you have not called
glyph_todo_set yet, call it now. The Glyph user cannot see your plan
otherwise.
```

When the list is empty:

```
[glyph todo state for this session]
No items recorded yet. If this turn involves multi-step work, call
glyph_todo_set before you begin so the user has visibility.
```

Gated by `chat.todos.injectCurrentList` (default ON, new setting).

Cost: a few hundred tokens per turn at most. Negligible against
Claude's context window. Worth it for reliability.

### Missed-usage detection and catch-up nudge

State (React side, per session):
- `currentTurnToolUseCount: number` (reset on each user message sent)
- `currentTurnHadTodoSet: boolean` (reset on each user message sent;
  flipped true on `glyph:todo_mcp_set` event)
- `nextTurnCatchUpNudge: boolean` (set true at end-of-turn if
  conditions met; consumed when next user message is sent)

End-of-turn detection: hook the `sdk:result` event handler.
- If `currentTurnToolUseCount >= 3` AND `!currentTurnHadTodoSet`,
  set `nextTurnCatchUpNudge = true` and log `[glyph todo missed-usage]`.
- Console-only signal. No UI toast. The user does not need to be
  alerted; the next-turn nudge handles the recovery silently.

Consumption: when the user sends a message, read and clear the flag.
If set, the Rust message-send path prepends an additional reminder
block AFTER the live-state block:

```
[glyph todo reminder]
Your previous turn executed N tool calls without recording a plan via
glyph_todo_set. The user has no progress visibility into that work.
If this turn continues that work or starts new multi-step work, call
glyph_todo_set immediately to record what you are doing.
```

Gated by `chat.todos.missedUsageReminder` (default ON, new setting).

### New MCP tool: `glyph_todo_list`

Schema:

```json
{
  "name": "glyph_todo_list",
  "description": "Return the current Glyph todo list for this session. Use when you need to re-check what items exist before calling glyph_todo_update_status.",
  "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
}
```

Handler reads from the Rust mirror via session_uid header (same
header `glyph_todo_set` uses). Returns:

```json
{
  "content": [{
    "type": "text",
    "text": "{\"items\":[{\"content\":\"...\",\"activeForm\":\"...\",\"status\":\"pending\"}]}"
  }]
}
```

Empty list returns `{"items":[]}` not an error.

### Settings (per rule 15)

Remove:
- `chat.todos.parserEnabled` (parser is gone)

Keep:
- `chat.todos.enabled` (master switch, default ON)
- `chat.todos.systemPromptNudge` (default ON)
- `chat.todos.autohideWhenEmpty` (default ON)
- `chat.todos.panelLocation` (right-sidebar only for v1)
- `chat.todos.maxItems` (50)

Add:
- `chat.todos.injectCurrentList` (default ON) -- per-turn injection
- `chat.todos.missedUsageReminder` (default ON) -- catch-up nudge

Group label in Settings: "Tasks". One master toggle, then a sub-group
"Reinforcement" with the three nudge toggles (systemPromptNudge,
injectCurrentList, missedUsageReminder) so a power user can turn
individual mechanisms off without disabling the whole feature.

## Security (per rule 13)

- Per-turn injection prefixes a Glyph-authored block to user input
  inside the same prompt envelope. The block is wrapped in clearly-
  named fences (`[glyph todo state]`, `[glyph todo reminder]`). No
  new trust boundary is crossed: the model already trusts the user's
  text, and these blocks come from Glyph itself, same as the existing
  system prompt nudge.
- The mirror stores only the model's and user's own todo data, never
  PII the model has not already seen. Process-local. No public
  surface.
- `glyph_todo_list` requires the session_uid header (same auth as the
  other glyph_todo_* tools). MCP server is already auth-token gated.
- Item content has the same prompt-injection risk noted in the
  original plan (a malicious paste could put text in a row). The
  wrapping fence makes it inert in practice; we document the residual
  risk and live with it.

## Observability (per rule 14)

New logs:
- React: `[glyph todo missed-usage]` `{ sessionUid, toolCalls, hadSetCall, willNudge }`
- React: `[glyph todo mirror push]` `{ sessionUid, itemCount }` when calling the mirror command
- Rust: `[todo mirror] update session_uid={} count={}`
- Rust: `[todo inject] live-state bytes={} items={} reminder={}`
  on every message-send
- Rust: `[mcp todo] glyph_todo_list session_uid={} returned={}`

Existing logs stay:
- `[glyph todo mcp]` set/update
- `[glyph todo ui]` add/edit/delete/status-click/clear-all
- `[todo mcp]` rust-side

Both sides log enough that "the panel didn't update" can be diagnosed
from console alone: was a set call seen? did the mirror update? did
the injection happen? did the missed-usage detection fire?

## What we are removing

- `parseTodosFromAssistantMessage` (todoStore.ts)
- `applyParserUpdate` (todoStore.ts)
- `ParsedTodoItem` type (todoStore.ts)
- The parser invocation in the `sdk:assistant` handler (App.tsx)
- `'parsed'` from `GlyphTodoSource` union
- `chat.todos.parserEnabled` setting and its UI row
- The parser-related observability log `[glyph todo parser hit]`

## What we are not doing in this PR

- Cross-session todos (out of scope, per original plan).
- /todo slash commands (out of scope, per original plan).
- Reminders / due-dates / assignees (not a project manager).
- UI toast for missed-usage (the silent catch-up nudge is enough; a
  toast would be noisy and the user does not need to be involved).

## Open questions

1. Where exactly is the user-prompt-to-stdin handoff in lib.rs?
   Identify during implementation. Both the live-state block and the
   catch-up reminder are prepended there.
2. Does the missed-usage threshold (3 tool calls) need to be tunable?
   Default proposal: hardcoded to 3 for v1. If too aggressive or too
   lenient based on real-session data, expose as a setting in a later
   pass. Will ship as 3 unless flagged.
3. Migration of existing `source: 'parsed'` items to `'manual'`. Do
   we want any UI signal that this happened? Default proposal: silent
   migration, console.info log only. Will ship silent unless flagged.

## Implementation order

1. Plan PR (this file).
2. PR-A: Rip out parser. Delete `parseTodosFromAssistantMessage`,
   `applyParserUpdate`, the call site in App.tsx, the `'parsed'`
   variant, the `parserEnabled` setting, the parser log line. Add the
   one-shot migration. Verify no regressions in TasksSection.
3. PR-B: Strengthen the system-prompt nudge text in lib.rs. Pure
   string change, no code paths affected.
4. PR-C: Add the Rust mirror + Tauri command + React effect to push
   to it on todoList change. No behavior change until PR-D consumes it.
5. PR-D: Per-turn live-state injection in the message-send path.
   Wire the new `chat.todos.injectCurrentList` setting.
6. PR-E: Missed-usage detection in React + the catch-up reminder in
   the Rust message-send path. Wire the new
   `chat.todos.missedUsageReminder` setting.
7. PR-F: Add `glyph_todo_list` MCP tool. Updates the tool list, adds
   the handler, reads from the mirror.
8. PR-G: Settings panel cleanup. Remove `parserEnabled` row, add the
   two new toggles under a "Reinforcement" sub-group, both en+he.
9. PR-H: QA pass per rule 6. Golden path (multi-step task, single-
   step task, investigation). Edge cases (empty list injection, list
   at cap, model ignores the nudge). Console-log audit. Manual + en/
   he sweep.

PRs A-H ship as a bundled feature branch since they are tightly
coupled. Yoav reviews each as a separate commit on the branch so the
diff stays readable.
