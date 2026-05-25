# Hide bubbles from a session

**Status**: planned, not started
**Asked by**: Yoav, 2026-05-24
**Semantic axes confirmed via AskUserQuestion**: cosmetic + archive only, scope = user + assistant bubbles only, coupled cleanup = auto-remove paired exchange.

## Goal

Let the user remove a chat bubble (user or assistant message) from a
session's transcript so the scrollback feels clean and the user can
hide accidental sends, ugly answers, or stuff they don't want to look
at anymore.

Confirmed semantics:

- **Semantics**: cosmetic + archive only. Glyph hides the message
  from the UI and removes it from Glyph's own archive. Claude's
  JSONL transcript on disk is NOT modified.
- **Scope**: user messages and assistant messages only. Tool
  invocation cards, notices, errors, and thinking-redaction cards
  are NOT individually deletable in v1.
- **Coupled cleanup**: hiding a USER message also auto-hides the
  paired assistant turn(s) that responded to it. "Hide the whole
  exchange."

## Honesty / labeling (rule 12)

**Calling this "Delete" is misleading.** With cosmetic-only
semantics, the user's pasted password or PII still lives in:

1. Claude's JSONL transcript at
   `%USERPROFILE%\.claude\projects\<x>\<sessionId>.jsonl`
2. Claude's server-side memory for the rest of the session
3. The context sent on every subsequent `--resume` turn

**Recommendation: label the action "Hide" in the UI, not "Delete".**
Footnote in the confirmation/toast: "Hidden from your view. Claude
still sees it on resume." This keeps the door open for a real
**"Delete for good"** path later (JSONL surgery OR fork-on-delete
layered onto `_plans/2026-05-24-fork-session-handoff.md`).

If we ship under the label "Delete", the feature ships with a
built-in lie. Don't do it.

## Alternatives rejected (rule 4)

| Option | Why rejected |
|---|---|
| Edit Claude's JSONL transcript directly | Fragile, version-coupled to Claude Code internals. One Claude update breaks our parser; corrupted JSONL kills the session. Defer to a future "Delete for good" feature. |
| Fork-on-hide (replay history minus the turn) | Cheap deletes spawn a session-ID explosion. Layer on top of fork-session-handoff once that ships. v2 candidate. |
| "Blur" / squint affordance instead of hide | Doesn't solve scrollback clutter; bubble still takes vertical space. |
| Hide tool cards / notices individually in v1 | Out of scope per user. Better solved by a future "hide notices" filter at the rendering layer. |

## Data model

Add to `Session` interface (`App.tsx:343`):

```ts
// IDs of messages the user has hidden from view. Filtered at render
// time. Survives session close/reopen via the archive. Does NOT
// affect what Claude sees on --resume — Claude's JSONL transcript
// is unchanged.
hiddenMessageIds?: string[]
```

Set semantics (no duplicates; dedupe on write). Persisted via the
same archive shape that already holds `messages`. Missing field on
older sessions = nothing hidden (backwards compatible by construction,
matches the existing optional-field pattern elsewhere in `Session`).

## UX (rules 10, 16)

### Trigger surfaces

1. **Hover button** — `EyeOff` (or `×`) icon in the top-`end` corner
   of each user/assistant bubble. Same opacity treatment as the
   attachment remove button (`App.tsx:3205-3213`) and the planned
   quote-reply button: faint at rest, full on hover/focus. Use the
   same `absolute top-2 end-2` placement so RTL/LTR mirror correctly
   (memory `feedback_rtl_per_line`).
2. **Context menu** — added to the existing `openContextMenuAt` +
   `ContextMenuShell` flow (memory `feedback_native_menus`). Items:
   - On assistant bubble: **"Hide message"**
   - On user bubble: **"Hide exchange"** (label tells the truth
     about coupled cleanup)
3. **Keyboard** — `Delete` key when a bubble is the focus target.
   Defer to v1.1 if button + menu cover most usage.

