---
title: Trust tauri-plugin-window-state, delete Glyph's parallel window-bounds save/restore
date: 2026-05-17
owner: Yoav
status: approved
---

# Goal

The user reports: window keeps resizing to a default size between launches even though the "Remember window size and position" toggle is on. Root cause: Glyph runs **two competing window-persistence systems** — `tauri-plugin-window-state` (Rust) and a hand-rolled JS-side `savedBounds` + `applySavedWindowBounds` + `onResized/onMoved` + 400ms-debounced save. The JS path has at least three real bugs (debounce never flushes if the user closes within 400 ms of a resize, no `close-requested` save, and a stale closure on `alwaysOnTop` / `restoreLastSessions`).

Decision: **trust the Rust plugin, delete System B.** The plugin already handles save-on-exit, multi-monitor sanity, and maximized state without the debounce race.

# Constraints

- Must keep the `rememberWindowState` toggle in Settings working (the user actively relies on it). When OFF, the next launch must come up at the `tauri.conf.json` default (1280×860, centered) instead of the last-saved state.
- Plugin API constraints (verified by reading `tauri-plugin-window-state-2.4.1` source under `~/.cargo/registry/src`):
  - `Builder::with_denylist(&["label"])` skips a window entirely — no restore on launch, no save on exit.
  - `Builder::skip_initial_state("label")` skips restore but still saves.
  - Builder methods are construction-time only — there is no per-window runtime "stop saving" switch.
  - Consequence: the `rememberWindowState` toggle takes effect **on the next launch**, not instantly. The Settings hint must say so.
- Must not regress popped-out session windows (label `session-<uuid>`), which are unrelated to "main" and have their own per-window cleanup at `lib.rs:1010`.
- Must keep `alwaysOnTop` and `restoreLastSessions` (the other two `WindowSettings` fields) untouched.

# Approach

## Rust (`src-tauri/src/lib.rs`)

1. Add a small synchronous helper `read_remember_window_state_from_settings(handle: &AppHandle) -> bool` that:
   - Reads `glyph-settings.json` via the existing `glyph_settings_path` resolver.
   - Returns `parsed.window.rememberWindowState` if present.
   - Returns `true` (current default) on any of: file missing, parse error, field missing.
2. The plugin is registered inside `run()` where the `AppHandle` isn't ready yet. The Builder needs the flag *before* `setup`. Workaround: register the plugin with `Builder::default()` for now and decide denylist inside `setup` using `app.path()`. Since `with_denylist` is build-time only, the actual fix is: read the settings file **before** the `tauri::Builder::default()` call, using `tauri::api::path` or `dirs`/`std::env` to resolve the same path the existing `glyph_settings_path` uses. We construct the AppData path manually here (it is `%APPDATA%/<bundle_identifier>/glyph-settings.json` on Windows). This is a small duplication, justified because the plugin builder can only see static flags.
3. Build the plugin like:
   ```rust
   let remember = read_remember_window_state_from_settings_at_boot();
   let mut wsb = tauri_plugin_window_state::Builder::default();
   if !remember {
       wsb = wsb.with_denylist(&["main"]);
       log::info!("[glyph window-state] denylisting main — user opted out");
   } else {
       log::info!("[glyph window-state] enabled for main");
   }
   .plugin(wsb.build())
   ```
   `log::info!` is fine; the existing `tauri_plugin_log` plugin captures it. The plain `eprintln!` style elsewhere in this file is also acceptable.
4. No new Tauri command needed. No `capabilities/default.json` change.

## TypeScript (`src/App.tsx`)

5. Delete `applySavedWindowBounds` (function at L1451) and its caller in the settings-load effect (L11362).
6. Delete the entire `useEffect` that installs `onResized`/`onMoved` listeners and runs `queueSave` (L11409–L11475).
7. Delete `rememberWindowStateRef` (L11417–L11420).
8. Remove `savedBounds?` from the `WindowSettings` interface (L905).
9. Update the comment block at L891–L906 to reflect "plugin owns persistence; toggle takes effect next launch."
10. Migration: on settings load, before the deep-merge at L11340, strip a stale `savedBounds` field if present in `parsed.window` so re-saves don't keep it around. Log once.
11. Keep `applyWindow(merged.window)` for `alwaysOnTop`. No change there.

## TypeScript (`src/SettingsView.tsx`)

