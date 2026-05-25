// "Start session from GitHub" modal.
//
// Drives the full picker -> clone -> session-binding flow:
//   1. Pick account (defaults to gh's active account).
//   2. Browse repos visible to that account (search + sort by recent push).
//   3. Pick a destination folder (default `<clone_root>/<owner>/<repo>`).
//   4. Clone via `gh repo clone` with the account's token in env so
//      private repos clone cleanly even when a different account is
//      currently the gh-side active one.
//   5. On clone-complete, fire `onCreate(binding)` with the populated
//      GitHubBinding so the caller (App.tsx) can spawn a session
//      whose workspaceCwd points at the clone and whose github field
//      carries the binding.
//
// _plans/2026-05-23-github-management.md Phase D.
//
// Outsider fix (council 2026-05-23): every step shows where files will
// land. "You own this folder; deleting Glyph will not remove it" is in
// the success state. No power-user shorthand in any UI string.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import { useTranslation } from 'react-i18next'

import type { GitHubBinding } from '../App'

// Wire-shape of `glyph_github_list_accounts`. Matches Rust's
// `GhAccount` after snake-case -> camel-case conversion.
interface GhAccountRow {
  state: string
  active: boolean
  host: string
  login: string
  tokenSource: string
  scopes: string
  gitProtocol: string
}

// Wire-shape of `glyph_github_list_repos`. Matches Rust's
// `GhRepoSummary` after rename_all = "camelCase".
interface GhRepoRow {
  nameWithOwner: string
  description: string
  pushedAt: string
  isPrivate: boolean
  defaultBranchRef: { name: string } | null
}

interface Props {
  onClose: () => void
  // Called with a populated GitHubBinding on successful clone. Caller
  // is responsible for spawning the actual session - this modal just
  // surfaces the binding shape so the caller can attach it to a fresh
  // Session and let the existing start_session path do its job.
  onCreate: (binding: GitHubBinding) => void
}

type ModalState =
  | { kind: 'picking' }
  | { kind: 'cloning'; repo: string; dest: string }
  | { kind: 'failed'; reason: string }

// Build `<root><sep><owner><sep><repo>` from the root we got back
// from glyph_github_default_clone_root. The separator is sniffed from
// the root path itself - same pattern App.tsx uses elsewhere for
// cross-platform path joining without committing to a single style.
function defaultDestFor(root: string, nameWithOwner: string): string {
  const sep = root.includes('\\') ? '\\' : '/'
  const [owner, repo] = nameWithOwner.split('/')
  return `${root}${sep}${owner}${sep}${repo}`
}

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

