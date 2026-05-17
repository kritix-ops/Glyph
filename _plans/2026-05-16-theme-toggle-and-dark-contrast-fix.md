# Theme toggle button + dark-mode contrast fix

**Date:** 2026-05-16
**Scope:** `src/App.tsx`, no backend changes, no new dependencies.

## Goal

1. Fix the workspace pill being barely legible in dark mode (visible in user's screenshot — text reads as a faint `our-mon…`).
2. Add a clickable sun/moon toggle in the header so users don't need to remember `/theme`.

## Why this matters

The user's primary pain reported in the screenshot is contrast. The toggle is the discoverability fix that prevents the next person from hitting the same wall — they won't have to learn the slash command to find dark mode.

## Root cause of the contrast bug

`src/index.css` flips the entire `--color-gray-*` scale under `.dark`. The override is documented in the file:

> Every existing `bg-white` / `text-gray-900` / `border-gray-200` class auto-flips — no JSX changes required.

This means JSX should *not* add `dark:text-gray-*` modifiers for those classes. When it does, the override re-resolves to the flipped palette and produces the opposite of what was intended (dark text on dark surface).

Affected today:
- [App.tsx:5044](../src/App.tsx#L5044) — workspace pill: `text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white` → `dark:text-gray-300` becomes `#36363f` in dark mode, near-invisible on the dark header bg.
- [App.tsx:7150](../src/App.tsx#L7150) — `text-gray-900 dark:text-gray-100` → same class of bug.

## Chosen approach (after user picks via AskUserQuestion)

- **Toggle pattern:** single icon button that swaps sun ↔ moon (most compact, universally recognized, matches the existing emoji-icon idiom already used in the header for `📁` and `👤`).
- **Auto-mode handling:** left-click toggles light ⇄ dark explicitly; right-click opens the existing `/theme` picker so `auto` remains reachable.

### Rejected alternatives

- **Segmented pill (☀ | 🌙)** — clearer state, but takes more horizontal real estate in a header that already crowds tabs and pills on smaller windows.
- **iOS-style switch** — most "toggle-feeling", but feels decorative in an otherwise minimal terminal UI.
- **Cycle light → dark → auto on each click** — three states behind one button is unpredictable for the lazy-user bar (rule 10). The right-click pathway is the better escape valve.
- **Remove `auto` entirely** — would silently change behavior for anyone currently relying on OS-following theme. Out of scope.

## Implementation

### 1. Contrast fixes (small)

- [App.tsx:5044](../src/App.tsx#L5044): drop `dark:text-gray-300 dark:hover:text-white`. Base `text-gray-600 hover:text-gray-900` already flips correctly.
- [App.tsx:7150](../src/App.tsx#L7150): drop `dark:text-gray-100`. Base `text-gray-900` already flips correctly.

### 2. Resolved-theme state in `App`

Track the resolved binary theme as React state so the button icon re-renders when the user changes setting OR when the OS theme flips (auto mode).

```tsx
const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(
  () => resolveTheme(DEFAULT_GLYPH_SETTINGS.theme)
)

useEffect(() => {
  const update = () => setResolvedTheme(resolveTheme(glyphSettings.theme))
  update()
  if (glyphSettings.theme === 'auto' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }
}, [glyphSettings.theme])
```

This sits alongside the existing OS-change effect at App.tsx:8665.

### 3. New `StatusBar` props

- `resolvedTheme: 'light' | 'dark'`
- `onToggleTheme: () => void`
- `onOpenThemePicker: () => void`

### 4. Button placement and styling

Render the toggle in the right-side cluster of the header, just before the account button. Match the account-button shape (`w-6 h-6 rounded-full border border-gray-300`) so the two read as paired chips.

- In dark mode → show ☀ (clicking goes to light).
- In light mode → show 🌙 (clicking goes to dark).
- Tooltip: Hebrew label `ערכת נושא` plus a hint about right-click for auto.
- Right-click opens the existing `QuickPicker` so `auto` stays reachable.

### 5. Wire `onToggleTheme` and `onOpenThemePicker` from App

- `onToggleTheme`: `updateGlyphSettings({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' })`.
- `onOpenThemePicker`: `setThemePickerOpen(true)` (reuses existing modal at App.tsx:13556).

## Observability (rule 14)

All new code paths log to `[glyph theme]` so they're grep-compatible with the existing diagnostics in `applyTheme`:

- On toggle click: `console.info('[glyph theme] toggle clicked', { from, to })`
- On right-click → picker open: `console.info('[glyph theme] picker opened via toggle right-click', { current: glyphSettings.theme })`
- On resolved-theme state update: `console.info('[glyph theme] resolved changed', { choice, resolved })`

## Security (rule 13)

No new surface. The toggle writes through the existing `updateGlyphSettings` flow which already persists to `glyph-settings.json` and re-applies the theme. No user input, no network, no secret handling.

## QA checklist (rule 6)

- [ ] Workspace pill is readable in both light and dark mode (high contrast).
- [ ] Toggle shows moon in light mode, sun in dark mode.
- [ ] Click flips theme; window bg and content recolor without flash (existing `applyTheme` path runs).
- [ ] Right-click opens the picker; selecting `auto` makes the button track OS preference.
- [ ] Switching OS dark mode while Glyph is in `auto` updates the icon live.
- [ ] No regressions in the `/theme` slash command (still opens same picker).
- [ ] Tooltip renders correctly with mixed Hebrew/English.
- [ ] Logs appear in console for all three events.

## Out of scope

- Auditing every `dark:text-gray-*` / `dark:bg-gray-*` in the codebase for the same pattern. Two fixes plus the toggle is enough for this round; a broader audit can be its own pass.
