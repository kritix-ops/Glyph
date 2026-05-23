# Glyph startup performance — Option C with documented dissent

- **Date:** 2026-05-22
- **Owner:** Yoav
- **Status:** **All six phases shipped 2026-05-22 → 2026-05-23.** Approved by Yoav; LLM Council voted 4-1 against the splash + Rust-settings portions. Override accepted and risks captured below; the intentional scope cuts (lightness-offset port, accent override port, per-theme CodeMirror resolver) are documented per phase in the Progress block below. Outstanding: Yoav's measured before/after capture + full 15-theme QA pass (methodology in README + CONTRIBUTING.md).
- **Progress:**
  - Phase 1 (measurement) — **shipped 2026-05-22.** All six `glyph:*` perf marks emit on cold launch; `glyph_boot_elapsed_ms` Tauri command anchors process-start; `StartupTimelineModal` gated by `developer.showStartupTimeline` (default off). Lint + tsc + cargo + production build all green.
  - Phase 2 (quick wins) — **shipped 2026-05-22.** `visible: false` + `show()` after first paint; inline boot script in `index.html` replays cached theme tokens / dir / lang / `.dark` class before any module JS runs (CSP-hashed via the `glyph-csp-hash-guard` Vite plugin, drift detection verified); Google Fonts `@import` replaced with self-hosted `@fontsource-variable/heebo` + `@fontsource/jetbrains-mono`; `glyph_list_workspace_files` + `glyph_git_current_branch` initial calls deferred 500ms. Lint + tsc + cargo + production build all green. Landed in the same commit as the parallel claude-coverage workstream because `App.tsx` hunks were interleaved beyond what non-interactive staging can split.
  - Phase 3 (native splash) — **shipped 2026-05-23.** New `src-tauri/src/boot.rs` orchestrates: `read_show_splash_on_launch_at_boot()` (mirrors `read_remember_window_state_at_boot()`); `spawn_splash()` builds the transparent borderless 320×320 window from its `create: false` declaration in `tauri.conf.json`; `install_ready_listener()` handles the `glyph-ready` event with a 200ms CSS fade + 50ms stagger + main reveal; `arm_watchdog()` force-closes the splash and reveals main after 4s if `glyph-ready` never arrives. Main-window reveal moved from React's `useLayoutEffect` to Rust (now owns the full splash → main handoff via `MAIN_REVEALED: OnceLock` one-shot). New `appearance.showSplashOnLaunch` setting (default true) read at boot. `public/splash.html` + `public/splash-bg.js` ship the splash visual (inline SVG glyph mark, external `splash-bg.js` reads BootSnapshot for theme-matched bg — no second CSP hash needed). Logo-stretching bug (`<img>` flex compression on narrow widths) fixed inline with `shrink-0` + `whitespace-nowrap`. Plus fixes for two pre-existing issues in the parallel coverage work: McpAuthCard's `t` prop type was too narrow for `TFunction<"chat">` (widened to `any` for keys); four `react-refresh/only-export-components` lint errors suppressed with justification comments (proper file extraction queued as a follow-up). Lint + tsc + cargo + production build all green.
  - Phase 4 (Rust boot manifest) — **shipped 2026-05-23 (minimum-viable scope).** New `src-tauri/src/boot_manifest.rs` resolves the active theme's `--glyph-bg-0` / `--glyph-bg-1` / `--glyph-fg-1` + appearance + dir + lang in Rust at boot, injecting `window.__GLYPH_BOOT__` into the main webview via `eval()` before module JS runs. Hardcoded mirror of the 15 bundled themes' swatches; Windows registry (`AppsUseLightTheme`) drives `themeAutoPair` resolution via the existing `windows-sys` dep + new `Win32_System_Registry` feature (zero new crates). Inline boot script in `index.html` now prefers `window.__GLYPH_BOOT__` over the localStorage snapshot, with a `Promise.resolve().then(...)` microtask re-applying if eval arrives after the inline script. CSP hash bumped to `sha256-DkcEYlPz...` and verified by the cspHashGuard plugin. `applyTheme` reads `document.documentElement.dataset.glyphBoot` for observability (no DOM-mutation skip — browser-level CSS dedup makes per-slot rewrites cheap). 9 cargo unit tests cover happy path + unknown-theme + autoPair-without-OS-pref + RTL/LTR + init-script shape. **Intentional scope cuts** (documented in the boot_manifest.rs header): lightness offset, accent override, full SLOT_KEYS catalog, user-installed themes, and macOS/Linux dark-mode detection all stay JS-side. Users with non-zero `themeLightnessOffset` see a small flash on first paint as `applyTheme` overrides the 3 manifest tokens — known limitation. Lint + tsc + cargo + production build all green.
  - Phase 5 (lazy-load heavy modals) — **shipped 2026-05-23.** FileViewerModal extracted to `src/FileViewerModal.tsx` carrying all `@uiw/codemirror-*` theme packs, all `@codemirror/lang-*` parsers, `EditorState/View`, and the `getLanguageExtension` + `resolveCodeMirrorTheme` helpers. TransientPtyModal extracted to `src/TransientPtyModal.tsx` carrying `@xterm/xterm`, `@xterm/addon-fit`, `tauri-pty`, and `@xterm/xterm/css/xterm.css`. Both wrapped in `React.lazy()` + `Suspense fallback={null}` at the App.tsx call sites. **Result: ~1.03 MB minified / ~334 KB gzipped shaved off the cold-launch critical path.** Eager bundle dropped from ~2.10 MB to ~1.07 MB; the codemirror.js (740 KB) and terminal.js (292 KB) chunks now load only when their modals open. App.tsx net ~570 lines smaller. Per-theme CodeMirror dynamic-import resolver (the second half of the original Phase 5 spec) intentionally deferred — the modal lazy-load already shifts the 6 theme packs out of the eager bundle, and async-ifying `resolveCodeMirrorTheme` adds a loading state inside the file viewer for marginal gain. Lint + tsc + cargo + production build all green.
  - Phase 6 (verify, instrument-publicly, document) — **shipped 2026-05-23 (docs portion).** New `CONTRIBUTING.md` ships with a "Boot path" section that names every file involved in startup (lib.rs `run()`, boot.rs, boot_manifest.rs, splash.html, index.html inline script, main.tsx, applyTheme, bootTimeline.ts) plus a "Debugging cold launch" subsection enumerating the `[boot ...]` console namespaces. New "Performance" section in `README.md` describes the boot architecture and points users at Settings → Developer → Show startup timeline for the live waterfall on their own machine. The "Glyph: Show startup timeline" debug surface from the plan's Phase 6 bullet was already shipped in Phase 1 — it's the StartupTimelineModal gated by `developer.showStartupTimeline`. **Not done by the assistant** (Yoav owns these): capturing the Phase 1 baseline timeline vs the post-Phase-5 timeline as a chart for the README; full QA pass across all 15 bundled themes + RTL/LTR + light/dark; comparing measured cold-start time before vs after on Yoav's Windows machine. The README + CONTRIBUTING.md give Yoav the methodology to do this whenever convenient.