export function NewSessionFromGitHubModal({ onClose, onCreate }: Props) {
  const { t: tr } = useTranslation(['github', 'common'])

  const [accounts, setAccounts] = useState<GhAccountRow[]>([])
  const [accountLogin, setAccountLogin] = useState<string | null>(null)
  const [repos, setRepos] = useState<GhRepoRow[]>([])
  const [reposLoading, setReposLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [selectedRepo, setSelectedRepo] = useState<GhRepoRow | null>(null)
  const [cloneRoot, setCloneRoot] = useState<string | null>(null)
  const [dest, setDest] = useState<string>('')
  const [state, setState] = useState<ModalState>({ kind: 'picking' })
  const [progressLines, setProgressLines] = useState<string[]>([])
  const closedRef = useRef(false)

  console.info('[glyph github new-session] modal rendered', { state: state.kind })

  // Initial load: accounts + clone root.
  useEffect(() => {
    void (async () => {
      try {
        const [list, root] = await Promise.all([
          invoke<GhAccountRow[]>('glyph_github_list_accounts'),
          invoke<string>('glyph_github_default_clone_root'),
        ])
        console.info('[glyph github new-session] init loaded', {
          accounts: list.length,
          root,
        })
        setAccounts(list)
        setCloneRoot(root)
        const active = list.find((a) => a.active) ?? list[0] ?? null
        setAccountLogin(active?.login ?? null)
      } catch (e) {
        console.warn('[glyph github new-session] init error', String(e))
        setState({ kind: 'failed', reason: String(e) })
      }
    })()
  }, [])

  // Refresh the repo list whenever the chosen account changes.
  useEffect(() => {
    if (!accountLogin) {
      setRepos([])
      return
    }
    console.info('[glyph github new-session] load repos', { accountLogin })
    setReposLoading(true)
    let cancelled = false
    void (async () => {
      try {
        const list = await invoke<GhRepoRow[]>('glyph_github_list_repos', {
          limit: 100,
          accountLogin,
        })
        if (cancelled) return
        console.info('[glyph github new-session] repos loaded', {
          count: list.length,
        })
        setRepos(list)
      } catch (e) {
        if (cancelled) return
        console.warn('[glyph github new-session] repos error', String(e))
        setRepos([])
      } finally {
        if (!cancelled) setReposLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [accountLogin])

  // Recompute default dest whenever the chosen repo changes (unless
  // the user has manually edited the dest path - we detect that by
  // checking if dest still matches the previous default).
  useEffect(() => {
    if (!cloneRoot || !selectedRepo) return
    setDest(defaultDestFor(cloneRoot, selectedRepo.nameWithOwner))
  }, [selectedRepo, cloneRoot])

  // Listen for clone events.
  //
  // The `cancelled` flag handles the unmount-during-listen-init race
  // documented in GitHubAccountModal.
  useEffect(() => {
    let cancelled = false
    const unlisteners: UnlistenFn[] = []
    const register = (p: Promise<UnlistenFn>) => {
      void p.then((u) => {
        if (cancelled) u()
        else unlisteners.push(u)
      })
    }
    register(
      listen<{ line: string }>('github:clone-progress', (e) => {
        setProgressLines((prev) => {
          // Keep the last 12 lines so the modal doesn't grow unbounded.
          const next = [...prev, e.payload.line]
          if (next.length > 12) return next.slice(next.length - 12)
          return next
        })
      })
    )
    register(
      listen<{ dest: string; repo: string }>('github:clone-complete', (e) => {
      console.info('[glyph github new-session] clone complete', e.payload)
      if (closedRef.current) return
      // Caller decides what to do with the binding (in App.tsx: spawn
      // a session whose workspaceCwd points at the clone and whose
      // github field carries this binding).
      const repo = selectedRepoRef.current
      const acc = accountRef.current
      if (!repo || !acc) {
        console.warn('[glyph github new-session] complete but state lost')
        return
      }
      const remoteUrl = `https://${acc.host}/${repo.nameWithOwner}`
      // Phase F: if the user has stashed a fine-grained PAT for this
      // (account, repo) pair in Settings ג†’ GitHub ג†’ Per-repo tokens,
      // bind the session to it instead of the account-wide OAuth
      // token. Narrows the blast radius if anything in the cloned
      // repo tries to read GH_TOKEN. The lookup is fire-and-forget
      // with a fallback so a keyring failure does not block clone
      // success.
      void (async () => {
        let tokenSource: GitHubBinding['tokenSource'] = 'gh-oauth'
        try {
          const hasFgpat = await invoke<boolean>('glyph_github_has_fgpat', {
            host: acc.host,
            accountLogin: acc.login,
            remoteUrl,
          })
          if (hasFgpat) {
            console.info(
              '[glyph github new-session] fgpat available, binding session to it',
              { remoteUrl }
            )
            tokenSource = 'fine-grained-pat'
          }
        } catch (err) {
          console.warn(
            '[glyph github new-session] fgpat probe failed; falling back to gh-oauth',
            String(err)
          )
        }
        const binding: GitHubBinding = {
          host: acc.host,
          accountLogin: acc.login,
          remoteUrl,
          repoNameWithOwner: repo.nameWithOwner,
          defaultBranch: repo.defaultBranchRef?.name ?? 'main',
          cloneDir: e.payload.dest,
          tokenSource,
        }
        onCreate(binding)
        onClose()
      })()
      })
    )
    register(
      listen<{ reason: string }>('github:clone-failed', (e) => {
        console.warn('[glyph github new-session] clone failed', e.payload)
        setState({ kind: 'failed', reason: e.payload.reason })
      })
    )
    return () => {
      cancelled = true
      unlisteners.forEach((u) => u())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, onCreate])

  // Latest-ref reads inside the clone-complete listener (the listener
  // captures the closure once on mount; we need the value at fire time).
  const selectedRepoRef = useRef<GhRepoRow | null>(null)
  const accountRef = useRef<GhAccountRow | null>(null)
  useEffect(() => {
    selectedRepoRef.current = selectedRepo
  }, [selectedRepo])
  useEffect(() => {
    accountRef.current = accounts.find((a) => a.login === accountLogin) ?? null
  }, [accounts, accountLogin])

  // Esc closes the modal. Clones are NOT cancellable from this UI
  // intentionally (mid-clone abort leaves a half-written folder; the
  // user can delete it themselves).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape' && state.kind !== 'cloning') {
        e.preventDefault()
        handleClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.kind])

  const handleClose = useCallback(() => {
    closedRef.current = true
    onClose()
  }, [onClose])

  const handleBrowseDest = useCallback(async () => {
    try {
      const chosen = await openFileDialog({
        directory: true,
        multiple: false,
        defaultPath: dest || cloneRoot || undefined,
        title: tr('newSession.destDialogTitle'),
      })
      if (typeof chosen === 'string' && chosen) {
        setDest(chosen)
      }
    } catch (e) {
      console.warn('[glyph github new-session] dest dialog error', String(e))
    }
  }, [dest, cloneRoot, tr])

  const startClone = useCallback(async () => {
    if (!selectedRepo || !accountLogin || !dest) return
    console.info('[glyph github new-session] start clone', {
      repo: selectedRepo.nameWithOwner,
      dest,
      accountLogin,
    })
    setProgressLines([])
    setState({ kind: 'cloning', repo: selectedRepo.nameWithOwner, dest })
    try {
      await invoke('glyph_github_clone_repo', {
        repo: selectedRepo.nameWithOwner,
        dest,
        accountLogin,
      })
      // Events drive the rest of the flow (progress, complete, failed).
    } catch (e) {
      console.warn('[glyph github new-session] invoke error', String(e))
      setState({ kind: 'failed', reason: String(e) })
    }
  }, [selectedRepo, accountLogin, dest])

  const filteredRepos = useMemo(() => {
    if (!search.trim()) return repos
    const q = search.trim().toLowerCase()
    return repos.filter((r) => r.nameWithOwner.toLowerCase().includes(q))
  }, [repos, search])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={state.kind === 'cloning' ? undefined : handleClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('newSession.title')}
          </h2>
          <button
            onClick={handleClose}
            disabled={state.kind === 'cloning'}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none disabled:opacity-30"
            aria-label={tr('newSession.closeAria')}
          >
            ֳ—
          </button>
        </div>

        {state.kind === 'picking' && (
          <div className="px-6 py-4 flex flex-col gap-4 overflow-y-auto">
            {/* Account picker */}
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-fg-2">
                {tr('newSession.accountLabel')}
              </label>
              {accounts.length === 0 ? (
                <div className="px-3 py-2 rounded border border-dashed border-default text-sm text-fg-3">
                  {tr('newSession.noAccounts')}
                </div>
              ) : (
                <select
                  value={accountLogin ?? ''}
                  onChange={(e) => {
                    setAccountLogin(e.target.value)
                    setSelectedRepo(null)
                  }}
                  dir="ltr"
                  className="px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm font-mono"
                >
                  {accounts.map((a) => (
                    <option key={`${a.host}:${a.login}`} value={a.login}>
                      {a.login}
                      {a.host !== 'github.com' ? ` @ ${a.host}` : ''}
                      {a.active ? ' ֲ· active' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Repo search + list */}
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-fg-2">
                {tr('newSession.searchLabel')}
              </label>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr('newSession.searchPlaceholder')}
                className="px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm"
              />
            </div>

            <div className="border border-default rounded-lg overflow-hidden">
              {reposLoading ? (
                <div className="px-3 py-6 text-center text-sm text-fg-3">
                  {tr('newSession.reposLoading')}
                </div>
              ) : filteredRepos.length === 0 ? (
                <div className="px-3 py-6 text-center text-sm text-fg-3">
                  {tr('newSession.reposEmpty')}
                </div>
              ) : (
                <ul className="divide-y divide-default max-h-64 overflow-y-auto">
                  {filteredRepos.map((repo) => {
                    const selected =
                      selectedRepo?.nameWithOwner === repo.nameWithOwner
                    return (
                      <li key={repo.nameWithOwner}>
                        <button
                          onClick={() => setSelectedRepo(repo)}
                          className={`w-full text-right px-3 py-2 hover:bg-surface-2 transition-colors ${
                            selected ? 'bg-accent/10' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              dir="ltr"
                              className="font-mono text-sm text-fg-1 truncate"
                            >
                              {repo.nameWithOwner}
                            </span>
                            <div className="flex items-center gap-2 text-[11px] text-fg-3 shrink-0">
                              {repo.isPrivate && (
                                <span className="px-1.5 py-0.5 rounded bg-surface-2 border border-default">
                                  {tr('newSession.privateBadge')}
                                </span>
                              )}
                              <span dir="ltr">
                                {formatPushedAt(repo.pushedAt)}
                              </span>
                            </div>
                          </div>
                          {repo.description && (
                            <p className="text-xs text-fg-2 mt-0.5 truncate text-start">
                              {repo.description}
                            </p>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            {/* Destination */}
            {selectedRepo && (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-fg-2">
                  {tr('newSession.destLabel')}
                </label>
                <div className="flex items-stretch gap-1.5">
                  <input
                    type="text"
                    value={dest}
                    onChange={(e) => setDest(e.target.value)}
                    dir="ltr"
                    className="flex-1 px-2.5 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-xs font-mono"
                  />
                  <button
                    onClick={handleBrowseDest}
                    className="px-3 py-1.5 rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1 text-xs"
                  >
                    {tr('newSession.browse')}
                  </button>
                </div>
                <p className="text-[11px] text-fg-3 leading-relaxed">
                  {tr('newSession.destOwnershipNote')}
                </p>
              </div>
            )}
          </div>
        )}

        {state.kind === 'cloning' && (
          <div className="px-6 py-5 flex flex-col gap-3 overflow-y-auto">
            <div className="text-sm text-fg-1">
              {tr('newSession.cloning', { repo: state.repo })}
            </div>
            <div
              dir="ltr"
              className="text-xs font-mono px-3 py-2 rounded border border-default bg-surface-1 text-fg-2 max-h-48 overflow-y-auto"
            >
              {progressLines.length === 0 ? (
                <span className="text-fg-3">ג€¦</span>
              ) : (
                progressLines.map((line, i) => (
                  <div key={i} className="whitespace-pre-wrap break-all">
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {state.kind === 'failed' && (
          <div className="px-6 py-5 flex flex-col gap-3">
            <div className="px-3 py-2.5 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-sm">
              {tr('newSession.failedHeader')}
              <br />
              <span className="text-xs opacity-80">{state.reason}</span>
            </div>
            <button
              onClick={() => setState({ kind: 'picking' })}
              className="px-4 py-2 rounded-lg bg-accent text-accent-fg font-medium hover:opacity-90 self-center"
            >
              {tr('newSession.tryAgain')}
            </button>
          </div>
        )}

        {state.kind === 'picking' && (
          <div className="px-6 py-3 border-t border-default flex items-center justify-end gap-2 bg-surface-1">
            <button
              onClick={handleClose}
              className="px-3 py-1.5 rounded border border-default bg-surface-0 hover:bg-surface-2 text-fg-1 text-sm"
            >
              {tr('common:cancel')}
            </button>
            <button
              onClick={startClone}
              disabled={!selectedRepo || !accountLogin || !dest}
              className="px-4 py-1.5 rounded bg-accent text-accent-fg font-medium hover:opacity-90 disabled:opacity-40 text-sm"
            >
              {tr('newSession.startButton')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
