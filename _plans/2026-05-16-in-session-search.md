---
project: Glyph
date: 2026-05-16
status: pending-approval
authors: Yoav, Claude (Opus 4.7)
phase: 2.6 (in-session find)
related:
  - _plans/2026-05-15-glyph-unified-ui.md
  - _plans/2026-05-16-glyph-right-sidebar-sessions.md
---

# Glyph: In-session search (Ctrl+F)

## Goal

A robust, beautiful, instantly-familiar **find inside the active session**. The user hits Ctrl+F, a slim Glyph-styled bar slides in at the top of the chat area, every match in the transcript lights up, "3 / 47" counts hits, Enter walks forward, Shift+Enter walks back, Esc closes and restores scroll position. An expandable peek dropdown beneath the bar lists every match as a result row so users can browse instead of arrow-paging.

This is the in-session sibling of the existing across-sessions search (Ctrl+K, right sidebar). Different keys, different scope, different code. They do not share UI or state.

## Non-goals

- Not searching across sessions, archive, or Claude-native sessions. Those live in the sidebar (Ctrl+K). Mixing the two scopes confuses the mental model.
- Not building a "saved searches" system. One ephemeral query, cleared on close.
- Not replacing the browser's native Ctrl+F. Tauri WebView's native find is unreliable on our markdown DOM and can't reach into our tool/diff/shell bubble structures — we own the find experience.
- Not searching message metadata (timestamps, model name, cost). If the user wants "all turns over $0.10," that's a different feature.

## Selected scope (from Q&A on 2026-05-16)

- **UI shape**: Hybrid — inline Ctrl+F bar + expandable peek dropdown listing all matches.
- **Searchable content**: user + assistant text, tool calls (name + input + output), diff bubbles (command + output), shell bubbles (command + stdout + stderr), thinking bubbles, attachment file names. **Everything visible in the transcript.**
- **Matching**: case-insensitive default with `Aa` toggle, Hebrew nikud-insensitive, whole-word toggle, regex toggle.
- **Cross-session**: active session only.

## UX (the visual + interaction)

### The bar

