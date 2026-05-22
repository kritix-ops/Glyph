import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { bootMark, BOOT_MARK } from './bootTimeline'
import './index.css'
import './i18n'
import App from './App.tsx'

// Phase 1 startup-perf instrumentation (_plans/2026-05-22-startup-performance.md).
// glyph:webview-ready lands as the first statement in the main-chunk body
// — after ES-module imports are resolved but before any other module-level
// side effect. Phase 2 moves this to an inline <script> in index.html
// (gated by a CSP SHA-256 hash) for sub-ms accuracy; for Phase 1
// measurement the slight offset is acceptable since the delta from "true
// first JS" is bounded by parse-time of the main chunk.
bootMark(BOOT_MARK.webviewReady)

// glyph:process-start: anchor the JS perf timeline to the moment Rust's
// `pub fn run()` started. Fire-and-forget — the invoke resolves async
// but `performance.mark` accepts a synthetic startTime so the mark lands
// at the correct historical position regardless of when this Promise
// settles. We swallow errors silently because a failure here would only
// affect the debug timeline modal, not user-visible behaviour.
invoke<number>('glyph_boot_elapsed_ms')
  .then((elapsedMs) => {
    bootMark(BOOT_MARK.processStart, performance.now() - elapsedMs)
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
