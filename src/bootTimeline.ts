// Phase 1 boot-timing instrumentation (_plans/2026-05-22-startup-performance.md).
// Single source of truth for the six perf marks that describe Glyph's
// cold-launch waterfall. Every mark site (Rust-bridged glyph:process-start
// in main.tsx, glyph:webview-ready / glyph:react-mount-start in main.tsx,
// glyph:react-first-paint in App.tsx, glyph:theme-applied at the end of
// applyTheme, glyph:interactive once settings load) routes through bootMark
// so the names, the [boot timeline] log namespace, and the optional
// startTime override all stay consistent.
//
// The StartupTimelineModal reads getBootMarks() to render the waterfall;
// keeping the mark inventory here lets that modal label rows without
// duplicating strings.
//
// Off-by-default surfacing: the marks themselves are always written
// (cheap, ~one microsecond per mark) so future regressions land in the
// timeline whether or not the user has the modal turned on. The modal
// itself is gated by `developer.showStartupTimeline` in GlyphSettings.

export const BOOT_MARK = {
  processStart: 'glyph:process-start',
  webviewReady: 'glyph:webview-ready',
  reactMountStart: 'glyph:react-mount-start',
  reactFirstPaint: 'glyph:react-first-paint',
  themeApplied: 'glyph:theme-applied',
  interactive: 'glyph:interactive',
} as const

export type BootMarkName = (typeof BOOT_MARK)[keyof typeof BOOT_MARK]

// Human-readable labels for the modal. Keys mirror BOOT_MARK values so
// the modal can look up by mark name without an i18n round-trip — these
// strings are debug UI surfaced only when `developer.showStartupTimeline`
// is on, intentionally English to match how Chrome DevTools and other
// dev tools surface perf marks.
export const BOOT_MARK_LABELS: Record<BootMarkName, string> = {
  [BOOT_MARK.processStart]: 'Process start (Rust run() entry)',
  [BOOT_MARK.webviewReady]: 'WebView2 ready (first JS in main.tsx)',
  [BOOT_MARK.reactMountStart]: 'React createRoot()',
  [BOOT_MARK.reactFirstPaint]: 'React first useLayoutEffect',
  [BOOT_MARK.themeApplied]: 'applyTheme finished',
  [BOOT_MARK.interactive]: 'Settings loaded + paint done',
}

// Stable display order for the modal. Reflects the expected timeline
// ordering rather than the order marks may technically arrive in (e.g.
// the Rust-bridged process-start mark arrives AFTER webview-ready
// because main.tsx invokes the command, but its synthetic startTime
// places it earlier on the timeline).
export const BOOT_MARK_ORDER: ReadonlyArray<BootMarkName> = [
  BOOT_MARK.processStart,
  BOOT_MARK.webviewReady,
  BOOT_MARK.reactMountStart,
  BOOT_MARK.reactFirstPaint,
  BOOT_MARK.themeApplied,
  BOOT_MARK.interactive,
]

// One-shot guard so duplicate calls (e.g. React StrictMode running
// effects twice in dev) don't pollute the timeline. The same mark name
// can technically be written multiple times — `performance.getEntriesByName`
// would return all of them — but the modal renders one row per mark and
// we want the first write to win so the dev-mode waterfall matches the
// production waterfall.
const written = new Set<string>()

export function bootMark(name: BootMarkName, startTime?: number): void {
  if (typeof performance === 'undefined') return
  if (written.has(name)) return
  written.add(name)

  try {
    if (typeof startTime === 'number' && Number.isFinite(startTime)) {
      // `startTime` lets the Rust-bridged glyph:process-start mark
      // anchor to wall-clock zero instead of "now" — main.tsx computes
      // `performance.now() - elapsedMs` so the synthetic mark sits at
      // the actual process-spawn moment on the timeline.
      performance.mark(name, { startTime })
    } else {
      performance.mark(name)
    }
  } catch (e) {
    console.warn('[boot timeline] mark failed', { name, error: e })
    return
  }

  // Resolve the actual recorded time for the log line so the namespace
  // stays useful even if the caller passed a synthetic startTime.
  const entry = performance.getEntriesByName(name).at(-1)
  const at = entry ? entry.startTime : performance.now()
  console.info(`[boot timeline] ${name}`, {
    atMs: Math.round(at * 10) / 10,
    synthetic: typeof startTime === 'number',
  })
}

export interface BootMarkRow {
  name: BootMarkName
  label: string
  atMs: number | null
  deltaFromPrevMs: number | null
}

// Snapshot of every glyph:* mark currently on the perf timeline,
// ordered for display by BOOT_MARK_ORDER. Returns null `atMs` for any
// mark that hasn't fired yet so the modal can render placeholder rows
// (helpful when the user opens it during a slow boot).
export function getBootMarks(): BootMarkRow[] {
  if (typeof performance === 'undefined') return []
  const rows: BootMarkRow[] = []
  let prev: number | null = null
  for (const name of BOOT_MARK_ORDER) {
    const entry = performance.getEntriesByName(name).at(-1)
    const atMs = entry ? entry.startTime : null
    const deltaFromPrevMs =
      atMs !== null && prev !== null ? atMs - prev : null
    rows.push({
      name,
      label: BOOT_MARK_LABELS[name],
      atMs,
      deltaFromPrevMs,
    })
    if (atMs !== null) prev = atMs
  }
  return rows
}
