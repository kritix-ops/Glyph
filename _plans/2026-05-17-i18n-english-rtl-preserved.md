# i18n: add English, preserve full RTL for Hebrew content

Date: 2026-05-17
Driver: Yoav asked to add language switching (starting with English), with the user choosing the UI language and "default language" via settings. The non-negotiable: when a user writes a prompt in an RTL language (Hebrew), the response must render fully RTL with correct alignment — exactly how the current Hebrew-only build behaves.

## Goal

Ship a Hebrew↔English UI toggle that:

1. Auto-detects the user's language from the OS on first launch, persists to `glyphSettings.json`, can be overridden in Settings.
2. Translates every user-visible string (~280 across `src/` + the Rust tray menu) cleanly.
3. Flips the entire UI direction (`<html dir>`, sidebars, padding, alignment, native context menus) to match the UI language. Hebrew = RTL, English = LTR.
4. Keeps **content direction per-line** via the existing `detectDir(line)` rule. A Hebrew prompt in an English UI still renders right-aligned RTL inside the message bubble.
5. Localizes dates, times, numbers, and relative-time output (`Intl` with the active locale).

## Constraints / non-goals

- Two languages this round: `he` and `en`. Architecture must support adding more (Arabic, Russian, etc.) without refactor.
- No first-launch modal. OS auto-detect + setting override only.
- No translation memory / cloud sync. Locale files live in the repo.
- Tray menu (Rust side) localizes via a Tauri command that takes a pre-resolved labels object from the frontend. Rust does not re-implement i18next.
- Slash command identifiers (`/init`, `/agents`, etc.) stay literal — they're commands, not translatable text. Only their descriptions and UI labels translate.
- Tech-name placeholders (`TypeScript / Rust / Python`, `Read, Glob, Grep, Edit`, `code-reviewer`) stay literal in both languages.
- The chat prompt the LLM receives is unchanged. Only Glyph UI strings are translated.

## Architecture

**Library**: `react-i18next` + `i18next` + `i18next-browser-languagedetector`. Bundled, MIT-licensed, ~15 KB gzipped added. Reasons over a DIY helper:
- Type-safe via `CustomTypeOptions` (compile-time errors on missing keys).
- `Trans` component handles JSX with embedded markup (Glyph has plenty of strings with `<code>`, `<span>`, `<strong>` inline) cleanly.
- Built-in plural / interpolation / fallback handling.
- Future-proof for adding more languages or community contributions.

**Detection order**: `glyphSettings.language` → `navigator.language` (first match: `he*` → `he`, else `en`) → hardcoded `he` fallback. The fallback is Hebrew (not English) because the existing user base is Hebrew-first; an unrecognized locale should not silently flip Hebrew users to English.

**Storage**: Extend `GlyphSettings` with `language: 'he' | 'en' | 'system'`. `'system'` means follow OS detection; explicit `'he'`/`'en'` overrides. Default on first install: `'system'`.

**File layout** (no HTTP backend — bundle inline):

```
src/i18n/
  index.ts                 ← init + detector + getInitialLanguage()
  locales/
    he.ts                  ← Hebrew translations (existing copy lives here)
    en.ts                  ← English translations (new)
  i18next.d.ts             ← CustomTypeOptions for type-safe t()
```

**Namespaces** (one namespace per logical grouping; keeps each file under ~80 keys for review):
- `common` — buttons, generic actions, ARIA labels (סגור / Close, רענן / Refresh, ביטול / Cancel)
- `chrome` — top bar, status line, tray, tabs, sidebars
- `chat` — message bubbles, input, queue, voice
- `palette` — slash-command palette descriptions + categories
- `panels` — modal/panel chrome (agents, hooks, plugins, skills, statusline, init, branch, resume, etc.)
- `settings` — Settings view (`SettingsView.tsx`)
- `errors` — error messages, install-status, missing-claude prompts, login flow
- `notices` — addNotice() text templates
- `bypass` — bypass-permissions modal + warning

Each component imports the namespaces it needs: `useTranslation(['common', 'chat'])`.

**Direction handling** (the non-trivial bit):
- `<html dir>` is set by an effect that mirrors `i18n.language`: `he` → `rtl`, `en` → `ltr`. Same effect updates `<html lang>`.
- Every component that currently hardcodes `dir="rtl"` on its layout container (`RightSidebar`, `FindBar`, modal headers, etc.) drops the literal and inherits from `<html>`. The handful of places that intentionally pin LTR for code/paths/IDs stay as-is.
- Per-line `detectDir(line)` continues to drive message bubbles and find-bar snippets. Confirmed working in both UI directions; no change needed.
- The `wrapLtr()` helper that uses Unicode FSI/PDI isolates stays — it's direction-agnostic.

**CSS migration (staged)**: Convert physical Tailwind classes to logical ones in the order below. Each stage is its own commit so visual regressions can be bisected.
1. Layout chrome — sidebars, tab strip, modals, top bar, status line.
2. Form chrome — input fields, dropdowns, buttons, palette rows.
3. Inline icons + badges — emoji-prefixed labels, dot indicators, color swatches.
4. Long tail — `text-left`/`text-right` inside diff/shell blocks (audit one-by-one; some MUST stay physical because the inner content is forced LTR).

Specifically: `ml-` → `ms-`, `mr-` → `me-`, `pl-` → `ps-`, `pr-` → `pe-`, `text-left` → `text-start`, `text-right` → `text-end`, `border-l` → `border-s`, `border-r` → `border-e`, `rounded-l*` → `rounded-s*`, `rounded-r*` → `rounded-e*`, `left-` → `start-`, `right-` → `end-`. Each conversion verified by toggling the language and screenshotting both directions.

