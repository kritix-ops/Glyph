// Phase 2 startup-perf (_plans/2026-05-22-startup-performance.md):
// self-hosted fonts. These imports must come BEFORE './index.css' so
// the @font-face declarations are registered before Tailwind/app
// styles consume "Heebo Variable" / "JetBrains Mono". Each file ships
// proper unicode-range subsets + font-display: swap, so the fallback
// chain shows readable text while the woff2 streams in.
import '@fontsource-variable/heebo/wght.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/600.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { bootMark, BOOT_MARK } from './bootTimeline'
import './index.css'
import './i18n'
import App from './App.tsx'

// Phase 2 startup-perf: glyph:webview-ready moved to the CSP-hashed
// inline boot script in index.html, where it lands BEFORE this module
// (and any of its imports) is evaluated. The mark is already on the
// perf timeline by the time main.tsx body runs — bootTimeline's
// `written` Set picks it up automatically if anyone tries to re-emit.

// glyph:process-start: anchor the JS perf timeline to the moment Rust's
// `pub fn run()` started. Fire-and-forget — the invoke resolves async
// but `performance.mark` accepts a synthetic startTime so the mark lands
// at the correct historical position regardless of when this Promise
// settles. We swallow errors silently because a failure here would only
// affect the debug timeline modal, not user-visible behaviour.
//
// QA fix: clamp the synthetic startTime to 0. Rust's run() entry is
// almost always BEFORE performance.timeOrigin (the WebView2 process
// spawns later than the Tauri host), so `performance.now() - elapsedMs`
// is realistically negative on most cold launches. User Timing L3
// rejects negative startTime — the mark would silently fail to land
// and the timeline modal would render "not fired" for the anchor row.
// Clamping to 0 anchors at the JS origin instead; the timeline modal
// still shows the delta to webview-ready, which is the actually-useful
// number. We log the original computed value so the modal can surface
// "actual Rust→JS delta was Xms" alongside the clamp.
invoke<number>('glyph_boot_elapsed_ms')
  .then((elapsedMs) => {
    const raw = performance.now() - elapsedMs
    const clampedStartTime = Math.max(0, raw)
    if (raw < 0) {
      console.info(
        '[boot timeline] glyph:process-start clamped (Rust ran before WebView)',
        { elapsedMs, rawStartTime: raw, clampedStartTime }
      )
    }
    bootMark(BOOT_MARK.processStart, clampedStartTime)
  })
  .catch((e) => {
    console.warn('[boot timeline] glyph_boot_elapsed_ms failed', e)
  })

bootMark(BOOT_MARK.reactMountStart)
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
