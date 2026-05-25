// Settings -> GitHub accounts panel.
//
// Lists every GitHub account `gh` knows about, surfaces per-account
// health (token storage, scope set) and actions (sign out, refresh
// scopes), and gates the sign-in modal.
//
// State ownership: self-contained. The panel loads accounts via
// `glyph_github_list_accounts` on mount, refreshes after every
// successful sign-in / sign-out / scope refresh, and re-renders.
// Keeps the prop surface narrow (no callbacks needed) because the
// GitHub auth story is independent of the rest of Settings.
//
// _plans/2026-05-23-github-management.md Phase C.

import { useCallback, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useTranslation } from 'react-i18next'

import { GitHubAccountModal } from './GitHubAccountModal'
import { PerRepoTokensPanel } from './PerRepoTokensPanel'

// Mirror of Rust's `GhAccount` after Tauri's snake_case -> camelCase
// conversion (see github::GhAccount in src-tauri).
interface GhAccountRow {
  state: string
  active: boolean
  host: string
  login: string
  tokenSource: string
  scopes: string // comma-separated string per spike Finding 3
  gitProtocol: string
}

// Same scope union as Rust's WORKBENCH_REQUIRED_SCOPES and the modal's
// scope-request list. Duplicated here on purpose - if Rust changes
// the set, this list updates too (one commit covers both sides).
const WORKBENCH_SCOPES = ['repo', 'read:org', 'gist', 'workflow', 'notifications'] as const

function parseScopes(scopes: string): string[] {
  return scopes
    .split(', ')
    .map((s) => s.trim())
    .filter(Boolean)
}

function missingScopes(account: GhAccountRow): string[] {
  const have = parseScopes(account.scopes)
  return WORKBENCH_SCOPES.filter((req) => !have.includes(req))
}