### Confirmation flow

- Default: **no modal**. Hide is instant + reversible via toast.
- Toast at bottom-end: "Hidden exchange. **Undo** · 5s"
- Setting `chat.hide.confirmFirst` (default `false`) gates an
  optional small confirm modal for users who want the safety net.

### Toast Undo

- 5-second window. Click Undo → message IDs removed from
  `hiddenMessageIds`, bubble reappears in-place (scroll position
  preserved via the existing `useFindBar`-style scroll lock).
- Multiple hides queue separately, each with its own toast (or a
  single rolled-up toast: "Hidden 3 exchanges. Undo last"). Pick the
  rolled-up version if it's not significantly more work — fewer
  stacked toasts = lazier user.

### "N hidden" gap pill

Between visible bubbles, where one or more hidden ones used to sit,
render a small ghost element:

```
─── 1 hidden exchange — [Show] ───
```

Click "Show" restores everything in that contiguous hidden block.
Controlled by `chat.hide.showHiddenCount` (default `true`). When
false, hidden bubbles disappear with zero visual trace and can only
be recovered via Undo or the future "Hidden messages" list.

### Coupled cleanup specifics

- Hide user message at index N → also hide every assistant / tool /
  thinking card between user[N] and the next user message (or end of
  session). All grouped under one Undo.
- Hide assistant message → hide just that assistant turn AND its
  tool cards (because they conceptually belong to it). Gated by
  `chat.hide.includeToolCards` (default `true`).
- Hiding a *queued* (pending) user message → use the existing
  queue-remove path (`App.tsx:3284-3293`), NOT hide. Pending bubbles
  are a different lifecycle. Out of scope.

## i18n

Under `chat:hide.*` (en + he):

- `hideMessage` — "Hide message" / "הסתר הודעה"
- `hideExchange` — "Hide exchange" / "הסתר התכתבות"
- `hideMessageTitle` — "Hide this message from your view"
- `hideExchangeTitle` — "Hide this message and Claude's reply from your view"
- `hideFootnote` — "Hidden only from your view. Claude still sees it on resume."
- `toastHidden` — "Hidden message" / "ההודעה הוסתרה"
- `toastHiddenExchange` — "Hidden exchange" / "ההתכתבות הוסתרה"
- `toastUndo` — "Undo" / "בטל"
- `toastRolledUp` — "Hidden {{n}} exchanges. Undo last" / "הוסתרו {{n}} התכתבויות. בטל אחרון"
- `confirmTitle` — "Hide this exchange?" / "להסתיר את ההתכתבות?"
- `confirmBody` — same as `hideFootnote`
- `confirmYes` — "Hide" / "הסתר"
- `confirmNo` — "Cancel" / "ביטול"
- `gapPillSingular` — "1 hidden message — Show" / "הודעה אחת מוסתרת — הצג"
- `gapPillPlural` — "{{n}} hidden — Show" / "{{n}} מוסתרות — הצג"
- `bubble.hideAria` — "Hide this message" (under existing `chat:bubble.*`)

All strings reviewed per memory `feedback_detectdir_hebrew_bias` —
any string containing Hebrew chars renders RTL.

## Settings (rule 15)

New group in `SettingsView.tsx` under the chat/composer section,
labeled **"Hidden messages"**:

| Key | Type | Default | Label |
|---|---|---|---|
| `chat.hide.confirmFirst` | bool | `false` | Confirm before hiding a message |
| `chat.hide.undoSeconds` | number (0–30) | `5` | How long the Undo toast stays visible (0 = no toast) |
| `chat.hide.showHiddenCount` | bool | `true` | Show a small pill where bubbles were hidden |
| `chat.hide.includeToolCards` | bool | `true` | Also hide tool cards when hiding the assistant message above them |

Defaults match what a lazy user wants on first use. Power users
get knobs without seeing them on day one.

## Plumbing

