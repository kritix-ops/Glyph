// GitHub sign-in modal.
//
// Drives the interactive `gh auth login --web` flow from the renderer:
// shows the one-time device code Glyph parsed from gh's stdout, opens
// the verification URL in the user's browser, then polls for sign-in
// completion. On success, fires `onSignedIn(login)` and auto-closes.
//
// Why this exists separately from the Settings accounts list: the
// device-code modal is a focused, time-bound flow with a different
// affordance shape than the list view. Mashing them together would
// either bury the device code under list chrome or push list actions
// into a modal that already has work to do.
//
// Scope set requested at sign-in: matches Rust's WORKBENCH_REQUIRED_SCOPES
// so an account signed in via Glyph is workbench-ready from day one. If
// the user already has an older account (signed in via `gh` directly
// with a narrower scope set), the Settings -> GitHub panel surfaces a
// per-account "Refresh scopes" action that wraps `gh auth refresh`.
//
// Observability (rule 14): every state transition logs
// `[glyph github sign-in] <step>` with redacted fields.

import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'

// Workbench scope union. Must match Rust's WORKBENCH_REQUIRED_SCOPES in
// src-tauri/src/github/mod.rs - the inject path validates against the
// same list at session start.
const WORKBENCH_SCOPES = ['repo', 'read:org', 'gist', 'workflow', 'notifications'] as const

type ModalState =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'awaiting-browser'; code: string; verificationUrl: string }
  | { kind: 'completed'; login: string }
  | { kind: 'failed'; reason: string }

interface GitHubAccountModalProps {
  onClose: () => void
  // Fired after a successful sign-in. Caller refreshes its account list
  // and can pre-select the new account for whatever flow opened this
  // modal (e.g. New Session > From GitHub).
  onSignedIn: (login: string) => void
  // When set: the modal opens in "refresh scopes" mode for the given
  // account. It skips the idle sign-in screen, auto-invokes
  // `glyph_github_refresh_scopes` after its Tauri listeners are
  // registered (avoids a race where the device-code event arrives
  // before the listener is up), and shows refresh-specific copy.
  refreshLogin?: string
  refreshScopes?: string[]
}

