// Confirmation modal for glyph:// theme installs (PR-polish of
// _plans/2026-05-19-custom-themes.md).
//
// Replaces the native window.confirm() that the deep-link handler in
// App.tsx used in the first cut. Native confirm() works but jarringly
// breaks the visual surface (system-styled dialog over our themed UI)
// and doesn't give the user enough context to evaluate trust on a
// drive-by click. This modal surfaces:
//
//   - The ORIGIN DOMAIN in large text so the user can pattern-match
//     "github.com" vs "evil.com" at a glance without parsing the full
//     URL string.
//   - The FULL URL in monospace below, also visible at a glance so
//     phishing tricks like https://github.com.evil.com don't slip by.
//   - An explicit warning sentence stating what's about to happen.
//   - Cancel as the default-focused button (Esc and Enter both
//     cancel) so a stray keystroke can't trigger an install. The
//     user must explicitly click "Install" to proceed.
//
// The modal is rendered by App.tsx based on the pendingThemeInstall
// state. Same z-index layer as ThemeEditor (z-40) so it sits above
// SettingsView (z-30) but below any future native menus.

import { useCallback, useEffect, useMemo } from 'react'

interface ThemeInstallConfirmProps {
  // The URL the deep-link asked Glyph to fetch. Already validated
  // by the App-side handler to be HTTPS-only (this modal trusts
  // that gate; it only renders the human-facing decision UI).
  fetchUrl: string
  // The source URL that triggered this prompt (the glyph://… link
  // itself). Rendered as a secondary "Triggered by:" line so the
  // user sees the full chain - useful for debugging "wait, who
  // sent me this link?" moments. Optional - some entry points
  // won't have a source URL (e.g. internal dispatches).
  triggerUrl?: string
  onConfirm: () => void
  onCancel: () => void
}

export function ThemeInstallConfirm({
  fetchUrl,
  triggerUrl,
  onConfirm,
  onCancel,
}: ThemeInstallConfirmProps) {
  // Pre-derive the origin so we can render it prominently. Falls back
  // to the raw URL if the parser rejects (which shouldn't happen since
  // App.tsx already validated the URL, but be defensive at the layer
  // boundary).
  const origin = useMemo(() => {
    try {
      const parsed = new URL(fetchUrl)
      return parsed.host
    } catch {
      return fetchUrl
    }
  }, [fetchUrl])

  // Esc / Enter both cancel by default (no accidental Install via
  // stray keystroke). Cancel default is the rule-13 floor: any
  // network read driven by an external URL needs explicit click
  // consent, never a keystroke.
  const handleKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault()
        onCancel()
      }
    },
    [onCancel]
  )
  useEffect(() => {
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [handleKey])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="theme-install-confirm-title"
      className="fixed inset-0 z-40 flex items-center justify-center p-6 bg-scrim"
      onClick={(e) => {
        // Backdrop click cancels. Same as Esc - explicit Install click
        // is the only path that proceeds.
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div className="w-full max-w-lg flex flex-col bg-surface-0 rounded-xl shadow-2xl border border-default overflow-hidden">
        <header className="shrink-0 px-5 py-4 border-b border-default">
          <h2
            id="theme-install-confirm-title"
            className="text-base font-semibold text-fg-1 flex items-center gap-2"
          >
            <span aria-hidden>🎨</span>
            Install a theme?
          </h2>
          <p className="text-sm text-fg-2 mt-1">
            A link asked Glyph to fetch a theme JSON file. Glyph will not
            download anything until you click Install.
          </p>
        </header>

        <div className="px-5 py-4 space-y-3">
          {/* Origin domain prominently. Pattern-match check at a
              glance - users recognize "github.com" or
              "raw.githubusercontent.com" without parsing the URL. */}
          <div>
            <div className="text-xs uppercase tracking-wider font-medium text-fg-3 mb-1">
              From
            </div>
            <div className="text-lg font-semibold text-fg-1 break-all">
              {origin}
            </div>
          </div>

          {/* Full URL in monospace below. Catches phishing where the
              origin looks legit but the full URL doesn't (e.g.
              "github.com" embedded inside the path of an evil domain). */}
          <div>
            <div className="text-xs uppercase tracking-wider font-medium text-fg-3 mb-1">
              Full URL
            </div>
            <code className="block text-xs font-mono bg-surface-1 border border-default rounded px-2 py-1.5 break-all text-fg-2">
              {fetchUrl}
            </code>
          </div>

          {triggerUrl && (
            <div>
              <div className="text-xs uppercase tracking-wider font-medium text-fg-3 mb-1">
                Triggered by
              </div>
              <code className="block text-xs font-mono bg-surface-1 border border-default rounded px-2 py-1.5 break-all text-fg-3">
                {triggerUrl}
              </code>
            </div>
          )}

          <p className="text-xs text-fg-3 pt-1">
            If you didn't click a glyph:// link just now, cancel.
            Themes can change every color in Glyph but cannot run code -
            the file is JSON validated against a strict schema (44 named
            slots, 16 KiB cap, no <code className="font-mono">url()</code>{' '}
            or <code className="font-mono">@import</code>).
          </p>
        </div>

        <footer className="shrink-0 px-5 py-3 border-t border-default flex items-center justify-end gap-2 bg-surface-1">
          <button
            type="button"
            // Auto-focus the Cancel button so Esc/Enter without
            // moving focus both cancel. Install requires an
            // explicit click - the keystroke path is intentionally
            // closed.
            autoFocus
            onClick={onCancel}
            className="px-3 py-1.5 text-sm rounded border border-default font-medium text-fg-1 hover:bg-surface-2"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-3 py-1.5 text-sm rounded font-medium bg-fg-1 text-surface-0 hover:opacity-90"
          >
            Install
          </button>
        </footer>
      </div>
    </div>
  )
}
