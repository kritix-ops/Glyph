---
name: Live activity indicator above the composer
description: VS Code-style status pill that surfaces the most recent in-flight activity (thinking, tool, assistant text, lifecycle milestone) as a single-line snippet, anchored above the input box, click-to-jump to the source block
status: approved
created: 2026-05-28
approved: 2026-05-29
---

# Live activity indicator above the composer

## Problem

While Claude is working on a turn, the user has weak feedback about *what* is happening right now. The existing surfaces are:

- `ChatThinkingBubble` ([src/App.tsx:13351](../src/App.tsx#L13351)) — only fires when no other output has arrived yet, and lives in the chat scroll, so it disappears as messages push it up.
- Per-pane `isStreaming` flag — drives small dots / disabled-send states, but says nothing about *which* activity is current.
- Streamed assistant text — visible only if the user has scrolled to the bottom and the model is currently writing prose; thinking, tool calls, and lifecycle gaps look like "nothing is happening."

Visual Studio's Claude integration solves this with a small anchored pill showing the most recent line ("Thinking… Hmm, the picture is more interesting than I th…"). It's always visible while the turn runs, always shows the latest step, and never moves. Yoav flagged this as critical to add to Glyph.

## Goal

Add a per-pane, single-line activity pill anchored just above the composer that:

- Renders only while the active pane has a turn in flight (`isStreaming === true`).
- Shows the most recent activity event of any kind (thinking, tool, assistant text, lifecycle milestone), newest-wins.
- Displays a kind label + one-line snippet with ellipsis on overflow.
- Hides immediately when `isStreaming` flips false.
- Click scrolls to the source card in the chat and briefly highlights it.
- Respects per-line direction detection for Hebrew/Latin mixed snippets.
- Has one Settings toggle to disable it globally.

Success criteria:

- During any non-trivial turn, the pill is visible above the composer and updates within one frame of each new stream event.
- Snippet never wraps, never overflows the pane width, never shifts the composer position.
- Click on the pill scrolls the corresponding message into view with a 3s outline highlight; logs `[glyph live-pill click]` either way.
- Pill is per-pane and shows only in the focused pane (multi-tab/split panes do not stack indicators).
- Zero new IPC commands; rides existing `sdk:*` events.
- WebView2 OOM risk unchanged (rAF-coalesced updates, same pattern as the streaming-delta-throttle plan).

## Constraints

- Additive only: no shape changes to `Session`, no churn in `dispatch.rs`, no new Tauri events.
- One new component (`LiveActivityPill`) in a new file; mount in `App.tsx` between the messages list and the composer, inside the existing pane render branch that already conditionally mounts `ChatThinkingBubble`.
- Match the existing event-registration style — new state updates live inside the same `useEffect` that holds the other `register(...)` calls in `App.tsx` (~line 20871).
- Per-pane state: one new field on `Session`, `liveActivity: LiveActivity | null`, defaulting to `null` everywhere `Session` is constructed ([src/App.tsx:3652](../src/App.tsx#L3652), [src/App.tsx:15318](../src/App.tsx#L15318)).
- rAF coalescing for updates (mirror the throttle plan in [_plans/2026-05-28-streaming-delta-throttle.md](2026-05-28-streaming-delta-throttle.md)) so a fast stream cannot trigger more than ~60 setSessions/sec.
- i18n: all kind labels (`Thinking`, `Reading`, `Writing`, `Waiting…`) live in `en.ts` + `he.ts` under a `liveActivity` namespace.
- RTL: per-line `detectDir` on the snippet (memory: feedback_rtl_per_line, feedback_detectdir_hebrew_bias). Kind label and snippet may have different directions and need independent `dir` attributes.
- No new dependencies. Plain React + existing helpers.

## Approach (recommended)

### Data shape

```ts
type LiveActivityKind = 'thinking' | 'tool' | 'text' | 'status'

interface LiveActivity {
  kind: LiveActivityKind
  labelKey: string         // i18n key under liveActivity.kindLabel.*
  snippet: string          // one-line snippet, already trimmed to last line + sliced
  sourceMsgId: string | null  // for click-to-jump; null for lifecycle milestones
  ts: number               // Date.now() at update; newer wins
}
```

One field added to `Session`:

```ts
liveActivity: LiveActivity | null
```

Default `null`. Reset to `null` in the same places `isStreaming` is reset to `false` ([src/App.tsx:21191](../src/App.tsx#L21191), [src/App.tsx:21216](../src/App.tsx#L21216), [src/App.tsx:21243](../src/App.tsx#L21243), [src/App.tsx:22003](../src/App.tsx#L22003), [src/App.tsx:24547](../src/App.tsx#L24547), [src/App.tsx:25360](../src/App.tsx#L25360), [src/App.tsx:25599](../src/App.tsx#L25599)).

### Update sources (all existing events)

| Event handler                                | Action                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------- |
| `sdk:thinking` ([App.tsx:20871](../src/App.tsx#L20871)) | Set `liveActivity = { kind: 'thinking', labelKey, snippet: lastLine(payload.text), sourceMsgId: thinkingMsgId, ts }` |
| `sdk:assistant` / `sdk:assistant_delta`      | Set `kind: 'text'`, snippet = lastLine of current `streamingAssistantText`            |
| Tool message push (`role === 'tool'`)        | Set `kind: 'tool'`, snippet = formatted tool descriptor (`Reading foo.ts`, etc.)      |
| `sdk:assistant_stream_done`                  | Set `kind: 'status'`, label = `Processing…`, snippet = `''`, sourceMsgId = null       |
| `sdk:result` / `sdk:cancelled` / `sdk:error` | Clear: `liveActivity = null`                                                          |

The setter is one helper, `setPaneLiveActivity(sessionUid, next)`, that wraps `setSessions(...)` with an rAF coalescer (one Map<sessionUid, LiveActivity> buffer, one rAF flush) so a burst of thinking deltas collapses to one render per frame.

### Snippet derivation

```ts
function deriveSnippet(raw: string, maxChars = 140): string {
  if (!raw) return ''
  // Last non-empty line, trimmed.
  const lastLine =
    raw.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? ''
  // Grapheme-safe slice (avoid mid-codepoint cuts on emoji or Hebrew niqqud).
  return graphemeSlice(lastLine, maxChars)
}
```

`graphemeSlice` reuses the existing helper if present in the codebase; otherwise falls back to `Array.from(str).slice(0, n).join('')` which is grapheme-safe for the BMP and the common surrogate pairs we hit in practice. Verify with a quick grep before adding the fallback.

### Component

New file: [src/components/LiveActivityPill.tsx](../src/components/LiveActivityPill.tsx).

```tsx
interface Props {
  activity: LiveActivity | null
  onJump: (sourceMsgId: string) => void
}

export function LiveActivityPill({ activity, onJump }: Props) {
  if (!activity) return null
  const { kind, labelKey, snippet, sourceMsgId } = activity
  const label = tr(`liveActivity.kindLabel.${labelKey}`)
  const snippetDir = detectDir(snippet)
  const labelDir = detectDir(label)
  const clickable = sourceMsgId != null
  return (
    <button
      type="button"
      className={cn(
        'glyph-live-pill',
        `glyph-live-pill--${kind}`,
        clickable && 'glyph-live-pill--clickable',
      )}
      disabled={!clickable}
      onClick={() => {
        console.info('[glyph live-pill click]', { sourceMsgId, kind })
        if (sourceMsgId) onJump(sourceMsgId)
      }}
      title={clickable ? tr('liveActivity.jumpHint') : undefined}
    >
      <span className="glyph-live-pill__dot" aria-hidden />
      <span className="glyph-live-pill__label" dir={labelDir}>{label}</span>
      <span className="glyph-live-pill__sep" aria-hidden>·</span>
      <span className="glyph-live-pill__snippet" dir={snippetDir}>{snippet}</span>
    </button>
  )
}
```

CSS rules (added to the existing global stylesheet, not inline):

- `flex` row, single line, `min-width: 0` on snippet span, `text-overflow: ellipsis`, `overflow: hidden`, `white-space: nowrap`.
- Height matches the existing chat-thinking-bubble (~28px) to keep the composer position stable.
- Subdued background, kind-specific accent dot color.
- Hover state only on `--clickable`.
- Respects `prefers-reduced-motion` for the dot pulse.

### Mount point

Render branch is the active-pane block in `App.tsx` near [App.tsx:16194](../src/App.tsx#L16194). The pill goes *after* the messages list and *before* the composer, conditioned on `pane.isStreaming && pane.liveActivity && pane.id === activePaneId`.

```tsx
{pane.isStreaming && pane.liveActivity && pane.id === activePaneId && (
  <LiveActivityPill
    activity={pane.liveActivity}
    onJump={(msgId) => scrollToMessage(pane.id, msgId)}
  />
)}
```

`scrollToMessage` is the existing helper used by the find-bar; verify the exact name and signature during implementation (likely lives near the find-bar match-jump code).

### Settings (rule 15)

One toggle. Settings panel groups vary — pick the existing "Chat appearance" / UI group. Default on.

```ts
liveActivityPill: {
  enabled: boolean   // default true
}
```

If `enabled === false`, `LiveActivityPill` returns `null` regardless of `liveActivity`. The state still updates in `Session` (cheap, no DOM cost) so toggling at runtime is instant.

Intentionally **not** exposed in v1:

- Per-kind opt-out (thinking-only, tool-only…). One toggle beats four clever ones. If users ask, add later.
- Snippet length tuning. 140 chars handles every real-world line; longer just gets ellipsised.
- Click behavior toggle. Scroll-to-source is the obvious affordance.

### Observability (rule 14)

Logs:

- `[glyph live-pill set]` `{ sessionUid, kind, snippetLen, sourceMsgId, ts }` — once per coalesced flush, not per event (matches the throttle plan's policy of avoiding per-token spam).
- `[glyph live-pill clear]` `{ sessionUid, reason }` where reason ∈ `'stream_done'|'result'|'error'|'cancelled'|'unmount'`.
- `[glyph live-pill click]` `{ sessionUid, sourceMsgId, kind, found }` — `found` is whether the DOM scroll target resolved.

Decision: skip per-event `[set]` logging. The coalesced flush already gives one log per frame at most, which is plenty for grep-driven diagnosis.

## Alternatives considered and rejected

**Upgrade `ChatThinkingBubble` to be the pill.** It lives inside the scroll container, so it disappears as the conversation grows. The whole point of this feature is an anchored indicator. Keep `ChatThinkingBubble` for the bottom-of-chat "Claude is thinking…" affordance; ship the new pill as a separate component.

**Pane header strip.** Status would be far from the composer where the user's eyes already are while they wait. Also competes with the existing session-title affordances. Rejected for ergonomics.

**Multi-line snippet (2 lines, then ellipsis).** Dynamic height under the composer feels unstable; the composer shifts every time the snippet wraps. Single line keeps layout deterministic.

**Marquee scroll for long lines.** Looks busy, harder to read, and animation runs continuously. Ellipsis matches the VS Code reference and is the calm choice.

**Per-pane pill in every streaming pane (split view).** Adds noise when the user is multi-tasking; the pane title's existing streaming dot already tells the user "this one is running." Stick to the focused pane.

**Linger 3s on idle / stay until next input.** Tested mentally: once `isStreaming` flips off, the canonical assistant message is on screen — the user knows the turn is done. Holding the pill past that confuses "is it still working?" Hide immediately.

**New IPC command from backend** (`live_activity_summary` or similar). Unneeded — every event the pill consumes already arrives over `sdk:*`. No backend change.

## Security (rule 13)

No new attack surface:

- Snippet text is the same text already rendered in the chat via React (escape-by-default). No `dangerouslySetInnerHTML`.
- No new persistence; `liveActivity` is in-memory React state, never serialized to disk or to a session file.
- No new IPC; the pill rides existing `sdk:*` events whose trust boundary is unchanged.
- Truncation is a pure-JS string slice; no regex over untrusted markup.
- Click action calls a local React handler with a session-scoped message id. Cannot navigate outside the app or trigger any Tauri command.

## Lazy-user lens (rule 10)

- Pill appears automatically. No setting to find, no command to run.
- The snippet text is plain language; labels are localized (`Thinking`, `Reading file`, `Writing`, `Waiting`).
- Click is visually telegraphed (hover state on clickable kinds, cursor-pointer, title tooltip).
- Layout never shifts — composer stays put whether pill is on or off.
- On mobile-narrow widths (small pane / narrow side-by-side split), the snippet shrinks to ellipsis first, then label drops to icon-only fallback if width gets brutal.
- Refresh / re-mount: pill is ephemeral, no stale "still working…" state on next load.

## QA plan (rule 6)

Golden path:

- [ ] Pure-text reply: pill shows `Writing · <last line>` while text streams, hides when done.
- [ ] Thinking-only step (no immediate text): pill shows `Thinking · <last line of thinking>` and updates as thinking text streams.
- [ ] Tool-heavy turn: pill cycles through `Thinking → Reading <file> → Writing → Waiting…` in order; each click jumps to the right card.
- [ ] User scrolls up mid-turn: pill stays anchored above composer; click on pill scrolls back down to the live block.

Edge cases:

- [ ] Hebrew thinking text: snippet renders RTL, label renders LTR; mixed Hebrew+code line uses `detectDir` per the Hebrew-bias rule.
- [ ] Very long single line (no newlines, >140 chars): grapheme-safe truncation, ellipsis, no crash on combining marks.
- [ ] Empty snippet (lifecycle milestone with `snippet: ''`): pill renders label-only without a dangling separator.
- [ ] Stream cancelled (Esc): pill hides instantly; no orphan.
- [ ] Stream error: pill hides; error surface handles its own UI.
- [ ] Multi-pane: only focused pane shows the pill, even if a background pane is also streaming.
- [ ] Pane switch mid-stream: pill follows focus, never "splits" the indicator across two panes.
- [ ] Setting toggled off mid-stream: pill disappears immediately, `liveActivity` state stays updated, toggling back on shows the current activity.
- [ ] Click on a `kind: 'status'` pill (sourceMsgId null): button is disabled, no scroll attempt, no error log.
- [ ] Click on a pill whose sourceMsgId is no longer in the DOM (rare race after message reset): logs `found: false` and does nothing.

Regressions to check:

- [ ] `ChatThinkingBubble` still appears in its original spot (no double-indicator).
- [ ] Composer height / position unchanged on first frame after enable.
- [ ] WebView2 memory: no new growth on long streams (rAF coalescing should hold this flat).
- [ ] AskUserQuestion card flow unaffected — the pill never blocks input or input focus.
- [ ] Find-bar scroll-to-match still works (pill `onJump` reuses the same helper).

## Open questions (resolved at approval time)

- **Scroll-to-message helper.** None shared — the pattern is `document.querySelector('[data-message-id="${id}"]')` + `el.scrollIntoView({ block: 'center', behavior: 'smooth' })`, already used at [src/App.tsx:16237-16244](../src/App.tsx#L16237-L16244). The pill click reuses this directly.
- **streamingAssistantText shape.** Confirmed as an optional field on `Session` at [src/App.tsx:595](../src/App.tsx#L595). Updated by the rAF buffer at [src/App.tsx:21172-21173](../src/App.tsx#L21172-L21173) and cleared in the stream-done / cancel / error paths.
- **Grapheme-safe slice.** No existing helper. Inline `Array.from(str).slice(0, n).join('')` is the fallback. Good enough for v1.
- **Settings group.** Use the existing `chat` category (mirrors the App-side `ChatSettings` shape; sub-groups like `chat.timestamps`, `chat.todos`, `chat.queue` already follow the same pattern). New sub-group: `chat.liveActivity`.

## Files touched

- `src/App.tsx` — add `liveActivity` to `Session`, update setters in event handlers, mount the pill.
- `src/components/LiveActivityPill.tsx` — new component.
- `src/i18n/locales/en.ts`, `src/i18n/locales/he.ts` — new `liveActivity` namespace with kind labels and jump hint.
- `src/SettingsView.tsx` — new toggle row.
- Existing global stylesheet (the same file that holds `glyph-...` utility classes; verify path during implementation) — new `.glyph-live-pill*` rules.

No backend changes. No new IPC. No new dependencies.

## Future work (out of scope for this plan)

- Per-kind opt-out toggles in Settings (only if users ask).
- Activity history: short hover-popover showing the last 5 activities, not just the most recent.
- Aggregate progress (`12 tools · 4.3s`) on the pill when the snippet is empty.
- Pill in pane title strip for background panes (gated behind "show in all panes" setting if added).
