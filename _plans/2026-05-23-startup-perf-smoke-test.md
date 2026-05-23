# Startup-performance smoke test

Step-by-step QA pass for the six commits shipped 2026-05-22 → 2026-05-23 (Phases 1–6 of `_plans/2026-05-22-startup-performance.md`) plus the post-review QA fixes (`1c1f38f`).

Run this end-to-end before declaring the startup-perf work fully verified. Each step says **what to do**, **what you should see**, and **what would mean it's broken**. Anything marked 🛑 stop and report; anything marked ⚠ note but keep going.

---

## 0. Setup

1. `cd "c:\Projects\claude terminal"`
2. `git status` — confirm working tree is clean on `main` at commit `1c1f38f` or newer.
3. `npm install` — should be a no-op (already done).
4. Open a second terminal and tail nothing — you'll use this one for `cargo test` / `npm run build`.

### 0.1 Verify automated checks before manual

In terminal 2:

```powershell
npx tsc -b
npm run lint
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

**Expected:**
- `tsc -b` exits 0 silently.
- `npm run lint` → `0 errors, 28 warnings` (the 28 are pre-existing `no-implicit-coercion` warnings unrelated to this work).
- `npm run build` succeeds, prints chunk sizes, ends with `✓ built in …`. The `cspHashGuard` plugin must not fail — it's the one that validates the SHA-256 of the inline boot script against the value in `tauri.conf.json`.
- `cargo test` ends with `test result: ok. 66 passed; 0 failed`.

🛑 If any of these fails, stop. Re-pull, re-install, rebuild. If it's still failing, something committed broke the tree.

---

## 1. Cold launch (the user-facing fix)

This is the heart of the work. Close any running Glyph instance first.

### 1.1 Launch with `npm run tauri dev`

1. In terminal 1: `npm run tauri dev`
2. Wait for the Rust compile + Vite dev server to come up.
3. Watch the screen the moment the dev runner says "launching."

**Expected:**
- No blank white window. Within ~100ms of "launching" you should see the **splash window** — a 320×320 rounded card centered on your screen with the purple Glyph mark.
- The splash background should match your active theme's chat surface color (dark grey for dark theme, off-white for light theme).
- The splash fades over ~200ms and the main Glyph window appears in the correct theme, no flicker.

**What would be broken:**
- 🛑 A full white window appears, then snaps to your theme — splash didn't fire OR `visible: false` regressed.
- 🛑 Splash appears but never disappears — `glyph-ready` handshake or watchdog broke.
- ⚠ Splash background is the wrong color for the theme — `splash-bg.js` is failing (check console).

### 1.2 Open DevTools (right-click → Inspect → Console)

You should see roughly this sequence of `[boot ...]` lines, in order:

```
[boot timeline] glyph:webview-ready  {inline: true, ...}
[boot inline-theme] applied  {source: 'manifest', tokens: 3, appearance: 'light' or 'dark', dir, lang}
[boot timeline] glyph:react-mount-start
[boot timeline] glyph:react-first-paint
[boot ready] emitting glyph-ready
[boot manifest] applyTheme found pre-applied state  {source: 'manifest'}
[boot timeline] glyph:theme-applied
[splash] fade started ...
[splash] closed (source=glyph-ready)
[boot window] main shown
[boot timeline] glyph:interactive
```

**Expected:** every line above appears. Order should match (modulo small async slippage).

**What would be broken:**
- 🛑 `[boot inline-theme]` says `source: 'localStorage'` instead of `'manifest'` after the second launch — the Rust manifest isn't reaching the WebView.
- 🛑 `[boot manifest] applyTheme found pre-applied state` is missing — the boot manifest path didn't fire.
- 🛑 No `[boot ready] emitting glyph-ready` — React's first-paint useLayoutEffect didn't run.
- ⚠ `glyph:process-start` is missing — the Rust→JS bridge for process-start failed silently. Acceptable but tells us the QA fix's clamp didn't kick in.

### 1.3 Inspect the timeline modal

1. Settings (⚙ in top-left) → Developer.
2. Flip **Show startup timeline** to On. A "Show timeline" button appears.
3. Click it.

**Expected:**
- A modal opens listing all six marks (`glyph:process-start` through `glyph:interactive`) with absolute time + delta from previous.
- Every mark has a real time. None say "—" or "not fired."
- The total span (first → last mark) is shown at the bottom — typically under 800ms on a warm cache, longer on first-ever launch.
- **Copy text** button works — click it, paste into a notepad, see a plaintext waterfall.

**What would be broken:**
- 🛑 `glyph:process-start` shows "not fired" — the QA fix for the negative startTime didn't ship correctly.
- 🛑 Any mark shows "not fired" except process-start — the corresponding lifecycle hook regressed.

### 1.4 Toggle the timeline modal off + close Settings

The "Show timeline" button should disappear from Developer when the toggle is off. Reopen Settings → Developer → confirm the toggle is the only row visible.

---

## 2. Theme + RTL/LTR correctness

### 2.1 Theme persistence across cold launch

1. Settings → Appearance.
2. Pick **Catppuccin Mocha** (dark, distinct color).
3. Watch the window flip — chat surface should turn deep purple/black immediately.
4. Quit Glyph entirely (close all windows).
5. Re-launch via `npm run tauri dev`.

**Expected:**
- Splash appears immediately in the catppuccin-mocha chat-surface color.
- Main window appears already in Catppuccin Mocha — no flash from light to dark.
- Console: `[boot manifest] injected (appearance=dark, dir=rtl or ltr, lang=he or en, tokens=3)`.
- Console: `[boot inline-theme] applied {source: 'manifest', tokens: 3, appearance: 'dark', ...}`.

**What would be broken:**
- 🛑 Brief light-theme flash on relaunch — the Phase 4 Rust manifest didn't inject the dark theme tokens. Check that `glyph-settings.json` in `%LOCALAPPDATA%\dev.glyph.app\` has `themeId: "catppuccin-mocha"`.

### 2.2 Language switch (Hebrew ↔ English)

1. Currently default Hebrew (Glyph's home language).
2. Settings → Language → switch to **English**. UI flips to LTR + English strings.
3. Quit + relaunch.

**Expected:**
- Splash appears LTR (the mark is visually centered either way, but `<html dir>` should be `ltr`).
- Main window first paint: English + LTR. No RTL flash.
- Console: `[boot manifest] injected (..., dir=ltr, lang=en, ...)`.

4. Switch back to Hebrew. Settings → Language → עברית.
5. Quit + relaunch.

**Expected:**
- Splash + main appear in RTL + Hebrew from frame 0.
- Console: `[boot manifest] injected (..., dir=rtl, lang=he, ...)`.

**What would be broken:**
- 🛑 First paint after the English switch is RTL — the Rust language resolver still defaults to Hebrew (the QA fix #2 regressed).
- 🛑 `[boot manifest] skipped` after a language switch — `build_manifest` returns None when it shouldn't.

### 2.3 "Follow system" theme (autoPair)

1. Settings → Appearance → pick **Glyph Light**.
2. In the same row, toggle "Follow system color scheme" **On**.
3. Quit + relaunch.

**Expected on Windows:**
- The splash + main window appear in the theme matching your Windows light/dark preference.
- Console: `[boot manifest] injected (appearance=light or dark, ...)`.

**Expected on macOS/Linux** (if you're not on Windows):
- Console: `[boot manifest] injected (appearance=(unresolved), dir=rtl/ltr, lang=he/en, tokens=0)` — the QA fix for partial manifests means lang+dir still inject even when theme can't be resolved without OS dark-mode detection.
- First paint may flash from index.css default → resolved theme, but `<html dir>` should still be correct from frame 0.

**What would be broken:**
- 🛑 On macOS/Linux: blank console, no manifest log, full white window. The partial-manifest fix (QA #4) regressed.

### 2.4 Unknown locale safety

Manually edit `%LOCALAPPDATA%\dev.glyph.app\glyph-settings.json` (close Glyph first). Find the `"language"` field and change to `"language": "ar"`. Save. Relaunch.

**Expected:**
- App still launches. Console: `[boot manifest] injected (..., dir=(unresolved), lang=(unresolved), ...)` — i.e., the unknown locale is deferred to JS.
- JS `applyLanguage` resolves it: since "ar" isn't a known Glyph language, it falls back via `resolveActiveLanguage` to the system default → Hebrew or English depending on your OS.

Restore the file to `"language": "he"` before continuing.

**What would be broken:**
- 🛑 The Rust manifest carries `lang=he` despite the settings file saying `"ar"` — `resolve_language` is still wildcarding through Hebrew.

---

## 3. Splash safety

### 3.1 Toggle the splash off

1. Settings → Appearance → scroll to "Show splash on launch" (at the bottom of the Appearance section).
2. Toggle Off.
3. Quit + relaunch.

**Expected:**
- **No splash window appears.** Main window opens directly (still hidden until `glyph-ready`, but no separate splash card).
- Console: `[splash] disabled via setting - skipping splash spawn`.
- Console: `[boot ready] listener installed (one-shot)` — listener still installs (it owns the main window reveal).
- Main window appears within a few hundred ms.

4. Toggle the splash back on and relaunch — splash should be back.

**What would be broken:**
- 🛑 Splash still appears with the toggle off — Rust isn't honoring the setting. Check `appearance.showSplashOnLaunch` value in `glyph-settings.json`.

### 3.2 Watchdog (deliberate React crash)

1. Make sure splash is ON.
2. Edit `src/App.tsx`, find the line `function App() {` (~line 14250).
3. Add `throw new Error('boot crash test')` as the first line of the body.
4. Save. Vite HMR doesn't trigger a full relaunch — fully quit Glyph and relaunch via `npm run tauri dev`.

**Expected:**
- Splash appears immediately.
- ~4 seconds later, console: `[splash watchdog] fired after 4000ms without glyph-ready`.
- Console: `[splash] force-closed (source=watchdog)`.
- Console: `[boot window] main shown (source=watchdog)`.
- Main window appears showing the React error overlay.

5. **Critical:** remove the `throw new Error(...)` line from App.tsx. Save. Relaunch. Verify normal cold launch works again.

**What would be broken:**
- 🛑 Splash stays visible forever — watchdog regressed.
- 🛑 Main window never appears even after the watchdog fires — `reveal_main_window` no-op'd because `MAIN_REVEALED` was already set incorrectly.

### 3.3 CSP hash drift detection

1. Open `index.html` in an editor.
2. Find the inline `<script>` block. Add a single space anywhere inside the JS — say, after `(function(){` → `(function(){ ` (with a space).
3. Save.
4. In terminal 2: `npm run build`.

**Expected:**
- Build fails with the `glyph-csp-hash-guard` error message:
  ```
  glyph-csp-hash-guard: inline boot script SHA-256 drift.
    Computed: 'sha256-<new hash>'
    CSP has:  'sha256-DkcEYlPzM5SJfMMrbuHOdcrawv+4xZpTNF6KK2XGJPE='
  If the inline script in index.html changed intentionally, update
  src-tauri/tauri.conf.json's app.security.csp script-src to include:
    'sha256-<new hash>'
  ```

5. Restore `index.html` (remove the space). Re-run `npm run build` → succeeds.

**What would be broken:**
- 🛑 The build succeeds even with the tampered inline script — the CSP guard regressed and any future inline-script edit would silently fail CSP at runtime.

---

## 4. Lazy modal load (Phase 5)

### 4.1 File viewer lazy chunk

1. In DevTools → Network tab → check "Disable cache" → click the clear-network button.
2. Reload the WebView (Ctrl+R or F5 inside the WebView, NOT the OS-level Glyph window).
3. Wait for boot to finish.
4. Look at the loaded resources in Network. Search for **codemirror**.

**Expected:**
- **codemirror-DpVYriAq.js does NOT appear in the network log.** Same for `FileViewerModal-*.js`. The lazy chunks should not have been fetched.

5. Click a file in the sidebar tree (any code file — .ts, .json, .md, etc.).
6. Watch Network.

**Expected:**
- After ~50-200ms, both `codemirror-DpVYriAq.js` and `FileViewerModal-*.js` appear in the network log.
- The file viewer modal opens with syntax highlighting.
- Pressing Esc closes it. Re-opening another file does NOT re-fetch the chunks (browser cache).

**What would be broken:**
- 🛑 codemirror.js appears at boot — lazy-load regressed; React.lazy() isn't wrapping properly. Check that App.tsx has `const FileViewerModal = lazy(() => import('./FileViewerModal'))` and `<Suspense fallback={null}>` at the call site.

### 4.2 Transient PTY lazy chunk

Same drill but for the PTY modal. Easiest trigger:

1. Settings → Accounts (if you don't have one yet, Add account → claude.ai). The login flow uses the transient PTY.
2. Network tab — watch for `terminal-CRVsMMqA.js` and `TransientPtyModal-*.js`.

**Expected:** chunks appear only when the PTY modal opens, not at boot.

⚠ If you don't have an account flow handy, skip this; the file viewer test above already proves the lazy mechanism works.

### 4.3 StartupTimelineModal lazy chunk (QA fix)

1. Hard reload (Ctrl+Shift+R) the WebView.
2. Check Network for `StartupTimelineModal-*.js` — should NOT be loaded.
3. Open Settings → Developer → toggle "Show startup timeline" On → click "Show timeline".
4. Network now shows `StartupTimelineModal-X_FIcCQK.js` (~4 KB).

**What would be broken:**
- 🛑 StartupTimelineModal-*.js appears at boot. The QA-fix lazy-load regressed.

---

## 5. Settings deep-merge safety

### 5.1 Developer + Appearance both flip independently

1. Settings → Developer → toggle "Show startup timeline" ON.
2. Settings → Appearance → toggle "Show splash on launch" OFF.
3. Quit Glyph entirely.
4. Open `%LOCALAPPDATA%\dev.glyph.app\glyph-settings.json` in an editor.

**Expected file contents** include both:

```json
{
  ...
  "appearance": {
    "accentColor": "<your color>",
    "showSplashOnLaunch": false
  },
  ...
  "developer": {
    "showStartupTimeline": true
  }
}
```

5. Relaunch Glyph. Toggle "Show splash on launch" back ON in Settings.
6. Quit again. Re-open the JSON file.

**Expected:** `developer.showStartupTimeline` is STILL `true`. It survived the appearance write. This is the QA fix for the missing deep-merge — if it regressed, flipping appearance.showSplashOnLaunch would wipe developer.showStartupTimeline (and vice versa).

**What would be broken:**
- 🛑 The developer toggle resets to false after an unrelated settings write. `updateGlyphSettings` lost the deep-merge for `developer`.

### 5.2 Corrupt settings file recovery

1. Quit Glyph.
2. Edit `glyph-settings.json` and break it — e.g., add a stray `{` at the start so it's invalid JSON.
3. Relaunch.

**Expected:**
- Console: `[glyph settings] corrupt file detected`.
- Console: `[glyph settings] corrupt-file backup written`.
- A backup file appears next to the settings file (look in `%LOCALAPPDATA%\dev.glyph.app\`).
- App launches with defaults (light theme, etc.).

**What would be broken:**
- 🛑 App fails to launch / blank window forever — the corrupt-file recovery path regressed.

---

## 6. Phase 2 regression guards

### 6.1 Self-hosted fonts (no Google Fonts request)

1. Reload the WebView.
2. Network tab → filter for `fonts.googleapis.com` or `gstatic.com`.

**Expected:** ZERO requests. The Google Fonts `@import` was removed in Phase 2; the only font requests should be to `/assets/heebo-*.woff2` and `/assets/jetbrains-mono-*.woff2`.

**What would be broken:**
- 🛑 A request to fonts.googleapis.com appears (it'll fail with a CSP violation since the CSP doesn't allow it) — the @import slipped back in somewhere.

### 6.2 Deferred git branch + workspace scan

1. Open a workspace folder (a git repo). Status bar should show the branch name.
2. Hard reload (Ctrl+Shift+R).
3. In console, look for the order of these lines:
   - `[boot timeline] glyph:interactive`
   - `[git branch] deferred refresh firing  {cwd, delayMs: 500}`
   - `[workspace scan] deferred scan firing  {cwd, delayMs: 500}`

**Expected:** the deferred-firing logs come AFTER glyph:interactive. The 500ms defer pushes them out of the critical path.

**What would be broken:**
- 🛑 The git branch / workspace scan logs come before glyph:interactive — the defer regressed.

### 6.3 Logo doesn't stretch on narrow windows

1. Resize the main Glyph window narrow (drag from the right edge — say down to ~600px).
2. Look at the top-left logo (the Glyph wordmark next to the workspace name).

**Expected:** the wordmark stays sharp, at correct aspect ratio. "by kritix.io" stays on one line.

**What would be broken:**
- ⚠ Logo stretches or distorts — the `shrink-0` regression. Reported earlier in this session; the fix is in `src/App.tsx` className for all logo `<img>` elements.

---

## 7. Regression sanity on existing surfaces

Just spot-check that Phase 1-5 didn't break anything elsewhere:

1. **New session** (Ctrl+T) — opens a fresh chat tab.
2. **Send a prompt** to claude — should stream a response normally.
3. **File tree sidebar** — click a file, drag it into the composer to insert `@path`, right-click for the context menu.
4. **Settings** — every category in the left rail opens its panel (Appearance, Typography, Layout, …, Developer).
5. **Theme picker** — flip between 3-4 themes. Each one applies immediately, no flash inside the running session.
6. **Hebrew text input** — type Hebrew in the composer. Mixed Hebrew + English should render with correct per-line direction.
7. **Quit + relaunch** — sessions and history restore.

🛑 Anything visibly broken stops the smoke test. Otherwise, you're done.

---

## 8. Optional: capture before/after numbers for README

If you want the README's Performance section to ship with real numbers:

1. Settings → Developer → Show timeline → Copy text. Paste the waterfall somewhere.
2. The interesting numbers are:
   - `glyph:process-start → glyph:interactive` (total cold-launch span)
   - `glyph:react-mount-start → glyph:react-first-paint` (React parse + first commit)
   - `glyph:react-first-paint → glyph:theme-applied` (settings IPC + theme apply)
3. Compare a launch with `developer.showStartupTimeline = false` (no modal mounted) vs your current state — they should be within noise of each other since the modal is lazy.
4. If you want a "before" number, `git checkout 790734e` (the last commit before this session), `npm run tauri dev`, measure cold launch via DevTools → Network → Time. Then `git checkout main` to come back.

The README's Performance section currently states the bundle delta (~2.1 MB → ~1.07 MB eager) which is true regardless of your machine. Cold-launch wall-clock is machine-dependent so it's optional.

---

## Done state

If every step above passes (no 🛑 hits), the startup-perf work is verified end-to-end. The ⚠ items are softer signals worth investigating later but aren't blockers.

After this smoke test, the only remaining work is whatever Yoav decides to do with the deferred follow-ups documented in the plan's Progress block — per-theme CodeMirror dynamic-import resolver, full lightness-offset port to Rust, splash-bg.js sync-vs-async tweak, etc. None of those are required for the v0.1 startup-perf milestone.