export function GitHubAccountModal({
  onClose,
  onSignedIn,
  refreshLogin,
  refreshScopes,
}: GitHubAccountModalProps) {
  // Pulls from both namespaces so common-namespace buttons (Close,
  // Cancel) reuse the existing tr('common:close') strings instead of
  // duplicating them under github.
  const { t: tr } = useTranslation(['github', 'common'])
  const isRefresh = !!refreshLogin
  // Refresh mode starts in 'pending' immediately - the invoke is fired
  // automatically by the autoRefresh useEffect below as soon as the
  // event listeners are confirmed registered. Sign-in mode starts
  // 'idle' (user clicks the button).
  const [state, setState] = useState<ModalState>(() =>
    isRefresh ? { kind: 'pending' } : { kind: 'idle' }
  )
  const [hostname, setHostname] = useState('github.com')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [copied, setCopied] = useState(false)
  // True once every Tauri listener for the device-code / complete /
  // failed events has resolved. The refresh auto-invoke waits on this
  // flag so we cannot race the device-code event ahead of our own
  // listener (Tauri drops events that arrive with no listener).
  const [listenersReady, setListenersReady] = useState(false)
  // Stable ref so the unmount-cancel doesn't fire after a successful
  // sign-in (the supervisor task on the Rust side has already cleared
  // its slot; cancelling is a no-op but logs noise).
  const closedRef = useRef(false)

  console.info('[glyph github sign-in] GitHubAccountModal rendered', { state: state.kind })

  // Tauri event wiring. The Rust supervisor emits device-code first,
  // then either sign-in-complete or sign-in-failed. We translate each
  // into a ModalState transition.
  //
  // The `cancelled` flag handles the unmount-during-listen-init race:
  // listen() returns a Promise<UnlistenFn>, and if the component
  // unmounts before the promise resolves, the unlistener would never
  // get into the array and the listener would leak past unmount.
  useEffect(() => {
    let cancelled = false
    const unlisteners: UnlistenFn[] = []
    // Track the count of resolved listeners so we can flip
    // listenersReady only after ALL three are registered. Without
    // this, the refresh auto-invoke could fire while only one
    // listener was up - which would not catch the device-code event
    // if it arrived in the same tick as the other two listener
    // registrations.
    let resolvedCount = 0
    const totalListeners = 3
    const register = (p: Promise<UnlistenFn>) => {
      void p.then((u) => {
        if (cancelled) {
          u()
          return
        }
        unlisteners.push(u)
        resolvedCount += 1
        if (resolvedCount === totalListeners) {
          setListenersReady(true)
        }
      })
    }

    register(
      listen<{ code: string; verificationUrl: string }>(
        'github:device-code',
        (e) => {
          console.info('[glyph github sign-in] device-code received', {
            code_len: e.payload.code.length,
            url: e.payload.verificationUrl,
          })
          setState({
            kind: 'awaiting-browser',
            code: e.payload.code,
            verificationUrl: e.payload.verificationUrl,
          })
        }
      )
    )

    register(
      listen<{ login: string }>('github:sign-in-complete', (e) => {
        console.info('[glyph github sign-in] complete', {
          login: e.payload.login,
        })
        setState({ kind: 'completed', login: e.payload.login })
        onSignedIn(e.payload.login)
        // Brief success flash so the user sees confirmation.
        const id = window.setTimeout(() => {
          if (!closedRef.current) onClose()
        }, 1200)
        unlisteners.push(() => window.clearTimeout(id))
      })
    )

    register(
      listen<{ reason: string }>('github:sign-in-failed', (e) => {
        console.warn('[glyph github sign-in] failed', {
          reason: e.payload.reason,
        })
        setState({ kind: 'failed', reason: e.payload.reason })
      })
    )

    return () => {
      cancelled = true
      unlisteners.forEach((u) => u())
    }
  }, [onClose, onSignedIn])

  // Refresh mode auto-invoke. Fires once after the listeners are
  // registered. Without this, the refresh button on a missing-scope
  // account row was stuck on "waiting for browser" forever because
  // the device-code event was emitted by the Rust supervisor but no
  // component on screen had a listener for it.
  useEffect(() => {
    if (!isRefresh || !listenersReady || !refreshLogin || !refreshScopes) return
    console.info('[glyph github sign-in] auto-invoke refresh', {
      login: refreshLogin,
      scopes_count: refreshScopes.length,
    })
    void invoke('glyph_github_refresh_scopes', {
      login: refreshLogin,
      scopes: refreshScopes,
    }).catch((e) => {
      console.warn('[glyph github sign-in] refresh invoke err', String(e))
      setState({ kind: 'failed', reason: String(e) })
    })
  }, [isRefresh, listenersReady, refreshLogin, refreshScopes])

  // Esc to close, plus a quiet cancel of any in-flight sign-in so we
  // don't leave a zombie gh process running in the background.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        handleClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleClose = useCallback(() => {
    closedRef.current = true
    // Cancel any in-flight sign-in. Idempotent on the Rust side; a
    // no-op if nothing is running, kills the process if there is.
    if (state.kind === 'pending' || state.kind === 'awaiting-browser') {
      console.info('[glyph github sign-in] cancelling in-flight')
      void invoke('glyph_github_sign_in_cancel').catch((e) => {
        console.warn('[glyph github sign-in] cancel error', String(e))
      })
    }
    onClose()
  }, [onClose, state.kind])

  const startSignIn = useCallback(async () => {
    console.info('[glyph github sign-in] start', { hostname, scopes: WORKBENCH_SCOPES })
    setState({ kind: 'pending' })
    try {
      await invoke('glyph_github_sign_in_start', {
        hostname,
        scopes: [...WORKBENCH_SCOPES],
      })
    } catch (e) {
      console.warn('[glyph github sign-in] invoke error', String(e))
      setState({ kind: 'failed', reason: String(e) })
    }
  }, [hostname])

  const copyCode = useCallback(async (code: string) => {
    console.info('[glyph github sign-in] copy code')
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch (e) {
      console.warn('[glyph github sign-in] clipboard error', String(e))
    }
  }, [])

  const openBrowser = useCallback(async (url: string) => {
    console.info('[glyph github sign-in] open browser', { url })
    try {
      await openUrl(url)
    } catch (e) {
      console.warn('[glyph github sign-in] openUrl error', String(e))
    }
  }, [])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={handleClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {isRefresh
              ? tr('signIn.refreshTitle', { login: refreshLogin ?? '' })
              : tr('signIn.title')}
          </h2>
          <button
            onClick={handleClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('signIn.closeAria')}
          >
            ֳ—
          </button>
        </div>

        <div className="px-6 py-5 flex flex-col gap-4">
          {state.kind === 'idle' && (
            <>
              <p className="text-sm text-fg-1 leading-relaxed">
                {tr('signIn.intro')}
              </p>
              <p className="text-xs text-fg-3 leading-relaxed">
                {tr('signIn.tokenLocationNote')}
              </p>
              <button
                onClick={startSignIn}
                className="w-full py-2.5 px-4 rounded-lg bg-accent text-accent-fg font-medium hover:opacity-90 transition-opacity"
              >
                {tr('signIn.startButton')}
              </button>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-xs text-fg-3 hover:text-fg-1 self-start"
              >
                {showAdvanced ? tr('signIn.hideAdvanced') : tr('signIn.showAdvanced')}
              </button>
              {showAdvanced && (
                <div className="flex flex-col gap-1.5 pt-1">
                  <label className="text-xs text-fg-2">
                    {tr('signIn.hostnameLabel')}
                  </label>
                  <input
                    type="text"
                    value={hostname}
                    onChange={(e) => setHostname(e.target.value.trim())}
                    placeholder="github.com"
                    dir="ltr"
                    className="px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm font-mono"
                  />
                  <p className="text-[11px] text-fg-3 leading-relaxed">
                    {tr('signIn.hostnameHint')}
                  </p>
                </div>
              )}
            </>
          )}

          {state.kind === 'pending' && (
            <div className="flex flex-col items-center gap-3 py-6">
              <div className="text-2xl animate-pulse">ג³</div>
              <p className="text-sm text-fg-2">{tr('signIn.starting')}</p>
              <button
                onClick={handleClose}
                className="text-xs text-fg-3 hover:text-fg-1 mt-2"
              >
                {tr('signIn.cancel')}
              </button>
            </div>
          )}

          {state.kind === 'awaiting-browser' && (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-fg-1 leading-relaxed">
                {tr('signIn.codeInstruction')}
              </p>
              <div
                dir="ltr"
                className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border-2 border-accent bg-surface-1"
              >
                <span className="font-mono text-2xl font-bold tracking-wider text-fg-1">
                  {state.code}
                </span>
                <button
                  onClick={() => copyCode(state.code)}
                  className="text-xs px-2.5 py-1 rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1"
                >
                  {copied ? tr('signIn.copied') : tr('signIn.copyCode')}
                </button>
              </div>
              <button
                onClick={() => openBrowser(state.verificationUrl)}
                className="w-full py-2.5 px-4 rounded-lg bg-accent text-accent-fg font-medium hover:opacity-90 transition-opacity"
              >
                {tr('signIn.openBrowser')}
              </button>
              <p className="text-xs text-fg-3 leading-relaxed text-center">
                {tr('signIn.waitingForBrowser')}
              </p>
              <button
                onClick={handleClose}
                className="text-xs text-fg-3 hover:text-fg-1"
              >
                {tr('signIn.cancel')}
              </button>
            </div>
          )}

          {state.kind === 'completed' && (
            <div className="flex flex-col items-center gap-3 py-6">
              <div className="text-3xl">ג“</div>
              <p className="text-sm text-fg-1">
                {isRefresh
                  ? tr('signIn.refreshCompleted', { login: state.login })
                  : tr('signIn.completedAs', { login: state.login })}
              </p>
            </div>
          )}

          {state.kind === 'failed' && (
            <div className="flex flex-col gap-3">
              <div className="px-3 py-2.5 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-sm">
                {isRefresh
                  ? tr('signIn.refreshFailedHeader')
                  : tr('signIn.failedHeader')}
                <br />
                <span className="text-xs opacity-80">{state.reason}</span>
              </div>
              {/* Retry path differs by mode. Sign-in re-runs from the
               *  idle screen via startSignIn; refresh cannot retry
               *  inline because the auto-invoke effect only fires
               *  once per modal mount - the user closes and clicks
               *  Refresh again. */}
              {!isRefresh && (
                <button
                  onClick={startSignIn}
                  className="w-full py-2 px-4 rounded-lg bg-accent text-accent-fg font-medium hover:opacity-90 transition-opacity"
                >
                  {tr('signIn.retry')}
                </button>
              )}
              <button
                onClick={handleClose}
                className="text-xs text-fg-3 hover:text-fg-1 self-center"
              >
                {tr('common:close')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
