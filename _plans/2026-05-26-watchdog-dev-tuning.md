# Splash watchdog dev-mode tuning + bubble render-log cleanup

- **Date:** 2026-05-26
- **Owner:** Yoav
- **Status:** Approved — Option B selected after diagnostic pass on a fresh `npm run tauri dev` cold launch.

## Goal

Eliminate the multi-second blank chromed main-window flash that appears on every `npm run tauri dev` cold launch. The Phase 3 splash architecture from [`_plans/2026-05-22-startup-performance.md`](_plans/2026-05-22-startup-performance.md) was supposed to prevent exactly this. It works in production. It does not work in dev. Fix only the dev path; leave production alone.

## Root cause (verified from terminal logs)

A cold `npm run tauri dev` boot on Yoav's machine emits:

```
[splash boot] showSplashOnLaunch=true
[splash] spawned
[splash watchdog] armed for 4000ms
... ~4s of WebView2 + Vite + React boot work ...
[splash watchdog] fired after 4000ms without glyph-ready
[splash] force-closed (source=watchdog)
[boot window] main shown (source=watchdog)
[boot timeline] glyph_boot_elapsed_ms returned 10316ms
[boot ready] event received                              ← ~6s too late
[boot window] reveal_main_window already fired (source=glyph-ready)
```

The 4000ms watchdog in [`src-tauri/src/boot.rs:25`](src-tauri/src/boot.rs#L25) was set in the Phase 3 plan without measuring dev-mode cold start. On Yoav's Windows machine in dev mode, glyph-ready arrives ~6–10s after Rust process start because Vite has to cold-compile `main.tsx` + all imports + fonts + i18n + App.tsx before React can mount. The watchdog fires at 4s, force-closes the splash, reveals the still-empty main window, and the user stares at a blank 1280×860 chromed window until React paints.

Production builds are not affected: the bundle is pre-built, React mounts well under a second, glyph-ready arrives long before 4s, the watchdog is a no-op.

Secondary issue surfaced by the same diagnostic: [`App.tsx:15625`](src/App.tsx#L15625) emits `console.info('[bubble ts] day-divider emitted', …)` inside the message-list render loop. It fires hundreds of times during cold boot (every re-render × every visible day boundary), flooding DevTools with duplicate lines that all carry the same `currTs`. The log is leftover instrumentation from [`_plans/2026-05-26-bubble-timestamps.md`](_plans/2026-05-26-bubble-timestamps.md) that should not have stayed in render. It does not cause the blank window (timeline shows React mount, not render, is the bottleneck) but it makes future diagnostics worse and slows DevTools.

## Decision

**Option B (cfg-gated watchdog + bubble log cleanup), shipped as one bundled change.**

### Change 1 — cfg-gated watchdog timeout

In `src-tauri/src/boot.rs`:
- Replace the single `const WATCHDOG_MS: u64 = 4_000;` with two `#[cfg]`-gated consts:
  - debug builds (`cargo run`, `npm run tauri dev`): **15_000 ms**
  - release builds (`cargo build --release`, `npm run tauri build`, installer): **4_000 ms**
- Update the `[splash watchdog] armed for …` log to include the build mode (`debug` or `release`) so future cold-launch diagnostics make the active value obvious at a glance.
- Update the doc comment above `arm_watchdog` to explain the dev/prod split and why it exists.

### Change 2 — remove the render-loop bubble log

In `src/App.tsx` at line 15625:
- Delete the `console.info('[bubble ts] day-divider emitted', …)` call.
- The `<DayDivider />` component that follows is the user-visible evidence of a divider being emitted; the log is pure render-side noise.
- No replacement log: dividers are a stable visual artifact, not a transient event we need to instrument from render. If diagnostics ever need to assert dividers fired, do it from a `useEffect` that observes the final items list once per stable render — not in this change.

## Alternatives considered (and why not)

- **Raise the watchdog unconditionally (e.g. 10s for both dev and prod).** Rejected: production cold start is sub-1s, a 10s prod watchdog needlessly extends the worst-case "React crashed at mount" recovery to 10s. The whole point of cfg gating is to keep prod tight.
- **Listen for WebView2 `NavigationCompleted` / `DOMContentLoaded` in Rust and only arm the watchdog after navigation has actually started.** More robust in principle but requires Tauri plumbing we don't have today and the timer-based approach already works for the actual failure modes the watchdog was designed for. Not worth the surface area for this fix.
- **Make the watchdog timeout a user setting.** Rejected per CLAUDE.md rule 15 ("which controls are intentionally not exposed and why"): this is an internal safety net, not a knob a user has any basis to tune. Auto-resolved by build mode.
- **Gate the bubble log behind `localStorage.getItem('glyph-debug-dividers')`.** Rejected as over-engineering: the divider rendering itself is the observable evidence; a debug flag for an already-visible UI artifact is unjustified complexity.

## Test plan (CLAUDE.md rule 6)

- [ ] Fresh `npm run tauri dev` cold launch: terminal shows `[splash watchdog] armed for 15000ms (debug build)`; no `[splash watchdog] fired …` line appears; `[splash] fade started (source=glyph-ready)` and `[boot window] main shown (source=glyph-ready)` fire in order.
- [ ] Main window appears with the actual painted UI on first reveal — never blank chromed.
- [ ] Production build (`npm run tauri build`) launched from the bundled .exe: terminal shows `[splash watchdog] armed for 4000ms (release build)`; no `[splash watchdog] fired …` line; main window appears already painted.
- [ ] Force a "React never mounts" failure in dev (e.g. throw at top of `App.tsx`) — the 15s watchdog fires, force-closes the splash, reveals the main window so the user is not stranded.
- [ ] DevTools console on a fresh dev cold launch: no `[bubble ts] day-divider emitted` lines visible in any filter; the day dividers themselves still render in the chat history exactly as before.
- [ ] Regression sweep: all 15 bundled themes still cold-launch with no theme flash; Hebrew RTL + English LTR both cold-launch correctly; settings panel still shows `appearance.showSplashOnLaunch` and toggling it on/off still works.

## Observability (CLAUDE.md rule 14)

- Single new field in the existing `[splash watchdog] armed` log: build mode tag. No new namespaces.
- Existing `[splash watchdog] fired after Xms` log auto-reflects the new value (it interpolates the const).
- No new logs added on the JS side; one removed.

## Settings audit (CLAUDE.md rule 15)

- No new settings.
- The watchdog timeout is not exposed because: (a) users have no basis to choose a value; (b) the build-mode split removes the one case where it actually mattered (dev). Documented in the doc comment above `arm_watchdog` so a future contributor sees the reasoning without opening this plan.

## Security & safety (CLAUDE.md rule 13)

- No new attack surface, no IPC, no settings I/O, no network.
- Failure mode (a real React crash) is strictly *slower* to recover in dev (15s vs 4s) — never *less safe*. The crash hook + watchdog combination still guarantees the user is never stranded on a stuck splash forever.

## Cost (CLAUDE.md rule 8)

Zero external cost. Pure code change.

## Done means

- `src-tauri/src/boot.rs` ships the cfg-gated consts + updated log + updated comment.
- `src/App.tsx` ships without the render-loop bubble log.
- Cold `npm run tauri dev` reveals main window already painted, never blank.
- Production behavior unchanged.
- This plan marked **shipped** at the top once the change is merged.
