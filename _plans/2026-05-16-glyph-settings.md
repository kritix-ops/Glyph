# Glyph Settings — comprehensive customization layer

**Date:** 2026-05-16
**Status:** Approved by user 2026-05-16 after LLM Council pressure-test. PR-1 (spine) starting immediately.
**Scope:** New `src/SettingsView.tsx`, light `App.tsx` changes (one boolean + one shortcut + one gear icon), CSS-variable layer in `src/index.css`, `GlyphSettings` schema extension, Rust `--reset-settings` flag + corrupt-file backup.

---

## Goal

Add a Settings surface to Glyph where the user can customize colors, fonts, sizes, defaults for new sessions, layout, composer behavior, code-viewer, and window/startup behavior — comprehensive enough to "make Glyph mine," shipped without poisoning the 16k-line `App.tsx`.

## User journey (rule 10 — lazy user lens)

A first-time user clicks the gear icon in the header. Settings opens as a **split-pane** screen: categories on the right (RTL), live chat preview on the left. They click "Appearance," see a row of preset chips ("Glyph Light," "Glyph Dark," "High Contrast," "Catppuccin Mocha," **"Hebrew Reading Mode"**) and a separator with raw controls underneath. They pick a preset — every CSS variable in the app flips instantly in the preview pane. They drag the accent-color knob — the active tab indicator and send button reflect the change without a save click. They close Settings with Escape or the X. Their conversation is exactly where they left it.

If they accidentally break the look, every group has a "Reset this group" button with explicit copy: **"Reset Appearance. Your conversations and sessions are not affected."** If they lock themselves out entirely (bad contrast, unreadable font), they can launch Glyph from a terminal with `glyph --reset-settings` to restore defaults; the corrupted file is preserved as `glyph-settings.backup-<iso>.json` so they can salvage tweaks.

## What we are NOT building (cut by council)

- **Notifications & sounds.** No notification subsystem exists yet; settings for it would be dead UI.
- **Auto-update toggle.** No auto-updater exists (Phase 2 deferred).
- **Log retention slider.** No log file exists; logs are `console.info` + `eprintln!`. Replaced by a single "Copy last 200 lines" button in Diagnostics.
- **Keybinding rebind.** Capture mode + conflict detection + cross-platform modifier normalization is its own week. Ship a **read-only display** of current shortcuts so users can learn them.
- **User-editable preset files.** Solo dev, one user. Presets are code-bundled JSON objects.
- **Shareable preset gists, workspace overrides, profile switching, accessibility presets, gist sync.** All deferred to v0.3+ — the council's Expansionist surfaced these as adjacent wins; v0.2 builds the schema, future versions expose distribution.

## Final v1 categories (7 + Diagnostics)

1. **Appearance** — theme (already wired), accent color, dark-mode contrast level, presets.
2. **Typography** — chat font, mono font, UI font (Hebrew-aware stacks), per-surface size and weight.
3. **Layout & density** — left/right sidebar default widths + open state, message spacing (comfortable/compact), composer min-height.
4. **Defaults for new sessions** — model, permission mode, effort, workspace inheritance.
5. **Composer** — Enter vs Shift+Enter to send, auto-RTL detection on/off, paste-as-image, drop targets.
6. **Code viewer** — CodeMirror theme (currently hardcoded `vscodeLight`), line numbers, soft wrap, tab size.
7. **Window & startup** — remember size/position, restore last sessions on launch, "always on top" toggle.
8. **Diagnostics** (utility pane, not customization) — copy last 200 log lines, current settings JSON path, "Open settings.json folder" button, schema version, `--reset-settings` instructions.

## Chosen approach

### UI surface — split-pane (override of locked decision)

Council called full-screen + live preview internally inconsistent: you cannot preview typography, density, color against a chat that's hidden. Switching to a split-pane layout:

- **RTL (Hebrew default):** categories list on the right (~280px), settings content + live chat preview on the left.
- **LTR:** mirrored.
- Live chat shows the most recently active session, read-only, with all rendered elements (messages, code blocks, composer placeholder) visible so every category's effect is observable.
- Escape closes Settings and returns to the chat. The chat's scroll position is preserved.

### Apply timing — partial-stage (refinement of locked decision)

Locked decision: live preview + auto-persist on every change. Council refined: that policy is correct for booleans/enums but unsafe for color/font.

- **Booleans, enums, dropdowns** → apply + persist instantly.
- **Colors, font sizes, font families** → apply visually on change, **persist on blur or slider release**, with a hard contrast-ratio guard (WCAG AA min 4.5:1 for body text). If the user picks `bg ≈ fg`, the guard refuses the write and shows a warning toast.
- All resets are explicit: per-group "Reset this group" + global "Reset all settings."

