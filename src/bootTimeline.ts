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

// Phase 2 one-shot side-effect flags. Same idea as the mark guard above
// but for non-mark boot work (e.g. revealing the main window after first
// paint, persisting the boot snapshot). Returns true the first time a
// given key is queried and false on every subsequent call within the
// same page load — survives React StrictMode's double-invoke and HMR
// component re-renders, resets only on a full page refresh.
const bootSideEffectsFired = new Set<string>()
export function bootOnceFlag(key: string): boolean {
  if (bootSideEffectsFired.has(key)) return false
  bootSideEffectsFired.add(key)
  return true
}

// Phase 2 startup-perf: boot snapshot — last-applied theme tokens +
// direction + language, written to localStorage at the tail of every
// applyTheme / applyLanguage call. Read by the inline boot script in
// index.html BEFORE any module JS runs, so the first painted frame
// already carries the user's actual colors and RTL/LTR direction
// instead of the index.css fallback (eliminates the FOUC flash).
//
// SECURITY:
// - localStorage in WebView2 is same-origin-only and Glyph's CSP only
//   allows scripts from 'self' + a hashed inline boot script, so this
//   store cannot be written by third-party code.
// - The inline script applies values via setProperty / setAttribute,
//   which the browser validates internally — invalid CSS or attribute
//   values are silently rejected, falling back to index.css defaults.
//
// Bumping BOOT_SNAPSHOT_VERSION invalidates older saved snapshots; the
// inline script falls back to defaults and the next applyTheme call
// re-writes the snapshot in the new format.
const BOOT_SNAPSHOT_KEY = 'glyph-boot-snapshot'
const BOOT_SNAPSHOT_VERSION = 1

export interface BootSnapshot {
  version: number
  themeTokens?: Record<string, string>
  appearance?: 'light' | 'dark'
  dir?: 'rtl' | 'ltr'
  lang?: string
}

export function patchBootSnapshot(
  patch: Partial<Omit<BootSnapshot, 'version'>>
): void {
  if (typeof localStorage === 'undefined') return
  let existing: BootSnapshot = { version: BOOT_SNAPSHOT_VERSION }
  try {
    const raw = localStorage.getItem(BOOT_SNAPSHOT_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as BootSnapshot
      if (parsed && parsed.version === BOOT_SNAPSHOT_VERSION) {
        existing = parsed
      }
    }
  } catch (e) {
    // Corrupt snapshot — overwrite cleanly below. Log so a future bug
    // report explains the FOUC flash on the affected launch.
    console.warn('[boot snapshot] existing snapshot unreadable; overwriting', e)
  }
  const next: BootSnapshot = {
    ...existing,
    ...patch,
    version: BOOT_SNAPSHOT_VERSION,
  }
  try {
    localStorage.setItem(BOOT_SNAPSHOT_KEY, JSON.stringify(next))
    console.info('[boot snapshot] patched', { keys: Object.keys(patch) })
  } catch (e) {
    // localStorage write can throw on quota exceeded; non-fatal — the
    // user just sees the FOUC flash on next launch.
    console.warn('[boot snapshot] persist failed', e)
  }
}

export function bootMark(name: BootMarkName, startTime?: number): void {
  if (typeof performance === 'undefined') return
  if (written.has(name)) return

  try {
    if (typeof startTime === 'number' && Number.isFinite(startTime)) {
      // `startTime` lets the Rust-bridged glyph:process-start mark
      // anchor to wall-clock zero instead of "now" — main.tsx computes
      // `performance.now() - elapsedMs` so the synthetic mark sits at
      // the actual process-spawn moment on the timeline. Negative
      // startTime is rejected by the spec; callers clamp before this.
      performance.mark(name, { startTime })
    } else {
      performance.mark(name)
    }
  } catch (e) {
    // QA fix: don't poison the slot on failure. The `written.add(name)`
    // line below only runs on a successful mark, so a transient error
    // (e.g., negative startTime from a clock skew) doesn't permanently
    // block later retries.
    console.warn('[boot timeline] mark failed', { name, error: e })
    return
  }
  written.add(name)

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
