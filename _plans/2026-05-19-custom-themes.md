# Custom Themes Beyond Light/Dark

**Date:** 2026-05-19
**Status:** Plan draft, awaiting Yoav's review
**Council pass:** Yes, see "Council inputs incorporated" below

---

## Goals

- Replace the binary `light`/`dark` toggle with a real theming system that can host ~8–10 bundled palettes (Nord, Dracula, Solarized Light/Dark, Catppuccin Latte/Mocha, Gruvbox, Tokyo Night Day/Night, Rose Pine), an in-app theme editor, and import/export of theme JSON.
- Each theme owns the whole window: neutrals, accent, status colors, the CodeMirror code viewer, and chrome (tab strip, status bar, sidebar). One pick re-colors everything.
- Themes are upstream-authentic. "Catppuccin Mocha" actually looks like Catppuccin Mocha, not "dark + purple accent" (which is what today's preset is).
- Slot set is treated as a public API from day one so PR3 import/export and any future community marketplace are not gated on a slot rename.
- Day-zero accessibility: WCAG AA bundled, `prefers-reduced-motion`, `forced-colors` (Windows High Contrast), live contrast meter in the editor.

## Constraints

- Tauri + React + Tailwind v4. Tailwind v4 has `@theme` for compile-time tokens and `@theme inline` for binding tokens to external CSS vars. Class-based `dark` mode is already wired via `@custom-variant dark (&:where(.dark, .dark *))` in [src/index.css:15](src/index.css#L15).
- ~30 existing `dark:` utility sites in the JSX. Whatever we ship must not break those.
- All settings persistence goes through the existing `load_glyph_settings`/`save_glyph_settings` Rust commands. Schema versioning + migration is already a pattern.
- Per CLAUDE.md rules 9, 13, 14, 15, 16: Context7-verified, security-from-day-one, namespaced observability logs, settings audit, polished UI.
- Per memory `feedback_attachment_architecture.md`: user theme files live in `app_local_data_dir/themes/`, not in workspace or `%TEMP%`.
- Per memory `feedback_observability_first.md`: every code path that touches theming ships with `console.info('[glyph theme] …', { values })` from day one.

## Requirements

### Functional
1. A theme picker in Settings that lists all bundled themes as cards with swatches and a "Customize…" button.
2. Picking a theme re-colors the entire window in one frame (chrome, chat, code viewer, status bar).
3. Each bundled theme is upstream-authentic to within rendering fidelity. Latte and Mocha are sibling entries, not modes of one parent.
4. The accent override (existing setting) still works on top of any theme's default accent.
5. Existing "presets" stay, but each preset now references a `themeId` and adds typography/density on top.
6. The in-app theme editor (PR2) lets the user pick a color per slot with live preview and a live contrast meter.
7. Import/export theme JSON to/from disk (PR3). Imported themes survive app restarts and live in `app_local_data_dir/themes/<slug>.json`.

### Non-functional
- WCAG 2.1 AA contrast for the primary text/bg pair and the code viewer's fg/bg pair in every bundled theme. Tested with a unit test in PR1.
- `prefers-reduced-motion: reduce` disables theme transition animations.
- `forced-colors: active` (Windows High Contrast Mode) falls through to system tokens via a `@media` block in `index.css`.
- One bundled "High Contrast" theme that genuinely meets AAA.
- Theme swap on an open CodeMirror buffer doesn't trash the active selection or scroll position.
- Theme JSON files are size-capped (16KB), schema-validated, and slot-allowlisted; values are CSS-validated and reject `url(`, `@import`, `expression(`, `<`, `>`, `{`, `}`, `;`, `/*`.

### Out of scope (deferred, but unblocked by the slot set)
- Theme marketplace / GitHub org (`glyph-themes`).
- `glyph://theme/install?url=…` URL handler.
- Theme + keybindings + settings sync as a signed JSON bundle ("Glyph Sync").
- User-editable per-token CodeMirror syntax colors (PR3+ if requested).
- Terminal ANSI 16 slots (deferred until the terminal feature lands; named placeholders in the schema so the slot rename doesn't bite later).

---

## Alternatives considered

### Alternative A — Semantic-class layer + `@theme inline` (Recommended)
- New `--glyph-*` semantic-token CSS-var layer in `src/index.css`.
- A Tailwind `@theme` extension exposes new utility classes (`bg-surface-0`, `text-fg-1`, `border-default`, etc.) that point at those vars.
- One-time codemod migrates every `bg-white` / `bg-gray-*` / `text-gray-*` / `border-gray-*` site in JSX to the new semantic classes.
- Bundled themes live in `src/themes.css` as `[data-glyph-theme="nord"] { … }` blocks. A sibling TS array (`src/themes/registry.ts`) carries metadata (id, label, description, family group, swatches, CodeMirror theme key, AA contrast assertion).
- User themes write the same vars to `<html>` inline style at runtime.
- Keep `.dark` class as the resolved-mode hook for OS pref following and to preserve the ~30 existing `dark:` utility sites.

**Why:**
- Avoids the trap of rebinding Tailwind's `--color-white` and `--color-gray-*` (which would make `bg-white` silently mean "current theme bg" forever — a permanent debugging tax, flagged by the Contrarian and unanimously by peer reviewers).
- Codemod is high-touch but well-bounded (grep-able set of utility classes; one PR; visible in the diff).
- Single source of truth — built-in and user themes go through the same `--glyph-*` runtime layer.
- Slot set can grow without touching either Tailwind's defaults or `.dark`.

**Cost:**
- One-time codemod of ~50–150 utility-class sites. Real but bounded.
- Slot set must be locked before code lands (this is the one-way door).

### Alternative B — Per-theme class + duplicated stylesheets
- Each theme is its own class on `<html>` (`theme-nord`, `theme-dracula`, …).
- Stylesheet has per-class overrides duplicated across themes.

**Why not:** No single source of truth. Bundle size grows linearly. User-defined themes become second-class citizens (they need dynamic CSS injection that doesn't match how built-ins ship). Unanimous council dismissal.

### Alternative C — Drop `.dark` entirely; pure runtime CSS vars
- Kill the `.dark` class. Every theme set its vars inline on `<html>`.
- Migrate the ~30 `dark:` utility sites to a different pattern.

**Why not (per peer review pushback against First Principles):** Glyph's surface is half non-code (sidebar, tabs, tool cards, settings, modals). The 30 `dark:` sites pay for legitimate accent-collision fixes — they're not just tech debt. `.dark` as a resolved-mode hook is also where `prefers-color-scheme` and `forced-colors` integration naturally live. Throwing it out trades a real, working mechanism for a hypothetical purity.

**The valid kernel from this alternative is preserved in Alt A**: catalog model = siblings, not modes. `themeMode` does not exist as a setting.

---

## Recommended approach: Alt A, with these material amendments from the council pass

1. **Semantic-class layer instead of Tailwind neutral rebinding.** Don't override `--color-white` / `--color-gray-*` under `[data-glyph-theme=…]`. Add a new `@theme` extension that exposes `bg-surface-*`, `text-fg-*`, `border-*`, etc., and codemod the codebase off neutral utility classes. The `.dark` class stays.
2. **Lock the slot set first.** Final ~35 slots before any code lands. Stress-tested on paper against Nord, Catppuccin Latte, Tokyo Night Day before the codemod starts. Slot set is the one-way door.
3. **Catalog = siblings, not modes.** No `themeMode` axis. `catppuccin-latte` and `catppuccin-mocha` are independent entries grouped visually by family in the picker. Replace today's `theme: 'auto'` with `themeAutoPair: { light, dark }` (only Glyph's own defaults set this initially).
4. **Hardened validation.** Reject `url(`, `@import`, `expression(`, `<`/`>`/`{`/`}`/`;`/`/*`. Whitelist per-slot value shapes (color literals only). 16KB file cap. JSON Schema validation. CSS.supports as the final gate.
5. **PR1 ships a "lightness offset" tweak knob** so users aren't stranded for weeks waiting on the full editor (Contrarian's point).
6. **Accessibility from day 0.** AA contrast unit test for every bundled theme. `prefers-reduced-motion` skip-transitions. `forced-colors: active` fallthrough block. One bundled "High Contrast" theme that genuinely passes AAA.
7. **Platform deferred but enabled.** Slot set is a public API. Schema carries `themeSchemaVersion`. Document the schema in this plan so PR3 export can ship without a redesign.
8. **Theme vs Preset clarified.** Theme = pure palette (re-colors only). Preset = theme + typography + density bundle. Settings: "Theme" picker first, "Presets" labeled "Quick looks (theme + typography combined)".
9. **Fix the existing `catppuccin-mocha` lie.** Rewrite it to use the actual Catppuccin Mocha palette as part of PR1 — including a migration test so anyone with the old preset doesn't break.

---

## Slot set (~35 slots, locked before code lands)

Each slot is a CSS variable on `<html>` and a JSON Schema property. **All values must be CSS color literals**, no free-form strings.

### Surfaces (4)
- `--glyph-bg-0` — window background. The lowest, broadest surface.
- `--glyph-bg-1` — primary surface (panels, message area).
- `--glyph-bg-2` — raised surface (cards, dropdowns, code blocks).
- `--glyph-bg-3` — overlay/hover surface (active-tab bg, focused-row bg).

### Text (3)
- `--glyph-fg-1` — primary text.
- `--glyph-fg-2` — secondary text (timestamps, labels).
- `--glyph-fg-3` — tertiary/mute (placeholders, disabled labels).

### Borders (2)
- `--glyph-border-1` — default borders, dividers.
- `--glyph-border-2` — strong borders (active outline, selected row).

### Accent (3)
- `--glyph-accent` — primary accent (links, buttons, focus).
- `--glyph-accent-hover` — hovered/pressed accent.
- `--glyph-accent-fg` — text/icon color on top of `--glyph-accent`.

### Interaction (5)
- `--glyph-hover-overlay` — semi-transparent hover wash on rows.
- `--glyph-focus-ring` — keyboard focus ring color.
- `--glyph-selection-bg` — text-selection background.
- `--glyph-selection-fg` — text-selection foreground.
- `--glyph-scrim` — modal/overlay backdrop (with alpha).

### Status (4, each independent — info ≠ success)
- `--glyph-success`, `--glyph-warning`, `--glyph-error`, `--glyph-info`.
- Each also gets a `-fg` foreground variant (for text on a colored badge).

### Code (12)
- `--glyph-code-bg`, `--glyph-code-fg`.
- `--glyph-code-selection`, `--glyph-code-cursor`, `--glyph-code-gutter`.
- `--glyph-code-keyword`, `--glyph-code-string`, `--glyph-code-comment`, `--glyph-code-function`, `--glyph-code-number`.
- `--glyph-code-inline-bg` (inline `code` in chat — distinct from block bg).
- `--glyph-code-diff-add-bg`, `--glyph-code-diff-remove-bg`.

### Chrome (4)
- `--glyph-chrome-titlebar-bg` — Tauri titlebar tint (synced to OS via `setBackgroundColor`).
- `--glyph-chrome-tab-active-bg`, `--glyph-chrome-tab-inactive-bg`.
- `--glyph-chrome-status-bg`.

### Scrollbar (2)
- `--glyph-scrollbar-thumb`, `--glyph-scrollbar-thumb-hover`.

### Reserved (named placeholders, not yet rendered — prevents future slot rename)
- `--glyph-terminal-ansi-0..15` — terminal palette, deferred until the terminal feature lands.

**Slot count active in PR1: ~35.** Reserved slots are declared in the JSON Schema with `"x-deferred": true` so consumers know they exist but renderers don't consume them yet.

---

## Architecture details

### CSS layer (`src/index.css`)
- Replace today's `.dark { --color-white: …; --color-gray-50: …; … }` block. The `.dark` class stays, but it sets `--glyph-*` semantic tokens instead of rebinding Tailwind neutrals.
- Add a new `@theme` extension exposing semantic utility classes:
  ```css
  @theme {
    --color-surface-0: var(--glyph-bg-0);
    --color-surface-1: var(--glyph-bg-1);
    --color-surface-2: var(--glyph-bg-2);
    --color-surface-3: var(--glyph-bg-3);
    --color-fg-1: var(--glyph-fg-1);
    --color-fg-2: var(--glyph-fg-2);
    --color-fg-3: var(--glyph-fg-3);
    /* … */
  }
  ```
  This gives us `bg-surface-0`, `text-fg-1`, etc. as real Tailwind utilities (per Tailwind v4 docs verified via Context7).
- A new `@media (forced-colors: active)` block falls back to system tokens (`Canvas`, `CanvasText`, `LinkText`, `Mark`, `ButtonFace`, `ButtonText`).
- A `@media (prefers-reduced-motion: reduce)` block disables any `transition` declarations applied during theme swap.

### Bundled themes (`src/themes.css` + `src/themes/registry.ts`)
- `src/themes.css` declares each theme as a `[data-glyph-theme="<id>"] { --glyph-…: …; }` block.
- `src/themes/registry.ts` exports `BUNDLED_THEMES: readonly ThemeMeta[]`:
  ```ts
  interface ThemeMeta {
    id: string                // slug, e.g. 'catppuccin-mocha'
    label: string             // display name, i18n key
    description: string       // i18n key
    family: string            // 'catppuccin', 'solarized', 'glyph', …
    appearance: 'light' | 'dark'  // for grouping in the picker and OS-pref pairing
    swatches: [string, string, string, string]  // bg, fg, accent, code-bg for the card preview
    codeMirrorThemeKey: 'vscode-light' | 'vscode-dark' | 'dracula' | 'nord' | 'catppuccin-latte' | 'catppuccin-mocha' | 'tokyo-night-day' | 'tokyo-night' | 'solarized-light' | 'solarized-dark'
    aaContrastVerified: true  // tested via a unit test in PR1, never `false`
  }
  ```
- Initial catalog (PR1):
  - `glyph-light`, `glyph-dark` (today's renamed)
  - `high-contrast` (AAA-passing, replaces today's misnamed entry)
  - `catppuccin-latte`, `catppuccin-mocha` (replaces the current `catppuccin-mocha` lie)
  - `nord` (dark-only)
  - `dracula` (dark-only)
  - `solarized-light`, `solarized-dark`
  - `tokyo-night-day`, `tokyo-night`
  - `gruvbox-light`, `gruvbox-dark`
  - `rose-pine` (dark-only), `rose-pine-dawn` (light sibling)

### User themes (PR3)
- Stored as `app_local_data_dir/themes/<slug>.json`.
- Loaded via two new Rust commands: `glyph_list_user_themes` and `glyph_load_user_theme`. Writing happens through `glyph_save_user_theme` and `glyph_delete_user_theme`.
- JSON schema (versioned via `themeSchemaVersion: 1`) validated in Rust before the renderer ever sees the bytes. Renderer additionally validates each slot via `CSS.supports('color', …)` before writing to `<html>`.

### Settings shape (migration)
- New fields under `GlyphSettings`:
  ```ts
  interface GlyphSettings {
    // …existing
    themeId: string                                 // bundled id or user slug
    themeAutoPair?: { light: string; dark: string } // for follow-OS users; only set on first run with the Glyph defaults
    themeLightnessOffset: number                    // [-10, +10], default 0 — PR1's stranding-mitigation knob
    // theme: ThemeChoice   <-- removed, migrated
    // appearance.accentColor stays, becomes an override
  }
  ```
- Migration (one-shot at load):
  - `theme: 'light'` → `themeId: 'glyph-light'`, no `themeAutoPair`.
  - `theme: 'dark'` → `themeId: 'glyph-dark'`, no `themeAutoPair`.
  - `theme: 'auto'` → `themeId: 'glyph-light'` (initial render), `themeAutoPair: { light: 'glyph-light', dark: 'glyph-dark' }`.
  - Existing preset `catppuccin-mocha` (the lie) → unchanged preset id, but its patch now writes `themeId: 'catppuccin-mocha'`, not `theme: 'dark' + accent: '#cba6f7'`.
  - `appearance.accentColor` stays exactly as-is; the runtime applier writes it AFTER the theme's default accent, so it wins.
- Migration test in PR1: a saved settings file from before the change loads, applies, and renders identically to before (modulo the corrected Catppuccin colors).

### Apply pipeline (runtime)
1. `applyTheme(themeId, themeAutoPair, themeLightnessOffset, accentOverride)` resolves which theme to render.
   - If `themeAutoPair` is set, pick `light` or `dark` per OS via `matchMedia('(prefers-color-scheme: dark)')`.
   - Otherwise use `themeId` directly.
2. Set `<html data-glyph-theme="<resolved>">`. CSS does the rest for bundled themes.
3. For user themes, also write each `--glyph-*` var as inline style on `<html>`.
4. If `themeLightnessOffset !== 0`, post-process surfaces ±offset% L and text ∓offset% L via a CSS calc layer applied as inline style.
5. If `accentOverride` is set, write `--glyph-accent` / `--glyph-accent-hover` / `--glyph-accent-fg` inline (with `accent-hover` derived as -8% L, `accent-fg` derived as either white or near-black depending on luminance).
6. Add/remove the `.dark` class on `<html>` matching the resolved theme's `appearance` field (so existing `dark:` utility sites still work).
7. Set the Tauri window background color (`setBackgroundColor`) + Win32 `hbrBackground` (`glyph_set_window_class_bg`) to `--glyph-bg-0` so the sidebar resize doesn't expose a stale strip (existing pattern).

### Code viewer integration
- The `codeMirrorThemeKey` field on each `ThemeMeta` maps to one of the bundled CodeMirror themes. PR1 only needs to add `dracula`, `nord`, `catppuccin-latte`, `catppuccin-mocha`, `tokyo-night-day`, `tokyo-night`, `solarized-light`, `solarized-dark` packages (we already have `vscode-light` and `vscode-dark`). All bundled, no code-split (~40KB gzipped total).
- The existing `codeViewer.theme` setting becomes an *override*. If `'auto'`, the active theme's `codeMirrorThemeKey` wins.

### Theme editor (PR2)
- Modal in Settings. Live preview pane on one side, slot pickers on the other.
- Per-slot color picker uses native `<input type="color">` (already in use for accent — no new dependencies).
- Live contrast meter under each text/bg slot pair shows the WCAG ratio with AA/AAA badges.
- "Save as…" stores to `app_local_data_dir/themes/<slug>.json` via the PR3 plumbing (so PR2 actually waits for PR3's storage layer — see Phasing notes).
- Per rule 16: editor has clear empty/loading/error states; "Start from <theme>" dropdown so users aren't picking 35 colors from scratch.

### Import/export (PR3)
- "Export" writes the current resolved theme to `<slug>.json` via a file save dialog.
- "Import" reads a JSON file (drag-drop or file dialog), validates against the schema in Rust + slot allowlist in TS + CSS.supports per value, and stores into `app_local_data_dir/themes/`.
- Malformed files: per-field rejection in the validator, surfaced as a non-modal toast with the specific slot/reason that failed.

---

## Security plan (rule 13)

| Threat | Mitigation |
|---|---|
| Malicious JSON injects script via CSS | Reject any value containing `url(`, `@import`, `expression(`, `<`, `>`, `{`, `}`, `;`, `/*`. CSS.supports gate per value. |
| `url()` exfiltration via custom-property — fetches arbitrary origins for tracking | Same regex block above. No slot value is allowed to contain `url(`. |
| Large-file DoS via 50MB theme.json | 16KB hard cap enforced in Rust before parse. |
| Slot-name injection (theme defines `--glyph-token-that-runs-something`) | Slot allowlist in both Rust (parse) and TS (apply). Unknown slots are dropped. |
| Schema-version downgrade attack | `themeSchemaVersion` is required and clamped to supported range; unknown versions are rejected with a user-facing error. |
| Tamper with disk while app runs | File mtimes tracked; re-read on focus return. Failed re-read falls back to current in-memory theme, never to defaults silently. |
| Sensitive PII leaking into theme metadata (description fields) | Theme JSON has no free-form text fields. `name` is required, validated as `[a-zA-Z0-9 _-]{1,60}`. `description` (optional) `.{0,200}` printable ASCII + a Hebrew range. |

Per CLAUDE.md rule 13 we will go online before PR3 to verify current best practices for CSS injection mitigation and Tauri filesystem-command authorization. Both stacks evolve.

---

## Observability plan (rule 14)

All logs use the `[glyph theme …]` namespace. Boolean and numeric values are always logged with their actual values, not just "X happened".

**Apply path:**
- `console.info('[glyph theme] applyTheme called', { themeId, themeAutoPair, themeLightnessOffset, accentOverride })`
- `console.info('[glyph theme] resolved variant', { input: themeId, resolved: actualThemeId, fromAutoPair: boolean, osDark: boolean })`
- `console.info('[glyph theme] data-glyph-theme set', { value: actualThemeId })`
- `console.info('[glyph theme] dark class', { added: boolean })`
- `console.info('[glyph theme] window bg synced', { r, g, b })`
- `console.info('[glyph theme] lightness offset applied', { offset, slotsAdjusted: count })`
- `console.info('[glyph theme] accent override applied', { accent, derivedHover, derivedFg })`

**Editor path (PR2):**
- `console.info('[glyph theme editor] open', { startingFrom: themeId })`
- `console.info('[glyph theme editor] slot changed', { slot, value, contrastRatio })`
- `console.info('[glyph theme editor] save attempted', { slug })`

**Storage path (PR3):**
- `console.info('[glyph theme storage] list', { count })`
- `console.info('[glyph theme storage] load', { slug, schemaVersion, size })`
- `console.info('[glyph theme storage] save', { slug })`
- `console.warn('[glyph theme storage] import rejected', { slug, reason, slot? })`

Backend (Rust) mirrors with `log::info!("[glyph theme] …")` so both sides agree.

---

## Settings audit (rule 15)

| Knob | Group | Default | Notes |
|---|---|---|---|
| Theme picker | Appearance > Theme | `glyph-light` (or auto-paired) | New section above the existing Presets. |
| Theme follows OS (auto-pair) | Appearance > Theme | `true` for fresh installs (Glyph defaults) | Single toggle. When off, the picker controls directly. |
| Lightness offset | Appearance > Theme | `0` | Slider [-10, +10]. Per-theme tweak without the full editor. |
| Accent color override | Appearance > Accent | unset (uses theme default) | Existing knob, now layered on top of theme. |
| CodeMirror theme | Code viewer | `'auto'` (follows active theme) | Existing knob; the `'auto'` choice now means "follow active theme's `codeMirrorThemeKey`". |
| Editor: open | Appearance > Theme > "Customize…" | n/a | Button. |
| Reduced motion (read-only) | Appearance > Accessibility | from OS | Status row showing the OS setting and that theme transitions are disabled when active. |
| High Contrast: bundled theme | Appearance > Theme catalog | listed under "Accessibility" family | Marked AAA in the card. |

**Deliberately NOT exposed:**
- Per-slot color editing outside the modal editor (would clutter the main Settings page).
- CodeMirror per-token syntax colors (deferred to PR3+ if requested; the bundled CM theme is a single knob).
- Theme JSON path / filesystem location (power-user only; surfaced via "Open themes folder" in the editor footer).

---

## UI/UX plan (rule 16, rule 10)

### Settings > Appearance > Theme
- Header: "Theme" with one-line hint.
- Toggle: "Follow system" (default on for fresh installs).
- Card grid below the toggle. Each card shows: theme name, 4-swatch row (bg, fg, accent, code-bg), family chip (Catppuccin / Solarized / Glyph / Accessibility), AA/AAA badge. Selected card has a 2px accent ring.
- "Customize…" button at the bottom of the grid opens the editor modal.
- "Open themes folder" link (PR3) at the bottom-right.

### Editor modal
- Two-pane layout: live preview (rendering the actual chat surface, code viewer, status bar) on the left; slot pickers grouped by category on the right.
- Each slot row: label, color swatch, color input, contrast meter (if applicable).
- "Start from…" dropdown at the top to clone any bundled theme.
- Footer: "Cancel" / "Save" (Save is disabled until at least one slot passes AA on its bg pair).

### Picker affordances
- Cards are keyboard-navigable (`Tab` between, `Enter` to pick).
- `prefers-reduced-motion: reduce` disables the ring animation and the cross-theme crossfade.
- Switching themes is instant — no loading state, no spinner.

### Theme vs Preset clarity
- Settings layout: "Theme" section first, with the explainer hint "Re-colors the whole window." Then "Presets" below it, hint: "Quick looks (theme + typography + density combined)."
- Preset rows now show the underlying theme name as a chip ("Hebrew Reading · Glyph Light").

### Failure / empty states
- No user themes yet: "No saved themes. Create one with Customize, or import a `.json`."
- Theme failed to load: stays on previous theme, toast: "Couldn't load <name>. Falling back to <previous>."
- Editor save failed: toast with the reason; the editor stays open with the unsaved state.

---

## Phasing

> **Sized correction (2026-05-19):** The original PR1 estimate of "50–150 codemod sites" was wrong. Actual count is 634 line-occurrences of `bg-white` / `bg-gray-*` / `text-gray-*` / `border-gray-*` across 5 files (419 in `src/App.tsx` alone), likely 1500–2000 individual class instances. Each requires a per-occurrence semantic decision (surface vs hover state vs neutral chrome; primary text vs secondary vs disabled). PR1 was split into PR1a + PR1b so the codemod doesn't block the foundation.

### PR1a — Foundation, bundled catalog, picker, lightness offset (no codemod)
**Scope:**
- Slot set locked in [src/themes/registry.ts](src/themes/registry.ts) as `SLOT_KEYS` const + JSON Schema in [_plans/2026-05-19-theme-schema.json](_plans/2026-05-19-theme-schema.json). 44 active + 16 reserved.
- PR1a launch slate: 6 bundled themes (Glyph Light/Dark, Catppuccin Latte/Mocha, Nord, Tokyo Night Day). Stress-tests the slot set on three real palettes before expanding to the full 12.
- `src/index.css` rewrite: defaults for every `--glyph-*` token, `.dark` overrides, new `@theme` extension exposing `bg-surface-*` / `text-fg-*` / `border-*` semantic utilities, `prefers-reduced-motion` + `forced-colors: active` blocks.
- New `applyTheme` pipeline (resolved-variant + lightness offset + accent override). Writes every `--glyph-*` token + transitionally also writes `--color-white` and `--color-gray-*` so existing utility classes keep working until PR1b's codemod lands. **The Contrarian's trap is present here but explicitly bounded to PR1a → PR1b.**
- Settings migration: schemaVersion bump, `theme: …` → `themeId` + optional `themeAutoPair`, `themeLightnessOffset` defaulted to 0.
- Migration test: pre-PR settings file loads to identical rendered output (modulo corrected Catppuccin colors).
- AA contrast unit test for every bundled theme's `fg-1`/`bg-0` and `code-fg`/`code-bg` pair.
- Theme picker UI in Settings (cards + lightness slider). Existing 5 presets rewritten to reference `themeId` instead of `theme` + `accentColor`.
- Fix the `catppuccin-mocha` preset lie: now uses the real Catppuccin Mocha palette through `themeId: 'catppuccin-mocha'`.

**Out of PR1a:** the codemod itself, in-app editor, JSON file storage, per-slot pickers.

### PR1b — The codemod + the remaining 6 bundled themes
**Scope:**
- Codemod every `bg-white` / `bg-gray-*` / `text-gray-*` / `border-gray-*` / related dark: variants in JSX to the semantic classes from PR1a's `@theme` extension. File-by-file, in a focused session. Each file lands as its own commit so review can scan per-surface (App.tsx is the heavy lift).
- Remove the transitional `--color-white` / `--color-gray-*` overrides from `applyTheme` (the Contrarian's trap is gone after the codemod).
- Add the remaining 6 bundled themes: High Contrast (AAA), Dracula, Solarized Light/Dark, Tokyo Night (dark), Gruvbox Light/Dark, Rose Pine Dawn/Main. Wires the matching CodeMirror theme packages.
- Visual regression sweep: side-by-side screenshots of the chat surface, code viewer, status bar, tab strip, settings, and modals under every bundled theme.

**Out of PR1b:** in-app editor, JSON file storage.

### PR2 — Editor with live preview + contrast meter
**Scope:**
- Editor modal (UI from "UI/UX plan").
- Live contrast meter per slot pair.
- "Save as…" persists to `app_local_data_dir/themes/<slug>.json` via the storage commands (these get added in PR2 alongside the editor — PR2 *and* the storage plumbing ship together, otherwise the editor has nowhere to write).
- "Start from…" dropdown.

**Out of PR2:** export to user's chosen disk location; import from disk.

### PR3 — Import / export / share
**Scope:**
- File save dialog for "Export theme…".
- File open dialog + drag-drop for "Import theme…".
- Rust-side schema validation before the renderer sees the bytes (defense in depth).
- Per-slot validation error surfacing in the import dialog.
- Documentation: `themes.glyph.dev`-equivalent schema doc in the repo's `docs/` (no live URL; the schema is the API).

**Out of PR3 (deferred to a future spike):** marketplace, URL handler, sync.

---

## Open questions

1. **Lightness offset semantics.** Linear ±L% in OKLCH or HSL? OKLCH preserves perceived lightness better but the spec is newer. Tailwind v4 uses OKLCH internally — probably go OKLCH. Verify in PR1 with eyes-on testing.
2. **Theme catalog growth path.** Once we have 14 bundled themes, when does the picker need search/filter? Probably 20+. Defer until users hit it.
3. **Font pairing per theme.** Should themes ship a default font family (Catppuccin has Maple Mono unofficially associated)? Recommendation: NO for v1 — keep font axis fully orthogonal so users keep their typography settings when switching themes. Revisit if anyone asks.
4. **Theme + Hebrew RTL interaction.** Does the picker grid feel right under `dir="rtl"`? Probably yes (CSS Grid is direction-aware), but verify with a Hebrew screenshot in PR1.
5. **`themeAutoPair` for user-created themes.** Should user themes also be able to declare a `light`/`dark` pair? Yes, but only if the user explicitly opts in by creating both halves. Defer the pairing UI to PR2's editor.

---

## Council inputs incorporated

- **Contrarian's three "fatal flaws"** → addressed in §"Recommended approach" amendments 1, 2, and 4; PR1 lightness-offset knob addresses the stranding complaint.
- **First Principles' "kill `themeMode`"** → adopted as the sibling catalog model (amendment 3). The dissent on dropping `.dark` is rejected with reasoning preserved in §Alternatives.
- **Expansionist's "slot set is the API"** → adopted as §Out of scope but the slot set is explicitly designed as a public API; `themeSchemaVersion` and named-but-deferred terminal ANSI slots prevent the slot rename that hurts later.
- **Outsider's "who asked for this / lazy-user test"** → user explicitly chose the full roadmap; theme/preset clarification, no-silent-toggles via siblings, and catppuccin-mocha fix all in.
- **Executor's 5-commit shape** → PR1 follows roughly that structure but with the codemod-to-semantic-classes step inserted between "add vars" and "wire `@theme`".
- **Universal blind spot (accessibility)** → first-class in §Non-functional requirements and the editor's contrast meter.
- **Peer reviewer's "live theme switch on open CodeMirror"** → flagged in §Non-functional; transition strategy is "swap the editor extension in place, preserve selection + scroll position." Verify in PR1.

---

## Acceptance criteria

PR1 is done when:
- [ ] All 12 bundled themes render correctly in the chat surface, code viewer, status bar, tab strip, and sidebar.
- [ ] Picker UI matches the §UI/UX layout.
- [ ] Migration test passes from a pre-PR settings file.
- [ ] AA contrast unit test passes for every bundled theme.
- [ ] `prefers-reduced-motion` disables transitions (manual test on Windows + a screenshot).
- [ ] `forced-colors: active` makes the app legible under Windows High Contrast (manual test).
- [ ] `catppuccin-mocha` preset now uses the real Catppuccin Mocha palette and renders accordingly.
- [ ] Lightness offset slider visibly shifts both light and dark themes without losing contrast at offset = ±10.
- [ ] All theme code paths emit namespaced `[glyph theme]` logs (rule 14).
- [ ] Hebrew RTL screenshot of the picker grid looks right.

PR2 done when:
- [ ] Editor modal opens, saves, and survives an app restart.
- [ ] Contrast meter updates live and gates the Save button on AA.
- [ ] User themes appear in the picker grid below bundled themes.

PR3 done when:
- [ ] Export writes a valid `.json` that re-imports cleanly.
- [ ] Import rejects malformed files with a slot-specific reason.
- [ ] Schema doc lives in `docs/themes-schema.md`.
