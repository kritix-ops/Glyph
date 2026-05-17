# Sidebar rail affordance — icon glyph on closed rails

Date: 2026-05-17
Status: in progress

## Problem

Both sidebars (file tree on the logical-left, sessions/history on the logical-right) collapse to a 16px vertical rail whose only marking is a single ASCII chevron (`‹` / `›`). When closed, nothing on the rail tells a returning or new user **what is behind it**. The chevron only signals direction. The `title` tooltip works, but a lazy user (CLAUDE.md rule 10) will not hover.

In RTL (Hebrew) the visual sides swap, but the question is the same: which rail is files, which is sessions?

## Goal

When a sidebar is closed, the rail itself should answer "what is this?" in under half a second, without hover, without text, in any of: light theme, dark theme, LTR English, RTL Hebrew. The bar is "instantly identifiable, no thinking."

## Approach — chosen

Stack a tiny outline icon **above** the existing chevron on each rail. Icon visible only in the closed state; when the sidebar is open, the rail goes back to just the chevron (the open panel itself already tells you what it is — redundancy would be visual noise).

- **Left rail (file tree)** → folder outline.
- **Right rail (sessions history)** → clock outline.

Both icons:
- Inline SVG, no library dependency.
- `viewBox="0 0 16 16"`, `stroke="currentColor"`, `stroke-width="1.6"`, `fill="none"`, rounded caps and joins.
- Rendered at `w-3 h-3` (12px) with `text-gray-600 group-hover:text-gray-800` so they inherit the existing rail color and hover swap. Dark mode is handled automatically by the gray-scale CSS variable inversion in [index.css](src/index.css).
- Stacked above the chevron with `flex flex-col items-center justify-center gap-0.5`. When the icon is absent (open state), `justify-center` keeps the chevron visually centered exactly as it is today.

No new component file, no new dependency. Two inline SVG blocks, one per rail, inside the existing button JSX in [App.tsx](src/App.tsx#L16883-L16892) and [App.tsx](src/App.tsx#L17120-L17129).

## Alternatives rejected

- **Rotated vertical text label** (e.g. `קבצים` / `Files`): unambiguous but visually templated (rule 5 — "do not look AI-generated"), Hebrew rotated micro-text reads awkwardly, and it makes a quiet chrome element look noisy.
- **Wider rail + hover flyout pill**: more code, more polish to keep from feeling templated, and gives up ~16-32px of chat width permanently for a hint a user only needs the first few times. Overkill.

## What is NOT in scope here

- Hardcoded English tooltips ("Hide file tree" / "Show history" in App.tsx) staying English in Hebrew mode. Worth a follow-up; not blocking the icon work.
- Icons inside the **open** sidebar's header. Considered, deferred — the open panel content makes it obvious what it is, so duplicating the icon costs visual weight for no real gain.
- Numeric badge on the rail (unread archive count, etc.). Scope creep.
- New setting to toggle the icon. The icon is plain chrome, not a feature surface.

## Security and safety (rule 13)

Zero attack surface change. Pure presentational SVG, no data flow, no input handling.

## Observability (rule 14)

No new logs. The toggle handlers `[glyph sidebar] toggle start/done` and `[glyph right-sidebar] toggle start/done` already log everything actionable. Adding a render-time log would be noise.

## Settings audit (rule 15)

No new settings. The icon choice (folder, clock) is not a knob — it is the identity of each rail. If users later want to hide the rail entirely or change its width, **that** would be a setting; this is not.

## UI/UX bar (rules 5, 10, 16)

- Clean: outline icon, single color, no fill, no background, no badge.
- Intuitive: folder and clock are two of the most universally read web icons.
- Clear: the chevron stays, so "click to open" affordance is preserved.
- Not AI-generated-looking: no gradient, no glassmorphism, no rotated text.
- RTL parity: the rails are mirror twins — same icon stack, same chevron logic, no per-direction branching needed.

## QA checklist

- LTR English, light theme: both rails show icon above chevron when closed; chevron centered alone when open.
- LTR English, dark theme: icon and chevron color flip with the rest of the chrome.
- RTL Hebrew, light theme: rails are on the mirror sides; icons render identically.
- RTL Hebrew, dark theme: same.
- Hover: icon and chevron both shift to the hover color simultaneously (same `group-hover:` chain).
- Open → close → open animation: the icon enters/exits cleanly with the state flip (no layout shift in the chat area, since the rail width does not change).
- Click target is unchanged (full rail is still the button).
- aria-label and title are unchanged.
