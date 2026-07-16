---
name: Sticky prompt header at top of chat scroll
description: VS Code-style pinned row at the top of the chat scroll that shows the user prompt the visible response is answering; swaps as the user scrolls between turns
status: approved
created: 2026-05-29
approved: 2026-05-29
---

# Sticky prompt header

## Problem

In long Claude responses (or long conversations with many turns) the user can scroll deep into Claude's answer and lose track of which prompt that answer is even responding to. The original prompt is now off-screen above the viewport.

Visual Studio's Claude integration solves this with a sticky/pinned row at the top of the chat panel that always shows the user prompt whose response is currently in view — including the prompt's text and any attachments. As the user scrolls past the next prompt boundary, the sticky header swaps to that prompt.

Yoav wants the same affordance in Glyph.

## Goal

Add a `position: sticky` header inside the chat scroll container that:

- Shows the user prompt whose response the user is currently reading (text + attachment chips).
- Stays pinned at the top of the chat scroll as the user moves up/down.
- Swaps content as the scroll crosses between turns — newest scrolled-past user prompt wins.
- Is hidden whenever the current "active" prompt's own bubble is still on screen (no duplication).
- Click jumps back to the original prompt bubble with the 3s outline highlight.
- Per-pane (split layouts get their own header in the active pane).
- One Settings toggle to disable globally; default on.

Success criteria:

- Scroll up/down a long response: header shows the right prompt at all times.
- Header text matches the prompt text exactly (no AI-summarized variant).
- Click on header → scroll lands on the prompt bubble within 1 frame, then a 3s outline.
- Header disappears the moment the prompt bubble enters the viewport.
- No new scroll handlers running at 60+ Hz unthrottled — IntersectionObserver does the work.

## Constraints