### Presets — code-bundled (locked)

Five presets shipped in code, each a typed JSON object that writes the same raw values the user can edit:

1. **Glyph Light** (the existing default look).
2. **Glyph Dark** (the existing dark look).
3. **High Contrast** (pure black/white, +0.5 line-height, larger touch targets — IS 5568 friendly).
4. **Catppuccin Mocha** (community-popular dark palette).
5. **Hebrew Reading Mode** (Heebo at slightly larger size, +line-height tuned for nikud, mono-font swap to one with Hebrew glyphs, comfortable density, RTL-first defaults). **The branded one.**

Picking a preset writes raw values; the user can then tweak any individual knob. No user-editable preset files in v1.

### Phasing — three PRs on one branch (override of locked decision)

Council was unanimous: one mega-PR will not ship. Split into three reviewable chunks on one branch:

- **PR-1 (spine):** `SettingsView` scaffold, split-pane layout, schema-version field, `--reset-settings` flag, corrupt-file backup, `:root[data-glyph-settings]` CSS layer, **one** working knob (`appearance.accentColor`), Diagnostics pane, namespaced logs. Proves the architecture.
- **PR-2 (visual):** Typography + Layout & density + Composer behavior + Hebrew Reading Mode preset.
- **PR-3 (functional):** Defaults for new sessions + Code viewer + Window & startup + remaining presets + read-only keybindings display.

Each PR is independently shippable and testable.

### Storage — extend existing `glyph-settings.json` with schema version

```ts
interface GlyphSettings {
  // Existing
  theme: ThemeChoice
  statusBar: StatusBarConfig
  rightSidebarWidth?: number
  claudePins?: Record<string, { pinnedAt: number }>

  // NEW
  schemaVersion: number              // = 1 for v0.2; bumped on incompatible changes
  appearance?: AppearanceSettings
  typography?: TypographySettings    // PR-2
  layout?: LayoutSettings            // PR-2
  composer?: ComposerSettings        // PR-2
  defaults?: SessionDefaults         // PR-3
  codeViewer?: CodeViewerSettings    // PR-3
  window?: WindowSettings            // PR-3
}
```

Forward-compatibility: deep-merge defaults over user values on load (already the pattern in `App.tsx:9614`). New keys auto-fill from `DEFAULT_GLYPH_SETTINGS`.

Backward-compatibility: on load, if `schemaVersion` is missing or `< CURRENT_SCHEMA_VERSION`, write a backup at `glyph-settings.backup-<iso>.json` before migrating in memory + saving.

### CSS plumbing — `:root[data-glyph-settings]` layer

Do **not** pollute the Tailwind v4 `@theme` block (council flagged this — Tailwind will fight back). Add a new selector layer in `index.css`:

```css
:root[data-glyph-settings] {
  --glyph-accent: #2563eb;
  /* PR-2 will add: --glyph-font-chat, --glyph-font-mono, --glyph-density, etc */
}
```

`App.tsx` sets `data-glyph-settings=""` on `<html>` on mount, then patches each `--glyph-*` var via `document.documentElement.style.setProperty(name, value)` whenever the user changes a knob. PR-1 wires only `--glyph-accent` to one visibly-affected element (active tab indicator) to prove the chain.

## Rejected alternatives

### Alt-A: Config-file-first (`~/.glyph/config.toml`)

Council's First Principles advisor argued for replacing the panel with a TOML file the user opens in their preferred editor, plus a tiny Quick Settings popover. **Rejected** because Yoav is building this for himself and for a Hebrew-speaking, lazy-user audience (rule 10). Editing TOML is the friction Glyph exists to remove. The file-first model also breaks live preview, which is the whole point for color/typography. The schema-first design we are shipping does keep this option open as a future fallback — `glyph-settings.json` is human-readable already.

### Alt-B: Modal dialog

**Rejected.** Cramps quickly past ~30 settings, and modals are harder to make RTL-correct at scale. Split-pane scales with the category count and gives us a visible preview surface.

### Alt-C: Right-edge sidebar panel

**Rejected.** Limited width — great for ~10 knobs, painful for the comprehensive scope.

### Alt-D: Apply only on Save

**Rejected.** No preview defeats the point of color/font tuning. Live preview with smart staging (partial-stage above) is the right compromise.

### Alt-E: User-editable preset files

**Rejected for v1.** One user, no distribution surface yet. Code-bundled keeps the bundle clean and the schema honest. Reopens in v0.3+ when there's a community.

## Security and safety (rule 13)

