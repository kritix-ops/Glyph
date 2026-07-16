// Phase 3 startup-perf (_plans/2026-05-22-startup-performance.md).
// Splash window orchestration: spawn it before the main window, listen
// for `glyph-ready` from React's first-paint useLayoutEffect, fade +
// close the splash, stagger the main-window show by 50ms for a clean
// handoff. A 4-second watchdog force-closes the splash and reveals the
// main window if `glyph-ready` never arrives (React threw, JS bundle
// failed to parse, the user opened DevTools before page load, …).
//
// Why no panic-hook force-close: closing a Tauri window requires a
// live event loop. If Rust panics hard enough to bring the runtime
// down, the panic hook can write the crash log (file I/O survives) but
// can't synchronously close a webview. The watchdog runs in a tokio
// task that survives WebView2 errors and renderer-side panics, which
// is the realistic failure mode — covers the common case without the
// false-confidence wiring.

use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Listener, Manager, WebviewWindowBuilder};

const SPLASH_LABEL: &str = "splash";
const MAIN_LABEL: &str = "main";
const FADE_MS: u64 = 200;
const POST_FADE_STAGGER_MS: u64 = 50;

// Watchdog timeout is build-mode dependent (_plans/2026-05-26-watchdog-dev-tuning.md).
// In release builds the bundled JS parses fast — React's first paint and the
// glyph-ready emit land well under a second on Yoav's machine, so 4s is
// generous headroom for the "React crashed at mount" failure mode the
// watchdog actually protects against. In debug builds (`npm run tauri dev`)
// Vite has to cold-compile main.tsx + every import on first request, which
// pushes glyph-ready out to 6-10s on the same machine — the 4s value would
// fire mid-boot and reveal a blank chromed main window. 15s in dev gives
// the cold compile the time it needs while still bounding the worst-case
// stranded-splash scenario.
#[cfg(debug_assertions)]
const WATCHDOG_MS: u64 = 15_000;
#[cfg(not(debug_assertions))]
const WATCHDOG_MS: u64 = 4_000;

const BUILD_MODE: &str = if cfg!(debug_assertions) { "debug" } else { "release" };

// Tracks whether the main window has been revealed yet. The first
// caller (whichever fires first — glyph-ready or watchdog) wins; the
// other becomes a no-op. Lives at module scope rather than as a
// Tauri-managed state because it's a single boot flag, not session
// state.
static MAIN_REVEALED: OnceLock<()> = OnceLock::new();

// Boot-time read of `appearance.showSplashOnLaunch` from the settings
// file. Runs BEFORE setup() resolves the AppHandle, mirroring the
// pattern of `read_remember_window_state_at_boot` in lib.rs. Defaults
// to true on any I/O or parse error so a freshly-installed Glyph still
// shows the splash by default — the user opts out explicitly.
pub fn read_show_splash_on_launch_at_boot() -> bool {
    const IDENTIFIER: &str = "dev.glyph.app";
    const FILENAME: &str = "glyph-settings.json";
    const MAX_BYTES: u64 = 256 * 1024;
    const DEFAULT_SHOW: bool = true;

    let root: Option<std::path::PathBuf> = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| {
            let mut p = std::path::PathBuf::from(h);
            p.push("Library");
            p.push("Application Support");
            p
        })
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| {
                    let mut p = std::path::PathBuf::from(h);
                    p.push(".local");
                    p.push("share");
                    p
                })
            })
    };
    let Some(mut path) = root else {
        eprintln!("[splash boot] no data-dir env var - defaulting showSplashOnLaunch=true");
        return DEFAULT_SHOW;
    };
    path.push(IDENTIFIER);
    path.push(FILENAME);
    if !path.exists() {
        eprintln!(
            "[splash boot] no settings file at {} - defaulting showSplashOnLaunch=true",
            path.display()
        );
        return DEFAULT_SHOW;
    }
    match std::fs::metadata(&path) {
        Ok(m) if m.len() > MAX_BYTES => {
            eprintln!(
                "[splash boot] settings file too large ({} bytes) - defaulting showSplashOnLaunch=true",
                m.len()
            );
            return DEFAULT_SHOW;
        }
        Err(e) => {
            eprintln!(
                "[splash boot] metadata error: {} - defaulting showSplashOnLaunch=true",
                e
            );
            return DEFAULT_SHOW;
        }
        _ => {}
    }
    let content = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "[splash boot] read error: {} - defaulting showSplashOnLaunch=true",
                e
            );
            return DEFAULT_SHOW;
        }
    };
    let parsed: serde_json::Value = match serde_json::from_str(&content) {
        Ok(v) => v,
        Err(e) => {
            eprintln!(
                "[splash boot] parse error: {} - defaulting showSplashOnLaunch=true",
                e
            );
            return DEFAULT_SHOW;
        }
    };
    let value = parsed
        .get("appearance")
        .and_then(|a| a.get("showSplashOnLaunch"))
        .and_then(|b| b.as_bool())
        .unwrap_or(DEFAULT_SHOW);
    eprintln!(
        "[splash boot] showSplashOnLaunch={} (from {})",
        value,
        path.display()
    );
    value
}