- **Render filter**: in the message-map loop inside `ChatBubble` (or
  whatever component owns the bubble list), wrap with
  `if (session.hiddenMessageIds?.includes(msg.id)) return null` and
  emit a `GapPill` for runs of consecutive hidden IDs.
- **Host props** (extend the existing `host` shape that already
  carries quote/queue actions):
  - `hideMessage(sessionUid: string, messageId: string, opts: { withPair: boolean }): void`
  - `restoreMessages(sessionUid: string, ids: string[]): void`
- **Bubble props**: `UserBubble` and `AssistantBubble` each receive
  an `onHide` callback and render the hover button when present.
- **Toast component**: lightweight `<HideToast>` rendered at the App
  root. Single instance. Reusable for any future "X done, Undo"
  flow (archive-tab undo, etc.).
- **Settings reads** at module load via the existing
  `useGlyphSetting` hook pattern.

## Observability (rule 14)

Frontend, namespace `[glyph hide]`:

- `[glyph hide] dispatch { sessionUid, messageId, role, withPair, source: 'button'|'menu'|'key' }`
- `[glyph hide] resolved ids { sessionUid, idsToHide: [...], count }`
- `[glyph hide] applied { sessionUid, hiddenCount, totalHidden }`
- `[glyph hide] undo { sessionUid, restoredIds: [...] }`
- `[glyph hide] toast expired { sessionUid, hiddenCount }`
- `[glyph hide] confirm shown { sessionUid }` (only if confirm path)
- `[glyph hide] gap pill show clicked { sessionUid, restoredCount }`
- `[glyph hide] settings changed { key, value }`

No backend logs — frontend-only feature. Archive persistence runs
through the existing path which already logs.

**Important**: never log message body content. Only `messageId`,
`role`, counts — secret-safety per rule 13.

## Security (rule 13)

- **Honest about reach**: footnote in confirm + toast says exactly
  what hiding does and doesn't do. Prevents the user from
  believing they scrubbed a secret when they didn't.
- **No PII in logs**: enforced by reviewing every log line above.
- **Future real-delete path**: `hiddenMessageIds` shape is
  compatible with a later JSONL-edit or fork-on-delete upgrade. The
  field becomes "things to actually splice" instead of "things to
  filter", with cosmetic-hide as the fallback when surgery fails.
- **No new attack surface**: pure frontend filter + archive write.
  No new IPC commands, no new files, no new spawns.

## Phases

1. **Data model + filter** — add `hiddenMessageIds`, filter at
   render, persist via existing archive write. No UI yet; verify
   via devtools by injecting IDs and confirming hide + survive
   reload.
2. **Hover button + `onHide` handlers** — wire user/assistant
   bubbles. Single-message hide works end to end with no confirm /
   no toast yet.
3. **Toast + Undo + coupled cleanup** — toast component, restore
   path, hide-exchange grouping logic.
4. **Context menu items** — extend `openContextMenuAt` registrations
   for both bubble types (memory `feedback_native_menus`).
5. **Gap pill** — render-time grouping + Show link.
6. **i18n** — both locales, every key above.
7. **Settings UI** — four toggles in SettingsView.
8. **QA pass (rule 6)** — checklist below.

Each phase is a short, committable PR.

## QA checklist (rule 6 — extreme QA)

**Golden path**
- [ ] Hover an assistant bubble → button appears → click → bubble
      vanishes → toast appears → wait 5s → toast fades. Refresh
      app → bubble still hidden (Glyph-archive session).
- [ ] Hover a user bubble → click button → user + paired assistant
      vanish together → toast says "Hidden exchange" → Undo brings
      both back at the original scroll position.
- [ ] Context menu "Hide message" / "Hide exchange" matches the
      button's behavior exactly.

**Edge cases**
- [ ] Hide the LAST message in a session → composer behavior
      unchanged → can keep typing → next message renders normally.
- [ ] Hide the FIRST message in a session → no orphaned UI breaks.
- [ ] Hide all messages → empty-state placeholder renders cleanly
      → user can still send a new message.