- **Sensitive data:** Settings file contains no credentials, no PII, no API keys. Theme + UI preferences + (later) keybinding mappings. Safe to log paths but not contents (a future "high contrast" preset reveals visual accessibility info — not sensitive in itself).
- **Attack surface:** A malicious `glyph-settings.json` on disk could inject CSS values that contain JavaScript-like strings. Mitigation: every value is parsed as a typed primitive (string, number, boolean, enum). CSS values are validated against allow-lists (color must parse via `CSS.supports('color', value)`, font-family must match a whitelist of bundled fonts + safe system-stack literals, sizes must be finite numbers in known ranges). **No raw CSS string from disk reaches the DOM.**
- **Failure modes:**
  - **Corrupted JSON on load** → write `glyph-settings.corrupt-<iso>.json` backup, fall back to `DEFAULT_GLYPH_SETTINGS`, log loudly.
  - **Schema-version mismatch** → write `glyph-settings.backup-<iso>.json` before migrating, log the version transition.
  - **Bad contrast user choice (bg ≈ fg)** → refuse the write, show toast, do not stage to DOM.
  - **Total lockout** → `glyph --reset-settings` CLI flag at startup renames the current `glyph-settings.json` to a timestamped backup and lets the app boot with defaults. (Hotkey-based safe-mode boot is deferred — the CLI flag is the load-bearing escape; hotkey is a follow-up enhancement.)
- **Authn/authz:** N/A — local file, no network.
- **Logging boundary:** Log setting *names* and *changes* (key + new value type), never raw content of settings the user might consider personal in a future iteration.

## Observability (rule 14)

Namespace: `[glyph settings]`. Every code path logs at the four moments rule 14 specifies:

- **Dispatch:** opening the view, picking a preset, clicking a reset.
  - `console.info('[glyph settings] view opened', { source: 'gear' | 'shortcut' | 'palette' })`
  - `console.info('[glyph settings] preset applied', { presetId, changedKeys })`
  - `console.info('[glyph settings] reset', { scope: 'group' | 'all', group? })`
- **Branch:** the contrast-guard rejection, the schema-version migration, the corrupt-file fallback.
  - `console.warn('[glyph settings] contrast guard blocked', { fg, bg, ratio })`
  - `console.info('[glyph settings] schema migrating', { from, to, backupPath })`
  - `console.warn('[glyph settings] corrupt file detected', { backupPath, error })`
- **Backend:** every `invoke()` call to Rust.
  - `console.info('[glyph backend] invoke save_glyph_settings', { bytes })`
  - `console.info('[glyph backend] invoke load_glyph_settings')`
  - `console.info('[glyph backend] invoke reset_glyph_settings_now')` (PR-1 new command for in-app reset; mirrors the CLI flag)
- **Render:** which category renders, which preset is currently active.
  - `console.info('[glyph settings] render category', { category })`

Rust mirrors with `log::info!` / `eprintln!`:
- `eprintln!("[glyph settings] --reset-settings flag detected, backing up to {}", backup);`
- `eprintln!("[glyph settings] backup written to {}", path);`

## Implementation order — PR-1 (spine)

The "what to do Monday morning" path from the council's Executor:

1. **Schema extension.** Add `schemaVersion: number` and `appearance?: { accentColor: string }` to `GlyphSettings`. Bump default `schemaVersion` to `1`. Update `DEFAULT_GLYPH_SETTINGS`.
2. **Load-path hardening.** In the existing settings-load `useEffect` (App.tsx:9611), wrap the JSON parse in a try/catch that on failure invokes a new `backup_corrupt_settings` Rust command before applying defaults. On parse success, check `schemaVersion`; if missing or `< 1`, invoke `backup_settings_for_migration` then save with the migrated value.
3. **Rust commands.** Add:
   - `backup_corrupt_settings` — renames current `glyph-settings.json` to `glyph-settings.corrupt-<iso>.json`.
   - `backup_settings_for_migration` — copies current file to `glyph-settings.backup-<iso>.json`.
   - `reset_glyph_settings_now` — renames current file to `glyph-settings.reset-backup-<iso>.json` (in-app reset, returns the new empty state).
4. **CLI flag.** In `tauri::Builder` setup at the top of `run()`, parse `std::env::args()` for `--reset-settings`. If present, perform the rename synchronously before the WebView mounts. Log the action.
5. **CSS layer.** Add `:root[data-glyph-settings]` block to `src/index.css` with `--glyph-accent: #2563eb`. Document the layer's purpose in a comment.
6. **`SettingsView.tsx`.** New file:
   - Props: `glyphSettings`, `onPatchSettings`, `onClose`, `lastSessionForPreview`.
   - Layout: split-pane with categories list (right side in RTL) and content area (left).
   - PR-1 renders **only** Appearance section with one knob (accent color, color input).
   - Renders Diagnostics pane with path display, copy-logs button (stub: copies the last 200 lines from a ring buffer), reset-all button.
   - Live chat preview pane renders a `<MemoizedReadOnlyChat>` of the most recent session.
   - Escape key handler.
