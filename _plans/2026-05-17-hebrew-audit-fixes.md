# Hebrew audit fixes

Date: 2026-05-17
Driver: Yoav asked for a full sweep of Hebrew correctness, RTL alignment, and Hebrew/English mixing across the app. The findings below were agreed on before any code was touched.

## Goal

Tighten Hebrew correctness across Glyph so that a Hebrew-first user sees a fully Hebrew, fully RTL, fully accessible UI without English leaks or bidi breakage. Specifically: kill outright bugs (typos, wrong prepositions, inconsistent direction detection), make the HTML root Hebrew-first, translate the remaining English UI text, sweep em dashes out of Hebrew strings, and fix the bidi rendering of interpolated numbers/paths.

## Constraints / non-goals

- Do NOT migrate the 153 physical-side Tailwind classes (`ml-`, `mr-`, `pl-`, `pr-`, `text-left`, `text-right`, `border-l`, etc.) to logical equivalents. Deferred; too much surface area, risk of regressions inside nested `dir="ltr"` subtrees that may rely on the physical behavior today. Revisit when we open the door to dynamic LTR mode.
- Do NOT touch Rust-side strings beyond what's needed for parity; they were already Hebrew-correct on inspection.
- Do NOT change the in-session search engine's nikud-insensitive logic or the per-line `detectDir` application pattern — those are correct as-is.

## In scope

1. **Typos and mixed-language strings**
   - `App.tsx:3404`: `דוגמאות שמיכות` → `דוגמאות שכיחות` (blanket vs. common — clear typo).
   - `App.tsx:702`: `'התקנת Claude in Chrome'` → `'התקנת Claude ב-Chrome'` (English preposition leaking into a Hebrew string).

2. **Direction-detection inconsistency**
   - `App.tsx:910-913` uses `HEBREW_RE.test(text)` which returns RTL if *any* Hebrew char appears.
   - `FindBar.tsx:21-30` correctly uses the Unicode first-strong-character rule.
   - Unify on the first-strong-char rule (FindBar's version) so a mostly-English line with one Hebrew word inside doesn't flip the whole line to RTL.

3. **HTML root**
   - `index.html`: `<html lang="en">` → `<html lang="he" dir="rtl">`. Establishes Hebrew as the document language for screen readers, spell-check, and Chromium bidi defaults.

4. **English ARIA / title / placeholder strings**
   - Translate ~30 leftover English-only strings (`Close`, `Refresh`, `Remove`, `New session`, `Account & usage`, `Attach file`, `Jump to latest message`, agent-form English placeholders, etc.) to Hebrew so Hebrew screen-reader users get a consistent experience.

5. **Em dashes in Hebrew strings**
   - User decision: replace globally. The Hebrew copy currently uses `—` extensively (" — " separators in tooltips, notices, descriptions). Replace `" — "` with `" - "` mechanically; standalone `—` → `-`. Skip em dashes inside English code/strings.

6. **Bidi-unsafe interpolations**
   - Find Hebrew strings that interpolate numbers, IDs, paths, or commands without already being wrapped (current pattern: `wrapLtr(...)` helper or `<span dir="ltr">{value}</span>`). Wrap them so the bidi algorithm doesn't reorder punctuation around the value.

## Rejected alternatives

- **Physical→logical CSS migration in this pass.** Considered but rejected for the reason above (too much surface area; LTR-mode is hypothetical today; visual QA cost is high).
- **Convert all `"` straight quotes to gershayim `״` in Hebrew strings.** Rejected. The codebase uses `"` consistently, and `"` is the dominant convention in Hebrew SaaS UIs. Changing it would be cosmetic-only and inconsistent with the input experience (typing `״` is awkward).
- **Switch the user-facing emoji icons in headings (`🌿 ענפי Git`, `📌 מוצמדות`, etc.) to text-only labels.** Rejected; emojis are intentional visual anchors and read correctly in RTL contexts.

## Security

No security surface. All edits are static string/markup changes and a CSS-irrelevant attribute swap on `<html>`. No new dependencies, no new network calls, no new user-facing inputs.

## Observability

No new code paths that need logs. The `detectDir` change keeps the existing log call sites in App.tsx untouched (they receive a direction string regardless of the algorithm). If anything mis-renders after the bidi-wrapping pass, the existing `[glyph ...]` logs around message rendering will surface the message id and direction — no extra instrumentation needed for this scope.

## QA pass

After applying, walk through:
- The empty-conversation hero (`שלום! זוהי שיחה חדשה.`) renders with Hebrew screen-reader announce.
- The agent-creation form: every placeholder reads as Hebrew, the inline LTR examples (Read, Write, Edit…) still sit cleanly inside the Hebrew description.
- A streaming session in progress: `נסרק תוך 0 ms` counter shows correctly aligned in the find bar (post-detectDir unification, mixed lines may flip — verify code/path lines stay LTR).
- The account panel: cost and token counts render with the `$` on the correct side, no stray reordering.
- The right sidebar context menus: every entry reads Hebrew.
- Em-dash sweep: scan for `—` after replacement; only English code blocks / comments / markdown plans should still contain them.

## Out of scope but flagged for later

- Migrate physical-side Tailwind classes to logical (see "Constraints").
- Reconsider unusual Hebrew abbreviations (`5ש׳ · 7י` on the statusline rate-limit sample). Not changed in this pass — feels too prescriptive without UX discussion.
- Soften the empty-conversation greeting (`שלום! זוהי שיחה חדשה.` → `שלום, התחלנו שיחה חדשה.`). Taste call; not in this pass.