// Spawn the splash window from its tauri.conf.json declaration
// (windows[1] with `create: false`). Called from setup() before the
// glyph-ready listener is registered. Returns Ok even if the splash
// is already open (idempotent), which can happen on a Tauri dev HMR
// reload that re-runs setup without restarting the process.
pub fn spawn_splash(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(SPLASH_LABEL).is_some() {
        eprintln!("[splash] already open, skipping spawn");
        return Ok(());
    }
    let config = app.config();
    let splash_cfg = config
        .app
        .windows
        .iter()
        .find(|w| w.label == SPLASH_LABEL)
        .ok_or_else(|| format!("no {} window in tauri.conf.json", SPLASH_LABEL))?;
    WebviewWindowBuilder::from_config(app, splash_cfg)
        .map_err(|e| format!("from_config: {}", e))?
        .build()
        .map_err(|e| format!("build: {}", e))?;
    eprintln!("[splash] spawned");
    Ok(())
}

// Reveal the main window. Idempotent via MAIN_REVEALED — first call
// wins, subsequent calls are no-ops. Called by both the glyph-ready
// handler (after the 200ms fade + 50ms stagger) and the watchdog
// (after force-closing the splash), so whichever path resolves first
// brings the user back to a usable state.
fn reveal_main_window(app: &AppHandle, source: &str) {
    if MAIN_REVEALED.set(()).is_err() {
        eprintln!("[boot window] reveal_main_window already fired (source={})", source);
        return;
    }
    match app.get_webview_window(MAIN_LABEL) {
        Some(w) => {
            let was_visible = w.is_visible().unwrap_or(false);
            match w.show() {
                Ok(_) => {
                    let now_visible = w.is_visible().unwrap_or(false);
                    eprintln!(
                        "[boot window] main shown (source={}) was_visible={} now_visible={}",
                        source, was_visible, now_visible
                    );
                }
                Err(e) => eprintln!(
                    "[boot window] main.show() failed (source={}): {} (was_visible={})",
                    source, e, was_visible
                ),
            }
            // Match the focus-on-reveal behavior of the previous in-setup
            // show. Non-fatal if focus fails — the window is still visible.
            let _ = w.set_focus();
        }
        None => eprintln!("[boot window] no main window found (source={})", source),
    }
}