7. **App.tsx mount.** Add `showSettings: boolean` state. Add `Ctrl+,` global keydown handler. Add gear icon in header (paired with theme toggle + account button, same chip styling). Conditional render of `<SettingsView />` replacing the chat area when `showSettings` is true (split-pane internally — the chat preview pane shows the *live* session, just non-interactive).
8. **CSS-var application.** When `glyphSettings.appearance.accentColor` changes, call `document.documentElement.style.setProperty('--glyph-accent', value)`. Validate via `CSS.supports('color', value)` first — refuse invalid values.
9. **Wire `--glyph-accent` to one element.** Pick the active tab underline. Change one Tailwind class to use `var(--glyph-accent)` via inline style. Visible proof the chain works.
10. **Logs everywhere per the observability section.**
11. **QA pass per rule 6:** golden path, edge cases (bad color, missing schema version, corrupt file), error paths, regressions in theme toggle + existing settings keys, RTL correctness of new labels.

## Out of scope for PR-1

- All categories except Appearance (deferred to PR-2 and PR-3).
- Preset catalog UI (only the data shape — concrete presets land in PR-2).
- Read-only keybindings display (PR-3).
- Search bar across settings (PR-3 polish — important but not load-bearing for the spine).
- Hotkey-triggered safe-mode boot (CLI flag is enough escape hatch for v0.2).
- Workspace-scoped overrides (v0.3+).
- Export/import / gist sync / preset sharing (v0.3+).

## Open questions

1. **Gear-icon Hebrew label.** "הגדרות" is direct; "העדפות" matches macOS/VS Code's "Preferences" which the council's Outsider preferred. I'll default to **"הגדרות"** for now — short, unambiguous. Revisit in PR-1 QA.
2. **Active-tab underline as the `--glyph-accent` demo wire.** Alternative: the send button. Tab underline is more visible across the running app. Going with that.
3. **Preset for "Hebrew Reading Mode" exact values.** Will be tuned in PR-2 with the typography + density work. Heebo at 17px chat / 1.7 line-height is the working hypothesis.

## Council artifacts

LLM Council pressure-tested this plan on 2026-05-16 (Contrarian / First Principles / Expansionist / Outsider / Executor + 5 anonymized peer reviews + chairman synthesis). Verdict overrode two of four user-locked decisions:

- **Full-screen → split-pane.** Live preview cannot work against hidden chat.
- **One PR → three PRs on one branch.** Solo dev + 16k-line `App.tsx` + 10 categories + preset catalog + keybinding capture won't land in a single shippable PR.

User accepted both overrides explicitly on 2026-05-16. Council also caught five blind spots the original advisors missed:
1. Lockout recovery path → `--reset-settings` flag added.
2. Persistence safety → schema-version + corrupt-file backup + migration backup added.
3. Write contention with existing chat-snapshot writes → separate debouncer ensured (settings already uses its own save effect at App.tsx:9658).
4. Observability gap → full `[glyph settings]` namespace plan documented above.
5. RTL correctness of Settings UI itself → handled by per-line `detectDir` reuse, Tauri native menus where popups apply (per existing memory).

## QA checklist (rule 6 — for PR-1 acceptance)

- [ ] Opening Settings via gear icon and Ctrl+, both work; both log `[glyph settings] view opened` with the correct source.
- [ ] Settings opens as split-pane (categories right in RTL, content + preview left). Chat in preview pane shows the most recent session.
- [ ] Escape closes Settings, returns to the chat with scroll position preserved.
- [ ] Accent-color picker changes the active tab underline live.
- [ ] Reload preserves the chosen accent color.
- [ ] Reload with a hand-edited corrupt `glyph-settings.json` writes `glyph-settings.corrupt-<iso>.json` backup, falls back to defaults, logs the event.
- [ ] Old `glyph-settings.json` without `schemaVersion` triggers migration backup + log on next load.
- [ ] `glyph --reset-settings` renames the file to a timestamped backup, app boots with defaults.
- [ ] Bad color input (e.g. `not-a-color`) is rejected with toast; existing value preserved.
- [ ] No regressions in theme toggle, status bar config, right-sidebar width, claudePins.
- [ ] RTL labels render correctly (per-line dir on the rare Hebrew/English mixed line).
- [ ] Build succeeds; dev server launches; manual smoke test passes.
