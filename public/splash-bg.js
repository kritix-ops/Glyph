// Phase 3 startup-perf (_plans/2026-05-22-startup-performance.md).
// Splash background bootstrap: reads the BootSnapshot written by Phase
// 2's applyTheme/applyLanguage and pushes the user's actual theme bg
// onto :root as --splash-bg. Result: the splash card matches the main
// window's incoming surface for a continuous handoff, no flash on the
// transition.
//
// Why a separate .js file instead of an inline <script> in splash.html:
// inline scripts in the splash document would need their own SHA-256 in
// the script-src CSP and would have to be guarded by the same Vite
// plugin as the main inline boot script. An external script served from
// the same origin is covered by the existing 'self' directive — zero
// new CSP surface, zero hash maintenance burden.
//
// Loaded with `async` from splash.html so the splash visual paints
// before this runs. Worst case (corrupt snapshot, localStorage
// disabled, first-ever launch): splash uses the default --splash-bg
// declared in splash.html (#1a1a1d), still readable.

(function () {
  try {
    var raw = localStorage.getItem('glyph-boot-snapshot')
    if (!raw) {
      console.info('[splash bg] no snapshot, keeping default')
      return
    }
    var snap = JSON.parse(raw)
    if (!snap || snap.version !== 1 || !snap.themeTokens) {
      console.info('[splash bg] snapshot version mismatch, keeping default')
      return
    }
    // Match the main window's body bg (--glyph-bg-1, the chat surface)
    // rather than the window bg (--glyph-bg-0). The main window paints
    // bg-1 across its full surface during boot via index.css; using the
    // same slot on the splash card means the transition reads as a
    // single continuous canvas, not a window-color flip.
    var bg = snap.themeTokens['--glyph-bg-1']
    if (typeof bg !== 'string' || !bg) {
      console.info('[splash bg] no --glyph-bg-1 in snapshot, keeping default')
      return
    }
    document.documentElement.style.setProperty('--splash-bg', bg)
    console.info('[splash bg] applied', { bg: bg })
  } catch (e) {
    // Snapshot read or parse failed — log and bail. The splash already
    // has its fallback dark color set in CSS so the user still sees
    // something sensible.
    console.warn('[splash bg] failed', e)
  }
})()
