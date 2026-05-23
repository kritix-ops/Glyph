# Contributing to Glyph

Glyph is a small project with a deliberate architecture. Most changes are straightforward — edit one or two files, run `npm run tauri dev`, ship a PR. A few areas have moving parts that are worth knowing about before you touch them.

## Getting set up

```powershell
git clone https://github.com/kritix-ops/Glyph.git
cd Glyph
npm install
npm run tauri dev      # dev with HMR
npm run lint           # ESLint
npm run test           # runs eslint + tsc + cargo test
npm run build          # production frontend bundle (also validates CSP hash)
```

The first `cargo` compile pulls Tauri's dep tree and takes a few minutes. Subsequent builds are fast.

## Project layout

```
src/                      React frontend (TypeScript)
  App.tsx                 Top-level component. Large but stable.
  FileViewerModal.tsx     CodeMirror file viewer (lazy-loaded)
  TransientPtyModal.tsx   xterm.js terminal modal (lazy-loaded)
  SettingsView.tsx        Settings panel
  themes/registry.ts      Bundled themes catalog + slot keys
  i18n/locales/            en.ts + he.ts translation tables
  bootTimeline.ts         performance.mark helpers + BootSnapshot

src-tauri/src/            Rust backend
  lib.rs                  Tauri builder, plugins, setup(), invoke handlers
  boot.rs                 Splash window orchestration
  boot_manifest.rs        Rust-side theme resolver injected as window.__GLYPH_BOOT__
  dispatch.rs             stream-json event dispatcher
  drift.rs                Claude coverage drift detector
  ...

public/
  splash.html             Splash window content (loaded by boot.rs)
  splash-bg.js            Splash background-color bootstrap
  favicon.svg, logos      Brand assets

_plans/                   Approved plans for ongoing work. Read these before touching nearby code.
```

## The boot path

The startup sequence touches enough files that it's worth naming them in one place. **You almost never need to edit these unless you're explicitly changing startup behavior.** If you find yourself touching one, glance through [_plans/2026-05-22-startup-performance.md](_plans/2026-05-22-startup-performance.md) first — the plan explains why each piece exists and what guarantees it provides.

| File | Role |
|---|---|
| [src-tauri/src/lib.rs](src-tauri/src/lib.rs) `pub fn run()` | The very first line captures `BOOT_START: OnceLock<Instant>` so the JS perf timeline can anchor `glyph:process-start`. Reads two settings values from disk (`rememberWindowState`, `showSplashOnLaunch`) before the Tauri builder runs. The `setup` closure restores window geometry, spawns the splash, installs the `glyph-ready` listener, and arms the 4-second watchdog. |
| [src-tauri/src/boot.rs](src-tauri/src/boot.rs) | Splash orchestration. Owns the `glyph-ready` event handshake, the 200ms CSS fade, the 50ms stagger, and the main-window reveal. `MAIN_REVEALED: OnceLock` guards the reveal so the listener and watchdog can't double-fire. |
| [src-tauri/src/boot_manifest.rs](src-tauri/src/boot_manifest.rs) | Rust-side resolver for the user's theme. Reads `glyph-settings.json`, mirrors a small subset of the bundled themes (bg-0, bg-1, fg-1 + appearance + dir + lang), and injects `window.__GLYPH_BOOT__` via `webview.eval()` before any module JS runs. The 15 bundled themes' swatches are hardcoded here — when you add or rename a theme in `src/themes/registry.ts`, update the `BUNDLED_THEME_DATA` table at the top of this file too. The `bundled_theme_data_covers_known_ids` unit test catches duplicate ids but **does not detect a theme missing from the Rust side** — that would surface as a `[boot manifest] skipped` log on launch. |
| [public/splash.html](public/splash.html) | Splash visual. Pure inline CSS, no JS. References [public/splash-bg.js](public/splash-bg.js) async for the theme-matched background color. Don't add inline `<script>` blocks — the existing CSP `script-src` only allows the SHA-256 hashed inline script in `index.html`, not splash. |
| [index.html](index.html) | The single inline `<script>` block reads `window.__GLYPH_BOOT__` first, falls back to `localStorage.getItem('glyph-boot-snapshot')`, then to `index.css` defaults. **Any byte change to this script changes its SHA-256 hash and will fail `npm run build` until you update the `'sha256-...'` value in [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json)'s `script-src`.** The `glyph-csp-hash-guard` Vite plugin in [vite.config.ts](vite.config.ts) prints the new hash on drift, ready to paste. |
| [src/main.tsx](src/main.tsx) | First imports are `@fontsource-variable/heebo` + `@fontsource/jetbrains-mono` so the `@font-face` declarations are registered before any other CSS. Emits `glyph:process-start` (via `invoke('glyph_boot_elapsed_ms')`) and `glyph:react-mount-start` perf marks. |
| [src/App.tsx](src/App.tsx) `applyTheme` | After applying the resolved theme to `:root`, writes the captured tokens to `localStorage` as `glyph-boot-snapshot` so the next cold launch's inline script has fresh data to replay. Reads `document.documentElement.dataset.glyphBoot` for observability. |
| [src/bootTimeline.ts](src/bootTimeline.ts) | `bootMark()` writes the six startup marks with a duplicate-write guard. `bootOnceFlag()` is a generic one-shot for non-mark boot side effects. `patchBootSnapshot()` persists theme + dir + lang to localStorage. The `Glyph: Show startup timeline` modal in Settings → Developer reads from `getBootMarks()`. |

