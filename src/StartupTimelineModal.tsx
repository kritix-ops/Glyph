// Phase 1 startup-perf (_plans/2026-05-22-startup-performance.md).
// Debug modal that surfaces the six glyph:* perf marks captured at
// cold launch. Gated by developer.showStartupTimeline (default off)
// so non-developers never see it.
//
// Pattern A modal — own file, own state, own Escape handler. Mirrors
// KeybindingsModal's structure for visual consistency. Body is dir="ltr"
// and intentionally English because it's developer surface aligned with
// how Chrome DevTools, Tauri logs, and the [boot timeline] console
// namespace already present the same data.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { getBootMarks, type BootMarkRow } from './bootTimeline'

interface StartupTimelineModalProps {
  onClose: () => void
}

function formatMs(value: number | null): string {
  if (value === null) return '—'
  // Most marks land in the 0–3000ms range; one decimal is the right
  // precision to compare two runs without drowning in noise.
  return `${value.toFixed(1)} ms`
}

function rowsToClipboardText(rows: BootMarkRow[]): string {
  const lines = ['Glyph startup timeline', '']
  for (const row of rows) {
    const at = row.atMs === null ? 'not fired' : `${row.atMs.toFixed(1)}ms`
    const delta =
      row.deltaFromPrevMs === null
        ? ''
        : ` (+${row.deltaFromPrevMs.toFixed(1)}ms)`
    lines.push(`${row.name.padEnd(28)} ${at}${delta}`)
  }
  return lines.join('\n')
}

export default function StartupTimelineModal({ onClose }: StartupTimelineModalProps) {
  // Snapshot the marks at modal-open time; refresh on a 250ms tick so
  // the user can leave it open during a slow boot and watch later marks
  // arrive. Cheap — getBootMarks reads from performance.getEntriesByName.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    console.info('[boot timeline] modal mounted')
    const id = window.setInterval(() => setTick((n) => n + 1), 250)
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('keydown', onKey)
      console.info('[boot timeline] modal unmounted')
    }
  }, [onClose])

  // eslint-disable-next-line react-hooks/exhaustive-deps -- justified: `tick` is the refresh signal, intentionally not read inside the callback. Bumping it via the 250ms interval is how we re-snapshot performance.getEntriesByName as later marks arrive.
  const rows = useMemo(() => getBootMarks(), [tick])
  const total = useMemo(() => {
    const last = [...rows].reverse().find((r) => r.atMs !== null)
    const first = rows.find((r) => r.atMs !== null)
    if (!last || !first || last.atMs === null || first.atMs === null) return null
    return last.atMs - first.atMs
  }, [rows])

  const [copied, setCopied] = useState(false)
  const onCopy = useCallback(() => {
    const text = rowsToClipboardText(rows)
    navigator.clipboard
      .writeText(text)
      .then(() => {
        console.info('[boot timeline] copied to clipboard', {
          bytes: text.length,
        })
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      })
      .catch((e) => {
        console.warn('[boot timeline] clipboard write failed', e)
      })
  }, [rows])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            Startup timeline
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label="Close startup timeline"
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          <p className="text-xs text-fg-2 mb-3">
            performance.mark() entries from the last cold launch. Captured
            on every launch; this surface is opt-in via Settings → Developer.
          </p>
          <div className="text-sm font-mono">
            <div className="flex items-center gap-4 py-1.5 border-b border-default text-xs text-fg-3 uppercase tracking-wide">
              <span className="flex-1">Mark</span>
              <span className="w-24 text-right shrink-0">At</span>
              <span className="w-24 text-right shrink-0">Δ prev</span>
            </div>
            {rows.map((row) => (
              <div
                key={row.name}
                className="flex items-center gap-4 py-1.5 border-b border-default last:border-b-0"
              >
                <span className="flex-1 text-fg-1">
                  <span className="text-fg-3">{row.name}</span>
                  <span className="text-fg-2 ml-2">{row.label}</span>
                </span>
                <span
                  className={
                    row.atMs === null
                      ? 'w-24 text-right shrink-0 text-fg-3'
                      : 'w-24 text-right shrink-0 text-fg-1'
                  }
                >
                  {formatMs(row.atMs)}
                </span>
                <span
                  className={
                    row.deltaFromPrevMs === null
                      ? 'w-24 text-right shrink-0 text-fg-3'
                      : 'w-24 text-right shrink-0 text-fg-2'
                  }
                >
                  {row.deltaFromPrevMs === null
                    ? '—'
                    : `+${row.deltaFromPrevMs.toFixed(1)} ms`}
                </span>
              </div>
            ))}
          </div>
          {total !== null && (
            <div className="mt-3 text-xs text-fg-2">
              Total span (first to last mark):{' '}
              <span className="font-mono text-fg-1">{formatMs(total)}</span>
            </div>
          )}
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 text-xs text-fg-2 flex items-center justify-between gap-3">
          <span>
            Toggle this surface in Settings → Developer. Phase 2 will move
            the earliest marks to an inline boot script for tighter accuracy.
          </span>
          <button
            onClick={onCopy}
            className="px-3 py-1 rounded border border-default text-fg-1 hover:bg-surface-2 shrink-0"
          >
            {copied ? 'Copied' : 'Copy text'}
          </button>
        </div>
      </div>
    </div>
  )
}