export function GitHubAccountsSection() {
  const { t: tr } = useTranslation('github')
  const { t: trCommon } = useTranslation('common')
  const [accounts, setAccounts] = useState<GhAccountRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [refreshingLogin, setRefreshingLogin] = useState<string | null>(null)
  // Which account is currently being refreshed in the modal. When
  // non-null the GitHubAccountModal opens in refreshLogin mode,
  // auto-invokes glyph_github_refresh_scopes after its listeners are
  // registered, and shows the device code from the Rust supervisor.
  // Without this, clicking "Refresh scopes" was firing the invoke
  // but no listener existed for the device-code event - the user
  // had no way to see the code and the row sat "Waiting for
  // browser..." forever.
  const [refreshModalForLogin, setRefreshModalForLogin] = useState<string | null>(
    null
  )

  const refresh = useCallback(async () => {
    console.info('[glyph github accounts] refresh begin')
    setError(null)
    try {
      const list = await invoke<GhAccountRow[]>('glyph_github_list_accounts')
      console.info('[glyph github accounts] refresh ok', { count: list.length })
      setAccounts(list)
    } catch (e) {
      console.warn('[glyph github accounts] refresh error', String(e))
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  // Initial load + refresh on every sign-in-complete (modal fires the
  // same Tauri event we listen for here, plus the scope-refresh flow
  // reuses sign-in-complete).
  //
  // The `cancelled` flag handles the unmount-during-listen-init race
  // documented in GitHubAccountModal.
  useEffect(() => {
    void refresh()
    let cancelled = false
    const unlisteners: UnlistenFn[] = []
    void listen<{ login: string }>('github:sign-in-complete', () => {
      console.info('[glyph github accounts] sign-in event - refreshing')
      void refresh()
      setRefreshingLogin(null)
    }).then((u) => {
      if (cancelled) u()
      else unlisteners.push(u)
    })
    return () => {
      cancelled = true
      unlisteners.forEach((u) => u())
    }
  }, [refresh])

  const handleSignOut = useCallback(
    async (login: string) => {
      console.info('[glyph github accounts] sign out', { login })
      try {
        await invoke('glyph_github_sign_out', { login })
        await refresh()
      } catch (e) {
        console.warn('[glyph github accounts] sign out error', String(e))
        setError(String(e))
      }
    },
    [refresh]
  )

  // Opens the GitHubAccountModal in refresh mode for the given
  // account. The modal owns the actual invoke - it waits for its
  // event listeners to be registered first, so the device-code event
  // emitted by the Rust supervisor cannot race ahead of our listener
  // and get dropped.
  const handleRefreshScopes = useCallback((login: string) => {
    console.info('[glyph github accounts] refresh scopes - open modal', {
      login,
    })
    setRefreshingLogin(login)
    setRefreshModalForLogin(login)
    setError(null)
  }, [])

  return (
    <section className="flex flex-col gap-5">
      <header>
        <h2 className="text-lg font-semibold text-fg-1 mb-1">
          {tr('section.title')}
        </h2>
        <p className="text-sm text-fg-2 leading-relaxed">
          {tr('section.subtitle')}
        </p>
      </header>

      <div className="flex items-center gap-3">
        <button
          onClick={() => {
            console.info('[glyph github accounts] open sign-in modal')
            setModalOpen(true)
          }}
          className="px-4 py-2 rounded-lg bg-accent text-accent-fg font-medium hover:opacity-90 transition-opacity"
        >
          {tr('section.signInButton')}
        </button>
        {loading && (
          <span className="text-xs text-fg-3">{trCommon('loading')}</span>
        )}
      </div>

      {error && (
        <div className="px-3 py-2.5 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {!loading && accounts.length === 0 && !error && (
        <div className="px-4 py-6 rounded-lg border border-dashed border-default text-center text-sm text-fg-3">
          {tr('section.empty')}
        </div>
      )}

      {accounts.length > 0 && (
        <div className="flex flex-col gap-2">
          {accounts.map((acc) => {
            const missing = missingScopes(acc)
            const keyringOk = acc.tokenSource === 'keyring'
            return (
              <div
                key={`${acc.host}:${acc.login}`}
                className="flex flex-col gap-2 px-4 py-3 rounded-lg border border-default bg-surface-1"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="font-medium text-fg-1 truncate" dir="ltr">
                      {acc.login}
                    </span>
                    {acc.host !== 'github.com' && (
                      <span
                        dir="ltr"
                        className="text-[11px] px-1.5 py-0.5 rounded bg-surface-2 text-fg-2 border border-default font-mono"
                      >
                        {acc.host}
                      </span>
                    )}
                    {acc.active && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-accent/20 text-accent-fg border border-accent/40">
                        {tr('section.activeBadge')}
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => handleSignOut(acc.login)}
                    className="text-xs px-2.5 py-1 rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1"
                  >
                    {tr('section.signOut')}
                  </button>
                </div>

                <div className="flex items-center gap-2 flex-wrap text-[11px]">
                  <span className="text-fg-3">{tr('section.scopesLabel')}</span>
                  {parseScopes(acc.scopes).map((s) => (
                    <span
                      key={s}
                      dir="ltr"
                      className="px-1.5 py-0.5 rounded bg-surface-2 text-fg-2 border border-default font-mono"
                    >
                      {s}
                    </span>
                  ))}
                </div>

                {!keyringOk && (
                  <div className="px-3 py-2 rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs leading-relaxed">
                    {tr('section.tokenInsecureWarning', {
                      tokenSource: acc.tokenSource,
                    })}
                  </div>
                )}

                {missing.length > 0 && (
                  <div className="flex flex-col gap-2 px-3 py-2 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-xs">
                    <div className="leading-relaxed">
                      {tr('section.scopesMissingWarning', {
                        missing: missing.join(', '),
                      })}
                    </div>
                    <button
                      onClick={() => handleRefreshScopes(acc.login)}
                      disabled={refreshingLogin === acc.login}
                      className="self-start px-2.5 py-1 rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1 disabled:opacity-50"
                    >
                      {refreshingLogin === acc.login
                        ? tr('section.refreshing')
                        : tr('section.refreshScopes')}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* _plans/2026-05-23-github-management.md Phase F: per-repo
       *  fine-grained PAT storage. Renders only when there is at
       *  least one signed-in account; otherwise the user has nothing
       *  to attach a PAT to. */}
      {accounts.length > 0 && <PerRepoTokensPanel accounts={accounts} />}

      {modalOpen && (
        <GitHubAccountModal
          onClose={() => {
            console.info('[glyph github accounts] modal closed')
            setModalOpen(false)
          }}
          onSignedIn={(login) => {
            console.info('[glyph github accounts] signed in', { login })
            // The sign-in-complete event listener above also fires; this
            // callback is for the caller's awareness (no-op here since
            // the section refreshes itself).
            void login
          }}
        />
      )}
      {refreshModalForLogin && (
        <GitHubAccountModal
          refreshLogin={refreshModalForLogin}
          refreshScopes={[...WORKBENCH_SCOPES]}
          onClose={() => {
            console.info('[glyph github accounts] refresh modal closed')
            setRefreshModalForLogin(null)
            setRefreshingLogin(null)
          }}
          onSignedIn={(login) => {
            console.info('[glyph github accounts] refresh completed', { login })
            // The sign-in-complete event listener above also fires
            // and refreshes the accounts list; we just clear the
            // row-level refreshing indicator here.
            setRefreshingLogin(null)
          }}
        />
      )}
    </section>
  )
}
