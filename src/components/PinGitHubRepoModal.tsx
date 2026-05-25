// "Pin GitHub repo to this tab" modal.
//
// Surfaces an after-the-fact binding flow for tabs that were not
// created via "New Session → From GitHub" (local-folder tabs,
// resumed sessions, split-pane children) — and lets users change
// the binding on tabs that were. Validates every chosen or pasted
// `owner/repo` through `glyph_github_validate_binding` before
// returning a populated GitHubBinding to the caller; bad input
// never reaches the persisted session.
//
// Differs from `NewSessionFromGitHubModal`:
//   - No clone step. The repo is assumed to already be checked out
//     at the tab's `cloneDir` (the tab's current `workspaceCwd`,
//     supplied by the caller).
//   - No `gh repo clone` subprocess; no progress stream.
//   - Single Apply step → API validate → return binding via
//     `onApply`. The caller persists by updating `session.github`.
//
// _plans/2026-05-25-per-tab-github-repo-pin.md.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useTranslation } from 'react-i18next'

import type { GitHubBinding } from '../App'

// Mirrors NewSessionFromGitHubModal's row shape so the picker stays
// drop-in compatible with the same `glyph_github_list_accounts` /
// `glyph_github_list_repos` commands. Kept inline (not extracted
// to a shared hook) per the simplicity bar — only two call sites.
interface GhAccountRow {
  state: string
  active: boolean
  host: string
  login: string
  tokenSource: string
  scopes: string
  gitProtocol: string
}

interface GhRepoRow {
  nameWithOwner: string
  description: string
  pushedAt: string
  isPrivate: boolean
  defaultBranchRef: { name: string } | null
}

interface Props {
  // Display-only — appears in the modal title so the user can confirm
  // they're pinning the right tab.
  tabTitle: string
  // The clone path stamped onto the resulting binding. Caller passes
  // the tab's current `workspaceCwd`. An empty string is allowed but
  // discouraged — the workbench keys off this path to scope file
  // operations.
  cloneDir: string
  // When non-null, pre-fills the account picker + owner/repo input
  // so "Change pinned repo…" lands the user one step away from a
  // small edit instead of starting from scratch.
  currentBinding: GitHubBinding | null
  onClose: () => void
  // Called with the validated GitHubBinding. The caller persists by
  // updating `session.github`; this modal does not touch session state.
  onApply: (binding: GitHubBinding) => void
}

type State =
  | { kind: 'picking' }
  | { kind: 'validating' }
  | { kind: 'failed'; reason: string }

function formatPushedAt(iso: string): string {
  try {
    const ms = new Date(iso).getTime()
    if (Number.isNaN(ms)) return iso
    const delta = Date.now() - ms
    const sec = Math.floor(delta / 1000)
    if (sec < 60) return `${sec}s`
    const min = Math.floor(sec / 60)
    if (min < 60) return `${min}m`
    const hr = Math.floor(min / 60)
    if (hr < 24) return `${hr}h`
    const days = Math.floor(hr / 24)
    if (days < 30) return `${days}d`
    const months = Math.floor(days / 30)
    if (months < 12) return `${months}mo`
    const years = Math.floor(days / 365)
    return `${years}y`
  } catch {
    return iso
  }
}