// Dismiss the splash via the CSS data-closing fade, wait FADE_MS, then
// close. Followed by POST_FADE_STAGGER_MS before showing the main
// window, so the user sees the splash gracefully recede instead of a
// hard pop. Idempotent: if the splash is already gone, we still fall
// through to revealing the main window.
async fn dismiss_splash_then_reveal(app: AppHandle, source: &'static str) {
    if let Some(splash) = app.get_webview_window(SPLASH_LABEL) {
        // Trigger the CSS opacity transition declared in splash.html.
        // eval failures are non-fatal — worst case the close below is
        // an instant pop instead of a fade.
        if let Err(e) = splash.eval("document.body.dataset.closing=\"true\"") {
            eprintln!("[splash] fade eval failed: {}", e);
        } else {
            eprintln!("[splash] fade started (source={})", source);
        }
        tokio::time::sleep(Duration::from_millis(FADE_MS)).await;
        if let Err(e) = splash.close() {
            eprintln!("[splash] close failed: {}", e);
        } else {
            eprintln!("[splash] closed (source={})", source);
        }
    } else {
        eprintln!("[splash] dismiss requested but no splash window (source={})", source);
    }
    tokio::time::sleep(Duration::from_millis(POST_FADE_STAGGER_MS)).await;
    reveal_main_window(&app, source);
}

// Force-close the splash WITHOUT the fade animation. Used by the
// watchdog when glyph-ready hasn't fired in WATCHDOG_MS — we don't
// know if React is alive enough to drive a fade, so we just close.
// Still calls reveal_main_window so the user isn't stranded looking
// at an empty desktop.
fn force_close_splash_then_reveal(app: &AppHandle, source: &str) {
    if let Some(splash) = app.get_webview_window(SPLASH_LABEL) {
        match splash.close() {
            Ok(_) => eprintln!("[splash] force-closed (source={})", source),
            Err(e) => eprintln!("[splash] force-close failed (source={}): {}", source, e),
        }
    } else {
        eprintln!("[splash] force-close requested but no splash window (source={})", source);
    }
    reveal_main_window(app, source);
}

// Listen for `glyph-ready` from the React first-paint useLayoutEffect.
// Once received, dismiss the splash with the fade animation and reveal
// the main window.
//
// QA fix: switched from `app.listen(...)` to `app.once(...)`. The
// listener is genuinely one-shot — the MAIN_REVEALED guard prevents
// duplicate reveals, but with `listen` a stale handler stayed live
// for the lifetime of the process and re-fired on every dev-mode HMR
// reload (each one logged "no splash window / already revealed"). The
// `once` variant removes itself after the first emit, so the dev
// experience is cleaner and the comment now matches the code.
pub fn install_ready_listener(app: &AppHandle) {
    let handle = app.clone();
    app.once("glyph-ready", move |_event| {
        eprintln!("[boot ready] event received");
        let handle = handle.clone();
        tauri::async_runtime::spawn(async move {
            dismiss_splash_then_reveal(handle, "glyph-ready").await;
        });
    });
    eprintln!("[boot ready] listener installed (one-shot)");
}

// Arm the watchdog. If glyph-ready never arrives (React crash, bundle
// parse failure, dev tools blocking page load), this kicks in and
// force-closes the splash + shows the main window so the user isn't
// stuck on a frozen splash forever. Timeout is build-mode dependent —
// see WATCHDOG_MS at the top of this file for the rationale.
pub fn arm_watchdog(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(WATCHDOG_MS)).await;
        if MAIN_REVEALED.get().is_some() {
            eprintln!("[splash watchdog] noop, main already revealed");
            return;
        }
        eprintln!(
            "[splash watchdog] fired after {}ms without glyph-ready ({} build)",
            WATCHDOG_MS, BUILD_MODE
        );
        force_close_splash_then_reveal(&handle, "watchdog");
    });
    eprintln!(
        "[splash watchdog] armed for {}ms ({} build)",
        WATCHDOG_MS, BUILD_MODE
    );
}

// Convenience for the no-splash code path: reveals the main window
// immediately without waiting for any event. Called when the user has
// turned `appearance.showSplashOnLaunch` off.
pub fn reveal_main_now(app: &AppHandle, source: &str) {
    reveal_main_window(app, source);
}
