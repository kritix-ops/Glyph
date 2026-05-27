# Queue inspector — click the chip, see/edit/reorder/remove queued messages, and tell Claude when each was queued

**Date:** 2026-05-27
**Status:** Approved, ready to implement
**Owner:** Yoav (decisions), Glyph session (implementation)

---

## Goal

Today the "X הודעות בתור" chip is informational only and the queue itself is invisible to Claude. We want two things:

1. The chip becomes a real entry point: click it and get an inspector where each queued message can be read, edited in place, reordered, sent now (jump to front), or removed.
2. When a queued message finally drains to Claude, Claude receives a single-line structured tag telling it when the message was queued, when it drained, whether the user edited it, and its slot at drain time. The model can then reason about why a follow-up arrived "after" the previous turn finished — the prompts stop looking like they were written in the moment when they were actually written minutes earlier.

The chip stays where it is. The inline per-bubble "Send now" and "×" buttons stay where they are. We are adding a second, more discoverable surface, not replacing the existing one.

---

## Why this matters

- Right now the queue is a black box. Yoav can see a count but cannot open it, cannot edit a queued thought, and cannot reorder. The only escape valves are the small inline buttons attached to each pending bubble, which are easy to miss.
- Drained messages reach Claude as if they were typed at the moment of drain. So when Yoav queues "also rename Y" and "fix bug in Z" while Claude is still on feature X, Claude eventually sees them as fresh asks, not as follow-ups that were waiting. Knowing the actual queued_at time lets the model treat them as planned follow-ups rather than fresh interrupts, and lets it sequence its work accordingly.

---

## Requirements

### Functional

- Click the queue chip in the composer → an inspector popover opens, anchored above the chip, listing every queued item in send order.
- Each row shows: relative-time stamp ("נוסף לפני 2ד" / "added 2m ago"), single-line text preview (overflow ellipsized), attachment count if any, four actions.
- Row actions:
  - **Edit in place** — opens an inline multi-line textarea on the row, "save" replaces the text, position unchanged. `editedAtMs` is recorded.
  - **Send now** — jumps this item to position 0 of the queue. The existing drain effect picks it up on the next tick.
  - **Drag handle** — vertical reorder within the queue.
  - **Remove (×)** — removes the item from the queue and the pending bubble from the message stream.
