# Bubble text selection — permanent fix

Date: 2026-05-26
Status: shipped (in-flight, on top of the existing working-tree
hide-bubbles / quote-reply / etc. changes — committed once you
review and approve).

## The complaint

Yoav, repeatedly, across sessions: "I cannot highlight a text in
Claude's response bubbles and copy it. Every time I try the highlight
disappears, or it highlights things I don't want." Two prior commits
fixed it (`7e34df7`, `e47bf05`) — the bug came back each time a new
feature added a callback prop to the bubble.

## Why it kept regressing

Every prior fix was at the WRONG layer. The pattern:

1. `AssistantBubble` is wrapped in `React.memo` with default shallow
   compare.
2. The chat-list `.map()` site in `PaneSurface` builds a `ChatBubble`
   per message. Each new feature adds a new callback prop
   (`onQuote`, `onContextMenu`, `onHide`, …).
3. If the prop is wired as an inline arrow at the call site, its
   identity is fresh every parent render. `memo`'s shallow compare
   sees a "different" prop and bails out.
4. `AssistantBubble` re-renders → `ReactMarkdown` re-parses the
   message text → reconciles a fresh hast tree onto the DOM. In
   WebView2, text-node reconciliation that touches the ancestor
   chain of a live selection collapses or warps the range.
5. The user sees the highlight flicker and die.

The historical fix was: at every new regression, wrap that one new
inline arrow in `useCallback`. Per-prop discipline. Fragile —
fragile by construction. The very next PR to add a bubble callback
re-broke it.

This time it was `onHide` from the hide-bubbles feature:
```tsx
// src/App.tsx — chat-list .map(), before this PR
onHide={
  m.role === 'user' || m.role === 'assistant'
    ? (id) => host.handleHideMessage(pane.uid, id)   // ← inline
    : undefined
}
```

## The permanent fix

Two layers, so the next PR can't bring it back:

### Layer 1: structural — split AssistantBubble

`AssistantBubble` is now a **frame**: the box, the hover buttons,
the context-menu wiring, the cost line. It receives all the callback
props. It is allowed to re-render whenever those callbacks' identities
change.

`AssistantMarkdownBody` (new) is the **only** component whose DOM
contains the markdown text the user selects. It is memoized strictly
on content props:

```tsx
const AssistantMarkdownBody = memo(
  AssistantMarkdownBodyImpl,
  (prev, next) =>
    prev.text === next.text &&
    prev.messageId === next.messageId &&
    prev.findRegex === next.findRegex &&
    prev.findOpts === next.findOpts &&
    prev.findActiveLocalIndex === next.findActiveLocalIndex,
)
```

**Callback churn now cannot reach the markdown subtree.** If any
future PR adds a new callback prop to the bubble and forgets to
stabilize it, the frame re-renders harmlessly while the markdown
DOM stays untouched. Selection is structurally protected.

The contract is documented in a block comment above the component
body so future contributors see it. The rule: never take a callback
prop into `AssistantMarkdownBody`.

### Layer 2: convention — stabilize onHide too

Even though Layer 1 makes Layer 2 unnecessary for selection, it
matches the existing pattern (`stableOnQuote`,
`stableOnAssistantContextMenu`, `stableOnUserContextMenu`) and
saves the cost of the frame re-rendering on every ambient parent
render. Added `stableOnHide` in `PaneSurface` and used it at the
`.map()` site.

### Bonus UX fixes (the "highlights things I don't want" part)

The "Hide" and "Quote" hover buttons used to swallow mousedown
events in the top-right corner of the bubble even when invisible
(`opacity-0`). Their `aria-label` strings also sneaked into copied
text when the user dragged a selection across them. The cost line
("$0.0123") got grabbed by a select-all too.

Fix: added `select-none pointer-events-none
group-hover:pointer-events-auto focus:pointer-events-auto` to both
hover buttons, and `select-none` to the cost line. Buttons stay
clickable on hover/focus; they no longer interfere with selection.

## Observability

Per rule 14, the body re-render is logged:
```js
console.info('[chat bubble body render]', { messageId, len })
```
If selection regresses again, this log being silent during a
selection drag proves the architectural fix is holding; if it fires
during a drag, the regression is local to the body's content props,
which is much narrower to debug than "anything in the bubble tree."

## Settings audit

No new user-facing knobs needed. The selection-preservation
behavior is invariant; nobody wants a "let my selection break"
toggle.

## Security audit

None — this is a UI rendering structure change. No new attack
surface.

## What was rejected, and why

- **Custom shallow comparator on the outer `AssistantBubble` memo
  that ignores callback identity.** Tempting but fragile: it would
  silently mask the per-prop regression without preventing the
  underlying re-render of ReactMarkdown. Worse, it would diverge
  from default React memo semantics for one specific component,
  which is a footgun for readers.
- **Hoist callbacks to module scope using closures over refs.**
  Possible but ugly — would require a ref bag at App level. The
  per-prop `stableOn*` pattern is the established convention; no
  reason to introduce a second one.
- **Skip Layer 2 entirely and rely on Layer 1.** Architecturally
  correct (selection is preserved either way) but breaks consistency
  with the existing `stable*` pattern. Kept Layer 2 for symmetry
  and to save frame re-render work.

## Files touched

- `src/App.tsx`
  - New `AssistantMarkdownBodyImpl` + `AssistantMarkdownBody` (memo'd) at the bubble component cluster.
  - `AssistantBubbleImpl` now delegates the markdown subtree to `AssistantMarkdownBody`; keeps frame chrome inline.
  - Hide / Quote hover buttons: added `select-none pointer-events-none group-hover:pointer-events-auto focus:pointer-events-auto`.
  - Cost line: added `select-none`.
  - `PaneSurface`: new `stableOnHide` useCallback.
  - Chat-list `.map()` site: `onHide={... stableOnHide ...}` replaces inline arrow.