If you change any inline boot logic, run `npm run build` locally before opening a PR — the CSP hash guard will tell you immediately if you've drifted.

## Debugging cold launch

Open DevTools (right-click → Inspect, or F12 in dev mode) and watch for these console namespaces during boot:

- `[boot timeline]` — six perf marks: process-start → webview-ready → react-mount-start → react-first-paint → theme-applied → interactive.
- `[boot manifest]` — Rust-side theme resolution. `injected` means the manifest succeeded; `skipped` means it fell through to the JS path (unknown theme, autoPair without OS pref on non-Windows, missing settings).
- `[boot inline-theme]` — `applied {source:'manifest'}` if Rust won; `source:'localStorage'` if the inline script fell back to the cached snapshot; `source:'manifest-late'` if eval arrived after the inline script.
- `[boot window]` — main window show/hide.
- `[splash]` — splash spawn / fade / close / watchdog.
- `[boot ready]` — `glyph-ready` event handshake.
- `[boot snapshot]` — when `applyTheme` and `applyLanguage` persist tokens to localStorage.

For a visual waterfall, turn on **Settings → Developer → Show startup timeline** and click the **Show timeline** button. The modal lists every `glyph:*` perf mark with absolute time and delta from the previous mark.

## Conventions

- **No new files in `_plans/` unless you're starting a non-trivial piece of work.** Plans live there as `YYYY-MM-DD-<topic>.md` and document goals, alternatives, the chosen approach, and a Progress block once shipped.
- **Commit messages follow `type(scope): summary`** — `feat(perf)`, `fix(rtl)`, `docs(plans)`, `refactor(c3)`, etc. The summary line stays under ~70 characters; the body explains *why* in 1-3 sentences.
- **Every meaningful feature ships with namespaced `console.info` logs** at dispatch / branch / IPC / render points so a future bug report can be diagnosed from the transcript. See the boot namespaces above for the established pattern.
- **i18n keys live in `src/i18n/locales/en.ts` + `he.ts`.** Hebrew first, English second. Avoid em dashes and "smart quotes" in either — they're AI-generated tells.
- **TypeScript strict mode is on.** `any` requires `// eslint-disable-next-line @typescript-eslint/no-explicit-any` with a justification.
- **No `git rebase -i`, `git add -i`, or any interactive git commands** — they break in non-interactive shells and are project policy.

## Running tests

```powershell
npm run test            # eslint + tsc + cargo test --lib + cargo test --test fixture_replay
cargo test --manifest-path src-tauri/Cargo.toml --lib      # Rust unit tests only
npx tsc -b              # TypeScript only
npm run lint            # ESLint only
```

`npm run build` doubles as a check — the cspHashGuard Vite plugin fails the build if the inline boot script in `index.html` doesn't match the SHA-256 in `tauri.conf.json`.

## Filing issues

Crashes get logged automatically. Settings → Privacy & updates → "View crash reports" surfaces the log and offers a pre-filled GitHub issue draft with absolute paths, Anthropic API keys, and bearer tokens already redacted. If you're reporting a non-crash bug, paste the `[boot ...]` and `[glyph ...]` console lines from the affected session.

## License

Apache-2.0.