export function PinGitHubRepoModal({
  tabTitle,
  cloneDir,
  currentBinding,
  onClose,
  onApply,
}: Props) {
  const { t: tr } = useTranslation(['github', 'common'])

  const [accounts, setAccounts] = useState<GhAccountRow[]>([])
  const [accountLogin, setAccountLogin] = useState<string | null>(
    currentBinding?.accountLogin ?? null,
  )
  const [repos, setRepos] = useState<GhRepoRow[]>([])
  const [reposLoading, setReposLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [pasted, setPasted] = useState<string>(
    currentBinding?.repoNameWithOwner ?? '',
  )
  const [selectedNameWithOwner, setSelectedNameWithOwner] = useState<
    string | null
  >(currentBinding?.repoNameWithOwner ?? null)
  const [state, setState] = useState<State>({ kind: 'picking' })

  console.info('[github pin] picker mounted', {
    tabTitle,
    hasCurrentBinding: !!currentBinding,
    currentRepo: currentBinding?.repoNameWithOwner ?? null,
  })

  // Load accounts on mount. If there's no current binding, default
  // the picker to gh's active account; otherwise the user-supplied
  // currentBinding.accountLogin wins (see useState initializer above).
  useEffect(() => {
    void (async () => {
      try {
        const list = await invoke<GhAccountRow[]>('glyph_github_list_accounts')
        setAccounts(list)
        if (!accountLogin) {
          const active = list.find((a) => a.active) ?? list[0] ?? null
          setAccountLogin(active?.login ?? null)
        }
        console.info('[github pin] accounts loaded', { count: list.length })
      } catch (e) {
        console.warn('[github pin] accounts error', String(e))
        setState({
          kind: 'failed',
          reason: tr('pinRepo.errorAccountsLoad', {
            defaultValue: 'Could not load GitHub accounts.',
          }),
        })
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Refresh repos when the chosen account changes. Same shape as
  // NewSessionFromGitHubModal so the lists feel consistent.
  useEffect(() => {
    if (!accountLogin) {
      setRepos([])
      return
    }
    setReposLoading(true)
    let cancelled = false
    void (async () => {
      try {
        const list = await invoke<GhRepoRow[]>('glyph_github_list_repos', {
          limit: 100,
          accountLogin,
        })
        if (cancelled) return
        setRepos(list)
        console.info('[github pin] repos loaded', {
          accountLogin,
          count: list.length,
        })
      } catch (e) {
        if (cancelled) return
        console.warn('[github pin] repos error', String(e))
        setRepos([])
      } finally {
        if (!cancelled) setReposLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [accountLogin])

  // Esc closes the modal unless we're mid-validate (avoid orphaning a
  // request the caller might rely on).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape' && state.kind !== 'validating') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state.kind, onClose])

  const accountRow = useMemo(
    () => accounts.find((a) => a.login === accountLogin) ?? null,
    [accounts, accountLogin],
  )

  // Repo the user has selected this session — either by clicking a
  // row in the list or by typing in the paste input. Paste wins when
  // both differ (the user is more likely to be intentionally fixing
  // a typo than re-selecting a list row).
  const effectiveRepo: string = useMemo(() => {
    const typed = pasted.trim()
    if (typed) return typed
    return selectedNameWithOwner ?? ''
  }, [pasted, selectedNameWithOwner])

  const filteredRepos = useMemo(() => {
    if (!search.trim()) return repos
    const q = search.trim().toLowerCase()
    return repos.filter((r) => r.nameWithOwner.toLowerCase().includes(q))
  }, [repos, search])

  const canApply =
    state.kind === 'picking' && !!accountRow && !!effectiveRepo

  const handleApply = useCallback(async () => {
    if (!accountRow || !effectiveRepo) return
    console.info('[github pin] validate start', {
      repo: effectiveRepo,
      account: accountRow.login,
    })
    setState({ kind: 'validating' })
    try {
      const binding = await invoke<GitHubBinding>(
        'glyph_github_validate_binding',
        {
          host: accountRow.host,
          accountLogin: accountRow.login,
          repoNameWithOwner: effectiveRepo,
          // Fall back to currentBinding.cloneDir if the caller didn't
          // supply one — never want the picker to apply with an empty
          // path on a tab that already had a binding.
          cloneDir: cloneDir || currentBinding?.cloneDir || '',
          // gh-oauth is the default. The fine-grained PAT override is
          // a Settings-level concern (set per (account, repo) pair) and
          // would be applied at session-spawn time by the existing
          // fgpat lookup in NewSessionFromGitHubModal's pattern. This
          // picker stays focused on the binding itself.
          tokenSource: currentBinding?.tokenSource ?? 'gh-oauth',
        },
      )
      console.info('[github pin] validate ok', {
        repo: binding.repoNameWithOwner,
        defaultBranch: binding.defaultBranch,
      })
      onApply(binding)
      onClose()
    } catch (e) {
      const reason = String(e)
      console.warn('[github pin] validate failed', { repo: effectiveRepo, reason })
      setState({ kind: 'failed', reason })
    }
  }, [accountRow, effectiveRepo, cloneDir, currentBinding, onApply, onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={state.kind === 'validating' ? undefined : onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {currentBinding
              ? tr('pinRepo.titleChange', { tab: tabTitle })
              : tr('pinRepo.titleNew', { tab: tabTitle })}
          </h2>
          <button
            onClick={onClose}
            disabled={state.kind === 'validating'}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none disabled:opacity-30"
            aria-label={tr('pinRepo.closeAria')}
          >
            ×
          </button>
        </div>

        <div className="px-6 py-4 flex flex-col gap-4 overflow-y-auto">
          {/* Account picker */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-fg-2">
              {tr('pinRepo.accountLabel')}
            </label>
            {accounts.length === 0 ? (
              <div className="px-3 py-2 rounded border border-dashed border-default text-sm text-fg-3">
                {tr('pinRepo.noAccounts')}
              </div>
            ) : (
              <select
                value={accountLogin ?? ''}
                onChange={(e) => {
                  setAccountLogin(e.target.value)
                  setSelectedNameWithOwner(null)
                }}
                dir="ltr"
                disabled={state.kind === 'validating'}
                className="px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm font-mono"
              >
                {accounts.map((a) => (
                  <option key={`${a.host}:${a.login}`} value={a.login}>
                    {a.login}
                    {a.host !== 'github.com' ? ` @ ${a.host}` : ''}
                    {a.active ? ' · active' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Repo search + list */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-fg-2">
              {tr('pinRepo.searchLabel')}
            </label>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr('pinRepo.searchPlaceholder')}
              disabled={state.kind === 'validating'}
              className="px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm"
            />
          </div>

          <div className="border border-default rounded-lg overflow-hidden max-h-64 overflow-y-auto">
            {reposLoading ? (
              <div className="px-3 py-6 text-center text-sm text-fg-3">
                {tr('pinRepo.reposLoading')}
              </div>
            ) : filteredRepos.length === 0 ? (
              <div className="px-3 py-6 text-center text-sm text-fg-3">
                {repos.length === 0
                  ? tr('pinRepo.reposEmpty')
                  : tr('pinRepo.reposEmptyFiltered')}
              </div>
            ) : (
              <ul className="divide-y divide-default">
                {filteredRepos.map((r) => {
                  const picked = r.nameWithOwner === selectedNameWithOwner
                  return (
                    <li key={r.nameWithOwner}>
                      <button
                        type="button"
                        disabled={state.kind === 'validating'}
                        onClick={() => {
                          setSelectedNameWithOwner(r.nameWithOwner)
                          // Mirror selection into paste field so the user
                          // sees a single source of truth for what'll be
                          // applied. The "paste wins" rule above means
                          // typing later still overrides.
                          setPasted(r.nameWithOwner)
                        }}
                        className={`w-full text-start px-3 py-2 flex items-center justify-between gap-3 transition-colors ${
                          picked
                            ? 'bg-surface-2'
                            : 'hover:bg-surface-1'
                        }`}
                      >
                        <div className="flex flex-col min-w-0">
                          <span
                            dir="ltr"
                            className="text-sm font-mono text-fg-1 truncate"
                          >
                            {r.nameWithOwner}
                          </span>
                          {r.description && (
                            <span className="text-xs text-fg-3 truncate">
                              {r.description}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {r.isPrivate && (
                            <span className="text-[10px] uppercase tracking-wide text-fg-3 border border-default rounded px-1.5 py-0.5">
                              {tr('pinRepo.privateBadge')}
                            </span>
                          )}
                          <span className="text-xs text-fg-3">
                            {formatPushedAt(r.pushedAt)}
                          </span>
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* Paste owner/repo */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-fg-2">
              {tr('pinRepo.pasteOwnerRepoLabel')}
            </label>
            <input
              type="text"
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              placeholder="owner/repo"
              dir="ltr"
              disabled={state.kind === 'validating'}
              className="px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm font-mono"
            />
            <p className="text-xs text-fg-3">{tr('pinRepo.pasteHint')}</p>
          </div>

          {state.kind === 'failed' && (
            <div className="px-3 py-2 rounded border border-red-300 bg-red-50 text-sm text-red-700">
              {state.reason}
            </div>
          )}
        </div>

        <div className="px-6 py-3 border-t border-default flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={state.kind === 'validating'}
            className="px-3 py-1.5 rounded text-sm text-fg-2 hover:text-fg-1 disabled:opacity-30"
          >
            {tr('pinRepo.cancel')}
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={!canApply}
            className="px-4 py-1.5 rounded text-sm font-medium bg-fg-1 text-surface-0 hover:opacity-90 disabled:opacity-30"
          >
            {state.kind === 'validating'
              ? tr('pinRepo.validating')
              : tr('pinRepo.pin')}
          </button>
        </div>
      </div>
    </div>
  )
}