- Additive: no churn in the chat scroll structure, no shape changes to `ChatMessage`.
- Single new component file: `src/components/StickyPromptHeader.tsx`.
- Mounted inside the existing `host.scrollRef` div at [src/App.tsx:16290](../src/App.tsx#L16290), as the first child of the inner `glyph-chat-list` wrapper.
- IntersectionObserver-based active-prompt tracking; no `onScroll` rAF loops.
- Per-line `detectDir` on the prompt text and the attachment names (Hebrew RTL per memory).
- Theme tokens only (`bg-surface-1/2`, `border-default`, `text-fg-1/2`) — same pattern as LiveActivityPill v2.
- No new IPC, no new Tauri events.

## Approach

### Active-prompt tracker

A new hook `useActiveUserPrompt(scrollRef, paneUid, messages)`:

- Filters `messages` down to `role === 'user' && !pending` and keeps their ids in order.
- Mounts an `IntersectionObserver` rooted at `scrollRef.current` with `threshold: [0, 1]`.
- Observes each user-bubble DOM node via its `data-message-id` attribute (UserBubble already sets this at [src/App.tsx:4244](../src/App.tsx#L4244)).
- For each observed bubble: track an `aboveViewport` boolean (true when the bubble's `boundingClientRect.bottom <= root.top`).
- "Active prompt" = the latest user message (in order) whose tracked state is `aboveViewport === true`.
- If no user message is above the viewport (you're at the top of the conversation), active prompt = null → header hidden.

This is the canonical "sticky scroll" pattern. No scroll-event listener needed; the observer fires only when intersection state changes.

### Component

```tsx
interface Props {
  prompt: ChatMessage | null    // user message currently active, or null = hide
  onJump: (msgId: string) => void
}

function StickyPromptHeader({ prompt, onJump }: Props) {
  if (!prompt) return null
  const dir = detectDir(prompt.text)
  return (
    <div
      className="
        sticky top-0 z-10 flex items-center gap-2 px-4 py-2
        backdrop-blur-md bg-surface-1/90 border-b border-default
        cursor-pointer
        transition-shadow hover:shadow-sm
      "
      role="button"
      tabIndex={0}
      onClick={() => onJump(prompt.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onJump(prompt.id)
        }
      }}
      title={tr('stickyPromptHeader.jumpHint')}
      aria-label={tr('stickyPromptHeader.ariaLabel')}
    >
      <span aria-hidden className="text-xs text-fg-3 shrink-0">↑</span>
      <span
        dir={dir}
        className="flex-1 min-w-0 truncate text-sm text-fg-1"
      >
        {prompt.text}
      </span>
      {(prompt.attachments ?? []).length > 0 && (
        <AttachmentChips attachments={prompt.attachments!} />
      )}
    </div>
  )
}
```

`AttachmentChips` is local to the file — renders one chip per attachment with file icon + name truncated, max 3 visible + "+N more" overflow chip.

### Mount

At [src/App.tsx:16307](../src/App.tsx#L16307), inside the `glyph-chat-list` wrapper, as the first child before the messages map.

The sticky element needs to be inside the scrollable container so `position: sticky; top: 0` pins it to the scroll viewport.

### Click → jump

Reuses the same DOM pattern as LiveActivityPill click:

```ts
const el = document.querySelector(`[data-message-id="${msgId}"]`)
el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
el?.classList.add('glyph-live-pill-target-highlight')
setTimeout(() => el?.classList.remove('glyph-live-pill-target-highlight'), 3000)
```

The highlight class already exists from the LiveActivityPill plan. Reusing it keeps the visual language consistent.

## Settings (rule 15)

One toggle: `chat.stickyPromptHeader.enabled` (default true). Goes in the Chat section of Settings, next to the LiveActivityPill toggle.

Intentionally **not** exposed in v1:

- Position (top vs floating). Top is the standard pattern.
- Hide-on-attachments-only mode. Just keep it on.
- Animation speed. Use the same 120ms transition as other surfaces.

## Observability (rule 14)

- `[glyph sticky-prompt activate]` `{ paneUid, msgId, textPrefix }` — fires when the active prompt changes.
- `[glyph sticky-prompt click]` `{ paneUid, msgId, found }` — fires on click, `found` indicates if the scroll target was located.

No firing on every IntersectionObserver tick — only when the resolved `activeUserPromptId` changes.

## Security (rule 13)

No new attack surface. The header renders text already in `pane.messages`, escape-by-default via React. No `dangerouslySetInnerHTML`. Attachments render via existing `<img>` / icon primitives — same trust boundary as elsewhere in the chat.

## i18n / RTL

- `chat.stickyPromptHeader.ariaLabel` = "Currently replying to" / "כעת עונה ל"
- `chat.stickyPromptHeader.jumpHint` = "Jump to this prompt" / "קפוץ להודעה זו"
- `chat.stickyPromptHeader.attachmentsMore` = "+{{count}} more" / "+{{count}} נוספים"
- `settings.chatSection.stickyPromptHeaderGroupTitle` = "Sticky prompt header" / "כותרת הודעה צמודה"
- `settings.chatSection.stickyPromptHeaderEnabled` = "Show the active prompt at the top of the chat" / "הצג את ההודעה הפעילה בראש הצ׳אט"
- Per-line `detectDir` on the prompt text (memory: feedback_detectdir_hebrew_bias).

## QA plan (rule 6)

Golden path:

- [ ] Long single-turn response: scroll past prompt → header appears with prompt text; scroll back to prompt → header hides.
- [ ] Multi-turn conversation: scroll between turn responses → header swaps to the right prompt at each boundary.
- [ ] Click header → smooth scroll to prompt bubble, 3s outline appears.

Edge cases:

- [ ] Hebrew prompt: header text reads RTL; long prompts truncate with ellipsis at the start (RTL: right side).
- [ ] Prompt with attachments: chips render next to the text; long attachment list overflows to "+N more".
- [ ] Empty conversation: no header.
- [ ] Conversation that starts with the user at the top, no scrolling yet: no header.
- [ ] Hidden user messages (via the hide-bubbles feature): skipped — the header points to the most recent VISIBLE prompt above the viewport.
- [ ] Settings toggled off: no header, no observer overhead.
- [ ] Multi-pane: each pane's sticky header tracks its own scroll; only the active pane's PaneSurface renders one (consistent with LiveActivityPill).

Regressions:

- [ ] Find-bar scroll-to-match still works.
- [ ] LiveActivityPill still works.
- [ ] No new scroll lag on long conversations (IntersectionObserver doesn't fire per scroll frame).

## Open questions

None. Plan is self-contained.

## Files touched

- `src/components/StickyPromptHeader.tsx` — new component + `useActiveUserPrompt` hook.
- `src/App.tsx` — mount inside `glyph-chat-list`; add `chat.stickyPromptHeader` to `ChatSettings`; default ON.
- `src/SettingsView.tsx` — mirror type + `StickyPromptHeaderGroup` toggle row.
- `src/i18n/locales/en.ts`, `src/i18n/locales/he.ts` — new `stickyPromptHeader` namespace under `chat:` and `settings:`.

No backend changes. No new IPC. No new dependencies.

## Future work (out of scope)

- Configurable header opacity / backdrop intensity.
- "Pin" affordance to keep a specific prompt's header sticky even when its bubble is visible.
- Showing the prompt's timestamp inside the header.
