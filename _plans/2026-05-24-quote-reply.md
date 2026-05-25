# Quote-reply (WhatsApp-style)

**Status**: planned, not started
**Asked by**: Yoav, 2026-05-24
**Spec confirmed via AskUserQuestion**: triggers, composer UI, selection behavior

## Goal

Let the user reply to a specific previous Claude message by quoting
it — like WhatsApp / Slack / Discord. Quoted snippet sits visibly in
the composer; on send, the quote is prepended to the prompt as a
markdown blockquote so Claude understands exactly which earlier point
the user is responding to.

## Confirmed UX

- **Trigger**: both — right-click an assistant message → "Reply with
  quote", AND a small hover-revealed "⤴ Quote" button on the bubble.
- **Composer**: quoted block above the textarea, WhatsApp style —
  bordered card with the snippet (truncated to 2–3 lines) and a × to
  dismiss before sending.
- **Selection**: if the user has text selected inside the bubble,
  quote just the selection. If no selection, quote the whole message.

## Out of scope (v1)

- Quoting user-typed messages (only assistant for now).
- Threaded conversation view (the quote is metadata on a flat reply,
  not a real thread).
- Multi-quote (one quote per send).
- Visual link from the sent reply back to the original message in the
  transcript (would need scrollIntoView wiring — possible follow-up).

## Data model

Add to `Session`:

```ts
pendingQuote?: {
  sourceMessageId: string  // for future "jump to source" affordance
  text: string             // the quoted text (selection or whole msg)
}
```

Single quote per session (clearing the composer or sending dismisses
it). Persisted in session state, not localStorage — quotes are
ephemeral by design.

## Send semantics

In `fireSend`, when `pendingQuote` is set, prepend:

```
> {pendingQuote.text, with each line prefixed by "> "}

```

Then the user's typed text. Clear `pendingQuote` after the message is
queued/sent.

If the quoted text spans multiple lines, every line needs the `> `
prefix so markdown renders it as a single blockquote block, not as a
broken quote followed by paragraphs.

Length cap: trim quoted text to ~2000 chars before sending (matches
Slack's quote-length behavior) to avoid blowing up the prompt with a
giant snippet. Show a hint in the composer card when truncation
applies.

## UI components

### 1. Hover quote button on `AssistantBubble`

Top-right corner (RTL-aware: `top-2 end-2`). Same opacity treatment
as the code-block copy button: faint at rest, full on hover/focus.
Click handler reads `window.getSelection()` — if the selection is
non-empty AND `selection.containsNode(bubbleEl, true)` is true, use
selection text; otherwise use the full message text.

```tsx
function QuoteButton({ message, onQuote }: {...}) {
  return (
    <button
      onClick={() => {
        const sel = window.getSelection()
        const selText = sel && !sel.isCollapsed
          ? sel.toString().trim()
          : ''
        onQuote(message.id, selText || message.text)
      }}
      title={tr('chat:quote.button')}
      aria-label={tr('chat:quote.button')}
      className="absolute top-2 end-2 inline-flex items-center justify-center w-7 h-7 rounded-md border border-bg-3 bg-surface-1/80 text-fg-2 opacity-40 group-hover:opacity-100 focus:opacity-100 transition"
    >
      <QuoteIcon className="w-3.5 h-3.5" />
    </button>
  )
}
```

The bubble wrapper needs `relative group` for the absolute-positioned
button to anchor correctly.

### 2. Context menu item

`AssistantBubble` doesn't currently have a context menu. Wire one
through the existing `openContextMenuAt` + `ContextMenuShell` infra
(per `feedback_native_menus` memory — no `Menu.popup()`). Two items
to start: "Copy message" (existing copy behavior on the whole bubble
text) and "Reply with quote".

### 3. Composer `QuotedSnippetCard`

New component rendered above the textarea, only when
`pane.pendingQuote != null`. WhatsApp-style: small rounded card with
a left accent stripe, the snippet text (max 3 lines, ellipsis after),
and a × button to clear `pendingQuote`.

```
┌─────────────────────────────────────┐
│ │ Replying to Claude            ×  │
│ │ "First two-three lines of the    │
│ │  quoted text…"                   │
└─────────────────────────────────────┘
[textarea]                  [Send]
```

Position: right above the textarea, inside the action-row container
so it's visually attached to the input.

## Plumbing

- New `host` prop: `setPendingQuote(sessionUid, quote)` and
  `clearPendingQuote(sessionUid)`.
- AssistantBubble receives an `onQuote` callback from `ChatBubble`
  (which gets it from `PaneSurface`'s host).
- Composer reads `pane.pendingQuote` and renders `QuotedSnippetCard`.
- `fireSend` and the queue-add path both check `pendingQuote` and
  prepend the blockquote before clearing.

## i18n

`chat:quote.button` — "Quote" / "צטט"
`chat:quote.cardHeader` — "Replying to Claude" / "מגיב ל-Claude"
`chat:quote.dismiss` — "Dismiss quote" / "בטל ציטוט"
`chat:quote.truncated` — "Quote truncated to {{n}} characters" / "הציטוט קוצר ל-{{n}} תווים"

## Observability (rule 14)

```ts
console.info('[glyph quote] capture', { sessionUid, sourceMessageId, isSelection, length })
console.info('[glyph quote] dismiss', { sessionUid })
console.info('[glyph quote] applied to send', { sessionUid, quoteLength, truncated })
```

## Settings audit (rule 15)

Nothing to expose. Quote-reply is a baseline interaction — no defaults
worth toggling. (If we ever add "always quote when replying" or
"position quote inside or above textarea" later, those go in
`chat.composer.*`.)

## Memory implications (rule 11)

Skip council — this is a contained feature with confirmed UX. The
council pass would just add friction.

## Effort estimate

~180–250 lines across `App.tsx` + 2 i18n files + 1 small visual
change to `AssistantBubble`. 1–2 short PRs:

1. Data model + composer card + send-prepend (functional end to end
   via a stubbed onQuote handler).
2. Hover button + context menu (the trigger surfaces).