**Settings UI** (extending `SettingsView.tsx`):
- New section "שפה / Language" with:
  - Radio group: System / עברית / English.
  - Live preview: the panel itself reflows immediately on selection.
- Section is placed at the top of the Appearance category (before accent color) because language is the most consequential cosmetic choice.

**Rust tray menu**: Tray text comes from the frontend. On `glyph:language-changed` event, the frontend invokes a Tauri command `update_tray_labels({ show, newSession, quit })` with localized strings; Rust replaces the tray menu items. No `t()` in Rust.

**Intl formatters**: Replace the hardcoded `he-IL` in `formatRelativeTime`, `toLocaleString('he-IL')`, etc. with the active language: `he` → `he-IL`, `en` → `en-US`. Single `getActiveLocale()` helper so future languages don't require chasing call sites.

## Steps (staged commits)

1. **Foundation** — add deps, scaffold `src/i18n/`, integrate `<I18nextProvider>` in `main.tsx`, ship Settings UI section, OS detection, direction effect on `<html>`. Translate a verification slice: tray menu, Settings panel, Account & Usage panel, top-bar buttons. Verify English-mode UI flips correctly end-to-end with this slice before extracting the long tail. **Gate: Yoav reviews both modes in the browser.**

2. **Mass extraction** — pull every Hebrew literal into the locale files. One namespace at a time, one PR-sized chunk at a time. Each chunk: extract → add English translation → verify in both modes. Order: `common` → `chrome` → `chat` → `palette` → `panels` → `notices` → `errors` → `bypass` → `settings` (already partially done in step 1).

3. **CSS migration** — staged physical → logical conversion per the order above. Each stage screenshots both modes.

4. **Intl formatters** — date, time, number, relative-time. Replace `he-IL` literals.

5. **Slash-command descriptions** — long-form Hebrew explanations in the palette get English equivalents. Command names (`/init`, etc.) untouched.

6. **QA pass** — golden path + edge cases in both languages, content-direction smoke test (Hebrew prompt in English UI, English prompt in Hebrew UI).

## Rejected alternatives

- **DIY typed `t()` helper.** Considered for the small string count (~280) and zero deps. Rejected because `Trans` component support is non-trivial to hand-roll, and we have plenty of strings with inline `<code>`, `<span dir="ltr">`, and link markup. Hand-rolling that for a 280-string app costs more than the 15 KB library overhead.
- **`react-intl` (FormatJS).** Better grammar (ICU plurals, gender, ordinals). Rejected because Hebrew↔English doesn't need the grammatical depth, and the bundle is ~2× react-i18next's.
- **Per-session language.** A future feature, not now. Adds modal complexity, prompt-language inference, and per-session state without clear payoff.
- **HTTP backend for translations.** Tauri desktop app, no network for static UI strings, no advantage.
- **Cookie/localStorage as primary source.** We have `glyphSettings.json` already; one source of truth.
- **Defer the CSS migration again.** Would mean English mode looks visually wrong (sidebar on the right in English, padding flipped, etc.). Not acceptable when shipping a language toggle.

## Security

No new attack surface:
- Locale files are static repo content. No remote fetch.
- Interpolation values pass through `escapeValue: false` (React handles escaping), so no XSS regression.
- Language setting is one of three strings (`'system' | 'he' | 'en'`); validated on read. Malformed values fall back to `'system'`.
- No PII leaves the process. Detection reads `navigator.language` locally.

## Observability

Per global rule 14, every meaningful step logs a `[glyph i18n ...]` line on first wire-up:
- `[glyph i18n boot]` — chosen language, source of choice (`system|stored|fallback`).
- `[glyph i18n change]` — old → new language, trigger (`settings|tray|hotkey`).
- `[glyph i18n missing]` — key + namespace + active language. `saveMissing: true` in the i18next config writes missing keys to a Rust file so dropped keys surface during dev without polluting the production locale files.
- `[glyph i18n dir]` — direction applied to `<html>` and old direction.
- `[glyph tray locale]` — labels Rust received, current language.

All logs at `console.info` with the bracketed namespace.

## QA pass

For each language (`he`, `en`):

- Launch with `glyphSettings.language` unset → OS-detected language applied.
- Launch with `glyphSettings.language = 'he'` / `'en'` / `'system'` → respective behavior.
- Change language live via Settings → all chrome reflows, no reload needed.
- Tray menu in the OS language.
- Open the Account & Usage panel → all labels translated, login flow flows.
- Type a Hebrew prompt in **English** UI → input dir flips to RTL on the Hebrew line, message bubble renders RTL, response renders RTL.
- Type an English prompt in **Hebrew** UI → input dir LTR for that line, bubble LTR.
- Right-click a tab, archive, sidebar row → native context menu in active language.
- Slash palette `/`, file palette `@` → search placeholder + descriptions in active language.
- Find bar `Ctrl+F` → bar chrome in active language; per-line snippet direction unchanged (per content).
- Settings panel "Reset all settings" → confirmation copy in active language.
- Bypass permissions modal → red warning copy in active language.
- Relative time on archived tabs ("לפני 5 דקות" / "5 minutes ago") in active locale.
- All keystroke labels (`Ctrl/Cmd + T`, etc.) stay literal in both languages.
- F12 / DevTools console: no `[glyph i18n missing]` warnings for any flow walked above.

## Open questions

- **Mixed-language UI string handling**: an English string includes a Hebrew product name ("the כישורים editor" — unlikely but possible) — do we keep it inline or pin a `bdi`? Default: inline; `bdi` only if specific cases break.
- **What about Arabic/Persian later**: architecture supports it. We won't ship them in this round but we will not write code that assumes `he ⇔ rtl` is the only RTL pair.
