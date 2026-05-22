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
