---
name: Chat list virtualization to fix cumulative WebView2 OOM
description: Replace the unbounded `for (const m of pane.messages)` render at App.tsx:16431 with react-virtuoso so only ~visible bubbles mount, eliminating the "after a while" Out of Memory crash from accumulated React fibers + DOM nodes across long sessions and many tabs
status: approved
created: 2026-05-30
---

# Chat list virtualization (cumulative WebView2 OOM fix)

## Problem

Glyph's WebView2 renderer crashes with the `Out of Memory` Hebrew error screen after hours of daily use. Per-stream burst OOM was fixed May 28 by the rAF delta throttle at [src/App.tsx:21391-21425](../src/App.tsx#L21391-L21425). What remains is the cumulative class: long single tabs (200+ messages) and many open tabs (5+ at ~100 each) push the V8 heap and DOM size past WebView2's ceiling.

Root cause is at [src/App.tsx:16431](../src/App.tsx#L16431): the chat IIFE walks `for (const m of pane.messages)` and pushes a `<ChatBubble>` per message. There is **zero virtualization** (verified: react-window, react-virtuoso, @tanstack/react-virtual are absent from package.json). Every bubble in the active pane is a live fiber and live DOM nodes; every bubble runs ReactMarkdown with remarkGfm + the custom remarkLinkifyFilePaths plugin + rehype highlight + per-line `dir` splitting. A 200-message session with code blocks and tool outputs is a very fat tree, and React 19's commit phase walks it every state tick.

Yoav picked option A (virtualize) over rolling-cap-with-archive (B) and idle-tab-eviction (C). The council pushed back hard with "profile first" and listed retention vectors that virtualization alone wouldn't fix (rehype-highlight grammar caches, blob URLs without revoke, ResizeObserver leaks, etc.). Yoav explicitly overrode the council — ship A.

## Goal

Cut DOM and React-fiber footprint of the chat list from O(messages) to O(viewport) so the renderer stops OOMing on extended use, without regressing find-bar navigation, jump-to-bottom, auto-scroll-on-new-message, drag-edge selection autoscroll, gap-pill restore, live-pill jump, day dividers, or the streaming ghost bubble.

Success criteria:
- A 500-message session does not OOM the renderer across an 8-hour day.
- DevTools "Elements" tab shows ~window-size bubbles in the tree, not all messages.
- All scrolling behaviors preserved: at-bottom follow on new messages, sticky-at-top scroll position when reading history, `[data-message-id]` programmatic jump from gap-pill and live-pill, find-bar match navigation, the drag-edge autoscroll hook at [src/App.tsx:22101](../src/App.tsx#L22101).
- Streaming ghost bubble + ChatThinkingBubble + per-pane error surface remain anchored at the bottom of the list and don't fight with follow-output.
- No new dependencies beyond `react-virtuoso` (MIT, free, ~30 KB gzipped).

## Constraints

- One library: **react-virtuoso 4.x** (the free MIT OSS one — not the paid `@virtuoso.dev/message-list`).
- React 19 compatible. Virtuoso v4 supports React 18+ and StrictMode; we verify on install.
- Touches `src/App.tsx` only on the JSX side. The IIFE at [16353-16508](../src/App.tsx#L16353-L16508) and the surrounding wrapper at [16141-16555](../src/App.tsx#L16141-L16555) are the replacement surface.
- `scrollRef` (created at [18577](../src/App.tsx#L18577)) is consumed by:
  - the scroll container itself at [16142](../src/App.tsx#L16142),
  - jump-to-bottom button at [16569](../src/App.tsx#L16569),
  - auto-scroll-on-new-message effect at [22082](../src/App.tsx#L22082),
  - drag-edge selection autoscroll hook at [22101](../src/App.tsx#L22101).
  All four migrate. Drag-edge needs the underlying scroller DOM node — Virtuoso exposes it via the `scrollerRef` callback, so we point `scrollRef.current` at it and that hook keeps working untouched.
- `[data-message-id]` lookups (gap-pill at [16415](../src/App.tsx#L16415), live-pill at [16796](../src/App.tsx#L16796)) must still resolve. They will — Virtuoso renders the bubble's DOM with our attributes intact — but the target may be unmounted off-screen. We rebuild a `Map<msgId, index>` per render and use `virtuosoRef.current?.scrollToIndex({ index, align: 'center' })` first, then on the next rAF fall back to the existing `document.querySelector` + `scrollIntoView` for the highlight pulse.
- Day dividers at [16450-16458](../src/App.tsx#L16450-L16458) and HiddenGapPills at [16397-16428](../src/App.tsx#L16397-L16428) become first-class items in the flat data array (not siblings). The IIFE that builds them moves into a pure helper, `buildChatItems(pane, hiddenIds, tsResolved)`, that returns a discriminated-union array.
- Streaming ghost bubble + ChatThinkingBubble + per-pane error surface move into Virtuoso's `components.Footer` slot so they live at the bottom and follow-output treats them as part of the tail.
- Empty-state ("no messages yet") and the auto-bind GitHub pill at [16174-16352](../src/App.tsx#L16174-L16352) stay above the Virtuoso (they render only when `pane.messages.length === 0`).
- Multi-pane (split view): each pane's `MainPaneContents` runs the same IIFE today; with virtualization, each pane gets its own `<Virtuoso>` instance and its own `virtuosoRef` keyed by pane id. No cross-pane state sharing.

## Approach

### Library and version

`npm install react-virtuoso@^4` — MIT, free, 198 code snippets and Source Reputation High on Context7 ([/petyosi/react-virtuoso](https://context7.com/petyosi/react-virtuoso)). React 19 compat verified on install (pin to latest 4.x).

### Data model

Replace the IIFE with a pure helper:

```ts
type ChatItem =
  | { kind: 'day'; key: string; ts: number }
  | { kind: 'gap'; key: string; ids: string[] }
  | { kind: 'bubble'; key: string; message: Message }

function buildChatItems(
  messages: Message[],
  hiddenIds: ReadonlySet<string>,
  showGapPill: boolean,
  dayDividersOn: boolean,
): ChatItem[]
```

Pure, memoizable, unit-testable. The current branching (gap run flush + day-divider injection + bubble emit) translates one-for-one into items pushed into the array. `key` is stable (`msg.id`, `day-${msg.id}`, `gap-${firstId}-${lastId}`) so Virtuoso's `computeItemKey` is happy.

Memoize: `const items = useMemo(() => buildChatItems(...), [pane.messages, hiddenIds, showGapPill, dayDividersOn])`.

### Render

```tsx
<Virtuoso<ChatItem>
  ref={virtuosoRef}
  data={items}
  computeItemKey={(_, item) => item.key}
  itemContent={(_, item) => renderChatItem(item, host, pane)}
  followOutput={(isAtBottom) => isAtBottom && 'smooth'}
  atBottomStateChange={(atBottom) => host.setIsScrolledUp(!atBottom)}
  initialTopMostItemIndex={items.length - 1}
  increaseViewportBy={{ top: 800, bottom: 400 }}
  scrollerRef={(el) => {
    if (el instanceof HTMLElement) host.scrollRef.current = el as HTMLDivElement
  }}
  components={{
    Footer: () => (
      <ChatTailFooter pane={pane} hostTr={hostTr} />
    ),
  }}
  className="glyph-chat-list"
  style={{ height: '100%' }}
/>
```

`renderChatItem` is the small switch over the union: returns `<DayDivider />`, `<HiddenGapPill />`, or the `<ChatBubble ... />` that the current IIFE produces (same props, same memo comparator).

`ChatTailFooter` holds the streaming ghost bubble + ChatThinkingBubble + per-pane error surface that currently sit after the message list at [16515-16554](../src/App.tsx#L16515-L16554). Moving them into `Footer` keeps `followOutput` happy — when the footer's intrinsic size changes (text streams in), Virtuoso's at-bottom detection accounts for it.

### Scroll wiring migration

| Today | After |
| --- | --- |
| `<div ref={scrollRef} onScroll={...}>` at [16142](../src/App.tsx#L16142) | `scrollerRef={(el) => scrollRef.current = el}` on Virtuoso (Virtuoso owns onScroll internally) |
| jump-to-bottom at [16569](../src/App.tsx#L16569) does `scrollRef.scrollTo({ top: scrollHeight })` | `virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'smooth' })` |
| auto-scroll on `messages.length` at [22082](../src/App.tsx#L22082) | Delete the effect — `followOutput={(isAtBottom) => isAtBottom && 'smooth'}` does it |
| at-bottom detection in `onScroll` at [16148](../src/App.tsx#L16148) | `atBottomStateChange` prop — same `isScrolledUp` state, single source of truth |
| drag-edge autoscroll at [22101](../src/App.tsx#L22101) reads `scrollRef.current` | Works untouched — `scrollerRef` populates the same ref with the underlying div |
| gap-pill restore at [16415](../src/App.tsx#L16415) `querySelector + scrollIntoView` | Lookup `msgIdToIndex.get(firstRestoredId)`, call `virtuosoRef.current?.scrollToIndex({ index, align: 'center', behavior: 'smooth' })`, then on next rAF run the existing querySelector path for the highlight pulse (no-op if the bubble's already in view) |
| live-pill jump at [16796](../src/App.tsx#L16796) | Same pattern as gap-pill: index lookup, scrollToIndex, then querySelector for the highlight pulse |
| find-bar scroll-to-match (find-bar logic) | Same pattern — convert match.messageId → index → scrollToIndex |

`msgIdToIndex` is rebuilt next to `items`:
```ts
const msgIdToIndex = useMemo(() => {
  const m = new Map<string, number>()
  items.forEach((it, i) => { if (it.kind === 'bubble') m.set(it.message.id, i) })
  return m
}, [items])
```

Both `virtuosoRef` and `msgIdToIndex` go on the `host` object so child surfaces (find-bar, live-pill, gap-pill restore) can call into them.

### Multi-pane (split view)

Each pane's chat list is rendered inside `MainPaneContents`, so each pane already has its own scope. Move `virtuosoRef` and `msgIdToIndex` inside that component so they're per-pane. No state sharing.

## Alternatives considered and rejected

**Plain `content-visibility: auto` + `contain-intrinsic-size`.** Cheap CSS-only optimization. Helps paint cost, doesn't reduce the JS heap or fiber tree size at all — every ChatBubble still mounts, ReactMarkdown still runs, mdast trees still exist. Wouldn't fix the actual OOM.

**`react-window` / `@tanstack/react-virtual`.** Either makes us write the sticky-bottom + follow-output + prepend-on-scroll-up scroll behavior by hand. Virtuoso ships all three as first-class props. The added work has no upside for this use case.

**`@virtuoso.dev/message-list` (the paid VirtuosoMessageList).** Requires a license key and a recurring payment per rule 8. The free `Virtuoso` covers our requirements. Reject.

**Profile first (the council's pick).** Yoav explicitly overrode. Rationale: the diagnostic signal is strong (zero virtualization + hundreds of fat markdown trees + visible OOM under exactly the predicted load pattern), the fix is reversible, and one day of profiling delays a fix that affects daily use. If virtualization ships and the OOM persists, the residual is necessarily one of the council's named retention vectors (listener leak, blob URL, grammar cache) — but those are also easier to isolate against a smaller surface.

**Option B (rolling cap + on-disk archive) or C (idle-tab eviction).** Out of scope for this plan. Revisit only if A alone doesn't close the OOM after a week of dogfooding.

## Settings audit (rule 15)

Does the user want to control this? **No new settings.** Virtualization is invisible when working. The two knobs Virtuoso offers (`increaseViewportBy`, `defaultItemHeight`) tune render distance and unmeasured-item height; surfacing them would just be a footgun. Hardcode reasonable defaults (`increaseViewportBy={{ top: 800, bottom: 400 }}` keeps off-screen-but-near bubbles mounted so selection survives mild scrolling).

The existing `chat.density` setting (density gap CSS variable) still works — Virtuoso passes children through without touching styles.

If we ever want a debug "disable virtualization" escape hatch for diagnosing a Virtuoso regression, gate it behind a Settings → Advanced toggle then. Don't add it now.

## Security (rule 13)

Trivial. Virtuoso renders the same children we render today; no new attack surface, no new IPC, no new persistence, no input parsing. The library is MIT, widely deployed, audited. Pin to a specific minor at install (`react-virtuoso@^4.x.y` resolved at install time) so we control upgrades.

## Observability (rule 14)

Existing logs preserved. New ones:

- `[glyph chat virtual] mount` `{ paneUid, items, msgCount }` once per pane mount of `<Virtuoso>`.
- `[glyph chat virtual] scrollToIndex` `{ paneUid, source, msgId, index, found }` for every `scrollToIndex` call (`source` ∈ `'gap-pill' | 'live-pill' | 'find-bar' | 'jump-to-bottom'`).
- `[glyph chat virtual] follow-output` `{ paneUid, wasAtBottom, action }` once per follow-output decision (`action` ∈ `'smooth' | false`).
- `[glyph chat virtual] at-bottom-state` `{ paneUid, atBottom }` on each toggle. Skip the per-pixel chatter — this fires once when state flips.

`scrollRef.current` is still populated via `scrollerRef` so any drag-edge log lines from [22101](../src/App.tsx#L22101) keep working.

## Testing (rule 18)

The project has no JS test framework today (only `tsc -b` + `eslint` + `cargo test`). Flagged. Within those constraints:

- **Unit-testable extraction.** `buildChatItems(messages, hiddenIds, showGapPill, dayDividersOn)` is pure. Add a TypeScript-only sanity-check by exercising it from a `.ts` smoke (no runner needed — `tsc -b` catches type errors; logic correctness validated by hand-derived fixtures inside the IIFE replacement).
- **`tsc -b` must stay green.** New props on Virtuoso, the `VirtuosoHandle` ref type, the `ChatItem` union, and the `Footer` component all type-check at build.
- **`npm run lint` must stay green.** No new ESLint suppressions.
- **Manual QA in `npm run tauri dev`** against the QA checklist below — the chat UI cannot be unit-tested against react-virtuoso's measured-height logic without spinning up a headless browser, which is out of scope.

If we want a JS test framework later (vitest + testing-library), that's a separate plan. Flagging per rule 18 but not blocking this fix.

## QA plan (rule 6)

Golden path:
- [ ] Empty session: empty-state and auto-bind pill render where they used to. No Virtuoso content.
- [ ] Short session (5 messages): all bubbles render, no clipping at top/bottom, scroll position correct.
- [ ] Long session (200+ messages): only ~window-size bubbles in the DOM (verify via DevTools), smooth scroll, follow-output engages when at bottom.
- [ ] Streaming reply: ghost bubble appears inside Footer; auto-scrolls if at bottom; doesn't yank if scrolled up. Canonical message replaces ghost cleanly when `sdk:assistant` lands.
- [ ] ChatThinkingBubble appears in Footer when streaming with no visible activity.
- [ ] Per-pane error surface renders inside Footer.

Scroll interactions:
- [ ] Auto-scroll on new message: at bottom → follows. Scrolled up → does NOT follow.
- [ ] Jump-to-bottom pill: appears when scrolled up, disappears at bottom, click scrolls to bottom smoothly.
- [ ] Drag-edge text selection autoscroll: drag at top/bottom edges scrolls in the right direction, no regression vs today.
- [ ] Find-bar navigation: typing a query highlights matches; ↑/↓ jumps between them across pages; match scrolls into view + highlight pulses.
- [ ] Live-pill click: scrolls to source bubble even if it's off-screen; highlight pulses.
- [ ] Gap-pill restore: clicking "N hidden — Show" restores the run, scrolls first restored bubble into view, highlight pulses.

Edge cases:
- [ ] Tab switch mid-stream: Virtuoso unmounts/remounts; new pane shows correct messages; original pane keeps streaming on backend; switch back, ghost bubble + scroll position restored (Virtuoso's `initialTopMostItemIndex` keys this).
- [ ] Split-pane (two `<Virtuoso>` instances): only the focused pane gets the live-activity pill; each pane scrolls independently.
- [ ] Day dividers across long-span sessions: pills appear at every day boundary; first-bubble divider still renders.
- [ ] Hidden runs: gap pills render in correct positions; multi-run sessions show multiple gap pills.
- [ ] Hebrew RTL bubbles: per-line `dir` detection inside ChatBubble untouched; Virtuoso doesn't override `dir`.
- [ ] Tool result with very large output (50+ KB markdown): single bubble renders, doesn't blow measurement, Virtuoso re-measures when content streams in.

Regressions:
- [ ] AskUserQuestion card mid-stream: card mounts, doesn't get hidden by follow-output, submit still works.
- [ ] Permission cards (MCP bridge): same as AskUserQuestion.
- [ ] Composer streaming pill, tab dot, queue chip, shell-queue chip — all driven by `pane.isStreaming` and `pane.messages`, untouched.
- [ ] Quote-reply: hover Quote button on a virtualized bubble still works (the button lives inside ChatBubble's hover surface).
- [ ] Memory: `msedgewebview2.exe` heap should plateau, not grow linearly with messages.

## Files touched

- `package.json` — add `react-virtuoso@^4`.
- `src/App.tsx` — extract `buildChatItems` helper, replace the IIFE at [16353-16508](../src/App.tsx#L16353-L16508) with `<Virtuoso>`, move tail elements into a `ChatTailFooter` component near where `MainPaneContents` lives, migrate `scrollRef` to `scrollerRef`, swap the auto-scroll-on-new-message effect for `followOutput`, swap the `onScroll` at-bottom detection for `atBottomStateChange`, plumb `virtuosoRef` + `msgIdToIndex` through `host` so gap-pill, live-pill, and find-bar can call `scrollToIndex`.

No backend changes. No new IPC. No new Tauri commands. No new types exposed.

## Future work (out of scope)

- Idle-tab transcript eviction (Option C) — if dogfooding shows multi-tab heap is still the limit after A.
- Rolling messages cap + on-disk archive (Option B) — defer as "session history search."
- A vitest + testing-library setup (rule 18 framework gap) — separate plan.
- The retention-vector audit the council requested (rehype-highlight cache, blob URL revoke, ResizeObserver leaks on unmounted bubbles) — separate plan, run only if A doesn't close the OOM.