- Slides down from the top edge of the chat area on Ctrl+F. Anchored above [App.tsx:13894 scrollRef](src/App.tsx#L13894), inside the same flex column so the transcript shrinks to accommodate it.
- Height: ~44 px. Border-bottom 1 px `gray-200`. Background `white`. Subtle drop-shadow `shadow-sm` so it visually floats above the transcript.
- RTL layout: input on the **right** (where the user's eye starts in Hebrew), counter in the middle, controls on the **left** (arrows, toggles, close).
- Input: `dir="auto"` (per-line dir rule — input handles single-line dir automatically). Font: Heebo, 14 px. Placeholder: `חיפוש בשיחה…  (Ctrl+F)`. `spellCheck={false}`.
- Counter: `3 / 47` in `text-xs text-gray-500`. When no matches: `אין תוצאות` in `text-amber-600`. When empty query: nothing.
- Match navigation: `▲` (prev) and `▼` (next) icon buttons, gray-on-hover. Disabled when count is 0. Tooltip shows the keybind.
- Toggle pills (compact, gray when off, sky-400 when on): `Aa` (case-sensitive), `אב·` (whole-word — Hebrew-friendly icon, not the Latin `.*`), `.*` (regex), `נ` (nikud-insensitive, defaults ON). Each toggle has a `title=` tooltip in Hebrew.
- Close: `×` icon. Esc has the same effect.
- Peek chevron: `▾` to the immediate left of the counter. Click expands the peek dropdown (see below). Rotates to `▴` when open.

### The peek dropdown

- Slides open under the bar. Max height 40vh, scrollable. Same `white` card style.
- Each row: `[role badge]  [time]  [snippet with match highlighted]`. Snippet is ±40 chars around the first match in that message, with `…` ellipsis when truncated. Role badge color matches the bubble's existing accent (user = sky, assistant = gray, tool = amber, diff = green, shell = slate, thinking = violet).
- Snippet uses **per-line `detectDir`** on the displayed line (RTL rule from memory). Match highlight inside the snippet uses the same `<mark>` styles as the transcript.
- Click row → scroll the corresponding match into view AND set it as the active match (so the bar's counter updates).
- Active row gets a `bg-sky-50` background so users can see "you are here" in the dropdown.

### Inline highlights

- All matches in the transcript get wrapped with `<mark>`:
  - **Other matches**: `bg-yellow-200 text-inherit rounded-sm px-0.5`
  - **Active match** (current `N` in the counter): `bg-sky-400 text-white ring-2 ring-sky-300 rounded-sm px-0.5` — visibly louder, also pulses once when it becomes active (`animate-pulse` for 600 ms).
- When the user advances the active match, smooth-scroll the corresponding `<mark>` into view with `block: 'center'`. If the message is collapsed (e.g., a thinking bubble that defaults closed), auto-expand it first.

### Keyboard

| Key                  | Action                                                                |
| -------------------- | --------------------------------------------------------------------- |
| `Ctrl+F` / `Cmd+F`   | Open the bar. If already open, refocus + select the input.            |
| `Esc`                | Close the bar. Restore scroll position. Clear highlights.             |
| `Enter`              | Advance to next match (wrap at end with a subtle indicator).          |
| `Shift+Enter`        | Previous match (wrap at start).                                       |
| `Ctrl+G` / `Cmd+G`   | Next match without needing the input focused. (VS Code convention.)   |
| `Ctrl+Shift+G`       | Previous match.                                                       |
| `Alt+C`              | Toggle case-sensitive.                                                |
| `Alt+W`              | Toggle whole-word.                                                    |
| `Alt+R`              | Toggle regex.                                                         |
| `Alt+N`              | Toggle nikud-insensitive.                                             |

Esc inside the input does NOT propagate to App's global Esc handlers (would cancel unrelated things — same protection RightSidebar already does at [RightSidebar.tsx:609-622](src/RightSidebar.tsx#L609-L622)).

### Scroll-position restore

When the bar opens, snapshot `scrollRef.current.scrollTop`. When it closes via Esc/×, restore it. When it closes by clicking a result or pressing Enter (i.e., the user has navigated to a match), don't restore — leave them where they landed.

## Architecture

```
App.tsx
  ├── search state (per active session, ephemeral — NOT persisted)
  │     - query: string
  │     - opts: { caseSensitive, wholeWord, regex, nikudInsensitive }
  │     - matches: Match[]  // built from the active session's messages
  │     - activeIndex: number
  │     - peekOpen: boolean
  │     - savedScrollTop: number | null
  │
  ├── <FindBar />              // new component, src/FindBar.tsx
  │
  └── transcript (existing)
        bubbles receive matches scoped to their message via prop
        bubbles render <mark> wrappers around matched spans
```

State is per active session, stored in App (not in `Session` — search is a UI concern, not session data). Switching tabs clears the search. The bar is conditionally rendered when `searchOpen === true`.

**Why not a separate file for the search engine?** It will be ~150 lines. Lives next to `FindBar.tsx` as `src/searchEngine.ts` for testability and to keep `App.tsx` from growing further.

## Component breakdown

- `src/FindBar.tsx` — new. The bar + peek dropdown. Props: query, opts, matches, activeIndex, onChange, onAdvance, onClose, onJumpTo.
- `src/searchEngine.ts` — new. Pure functions:
  - `normalizeText(text, opts)` → `{ normalized, indexMap }` — strips nikud, lowercases as configured. `indexMap[normIdx] = origIdx`.
  - `compilePattern(query, opts)` → `RegExp | { error: string }` — builds the regex with proper Unicode flags, validates, returns error for invalid regex.
  - `findMatchesInSession(session, opts, pattern)` → `Match[]` — walks every message + field, returns ordered match list.
- `src/highlightRehype.ts` — new. A tiny rehype plugin that walks text nodes inside ReactMarkdown output and splits each at match boundaries, wrapping matched spans in `<mark>` elements with the right classes.
- Edits to existing bubble components (`AssistantBubble`, `UserBubble`, `ThinkingBubble`, `ToolBubble`, `NoticeBubble`, `DiffBubble`, `ShellBubble`) — accept `highlights?: HighlightSpan[]` prop and `activeMatchId?: string`. Plain-text bubbles wrap directly; markdown bubbles pass the rehype plugin to ReactMarkdown with `highlights` baked in.

## The matching engine — detail

### Search blocks

For each message, produce a list of typed search blocks:

| role        | block(s)                                                                          |
| ----------- | --------------------------------------------------------------------------------- |
| `user`      | `{ field: 'text', text: message.text }`, plus `{ field: 'attachment', text: name }` per attachment |
| `assistant` | `{ field: 'text', text: message.text }`                                           |
| `thinking`  | `{ field: 'text', text: message.text }` (gated by default-on toggle in the bar)   |
| `notice`    | `{ field: 'text', text: message.text }`                                           |
| `tool`      | `{ field: 'tool.name', text: tool.name }`, `{ field: 'tool.input', text: JSON.stringify(tool.input, null, 2) }`, `{ field: 'tool.output', text: message.text }` |
| `diff`      | `{ field: 'diff.command', text: diff.command }`, `{ field: 'diff.output', text: diff.output }` |
| `shell`     | `{ field: 'shell.command', text: shell.command }`, `{ field: 'shell.stdout', text: shell.stdout }`, `{ field: 'shell.stderr', text: shell.stderr }` |

Each block carries `{ messageId, field, text }`. The match output adds `{ ranges: [[start, end], ...] }` in **original-text indices** (after mapping back through `indexMap`).

### Normalization

```ts
function normalizeText(text: string, opts: SearchOpts): { normalized: string; indexMap: Uint32Array } {
  // Walk the original. For each char:
  //   - If nikudInsensitive and char is a Hebrew combining mark (U+0591..U+05C7), skip it (drop from normalized).
  //   - If !caseSensitive, lowercase it.
  //   - Push the resulting char(s) to normalized, push origIdx into indexMap for each emitted char.
}
```

Unicode-aware lowercase via `String.prototype.toLowerCase()` works for the writing systems we care about (Hebrew has no case, Latin is straightforward).

### Pattern compilation

```ts
function compilePattern(query: string, opts: SearchOpts): RegExp | { error: string } {
  if (!query) return { error: '' }
  let pattern = opts.regex ? query : escapeRegex(query)
  if (opts.wholeWord) {
    // \b only matches ASCII word boundaries. Use Unicode lookarounds.
    pattern = `(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`
  }
  // 'u' for Unicode, 'g' for findAll, 'i' is unused — case is handled in normalization
  // so that highlight indices map back cleanly via indexMap.
  try {
    return new RegExp(pattern, 'gu')
  } catch (err) {
    return { error: (err as Error).message }
  }
}
```

Case-insensitivity is handled in **normalization**, not in regex flags, because we need the indexMap to map matched normalized positions back to the original text. Same reason nikud is dropped in normalization.

### Finding

For each block:

```ts
const { normalized, indexMap } = normalizeText(block.text, opts)
const matches: Match[] = []
let m
while ((m = pattern.exec(normalized)) !== null) {
  const startOrig = indexMap[m.index]
  const endOrig = m.index + m[0].length < indexMap.length
    ? indexMap[m.index + m[0].length]
    : block.text.length
  matches.push({ messageId, field, start: startOrig, end: endOrig })
  // Avoid zero-length-match infinite loop on patterns like `.*` or `\b`
  if (m.index === pattern.lastIndex) pattern.lastIndex++
}
```

Matches across all blocks are concatenated in message-document-order (the order messages appear in `session.messages`) then in block-order within each message, then by `start` index within each block. That order is what the counter walks through.

### Catastrophic-backtracking guard

Regex DoS is a real concern when the user types a pattern like `(a+)+b` or `(.*)*x` against a 100 KB shell stdout. Mitigation:

1. **Soft budget per scan**: wrap the entire `findMatchesInSession` call in a wall-clock timer. If it exceeds 250 ms, abort the scan, mark `matches = []`, and show `החיפוש איטי מדי — נסה ביטוי אחר` in `text-amber-600` in the counter slot.
2. **Per-block budget**: time each `pattern.exec` loop. If one block exceeds 100 ms, abort that block specifically and continue with the next.
3. **Match cap**: if total matches exceeds 10,000, stop and show `יותר מ‑10,000 תוצאות — צמצם את החיפוש`.
4. **Debounce**: 80 ms debounce on the input. Single keystrokes don't kick off a scan; pausing for 80 ms does. `requestIdleCallback` for the actual scan in modern browsers; fallback to `setTimeout(..., 0)`.

These are belt-and-suspenders — most queries finish in <5 ms, but the budgets ensure a worst-case query can't freeze the UI.

## Highlight rendering — detail

### Plain-text bubbles (Thinking, Notice, Tool name, Diff command, Shell command/stdout/stderr, attachment names)

These render via direct text rendering (no markdown). Replace plain text with a `<HighlightedText text={text} ranges={ranges} activeRange={activeRangeOrNull} />` component:

```tsx
function HighlightedText({ text, ranges, activeRange }: HighlightedTextProps) {
  if (ranges.length === 0) return <>{text}</>
  const parts: ReactNode[] = []
  let cursor = 0
  for (const r of ranges) {
    if (cursor < r.start) parts.push(text.slice(cursor, r.start))
    const isActive = activeRange && activeRange.start === r.start && activeRange.end === r.end
    parts.push(
      <mark
        key={r.start}
        data-match-index={r.globalIndex}
        className={isActive ? ACTIVE_MARK_CLASSES : OTHER_MARK_CLASSES}
      >
        {text.slice(r.start, r.end)}
      </mark>
    )
    cursor = r.end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}
```

For multi-line plain text (Thinking, Shell output), this is applied per-line so the per-line `detectDir` wrapping is preserved (memory rule).

### Markdown bubbles (Assistant, User)

ReactMarkdown takes `rehypePlugins` and a `components` map. We add a custom rehype plugin that walks text nodes and replaces them with sequences containing `<mark>` elements at match positions. This survives ALL markdown structure (bold inside a match, code inside a match, list item with match) because we operate on leaf text nodes only.

```ts
// src/highlightRehype.ts
import { visit } from 'unist-util-visit'

export function rehypeHighlightMatches(opts: { matchesByMessage: Map<string, Match[]>; messageId: string; activeMatchId: string }) {
  return (tree: HastRoot) => {
    const matches = opts.matchesByMessage.get(opts.messageId) ?? []
    if (matches.length === 0) return
    visit(tree, 'text', (node, index, parent) => {
      // For each text node, find matches that fall within its substring.
      // The tricky part: we need the text node's offset within the full message.text.
      // We track a running offset via a stateful visitor wrapper.
      // Walk matches, split node.value at match boundaries, replace with sequence of text + element nodes.
    })
  }
}
```

The "running offset" problem is the genuinely hard part. Approach: pre-render the markdown to a tree, then walk it depth-first counting characters until we hit each match's start, splitting nodes as needed. Off-the-shelf libraries exist — `rehype-highlight-words` and `mark.js` for plain DOM. For Glyph we'll write a small bespoke version (~80 lines) so we have full control over class names and `data-match-index`.

### Active-match identification

Each `<mark>` gets `data-match-index={globalIndex}`. Scrolling to the active match: `document.querySelector('[data-match-index="' + activeIndex + '"]').scrollIntoView({ block: 'center', behavior: 'smooth' })`. The bubble's container also has `data-message-id` for the dropdown's row-click jump.

### Re-render cost

Worry: every keystroke re-renders every bubble with new highlight props. Mitigation:

- Debounce 80 ms before re-computing matches.
- Memoize bubble components with `React.memo` keyed on `(message.id, highlightsForThisMessage, activeMatchIdInThisMessage)`. Most bubbles get the empty-highlights prop and never re-render.
- The match Map is keyed by `messageId` so passing `highlightsByMessage.get(message.id)` to a bubble that has no matches returns `undefined` and the memo skips re-render.

## Security & safety (rule 13)

- **Regex DoS**: addressed via the three-tier guard above (per-scan budget, per-block budget, match cap, plus debounce).
- **No PII in logs**: the namespaced `console.info` calls log query **length** (`{ len: query.length }`), match counts, and timings — never the query text itself. Yoav has dropped sensitive content into chats before; the find query string can contain anything, so we treat it as PII.
- **No persistence**: the query and matches live only in component state. Closing the bar clears them. App restarts wipe them. No write to settings or anywhere on disk. (Memorability would tempt us to save last-query — explicitly rejected here.)
- **DOM injection**: `<mark>` is rendered via React's text children — no `dangerouslySetInnerHTML`. Regex patterns are compiled with `new RegExp(pattern, 'gu')` from user input but are only USED for matching strings, never injected anywhere as HTML.
- **Performance as safety**: a UI freeze on a malformed regex would feel like a crash. The 250 ms scan budget is a safety mechanism, not just a perf nicety.

## Observability (rule 14)

Every step emits a namespaced `console.info`. Namespace: `[glyph find]`.

| Event                              | Log                                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| Open via Ctrl+F                    | `[glyph find] open { sessionUid, messageCount }`                                               |
| Query changed (post-debounce)      | `[glyph find] query changed { len, opts }`                                                     |
| Scan started                       | `[glyph find] scan start { blocks, opts }`                                                     |
| Scan completed                     | `[glyph find] scan done { matchCount, durationMs }`                                            |
| Scan aborted (budget exceeded)     | `[glyph find] scan aborted { reason, durationMs }`                                             |
| Regex compile error                | `[glyph find] regex invalid { error }` (error text only, NOT the query)                        |
| Active match changed               | `[glyph find] active { index, total, messageId, field }`                                       |
| Peek toggle                        | `[glyph find] peek { open }`                                                                   |
| Jump from peek                     | `[glyph find] peek jump { index }`                                                             |
| Close                              | `[glyph find] close { hadResults, restoredScrollTop }`                                         |
| Toggle change                      | `[glyph find] toggle { name, value }`                                                          |
| Scroll-into-view                   | `[glyph find] scroll { index, target: 'data-match-index="N"' }`                                |

Mirror nothing on the Rust side — this is pure front-end work.

## Lazy-user walkthrough (rule 10)

A new user opens a session with 800 messages in it. They want to find "the bash command I ran earlier with `tar`":

1. They press **Ctrl+F**. The bar slides in from the top of the chat. Input is focused, placeholder reads `חיפוש בשיחה…  (Ctrl+F)`.
2. They type `tar`. After 80 ms of pause, the transcript lights up with yellow highlights in the bubbles that contain "tar". The counter shows `1 / 6`.
3. The very first match auto-becomes active (sky-blue, pulses once) and the transcript scrolls so it's centered. They see it.
4. It's not the one they want. They press **Enter**. Counter ticks to `2 / 6`. Transcript scrolls to the next one.
5. They want to see all six at a glance. They click the `▾` chevron. The peek dropdown drops down showing six rows: `[shell] 14:23  …extracted via tar -xzf bundle.tar.gz…`. They scan them, see the one they need at row 4, click it. The transcript scrolls there, the counter updates to `4 / 6`, the dropdown row gets a sky-50 background showing where they are.
6. Done. They hit **Esc**. The bar slides up and disappears. Highlights vanish. They're left scrolled at the message they jumped to (no restore because they navigated).

If they had hit Esc immediately after opening with no query typed, the bar closes and the transcript returns to its original scroll position.

## What gets edited and what gets created

**Created**:

- `src/FindBar.tsx`
- `src/searchEngine.ts`
- `src/highlightRehype.ts`

**Edited** (each gets a `highlights?:` prop wired):

- `src/App.tsx` — add search state, Ctrl+F global handler, render `<FindBar>` above scrollRef, pass `highlightsByMessage` + `activeMatch` through to bubbles, expand a collapsed bubble when activating a match inside it.
- `AssistantBubble`, `UserBubble`, `NoticeBubble`, `ThinkingBubble`, `ToolBubble`, `DiffBubble`, `ShellBubble` — all in `App.tsx` today. Accept `highlights` + `activeMatchId`, plumb them into the right rendering path (markdown bubbles → rehype plugin; plain bubbles → `<HighlightedText>`).

**Not touched**:

- `RightSidebar.tsx` (the Ctrl+K across-sessions search). Different feature, different state, no interaction.
- Any Rust code.

## Performance targets

- First-keystroke-to-highlights latency: < 150 ms on a session with 500 messages totaling 200 KB of text.
- Per-keystroke re-scan: < 50 ms typical, < 250 ms worst-case (then guard fires).
- Re-render: bubbles with no matches must not re-render on each keystroke (memo skip).
- No virtualization for v1. If a session has 10,000+ messages and find feels slow, we revisit.

## Open items

1. **Should thinking-bubble matches expand the bubble?** Thinking is collapsed by default. If the user matches text inside a collapsed thinking, the highlight is invisible until they expand. Two options: (a) auto-expand any thinking bubble that contains a match; (b) keep it collapsed but show a small badge `+3` near the disclosure caret. I lean (b) — auto-expand pollutes the UI when there are many thinking bubbles. **Need Yoav's call.**
2. **Should regex mode disable nikud-insensitivity?** A regex like `[א-ת]+` against a nikud-stripped string behaves differently than against the original. Probably ok to keep both on simultaneously since the user opted in, but it's a footgun. Default: keep both independent, document the interaction.
3. **`Aa` toggle in Hebrew has no effect.** Hebrew has no case. Should we visually disable it when the query is all-Hebrew? Probably no — over-cleverness, and queries can mix scripts. Keep it always enabled.
4. **Future: jump-by-role filter.** A toggle row for `[user] [assistant] [tool] [diff] [shell] [thinking]` that filters which bubbles get searched. Not in v1 to avoid bar bloat; can be added behind the peek chevron later.

## Definition of done

A pull-request that ships this feature is done when:

- Ctrl+F opens the bar, Esc closes it with scroll-position restore.
- Typing any query with at least one match shows highlights and a `N / M` counter, with the first match active and scrolled into view.
- Enter advances, Shift+Enter retreats, both wrap.
- The peek dropdown opens via chevron AND clicking a row jumps to that match.
- All four toggles (`Aa`, whole-word, regex, nikud) work and visibly change the result set.
- Invalid regex shows a soft error inline without freezing the UI.
- A pasted 100 KB regex DoS pattern (`(a+)+b` against shell stdout) does NOT freeze the UI — the guard fires within 250 ms with a clear amber message.
- Hebrew query `שלום` finds `שָׁלוֹם` with nikud toggle on, and only `שלום` with it off.
- Switching tabs clears the search state.
- The right sidebar Ctrl+K search still works unchanged.
- Every step in the Observability table above emits its `[glyph find] ...` log.
- No console errors, no React warnings, no layout shift in the chat when the bar opens/closes.
- Tested manually in both Hebrew RTL and English LTR sessions.

## Estimated scope

- `searchEngine.ts`: ~150 lines.
- `highlightRehype.ts`: ~80 lines.
- `FindBar.tsx`: ~250 lines.
- App.tsx edits: ~120 lines added (state, handler, render, plumbing through ~7 bubble components).
- Bubble edits: ~10–20 lines each.

Total: ~700 lines of new code, ~150 lines of edits. One sitting if uninterrupted; two if we hit the rehype offset-tracking edge cases (likely).

## Decision log

1. **Ctrl+F, not Ctrl+K.** Ctrl+K is taken by sidebar across-sessions search. Different scope = different key. Ctrl+F is universal.
2. **Hybrid UI** over bar-only or panel-only. Sequential navigation handles the common case; the peek list handles "show me all of them" without a second feature. Costs one chevron and ~80 lines of code.
3. **Case-insensitivity in normalization, not in regex flags**, because we need the index map to translate highlight positions back to the original text.
4. **Per-block scan budgets** instead of a hard regex linter. Less brittle: catches actual slowness, not theoretical-bad-pattern shapes.
5. **No persistence.** Search is a transient UI mode, not session data.
6. **Custom rehype plugin** over a third-party highlighter. Glyph already has bubble-specific styling, the third-party libs all assume vanilla DOM, and the plugin is small enough to own.
7. **Memoize bubbles instead of virtualizing.** v1 doesn't need virtualization; memo with empty-highlight skip handles the common case where 90% of bubbles have zero matches.