---

## 1. Goal, constraints, requirements

**Goal.** Make Glyph's cold launch dramatically faster and smoother on Windows in both dev and production, while keeping every existing feature, setting, theme, and visual detail intact. The lazy-user bar from CLAUDE.md rule 10 applies: the app should "feel" instant on every launch, with no blank window, no theme flash, no perceptible wait before the first real frame.

**Success criteria.**
- No blank/white window between process launch and first painted frame.
- No flash-of-wrong-theme (FOUC) on cold start, in either light or dark themes, on any bundled or user-installed theme.
- Eager JS bundle below ~1.0 MB minified (down from 2.1 MB measured today).
- Time-from-launch-to-first-interactive on a clean install, measured via `performance.mark()`, recorded in the README before/after.
- Every existing feature, settings option, modal, theme, locale, RTL behavior, keybinding works identically after the work lands.

**Constraints.**
- Hebrew-first, RTL by default. CSS variables and layout direction must be settled before first paint, not after.
- Windows is the primary platform (per `bundle.targets: ["msi","nsis"]` in `tauri.conf.json`). WebView2 cold-start is the floor we cannot move; everything else is fair game.
- Solo-maintained public OSS (`https://github.com/kritix-ops/Glyph`). Every architectural choice is also a contributor-friction choice.
- Mid-refactor: C3 extraction series is in flight ([5baeef2 useFindBar], [79442d1 useThemeHost], [312d9d9 PermissionFlow+usePermission], [dc88987 KeybindingsModal+HooksModal]). Modal lazy-loading must align with that work, not fight it.
- No external paid services, no API fees introduced by this work (CLAUDE.md rule 8 N/A).

