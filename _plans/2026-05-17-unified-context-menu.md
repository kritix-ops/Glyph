# Unified context-menu system

Date: 2026-05-17
Status: approved, executing

## Goal

Every right-click menu in Glyph should look identical, support dark/light
mode correctly, render with the right text direction in Hebrew vs English,
and never get clipped off-screen regardless of window size or sidebar state.

## Background

Today there are five native Tauri `Menu.popup()` sites (tab strip, workspace
chip, file tree, claude-native session row, archived session row) plus one
HTML popover I just built for the logo. The native menus look like the
Windows shell menu and inherit the OS locale's text direction — broken bidi
on mixed Hebrew+Latin labels for users on an English Windows. The HTML
logo menu fixes direction + alignment but isn't reused anywhere yet.

## Decision

Override the prior "native menus only" rule. Build one shared HTML
component (`ContextMenuShell` + `useContextMenu` helper) and route every
existing right-click through it.

Native menus were preferred originally because HTML menus inside the WebView
could clip at the viewport edge. The shared component fixes that with a
measure-then-clamp pass (`useLayoutEffect`) — the menu always stays inside
the viewport no matter where the cursor is or how narrow the window is.

## Design

- `ContextMenuItem`: `{ id, label, action, enabled?, title? }` or `{ kind: 'separator' }`.
- `ContextMenuState`: `{ x, y, items } | null`. One open menu at a time.
- `openContextMenu(e, items)`: helper that takes a `MouseEvent`, calls
  `preventDefault()`, sets state with the cursor coords. Consumers pass it
  to each right-click handler.
- `<ContextMenuShell state dir onClose />`: renders the popover, runs the
  clamp pass, handles Escape + outside click + right-click-outside.
- Direction is read from `i18n.dir()` at render time so Hebrew gets RTL
  alignment, English gets LTR.

### Positioning

Default anchor: top-left of menu at cursor (LTR), top-right at cursor (RTL).
Clamp wins when either edge would overflow — the menu shifts inward with an
8px viewport margin. This handles narrow windows, sidebar-pushed layouts,
and the top-left corner case (logo) cleanly.

### Dark mode

This repo overrides Tailwind's `--color-white` / `--color-gray-*` under
`.dark` (see `index.css`). Plain `bg-white`/`text-gray-900` auto-flip; no
`dark:` variants needed. The shared component sticks to plain utilities
so it flips automatically.

## Conversions

| Site                       | File                | Was                  |
|----------------------------|---------------------|----------------------|
| Tab strip right-click      | App.tsx ~16487      | native Menu.popup    |
| Workspace chip right-click | App.tsx ~16447      | native Menu.popup    |
| File tree right-click      | App.tsx ~12400      | native Menu.popup    |
| Claude-native session row  | App.tsx ~15331      | native Menu.popup    |
| Archived session row       | App.tsx ~15564      | native Menu.popup    |
| Logo (top header)          | App.tsx StatusBar   | local HTML popover   |

The logo menu's existing `LogoContextMenu` component gets deleted; the items
are rebuilt as a `ContextMenuItem[]` and passed to `openContextMenu`.

## Observability

Every open emits `[glyph context-menu] opened` with the site label and item
count. Every pick emits `[glyph context-menu] pick` with the site + item id.
Existing per-site logs (`[glyph tabstrip] toggle mute`, etc.) stay.

## Out of scope

- Submenus (no current site uses one).
- Keyboard navigation inside the menu (arrow keys + Enter) — defer.
- Icons next to items — current sites don't show icons; defer.
