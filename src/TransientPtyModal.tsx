// Phase 5 startup-perf (_plans/2026-05-22-startup-performance.md).
// Extracted from App.tsx into its own file so React.lazy() can defer
// loading the xterm.js + tauri-pty bundle (~292 KB minified) until the
// user actually opens a transient terminal. Before Phase 5 these
// imports were eager and parsed on every cold launch even though the
// modal is rarely used (claude auth login, /rewind, …).
//
// Architectural notes:
// - Generic on purpose: takes command + args directly so callers compose
//   whatever they need (claude auth login, claude /rewind, etc.).
// - Replaces the original session-level RawCliView. The old per-tab
//   Chat ↔ Raw CLI toggle made Glyph "two apps in one"; this is "claude
//   in the background, Glyph wraps with its own UI" and for the 2
//   commands where REPL state is unavoidable, the terminal pops up
//   briefly, does its job, and disappears.
// - Esc closes the modal AND kills the PTY via the cleanup path.
// - onSuccess fires on exit code 0 so callers can refresh app state
//   (e.g., the Account panel after /login).

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { spawn as ptySpawn } from 'tauri-pty'
import '@xterm/xterm/css/xterm.css'

export interface TransientPtyModalProps {
  title: string
  command: string
  args: string[]
  cwd: string | null
  onClose: () => void
  // Fires when the spawned process exits with code 0. Lets callers refresh
  // app state on success (e.g., after /login, re-fetch the Account panel).
  onSuccess?: () => void
}

export default function TransientPtyModal({
  title,
  command,
  args,
  cwd,
  onClose,
  onSuccess,
}: TransientPtyModalProps) {
  const { t: tr } = useTranslation('modals')
  const containerRef = useRef<HTMLDivElement | null>(null)
  // Track exit state on the modal so we can show a "done - close" hint
  // without forcing the user out if they want to read final output.
  const [exited, setExited] = useState<{ code: number } | null>(null)

  // Esc closes the modal (also kills the PTY via the cleanup path).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const term = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "Menlo, Monaco, Consolas, 'Courier New', monospace",
      scrollback: 5000,
      theme: {
        background: '#0a0a0f',
        foreground: '#e5e5e5',
        cursor: '#e5e5e5',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)
    fit.fit()
    term.focus()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let pty: any
    try {
      pty = ptySpawn(command, args, {
        cols: term.cols,
        rows: term.rows,
        cwd: cwd || undefined,
        env: { TERM: 'xterm-256color' },
      })
    } catch (err) {
      term.write(
        `\r\n\x1b[31mFailed to spawn ${command}: ${String(err)}\x1b[0m\r\n`
      )
      return () => {
        try {
          term.dispose()
        } catch {
          // already gone
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dataDisp = pty.onData((data: any) => term.write(data))
    const inputDisp = term.onData((data) => pty.write(data))
    const resizeDisp = term.onResize(({ cols, rows }) => {
      try {
        pty.resize(cols, rows)
      } catch {
        // pty may already be dead; harmless
      }
    })
    const exitDisp = pty.onExit(({ exitCode }: { exitCode: number }) => {
      term.write(
        `\r\n\x1b[33m[${command} exited with code ${exitCode}]\x1b[0m\r\n`
      )
      setExited({ code: exitCode })
      if (exitCode === 0 && onSuccess) onSuccess()
    })

    const onWindowResize = () => {
      try {
        fit.fit()
      } catch {
        // container removed during resize race
      }
    }
    window.addEventListener('resize', onWindowResize)

    return () => {
      window.removeEventListener('resize', onWindowResize)
      try {
        dataDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        inputDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        resizeDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        exitDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        pty?.kill?.()
      } catch { /* noop */ }
      try {
        term.dispose()
      } catch { /* noop */ }
    }
    // Empty deps - fresh PTY + terminal per mount. Caller controls remount
    // via the conditional render at the modal's open/close state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl h-[70vh] bg-[#0a0a0f] rounded-2xl shadow-2xl border border-strong overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-2 border-b border-strong bg-fg-1">
          <h2 className="text-sm font-semibold text-surface-0 font-mono">
            {title}
          </h2>
          <div className="flex items-center gap-2">
            {exited && (
              <span
                className={`text-xs font-mono ${
                  exited.code === 0 ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                exited {exited.code}
              </span>
            )}
            <button
              onClick={onClose}
              className="text-fg-3 hover:text-surface-0 text-xl leading-none px-1"
              aria-label={tr('pty.closeAria')}
              title="Esc"
            >
              ×
            </button>
          </div>
        </div>
        <div ref={containerRef} className="flex-1 min-h-0 p-2" />
      </div>
    </div>
  )
}