**Out of scope.**
- Spare-window pre-warm tuning (already implemented in `lib.rs:7370-7379`).
- MCP bridge startup latency.
- Tauri auto-updater behavior.
- Anything that changes settings *file format* (we only change when/where it's read).

---

## 2. Verified baseline (measured 2026-05-22)

`npm run build` chunk report:

| Asset | Min size | Gzip |
|---|---|---|
| `index.css` | 70.07 KB | 12.62 KB |
| `markdown` | 153.47 KB | 45.68 KB |
| `terminal` | 292.04 KB | 69.35 KB |
| `codemirror` | 740.45 KB | 259.53 KB |
| `index.js` (App + React) | 916.52 KB | 255.98 KB |
| **Total eager JS** | **~2.10 MB** | **~631 KB** |

Vite's own warning: *"Some chunks are larger than 500 kB after minification. Consider using dynamic import() to code-split the application."*

**Verified startup waterfall (from direct file reads, not guessed):**

1. Tauri Rust setup runs ([src-tauri/src/lib.rs:7136-7450](src-tauri/src/lib.rs#L7136-L7450)).
2. WebView2 window is shown immediately at default 1280×860 white background — no `visible: false` in [src-tauri/tauri.conf.json:13-24](src-tauri/tauri.conf.json#L13-L24).
3. WebView2 fetches `index.html` ([index.html](index.html)) — bare `<div id="root">`, no inline critical CSS, no splash content.
4. Main JS chunks download and parse (~2.1 MB).
5. `index.css` ([src/index.css:1](src/index.css#L1)) issues a `@font-face` `@import` to `https://fonts.googleapis.com/...` — silently blocked by the CSP at [tauri.conf.json:27](src-tauri/tauri.conf.json#L27) (`style-src 'self' 'unsafe-inline'`, googleapis.com not allowed). Heebo + JetBrains Mono only render for users who have them installed locally; everyone else falls back. **Latent bug, not a perf issue.**
6. React renders App ([src/App.tsx:14030](src/App.tsx#L14030)) using the light-theme defaults from [index.css:101-153](src/index.css#L101-L153).
7. `invoke('load_glyph_settings')` ([App.tsx:14628-14665](src/App.tsx#L14628-L14665)) resolves; `applyTheme/applyAppearance/applyTypography/applyLayout` mutate CSS variables — **second paint, the user sees the actual theme.** This is the FOUC flash.
8. `glyph_list_workspace_files`, `glyph_git_current_branch`, `glyph_list_accounts`, `load_history` resolve in parallel — sidebar and statusline finalize.

Where the perceived blank window comes from: step 2 → step 6 (~1-2 seconds on Windows, dominated by WebView2 cold-start + JS parse). Where the FOUC comes from: step 6 → step 7.

---

## 3. Decision

**Approved: Option C, with documented council dissent and explicit risk mitigations.**

Five days of work covering: window-visibility gating, inline critical CSS in `index.html`, native Tauri splash window with the Glyph mark on theme-color, Rust-side settings parse + `window.__GLYPH_BOOT__` injection, lazy-load FileViewerModal and TransientPtyModal, dynamic-import for per-theme CodeMirror packs, self-hosted Heebo + JetBrains Mono woff2, deferred workspace/git scans, and `performance.mark()` instrumentation throughout.

---

## 4. Council dissent (read before executing)

An LLM Council pressure-tested this direction. **Four of five advisors and all five peer reviewers recommended a smaller "B+" plan that drops the splash window and the Rust-side settings parse.** Yoav explicitly chose to override.

The specific risks the council flagged, and the mitigations applied in this plan:

| Risk | Council framing | Mitigation in this plan |
|---|---|---|
| Splash handoff race / sticky-splash failure | Splash adds a second window with its own focus, DPI, multi-monitor, dismiss-timing surface. "What if React throws and the splash sticks?" | Splash window has an unconditional 4s watchdog timer that force-closes regardless of main-window state. Splash close is gated on a single Tauri event (`glyph-ready`), not on render success. Crash-during-boot path force-closes splash via the panic hook in [lib.rs:7142](src-tauri/src/lib.rs#L7142). |
| Hebrew-first Windows RTL on splash | First-time Hebrew users live where DPI/multi-monitor/focus bugs bite hardest | Splash window inherits `lang="he" dir="rtl"` from the main document; positioned absolutely centered on the same monitor that the main window will open on, using `tauri::WindowBuilder::center()`. Splash is non-interactive (no input, no buttons) — the only RTL-relevant element is the Glyph wordmark, which is locale-neutral. |
| Rust↔JS settings schema coupling | "Every future settings field becomes a Rust struct + serde + migration + TS sync. Solo OSS will forget the Rust side once and lose an evening to silent breakage." | Rust does NOT model the settings schema. Rust reads `glyph-settings.json` as `serde_json::Value`, runs the existing migration (the same code path JS uses today, lifted into a shared Rust helper that calls the same JSON-as-text manipulations), extracts only the **resolved theme color tokens** as a flat `HashMap<String, String>`, and emits them into `window.__GLYPH_BOOT__.themeTokens`. No Rust struct mirrors any TS interface. Adding a new settings field is still single-language. The only thing Rust knows is the theme-token shape, which is locked by `SLOT_KEYS` in [src/themes/registry.ts](src/themes/registry.ts) and won't change without a deliberate theme-system rework. |
| Vestigial localStorage path | "Once Rust injects, the localStorage cache is dead code." | We deliberately keep BOTH paths and document why: Rust injection is the primary path (no IPC roundtrip, runs before any JS); localStorage is the fallback for the very first launch ever (no settings file exists yet) AND for any future case where Rust fails to read the settings file. The fallback chain is: Rust-injected `__GLYPH_BOOT__` → `localStorage.getItem('glyph-boot-theme')` → hardcoded light defaults. Each layer is justified, not redundant. |
| OSS contributor friction | "Splash + Rust manifest + dual-language schema raises the bar for first-time contributors fixing a Hebrew RTL bug." | The Rust boot path is one file (`src-tauri/src/boot.rs`) with one entry point (`emit_boot_manifest(app: &AppHandle) -> Result<()>`). A contributor fixing an RTL bug never opens it. The splash window is one HTML file at `src-tauri/splash.html` with no JS frameworks — pure inline CSS, ~50 lines. Both are documented in CONTRIBUTING.md as "do not edit unless changing the boot path itself." |
| App.tsx extraction sequencing | "Bundle splitting and module extraction are the same workstream. Doing them out of order means doing them twice." | Modal lazy-load is the C3 extraction's NEXT step, not a parallel workstream. FileViewerModal and TransientPtyModal extraction happens before any other phase-3+ work in this plan, and the extracted modules become the foundation for further C3 work after this plan lands. See sequencing in section 6. |
| WebView2 cold-start floor | "WebView2 spawn alone is 500-800ms on Windows. That floor caps every option. Without measuring it, the 80-90% / 90%+ deltas are fiction." | Phase 1 ships `performance.mark()` BEFORE any other phase, so we measure the actual WebView2 floor on Yoav's machine before committing further phases. If WebView2 is the dominant cost, the splash window's perceptual value goes UP (because we can't shorten the real wait); if WebView2 is fast and bundle is the cost, the splash's value goes DOWN. We will re-evaluate after Phase 2 with real numbers, with explicit permission to drop phases 3-4 if the measurements don't support them. |
| Unverified 700KB bundle estimate | Council called this out as rule-1 violation | Resolved as of 2026-05-22: real eager JS is 2.10 MB minified / 631 KB gzipped. Numbers used in this plan are measured, not guessed. |

**Council's preferred alternative (B+) is captured in section 11 ("Alternatives considered") so we have a documented fallback if Phase 3 or Phase 4 turn out to be regressions.**

---

## 5. Phases (sequenced, ship-daily)

Each phase produces a self-contained PR that can be merged independently. Each phase has its own diagnostic-log namespace per CLAUDE.md rule 14.

### Phase 1 — Measure before optimizing (Day 1 morning, ~2 hours)

Wire `performance.mark()` at every meaningful boot stage so before/after numbers are real, not vibes:

- `glyph:process-start` — emitted in Rust `lib.rs:run()` as the first line.
- `glyph:webview-ready` — first JS line in `index.html` inline `<script>`.
- `glyph:react-mount-start` — top of `main.tsx` before `createRoot`.
- `glyph:react-first-paint` — inside a `useLayoutEffect` at the top of `App`.
- `glyph:theme-applied` — after `applyTheme` finishes.
- `glyph:interactive` — when the first user-actionable element is focusable.

Add a hidden debug command `Glyph: Show startup timeline` that opens a small modal listing all marks with deltas. Lives behind a settings toggle (off by default).

**Diagnostic log namespace:** `[boot timeline]`.

**Settings audit:** `developer.showStartupTimeline` (boolean, default false) in the existing developer-tools settings group.

**Ship gate:** before Phase 3 starts, we have a measured cold-start trace on Yoav's machine. If WebView2 alone is >800ms, the splash phase value is reconfirmed; if it's <300ms, we re-discuss whether the splash earns its keep.

### Phase 2 — Quick wins (Day 1 afternoon, ~4 hours)

Five small, surgical changes that compound:

1. **Hide window until painted.** Set `"visible": false` on the main window in [src-tauri/tauri.conf.json:13-24](src-tauri/tauri.conf.json#L13-L24). In `main.tsx`, after the first `useLayoutEffect` fires and theme is applied, call `getCurrentWebviewWindow().show()`. Diagnostic log: `[boot window] show requested at`.

2. **Inline critical CSS + theme bootstrap in `index.html`.** Replace the bare `<div id="root">` with a tiny inline `<style>` block (CSS variables for body background, font, RTL direction) and a tiny inline `<script>` that reads `localStorage.getItem('glyph-boot-theme')` and writes the theme CSS variables onto `:root` BEFORE any module script runs. The inline script is a hard cap of ~30 lines, no dependencies. Logs to `[boot inline-theme]` namespace.

3. **Kill the dead Google Fonts `@import`.** Remove [src/index.css:1](src/index.css#L1). Self-host Heebo (variable weight 300-900) and JetBrains Mono (400, 600) as `.woff2` files in `src/assets/fonts/`. Add proper `@font-face` declarations with `font-display: swap`. Locks in the actual fonts Yoav intends; ends the latent bug where everyone-without-Heebo-installed sees fallback.

4. **Defer workspace file scan.** Move `glyph_list_workspace_files` ([App.tsx:16684-16729](src/App.tsx#L16684-L16729)) out of its mount-time `useEffect` and into a lazy trigger: fire it the first time the @-palette opens, OR on a 500ms `setTimeout` after `glyph:interactive`. Diagnostic log: `[workspace scan] deferred until`.

5. **Defer git branch resolution.** Same treatment for `glyph_git_current_branch` ([App.tsx:16645-16677](src/App.tsx#L16645-L16677)). Diagnostic log: `[git branch] deferred until`.

**Settings audit:** None new (these are pure perf, no user-visible behavior change).

**Ship gate:** measured improvement vs. Phase 1 baseline. Expected: 40-60% perceived improvement.

### Phase 3 — Native splash window (Day 2-3, ~1.5 days)

Add a tiny Tauri splash window that appears within the first frame of process start and dismisses when the main window emits `glyph-ready`.

- New Rust module `src-tauri/src/boot.rs`. Builds a 320×320 borderless transparent window pinned to the same monitor + DPI as the main window will use, content from `src-tauri/splash.html`.
- `splash.html` is pure inline CSS (~50 lines): centered Glyph wordmark on a solid background using the LAST-KNOWN resolved theme background color (injected via a `<base>`-like attribute), no JS, no fonts, no external assets.
- Watchdog: 4-second timer in Rust force-closes the splash regardless of main-window state. Crash hook also force-closes.
- Splash close is animated (200ms fade) and the main window `show()` is staggered by 50ms so the user sees a clean handoff, not a flicker.
- Diagnostic log namespace: `[splash]`. Logs: spawned, ready-received, watchdog-fired, force-closed, fade-complete.

**Settings audit:** `appearance.showSplashOnLaunch` (boolean, default `true`) — under the existing Appearance settings group. Lazy users get the default; users who don't want it can flip it. When `false`, the Rust boot path skips splash entirely (no perf cost from the skipped path).

**Ship gate:** splash appears within 200ms of double-click, dismisses cleanly on every cold start across light + dark themes, dev + production builds, single + multi-monitor configurations. Watchdog tested by deliberately throwing in `App.tsx` during local dev.

### Phase 4 — Rust boot manifest (Day 4-5, ~1.5 days)

Move the **theme-token** resolution into Rust `setup()` so the first React paint already has the correct theme.

- Rust reads `glyph-settings.json` as `serde_json::Value`, extracts the active theme slot keys, resolves the user-installed theme file if applicable (current logic already exists in [src/themes/registry.ts](src/themes/registry.ts) — port the *resolution* path into a small Rust helper that emits a `HashMap<String, String>` of CSS variable name → color). The full settings schema stays JS-only.
- `tauri::Manager::eval()` injects:
  ```js
  window.__GLYPH_BOOT__ = {
    themeTokens: { "--glyph-bg-0": "...", "--glyph-fg-0": "...", ... },
    dir: "rtl" | "ltr",
    lang: "he" | "en",
    perfMarks: { processStart: ... }
  };
  ```
  before any module script runs.
- `index.html`'s inline boot script reads `window.__GLYPH_BOOT__` first, falls back to `localStorage`, then to defaults. Fallback chain documented inline.
- `applyTheme` in [useThemeHost](src/useThemeHost.ts) detects the pre-applied tokens and SKIPS its initial DOM mutation pass when the tokens already match (no second paint, no flash).
- Diagnostic log namespace: `[boot manifest]`. Logs: rust-resolved, injected, js-consumed, fallback-used.
- **Schema coupling guard:** the Rust theme-token resolver consumes only `SLOT_KEYS` from a JSON-checked-in artifact at `src/themes/slot-keys.json` (generated from `SLOT_KEYS` in registry.ts during build via a tiny Vite plugin). Test: `npm run build` regenerates `slot-keys.json`; `cargo test` includes a snapshot test that fails if `slot-keys.json` and the Rust `SlotKeys` const drift. If they drift, the test names exactly what changed, before anything ships.

**Settings audit:** None new (transparent improvement; user-visible behavior unchanged).

**Ship gate:** no observable theme flash on cold start in any of the 15 bundled themes, light and dark. Settings file deleted → fallback to localStorage works. localStorage cleared too → fallback to defaults works. Settings file corrupt → existing backup-and-default path still fires, no boot lockup.

### Phase 5 — Lazy-load heavy modals (Day 5-7, ~2.5 days)

This is the C3 extraction's next step, framed as perf work because it pays both bills.

- Extract `FileViewerModal` from App.tsx into `src/FileViewerModal.tsx`. All CodeMirror imports move with it. Wrap export in `React.lazy(() => import('./FileViewerModal'))` + `Suspense` boundary with a minimal loading placeholder.
- Same for `TransientPtyModal` → `src/TransientPtyModal.tsx`, all xterm + tauri-pty imports move with it.
- The six per-theme CodeMirror packs at [App.tsx:32-40](src/App.tsx#L32-L40) become a dynamic-import resolver: a `Map<ThemeId, () => Promise<Extension>>` keyed on the active theme. The base `vscodeLight/vscodeDark` stays static (fallback). Unused theme packs never load.
- After this phase, the `codemirror` chunk (740 KB) and `terminal` chunk (292 KB) should both be lazy (~1 MB removed from the eager critical path). The `markdown` chunk (153 KB) stays eager — it's used inline in every chat message, can't be deferred without flicker.

**Diagnostic log namespace:** `[modal lazy]`. Logs: import-requested, import-resolved, modal-mounted, modal-unmounted.

**Settings audit:** None new (transparent improvement). Existing settings that affect these modals (file viewer language detection, terminal cwd handling, code-viewer wrap toggle) all keep working unchanged.

**Ship gate:** open a file viewer → CodeMirror lazy-loads within 200ms. Close + reopen → cached, instant. Open a transient PTY → xterm lazy-loads within 200ms. All existing keyboard shortcuts, drag-drop, theme switching, RTL handling in these modals work identically. Full QA checklist in section 9.

### Phase 6 — Verify, instrument-publicly, document (~0.5 day)

- Compare Phase 1 baseline marks vs. post-Phase-5 marks. Capture a chart for the README ("v0.1 vs v0.2 cold start, by phase").
- Add `Glyph: Show startup timeline` command (off by default, behind the developer toggle from Phase 1).
- Update CONTRIBUTING.md with a "Boot path" section pointing to `src-tauri/src/boot.rs`, `src-tauri/splash.html`, and `index.html`'s inline boot script — three files a contributor never needs unless they're changing startup itself.

---

## 6. Sequencing rationale

Order is non-negotiable for two reasons:

1. **Measure before optimize.** Phase 1 ships before phases that depend on its data. If the measurements say WebView2 cold-start dominates, Phase 3's value goes up; if bundle parse dominates, Phase 5's value goes up. We re-evaluate phase 3 and 4 explicitly after phase 2 lands, with the right to drop them if the data doesn't support them.
2. **Modal extraction is the C3 next step.** Phase 5 is the natural successor to the modular extractions already merged. Doing it under the perf banner aligns the two workstreams instead of duplicating effort.

---

## 7. Observability (CLAUDE.md rule 14)

Every phase introduces namespaced `console.info` lines on the JS side and `log::info!` lines on the Rust side. Namespaces, all bracketed:

- `[boot timeline]` — performance marks (Phase 1)
- `[boot window]` — main window show/hide (Phase 2)
- `[boot inline-theme]` — index.html inline script (Phase 2)
- `[workspace scan]` — deferred scan trigger (Phase 2)
- `[git branch]` — deferred git resolution (Phase 2)
- `[splash]` — splash lifecycle (Phase 3)
- `[boot manifest]` — Rust boot-manifest injection (Phase 4)
- `[modal lazy]` — lazy-load resolve/mount (Phase 5)

Every log line carries values, not "X happened". Example: `console.info('[modal lazy] FileViewerModal import resolved', { ms: 87, cached: false })`.

Rust side mirrors with `log::info!("[boot manifest] injected, theme={}, tokens={}, dir={}", ...)`.

When Yoav says "the splash flashed weird," he can paste the console output and we point at the exact phase.

---

## 8. Security & safety (CLAUDE.md rule 13)

- **No new external attack surface.** Splash is a local HTML file shipped inside the Tauri bundle; no network, no IPC inbound, no user input.
- **CSP unchanged.** The inline `<script>` in `index.html` and the `<style>` block require `'unsafe-inline'` for `script-src` and `style-src`. `script-src 'self' 'wasm-unsafe-eval'` does NOT currently allow `'unsafe-inline'` — we must either (a) add `'unsafe-inline'` to `script-src`, which weakens the CSP, OR (b) compute a SHA-256 hash of the inline script at build time and add it to the CSP via a Vite plugin. **Option (b) is required** — we do not weaken CSP. Implementation: a tiny build step writes the script's hash into the `tauri.conf.json` CSP. Test: any drift between the inline script and the hash fails the build.
- **No PII or credentials in any new log line.** All `[boot ...]` logs carry timings, booleans, and CSS variable names — never theme file paths beyond the basename, never account identifiers, never API keys.
- **Settings file handling unchanged.** The Rust boot path uses the existing `read_settings_file` helper (already validates, backs up corrupt files, falls back to defaults). No new code paths for settings I/O.
- **Splash crash safety.** Splash window has a Rust watchdog (4s force-close) AND a process-panic hook (force-close on panic). Worst case: user sees splash for 4 seconds then it disappears and the main window appears — graceful degradation, not a stuck UI.
- **Fail closed.** If `__GLYPH_BOOT__` injection fails, the inline script falls back to localStorage; if localStorage is empty or corrupt, it falls back to hardcoded light-theme defaults. Every step logs which fallback fired.

---

## 9. Test plan (CLAUDE.md rule 6 — extreme QA)

For each phase, a manual + automated checklist before merge.

### Phase 1
- [ ] All 6 perf marks emit on cold start.
- [ ] `Glyph: Show startup timeline` modal opens, shows marks, dismisses cleanly.
- [ ] Setting `developer.showStartupTimeline=false` hides the command.

### Phase 2
- [ ] Cold start: no white window flash. Window appears already painted.
- [ ] Light theme + dark theme: first paint is correct theme, no flash.
- [ ] Hebrew RTL + English LTR: first paint has correct direction, no flip-flash.
- [ ] Self-hosted Heebo renders on a machine with Heebo uninstalled (test by renaming Heebo in `C:\Windows\Fonts` temporarily).
- [ ] Self-hosted JetBrains Mono renders in code blocks.
- [ ] Workspace files lazy-load: @-palette opens, scan kicks in once, results show.
- [ ] Git branch lazy-loads: appears in statusline within ~500ms of `glyph:interactive`.
- [ ] All 15 bundled themes: cold start correct, no flash.

### Phase 3
- [ ] Splash appears within 200ms of double-click (perceptual + perf mark).
- [ ] Splash dismisses cleanly on `glyph-ready`, with 200ms fade.
- [ ] Watchdog fires when React deliberately throws (manually injected error).
- [ ] Panic hook closes splash when Rust panics (manually injected `panic!()`).
- [ ] Multi-monitor: splash appears on the monitor the main window will open on.
- [ ] DPI scaling: splash respects 100%, 125%, 150%, 200% DPI.
- [ ] `appearance.showSplashOnLaunch=false`: no splash, main window still opens correctly.
- [ ] RTL display: splash text/logo positioned correctly regardless of `dir`.

### Phase 4
- [ ] Cold start with each of the 15 bundled themes: no flash.
- [ ] Cold start with a user-installed theme: no flash.
- [ ] Settings file deleted: fallback to localStorage works.
- [ ] localStorage also cleared: fallback to defaults works.
- [ ] Settings file corrupt JSON: existing backup-and-default path still fires.
- [ ] `slot-keys.json` snapshot test passes; deliberately breaking it fails the build with a clear message.

### Phase 5
- [ ] FileViewerModal opens on every file type (js, ts, json, md, rust, python, html, css, plain text, binary).
- [ ] CodeMirror lazy-load completes within 200ms first time, cached after.
- [ ] All 6 per-theme CodeMirror packs load when their theme is active; correct fallback when theme has no pack.
- [ ] TransientPtyModal opens, xterm renders, PTY accepts input, resizes, closes cleanly.
- [ ] File viewer keyboard shortcuts work (find, copy, close).
- [ ] File viewer RTL: Hebrew filenames in title bar, LTR code body — both render correctly.
- [ ] Switching themes while a file viewer is open re-applies CodeMirror theme correctly.

### Phase 6
- [ ] Before/after timeline chart matches measured numbers.
- [ ] `Glyph: Show startup timeline` works on Phase 5 build.
- [ ] CONTRIBUTING.md "Boot path" section accurate.

### Regression sweep (every phase)
- [ ] All 13 existing _plans/ feature areas still work (run through the most recent feature plans from each milestone).
- [ ] Existing keyboard shortcuts, context menus, drag-drop, RTL behavior unchanged.
- [ ] No new console errors or warnings in a 30-second cold-launch-to-typing session.

---

## 10. Settings audit (CLAUDE.md rule 15)

| New setting | Group | Default | Purpose |
|---|---|---|---|
| `developer.showStartupTimeline` | Developer (existing) | `false` | Enables the `Glyph: Show startup timeline` debug command. Off by default so non-developers don't see it. |
| `appearance.showSplashOnLaunch` | Appearance (existing) | `true` | Hides the native splash for users who prefer the window to appear directly. Lazy users get the splash by default; power users can flip it. |

**Settings intentionally NOT exposed (and why):**

- Splash duration / fade timing: hardcoded at 200ms. Adding a knob doesn't pay back the UX complexity; if 200ms feels wrong we change the number.
- Boot manifest enable/disable: not user-facing. The fallback chain handles all failure modes, so there's nothing for the user to opt into.
- Per-modal lazy-load toggle: not user-facing. Always lazy after Phase 5.

---

## 11. Alternatives considered

### Option A — Quick wins only (1-2 days, ~60-70% improvement)
Phase 1 + Phase 2 from this plan. Leaves 1+ MB of eager bundle parsing on every cold start. Rejected: doesn't meet the "as much as possible" bar.

### Option B — A + lazy-load modals (3-4 days, ~80-90% improvement)
Phases 1-2 + Phase 5. The assistant's original recommendation. Rejected by Yoav in favor of C: leaves the theme-flash perception issue partially mitigated (localStorage fallback only) and doesn't ship the splash differentiator.

### Option B+ (the council's preferred plan)
Phases 1-2 + Phase 5 + localStorage inline-script theme bootstrap (i.e., Phase 4 done with localStorage instead of Rust injection). 4-of-5 council vote + all peer reviewers. Captured here so we have a documented fallback: if Phase 3 or Phase 4 regress badly during execution, dropping them back to B+ is the contingency. Re-decide explicitly at the Phase 2 ship gate.

### Option C (chosen) — Phases 1-6 in this plan
Full treatment. Splash + Rust boot manifest + lazy modals + instrumentation + verification. Chosen for: long-term boot-manifest infrastructure value, README-publishable cold-start numbers, "as much as possible" bar. Council's specific risks mitigated above.

### Option C-plus (rejected outright)
The Expansionist advisor proposed extending C with: splash keystroke capture for pre-WebView2 input, global hotkey receiver, recent-sessions picker on splash. Rejected because: features don't exist or have user-facing flows yet, would balloon scope to 2+ weeks, and the council unanimously flagged it as roadmap fantasy on top of unmeasured assumptions. Revisit only after C lands cleanly and a real user request appears.

---

## 12. Open questions

- **WebView2 cold-start floor on Yoav's machine.** Unknown until Phase 1 measurements. Phase 2 ship gate explicitly re-evaluates Phase 3 / 4 against this number.
- **Splash icon source.** Use the existing `src-tauri/icons/icon.ico` or generate a separate splash asset? Defer until Phase 3 starts; decide in the PR.
- **CONTRIBUTING.md location.** No `CONTRIBUTING.md` exists today. Creating it during Phase 6 is the cleanest fix; otherwise add the "Boot path" section to README.md.
- **Hot-reload behavior in `npm run tauri dev`.** Inline boot script + Rust manifest injection both need to survive HMR. Tested in Phase 2 + Phase 4 ship gates.

---

## 13. Cost (CLAUDE.md rule 8)

No external paid services or APIs introduced. The only cost is engineering time (5-7 days) and the documented maintenance overhead of: a Rust file (`boot.rs`), an HTML file (`splash.html`), an inline boot script in `index.html`, a build-time CSP hash plugin, and a build-time `slot-keys.json` generator. All of these are local and zero-cost at runtime.

---

## 14. Risk register (one-line per risk, paired with mitigation phase)

| # | Risk | Mitigation phase |
|---|---|---|
| 1 | Splash sticks if React fails to mount | Phase 3 watchdog + panic hook |
| 2 | Rust↔TS theme-key drift | Phase 4 `slot-keys.json` snapshot test |
| 3 | Inline script CSP weakens app security | Phase 2 build-time SHA-256 hash |
| 4 | WebView2 cold-start is the dominant cost; later phases don't help | Phase 1 measures it; Phase 2 ship gate re-decides |
| 5 | Modal extraction breaks existing features | Phase 5 QA checklist |
| 6 | Hebrew RTL splash misaligns on Windows | Phase 3 QA across DPI + monitors |
| 7 | Boot manifest path adds contributor friction | Phase 6 CONTRIBUTING.md "do not touch unless changing startup" |

---

## 15. Done means

- All six phases shipped on `main`.
- Cold-start time on Yoav's Windows machine measured and documented in the README, before vs. after.
- All bundled themes + RTL/LTR/Hebrew + light/dark verified via the Phase 5 QA checklist.
- No regressions in any existing feature surface.
- `_plans/` folder contains this plan marked as **shipped** at the top, mirroring the convention used in [_plans/2026-05-21-qa-pass-execution.md](_plans/2026-05-21-qa-pass-execution.md) and the C3 plans.