12. Remove `savedBounds?` from the `WindowShape` type (L94).
13. Update the toggle's helper text to: "Restore window size and position from the previous session. **Takes effect on next launch.**" (Hebrew sibling string updated through `i18n/` if applicable — verify the toggle's `t()` keys.)
14. Keep default ON (`DEFAULT_WINDOW.rememberWindowState = true`).

## Observability (rule 14)

- Boot-time: `log::info!("[glyph window-state] denylisting main — user opted out")` / "enabled for main" (Rust).
- Settings load: `console.info('[glyph settings] stripped legacy savedBounds')` once when migration triggers.
- Toggle change: rely on existing `[glyph settings] applied window` log; add `console.info('[glyph settings] rememberWindowState changed', { value, note: 'takes effect on next launch' })` in `updateGlyphSettings` when patching `window.rememberWindowState`.

## Settings audit (rule 15)

- The toggle stays where it is (Window & Startup section). Helper text updated to be honest about "next launch."
- Nothing else exposed. The plugin's `StateFlags` (size/position/maximized/visible/decorations/fullscreen) are all included by default — exposing per-flag toggles would be feature creep. Out of scope.

## Security (rule 13)

- No new attack surface. The plugin already writes to AppData; we are not changing what or where. Reading `glyph-settings.json` at boot is `std::fs::read_to_string` of a file we already own. Bound the read to a sensible size cap (256 KB; the file is normally < 4 KB) to defend against a malformed-on-disk file blowing memory.

# Rejected alternatives

- **B. Keep System B, fix it.** Drop the plugin, save on `close-requested` synchronously, fix the stale closure. Rejected: more code paths to maintain (multi-monitor / maximized / DPI), and the plugin already does it. The user explicitly chose A.
- **Hybrid: plugin restores, JS only "clears" on toggle off.** Tempting (delete `.window-state.json` when toggled off), but it doesn't actually give OFF a stable semantic — the plugin re-creates the file on next close. The denylist approach is the only honest fix.
- **Bump `schemaVersion`** to migrate `savedBounds` away. Rejected for now: forward-compatible deep-merge already tolerates the legacy field; the inline strip in step 10 is enough.

# Post-ship findings (2026-05-17, follow-up round)

After the initial ship, user reported the window restoring at a "very large" size every launch even though they closed it smaller. Investigation:

1. Plugin state file is at `%APPDATA%\dev.glyph.app\.window-state.json` (Roaming, via `app.path().app_config_dir()` inside the plugin) — NOT `%LOCALAPPDATA%` where my boot-time helper reads `glyph-settings.json`. Different files, different jobs; not a bug, but worth noting.
2. The `main` entry in that file contained `width: 3273, height: 1979` (physical pixels — well over the user's monitor at any sane DPI). The bloated value is a legacy artifact of System B: it saved `outerSize / scale` (logical *outer*) and restored via `setSize({ Logical })`, which Tauri applies to the *inner* size — so every launch grew the window by the chrome (~30px) until it ran away.
3. The plugin only flushes its cache to disk on `RunEvent::Exit`. In `npm run tauri dev`, Ctrl+C kills the cargo-run child before Exit fires, so dev-session resizes never make it to disk. The on-disk file stays frozen at the last clean shutdown — making it look like "saves the same size every time."

Actions taken:
- Backed up `%APPDATA%\dev.glyph.app\.window-state.json` to `.bak-<timestamp>` and removed the stale `main` entry (popped-out session-* entries left intact).
- Added a `WindowEvent::CloseRequested` handler on the `main` window inside `setup` that explicitly calls `app.save_window_state(StateFlags::all())`. Disk is now current after every close, defending against dev-mode kills, hard crashes, and any other path that skips `RunEvent::Exit`. Logs under `[glyph window-state]`.

# Verification

- Cold launch with `rememberWindowState=true`: plugin restores last size — manually resize, close, relaunch, expect same size.
- Cold launch with `rememberWindowState=false`: window comes up at 1280×860 centered.
- Toggle OFF mid-session: hint shows "Takes effect on next launch"; current window is unaffected. Close → relaunch → defaults.
- Toggle ON again → resize → close → relaunch → restored.
- Resize-then-immediately-close (the original bug) → relaunch → last size restored. This is the test that proves the debounce race is gone.
- TypeScript: `npx tsc -p .` clean.
- Rust: `cargo check` clean.