- The inspector closes on: click outside, Esc, or when the queue becomes empty.
- Empty queue → inspector cannot be opened (chip is hidden today when count is 0; no change).
- Inline per-bubble buttons in the chat ([App.tsx:4037-4063](src/App.tsx#L4037)) remain untouched.

### Non-functional

- Inspector renders in ≤16ms even with 20 items. No virtualization needed in v1; we'll cap visible rows at 8 with a scroll if longer.
- Inspector and chip are RTL-correct for Hebrew. Each row's text preview uses per-line `detectDir` (per memory rule on RTL per-line dir detection and Hebrew bias).
- Popover is keyboard-navigable: arrow keys move focus row-to-row, Enter on a row starts edit, Esc cancels edit and then closes inspector.
- Drain protocol: when a queued item is sent to Claude, prepend exactly one `<glyph:queued .../>` line before the user prompt. Existing prepend order in [fireSend](src/App.tsx#L24701) (session goal, shell outputs, quote reply, user text, attachments) is preserved; the new tag becomes the very first line, before everything else.

---

## Chosen approach

### UI: popover anchored to the chip (option A from chat)

- Tiny floating panel positioned above the existing chip in [App.tsx:14584-14592](src/App.tsx#L14584).
- Component lives in `src/components/QueueInspector.tsx` (new) with a peer `src/components/QueueInspector.types.ts` if the type surface justifies it; otherwise keep types inline.
- Uses the shared HTML context-menu pattern only if context-menu shape is needed; this is a popover, not a menu, so it gets its own positioning. **Do not** introduce a native Tauri Menu (per memory rule on shared HTML context menu).
- The chip itself becomes a `<button>` with `aria-haspopup="dialog"` and `aria-expanded`. Currently it is a `<span>` — needs to flip to a focusable, keyboard-activatable element.

### Protocol: structured `<glyph:queued/>` tag (option E from chat)

Exactly one self-closing line, prepended in `fireSend` only when the message came from the queue (not for immediately-sent prompts).

Format:

```
<glyph:queued queued_at="2026-05-27T14:32:18+03:00" drained_at="2026-05-27T14:35:02+03:00" position="2 of 3"/>
```

Optional attribute `edited_at="..."` is included only if the user edited the queued message before it drained.

The tag is **plain text** to the Claude CLI; the Anthropic model parses tag-shaped tokens reliably without us needing anything more elaborate. We are not introducing a new MCP tool, not changing the SDK, not changing the CLI invocation.

---

## UX walkthrough (lazy-user lens, per rule 10)

**Scenario: Yoav has 3 queued messages and wants to peek and reorder.**

1. He sees the "3 הודעות בתור" chip glowing.
2. He clicks it. Popover appears immediately, anchored above the chip with a small arrow pointing at it.
3. Three rows: each shows ⏳ + "נוסף לפני 2ד" + the first 60 chars of the message, with a drag handle on the right edge.
4. He grabs row 3 and drags it above row 1. The list reorders with a small spring animation.
5. He clicks outside. Popover closes. The next drain will use the new order.

**Scenario: typo in a queued message.**

1. Click chip → popover.
2. Click the row text → it expands into a multi-line textarea pre-filled with the full text.
3. He fixes the typo. Cmd+Enter (or click "שמור") saves and collapses the row. The row is still in slot 2 of 3.
4. When that message drains, Claude sees `<glyph:queued queued_at="..." drained_at="..." edited_at="..." position="2 of 3"/>` then the corrected text.

**Scenario: actually I want to send that one right now.**

1. Click chip → popover.
2. Click "שלח עכשיו" on row 3.
3. Row 3 hops to the top. If Claude is mid-response, it queues at position 0 and drains the instant the current turn finishes. If Claude is idle, it drains immediately. Same behavior as the existing inline "Send now."

**Scenario: oops, ignore that one.**

1. Click chip → popover.
2. Click × on the row. The row collapses and disappears. The matching pending bubble in the chat is also removed (existing `handleQueueCancel` covers this).

---

## Data model changes

In [App.tsx:482](src/App.tsx#L482), the queue item type changes from:

```ts
queue: Array<{ id: string; text: string; attachments: Attachment[] }>
```

to:

```ts
queue: Array<{
  id: string
  text: string
  attachments: Attachment[]
  queuedAtMs: number       // captured at push time
  editedAtMs?: number      // set when user edits in the inspector
}>
```

All push sites (currently only [L25166](src/App.tsx#L25166)) record `queuedAtMs: Date.now()`. Drain reads both timestamps and synthesizes the tag. No persistence changes — the queue is in-memory only, which is fine.

---

## Drain protocol detail

In [fireSend](src/App.tsx#L24701), accept an optional `queuedMeta` parameter:

```ts
type QueuedMeta = {
  queuedAtMs: number
  drainedAtMs: number
  editedAtMs?: number
  positionAtDrain: { index: number; total: number }
}
```

When `queuedMeta` is present, prepend before all other prefixes:

```
<glyph:queued queued_at="<ISO with TZ>" drained_at="<ISO with TZ>"[ edited_at="<ISO with TZ>"] position="<idx+1> of <total>"/>
```

The drain effect at [L25325-L25383](src/App.tsx#L25325) computes `positionAtDrain` from `queueLengthBefore` (the index is always 0 since we drain from front; `total` is `queueLengthBefore`). Pass `queuedMeta` into `fireSend`.

Immediately-sent messages (the non-queued path) call `fireSend` without `queuedMeta` and the tag is omitted entirely.

---

## Settings audit (rule 15)

One new toggle in [SettingsView.tsx](src/SettingsView.tsx), in the existing chat/conversation group:

- **Label (he):** "ספר ל-Claude מתי הודעות נכנסו לתור"
- **Label (en):** "Tell Claude when messages were queued"
- **Help text (he):** "כשאתה ממשיך לכתוב ו-Claude עדיין עונה, ההודעות נכנסות לתור. אם זה דלוק, Claude יקבל חותמת זמן עם כל הודעה כזו כדי שיבין את ההקשר."
- **Help text (en):** "When you keep typing while Claude is still responding, your messages queue up. If this is on, Claude will receive a timestamp with each queued message so it understands the context."
- **Default:** `true`
- **Storage key:** `glyph.queue.tellClaudeWhenQueued` (or fits whatever convention `SettingsView` already uses — check before adding).

Deliberately **not** exposed as settings:
- Tag format (XML vs prose). One clear behavior beats two clever ones (rule 15).
- Auto-close inspector after action. Always closes on click outside / Esc / empty.
- Drag enabled. Always enabled.

---

## Observability (rule 14)

All logs use the existing `[glyph queue]` namespace. New log lines:

- `[glyph queue] inspector open { sessionUid, queueLength }`
- `[glyph queue] inspector close { sessionUid, reason: 'outside-click' | 'esc' | 'empty' }`
- `[glyph queue] item edit start { sessionUid, id, lenBefore }`
- `[glyph queue] item edit save { sessionUid, id, lenBefore, lenAfter }`
- `[glyph queue] item edit cancel { sessionUid, id }`
- `[glyph queue] reorder { sessionUid, id, from, to }`
- `[glyph queue] preamble injected { sessionUid, id, queuedAtMs, drainedAtMs, editedAtMs, positionAtDrain, totalAtDrain, tellClaudeEnabled }`

The existing `[glyph queue] drain fire` and `[glyph queue] drain blocked` lines stay as they are.

Backend (Rust): no new logs needed. The prompt is constructed in the frontend and passed via stdin already; the tag is just more text.

---

## Security & safety (rule 13)

- The queued text is user input that already round-trips to Claude today. The new `<glyph:queued/>` tag is generated entirely from system-controlled values (timestamps, position counters). The user cannot inject arbitrary attributes into the tag.
- The user **can** type literal text like `<glyph:queued queued_at="..."/>` into their own prompt. That has always been possible and is not a new vulnerability — Claude treats it as user content. No mitigation needed.
- Editing a queued message goes through the same path as composing a new message: no eval, no `dangerouslySetInnerHTML`, no shell execution. The inspector's text preview must escape HTML (use React's default text rendering, never `dangerouslySetInnerHTML`).
- The inspector reads from in-memory state only. No new file I/O, no new IPC commands, no new permissions.
- Race: cancel-while-draining. The drain effect at [L25376](src/App.tsx#L25376) removes `queue[0]` by index; the cancel handler at [L24286](src/App.tsx#L24286) filters by `id`. If both fire in the same tick, the result is benign (item already gone). Add a `console.warn('[glyph queue] cancel after drain', { id })` so we notice if it ever happens often.

---

## i18n keys to add

In [he.ts](src/i18n/locales/he.ts) and [en.ts](src/i18n/locales/en.ts), under the existing `chat.queue` group:

```ts
inspector: {
  title: 'הודעות בתור' | 'Queued messages',
  empty: 'אין הודעות בתור' | 'No queued messages',
  added: 'נוסף {{relative}}' | 'added {{relative}}',
  edited: 'נערך {{relative}}' | 'edited {{relative}}',
  attachments_one: 'קובץ אחד מצורף' | '1 attachment',
  attachments_many: '{{count}} קבצים מצורפים' | '{{count}} attachments',
  edit: 'ערוך' | 'Edit',
  editPlaceholder: 'ערוך את ההודעה' | 'Edit message',
  save: 'שמור' | 'Save',
  cancel: 'בטל' | 'Cancel',
  sendNow: 'שלח עכשיו' | 'Send now',
  remove: 'הסר מהתור' | 'Remove',
  dragHandle: 'גרור כדי לסדר מחדש' | 'Drag to reorder',
}
```

Relative-time formatter: reuse whatever the project already has; if there is none, add `formatRelativeTime(ms)` in a small util.

---

## Implementation order

The work can land in one PR. Suggested commit sequence for a future session picking this up:

1. **Data model.** Add `queuedAtMs` (required) and `editedAtMs` (optional) to the queue item type at [App.tsx:482](src/App.tsx#L482). Update the push site at [L25166](src/App.tsx#L25166). Smallest change, lands cleanly with no UI yet.
2. **Drain tag injection + setting.** Add the settings toggle. Thread `queuedMeta` into `fireSend`. Add `[glyph queue] preamble injected` log. Manually test by queueing a message and checking Claude's response references the timing.
3. **Chip becomes a button.** Convert the `<span>` chip at [L14584](src/App.tsx#L14584) to a `<button>` with proper a11y, but without a popover yet — clicking does nothing visible, just logs `[glyph queue] inspector open` to confirm wiring. Quick sanity-check step before drawing the popover.
4. **Popover + rows (read-only).** Render the inspector with all rows showing time + preview + attachment count. No edit, no reorder, no remove yet. Verify Hebrew per-line RTL on previews.
5. **Per-row actions.** Wire "send now" (reuses [handleQueueFireNow](src/App.tsx#L24253)), "remove" (reuses [handleQueueCancel](src/App.tsx#L24286)).
6. **Edit in place.** Add inline textarea, save/cancel, `editedAtMs` capture, log `item edit start/save/cancel`.
7. **Drag-reorder.** Add drag handle and pointer-based reorder. Log `[glyph queue] reorder { from, to }`.
8. **Polish + QA pass.** Empty-queue handling, keyboard nav, focus return on close, observability sweep, dark-mode check.

Each step is independently shippable; if scope creeps, ship through step 5 and revisit edit + drag.

---

## Rejected alternatives

- **B. Slide-up drawer from bottom.** Wins for very long edits but covers conversation context the user often wants to glance at while editing. The popover gives 80% of the value at 20% of the disruption.
- **C. Persistent right sidebar dock.** Always-visible state for a feature that's empty 90% of the time. Heavy for the common case. Reconsider if power users start queueing 10+ messages routinely.
- **D. Plain-prose preamble.** Readable to humans, but pollutes the visible transcript with auto-generated English/Hebrew that the user did not write. The structured tag stays out of the visible reading flow.
- **F. UI-only timestamps, do not tell Claude.** Cheapest, but ignores the explicit ask. The whole point is that the model should understand timing.

---

## Open questions

1. Should removing the last queued item also close the inspector with a small animation, or just close instantly? Default to instant unless animation reads cleaner during build.
2. Should the inspector show attachment names inline or just a count? Start with count for v1 to keep rows compact; promote to a hover tooltip if needed.
3. Tag attribute order: locked to `queued_at, drained_at, edited_at, position`. If you'd rather a different order or a different element name (`glyph:queued` vs `glyph-queued` vs `g:queued`), say now — easier to change before we ship than after Claude starts seeing them across many sessions.
4. Relative-time refresh cadence: refresh every 30s while inspector is open. If you want live ticking (every 1s), say so.

---

## QA checklist (rule 6)

Run this before declaring done.

**Golden path:**
- [ ] Queue 3 messages, open inspector, reorder by dragging row 3 to row 1, close, confirm send order matches new order.
- [ ] Queue 1 message, edit it, save, let it drain, confirm Claude's response references the corrected text and the `<glyph:queued/>` tag is in the prompt (check via [glyph queue] preamble injected log).
- [ ] Queue 2 messages, click "send now" on row 2, confirm it drains first.

**Edge cases:**
- [ ] Open inspector with empty queue → cannot happen because chip is hidden; verify chip is hidden when queue length is 0.
- [ ] Queue drains while inspector is open → the row vanishes smoothly; if it was the only row, inspector closes with `reason: 'empty'`.
- [ ] Cancel a row that's already drained (race) → `[glyph queue] cancel after drain` warn logs, no crash.
- [ ] Edit a row while it's draining → edit save must no-op gracefully (the item is gone). Confirm no orphan `editedAtMs` log.
- [ ] Setting toggle off → drained messages contain no `<glyph:queued/>` tag. Verify in the log.
- [ ] RTL: Hebrew text in preview is right-aligned per-line; mixed Hebrew+Latin lines pick correct dir per memory rule.
- [ ] Dark mode: popover, drag-handle, action buttons all readable.
- [ ] Voice auto-send countdown banner at [L14597](src/App.tsx#L14597) and the inspector popover do not visually collide. Stack them or push the popover up if both are visible.

**Regressions:**
- [ ] Per-bubble "Send now" and "×" buttons in the chat still work.
- [ ] Drain order, drain timing, and permission-card-blocking ([L25351](src/App.tsx#L25351)) unchanged.
- [ ] `fireSend` immediate-send path (no `queuedMeta`) is byte-identical to today's behavior — no stray tag.
