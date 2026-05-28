# RTL Mixed-Content Fix (Hebrew + English)

Date: 2026-05-28
Status: Approved (Option C — Hybrid)

## Problem

A Hebrew markdown summary rendered in MarkdownReader showed mixed Hebrew/English content with broken visual flow:
- Tables forced LTR cell order regardless of content
- Hebrew table cells rendered left-aligned with LTR text-align
- English file paths in mixed cells visually drifted

Screenshot user reported: `סיכום` heading correct (block-level `detectDir` works), but the table below it and the surrounding sentence with `_plans/...md` were visually broken.

## Root cause (verified)

Two markdown renderers (`src/App.tsx` and `src/components/MarkdownReader.tsx`) hardcode `<table dir="ltr">` with no per-cell handling. Three other surfaces hardcode `dir="rtl"` or inherit LTR when they should auto-detect from content.

The project's existing per-block `detectDir` pattern (Hebrew-bias: any RTL char in line → RTL) is correct for `<p>`/`<h1>`/`<li>`/`<blockquote>` but was never applied to tables, table cells, the pending bubble label, the FindBar peek badge, or the workspace rename input.

## Audit findings (file:line)

Broken:
1. `src/components/MarkdownReader.tsx:386` — `<table dir="ltr">` hardcoded
2. `src/components/MarkdownReader.tsx:391` — `<th>` has `text-left` hardcoded, no `dir`
3. `src/components/MarkdownReader.tsx:396` — `<td>` no `dir`
4. `src/App.tsx:4622` — `<table dir="ltr">` hardcoded (assistant message)
5. `src/App.tsx:4627` — `<th>` `text-left` hardcoded
6. `src/App.tsx:4632` — `<td>` no `dir`
7. `src/App.tsx:4126` — pending bubble label `dir="rtl"` hardcoded
8. `src/FindBar.tsx:412` — peek badge `dir="rtl"` hardcoded
9. `src/App.tsx:10889` — workspace rename input has no `dir`, inherits LTR from header parent

Not broken (verified, but documented to avoid future regression):
- All `<code dir="ltr">` and `<a dir="ltr">` sites — modern WebViews treat `dir` as a bidi-isolate boundary; no `<bdi>` or explicit `unicode-bidi: isolate` needed
- Per-line user-bubble rendering at `App.tsx:4175-4196` (already uses `detectDir` per line)
- Composer textarea (`dir="auto"`), RightSidebar (`dir="auto"`), TasksSection (`dir="auto"`)
- All other block-level markdown components (`<p>`, `<h1>`/`<h2>`/`<h3>`, `<li>`, `<blockquote>`) already call `detectDir(extractText(children))`

## Chosen approach: Option C (Hybrid)

- **Tables**: compute `dir` via `detectDir(extractText(children))` at the `<table>` level (matches the project's block-level pattern) so a Hebrew table flows RTL (column 1 on the right) when embedded in Hebrew prose.
- **Cells (`<th>`, `<td>`)**: use `dir="auto"` so each cell flips per its own content — a pure-English file-path cell stays LTR-aligned, a Hebrew description cell flips RTL. Remove hardcoded `text-left` from `<th>` and use `text-start` (logical) so it respects the cell's own direction.
- **Pending bubble label** (`App.tsx:4126`), **FindBar peek badge** (`FindBar.tsx:412`), **workspace rename input** (`App.tsx:10889`): use `dir="auto"`. These are single-element cases where browser-native auto detection is sufficient.

### Why this beats alternatives

- Option A (`dir="auto"` everywhere) would have lost the project's documented Hebrew-bias `detectDir` rule at the table-block boundary.
- Option B (`detectDir` everywhere including cells) would have forced any cell with one Hebrew char to RTL — usually fine, but for tables specifically, per-cell `dir="auto"` is more forgiving and matches what Hebrew authors expect from mixed file-path / description tables.

## Observability (rule 14)

Add namespaced `console.info` logs at the new direction-decision points:
- `[md-reader bidi]` — log `{ where: 'table', dir, sample }` when a MarkdownReader table direction is computed (`sample` = first 50 chars of extracted text)
- `[assistant md bidi]` — same for `App.tsx` assistant message rendering
- Cells (`<th>`/`<td>`): no per-cell log — `dir="auto"` is a static attribute and would spam the console; the table-level log is sufficient

Existing logs untouched.

## Security (rule 13)

No new attack surface. No user input goes anywhere new. `extractText` is already used on the same children and was already trusted for direction detection on `<p>`/`<h1>`/etc. Nothing logged contains secrets — only a 50-char text sample for debugging direction decisions.

## Settings (rule 15)

No new settings. RTL behavior is content-driven and a user-visible knob ("force LTR tables" / "force RTL tables") would be clutter for an edge case nobody has asked for. Defer until a real use case appears.

## UI/UX (rules 10, 16)

The fix is invisible to a lazy user — tables just render correctly. No new affordances, no new wording, no new state. The lazy-user bar is met by definition: the broken behavior goes away without the user having to do anything.

## Files to edit

1. `src/components/MarkdownReader.tsx` — table/th/td direction handling + bidi log
2. `src/App.tsx` — assistant table (~4620-4634), pending bubble label (4126), workspace rename input (10889)
3. `src/FindBar.tsx` — peek badge (412)

## QA pass

- [ ] Hebrew-only markdown table renders RTL (column 1 right)
- [ ] English-only markdown table stays LTR (column 1 left)
- [ ] Mixed table: Hebrew descriptions right-aligned, English file paths LTR — matches the screenshot's intent
- [ ] Pending bubble label correct direction when UI language = English (was forced RTL)
- [ ] Pending bubble label correct direction when UI language = Hebrew (still RTL)
- [ ] FindBar peek badges with English labels (`Claude`, `Tool`, `User`) no longer flip
- [ ] Workspace rename input accepts and renders Hebrew workspace names correctly
- [ ] Console logs `[md-reader bidi]` and `[assistant md bidi]` fire with expected direction values

## Open questions

None. Approved Option C verbatim.