- [ ] Hide an assistant message that has tool cards → tool cards
      also disappear (per `chat.hide.includeToolCards=true`).
- [ ] `includeToolCards=false` → tool cards stay visible (visually
      orphaned — verify the user clearly sees the awkwardness and
      can flip the setting back).
- [ ] Hide a streaming-in-progress assistant message → stream
      completes silently → final bubble lands in hidden state with
      no flicker.
- [ ] Hide on a session with a `pendingQuote` (per quote-reply
      plan) referencing the hidden source → quote card shows the
      snippet with a "(hidden)" suffix → send not blocked.

**Undo / persistence**
- [ ] Undo within 5s → bubble restored at original position, scroll
      preserved.
- [ ] Undo after 5s expired → toast gone, hidden remains hidden →
      recoverable via gap pill "Show".
- [ ] Gap pill click → all bubbles in that contiguous gap restored,
      focus moves to the first restored bubble for keyboard users.
- [ ] Close + reopen a Glyph-archive session → hidden bubbles still
      hidden.
- [ ] `/resume` a claude-native session (no Glyph archive on disk)
      → hides work in-memory only and are LOST on next reopen.
      **Known limitation; called out in settings copy and in the
      gap pill tooltip on these sessions.**

**RTL / i18n**
- [ ] Hebrew UI: hover button on the `end` corner (left in RTL,
      right in LTR). Every new string is translated; per-line dir
      detection still applies to mixed-language snippets in the
      gap pill (`{{n}} מוסתרות — Show`).
- [ ] Toast direction follows the dominant bubble direction.

**Settings**
- [ ] `confirmFirst=true` → modal appears before hide.
- [ ] `undoSeconds=0` → no toast; hide is instant + only restorable
      via the gap pill.
- [ ] `showHiddenCount=false` → no pill renders.
- [ ] Settings persist across restart.

**Regressions**
- [ ] Quote-reply (`_plans/2026-05-24-quote-reply.md`) still works
      on visible bubbles.
- [ ] Fork / Branch (`_plans/2026-05-24-fork-session-handoff.md`)
      compatibility: when fork/branch ships, hidden IDs do NOT
      carry to the new tab. Fresh `hiddenMessageIds: []`.
- [ ] Find bar (`useFindBar`) skips hidden bubbles (otherwise the
      user sees hit counts they can't see in the chat). Open
      question — if expensive to integrate, defer to v1.1 with a
      setting `chat.hide.searchHidden`.
- [ ] In-session search results scroll-target a hidden bubble:
      either auto-restore it OR show the gap pill in pulse state
      so the user notices. Pick the lazier behavior at
      implementation time.

## Memory implications (rule 11 — council pass?)

**Skipping the council.** The semantic forks were resolved up-front
via AskUserQuestion (cosmetic-only, scope = user+assistant, coupled
cleanup auto). The remaining decisions are UX detail (button
placement, toast copy, settings defaults) that don't carry stakes
worth pressure-testing across 5 advisors. Same call as
`_plans/2026-05-24-quote-reply.md`.

## Cost (rule 8)

**Zero.** Frontend filter + existing archive write. No new spawns,
no new third-party calls, no API usage.

## Open questions (escalate if hit during implementation)

1. **Search integration** — skip hidden bubbles entirely, or count
   them with a "(hidden)" badge? Recommendation: skip in v1 and
   add `chat.hide.searchHidden` if users complain.
2. **"Hidden messages" list panel** — a per-session viewer for all
   hidden IDs with bulk restore. Worth v1.1 if `showHiddenCount`
   pills become clutter at scale.
3. **Future "Delete for good"** — JSONL-edit path vs fork-on-delete.
   Defer until fork-session-handoff ships and we can layer cleanly
   on the same infra.
4. **Rolled-up toast vs per-hide toasts** — pick at implementation
   time based on how clean the toast queue UI ends up.
