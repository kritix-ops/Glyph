// Workbench - Pull Requests tab.
//
// List view: open / closed / merged filter, title search, sort by
// updated. Click a row to push the detail view, which loads
// comments and exposes the write actions (comment, approve / request
// changes, merge, close / reopen, edit title/body).
//
// _plans/2026-05-23-github-management.md Phase E.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'

import type { GitHubBinding } from '../../App'

interface GhUser {
  login: string
  avatarUrl: string
  htmlUrl: string
}

interface GhPrRef {
  ref: string
  sha: string
}

interface GhPullRequest {
  number: number
  title: string
  body: string | null
  state: string
  draft: boolean
  user: GhUser
  createdAt: string
  updatedAt: string
  mergedAt: string | null
  closedAt: string | null
  htmlUrl: string
  head: GhPrRef
  base: GhPrRef
  comments: number
  reviewComments: number
  additions: number
  deletions: number
  changedFiles: number
  mergeable: boolean | null
  mergeableState: string | null
  merged: boolean | null
}

interface GhComment {
  id: number
  user: GhUser
  body: string
  createdAt: string
  updatedAt: string
  htmlUrl: string
}

type StateFilter = 'open' | 'closed' | 'all'
type MergeMethod = 'merge' | 'squash' | 'rebase'

interface Props {
  binding: GitHubBinding
  owner: string
  repo: string
}

function timeAgo(iso: string): string {
  try {
    const ms = new Date(iso).getTime()
    const delta = Date.now() - ms
    const sec = Math.floor(delta / 1000)
    if (sec < 60) return `${sec}s`
    const min = Math.floor(sec / 60)
    if (min < 60) return `${min}m`
    const hr = Math.floor(min / 60)
    if (hr < 24) return `${hr}h`
    const days = Math.floor(hr / 24)
    if (days < 30) return `${days}d`
    return `${Math.floor(days / 30)}mo`
  } catch {
    return iso
  }
}

export function WorkbenchPullRequests({ binding, owner, repo }: Props) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [stateFilter, setStateFilter] = useState<StateFilter>('open')
  const [search, setSearch] = useState('')
  const [pulls, setPulls] = useState<GhPullRequest[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<GhPullRequest | null>(null)

  const reload = useCallback(async () => {
    console.info('[glyph github workbench/pulls] reload', { stateFilter })
    setLoading(true)
    setError(null)
    try {
      const list = await invoke<GhPullRequest[]>('glyph_github_list_pulls', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        state: stateFilter,
      })
      console.info('[glyph github workbench/pulls] loaded', {
        count: list.length,
      })
      setPulls(list)
    } catch (e) {
      console.warn('[glyph github workbench/pulls] error', String(e))
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [binding.host, binding.accountLogin, owner, repo, stateFilter])

  useEffect(() => {
    void reload()
  }, [reload])

  const filtered = useMemo(() => {
    if (!pulls) return []
    const q = search.trim().toLowerCase()
    if (!q) return pulls
    return pulls.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        String(p.number).includes(q) ||
        p.user.login.toLowerCase().includes(q)
    )
  }, [pulls, search])

  // Detail view replaces the list when a PR is opened. Back button
  // returns to the list. We keep the list state (filter, search)
  // around so the user returns to where they left off.
  if (selected) {
    return (
      <PullRequestDetail
        binding={binding}
        owner={owner}
        repo={repo}
        initial={selected}
        onBack={() => setSelected(null)}
        onMutated={(updated) => {
          // Reflect mutations (state change, edit) in the list cache so
          // the user does not see stale data after going back.
          setPulls((prev) =>
            prev
              ? prev.map((p) => (p.number === updated.number ? updated : p))
              : prev
          )
          setSelected(updated)
        }}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <div className="flex rounded-lg border border-default overflow-hidden text-xs">
          {(['open', 'closed', 'all'] as StateFilter[]).map((s) => (
            <button
              key={s}
              onClick={() => setStateFilter(s)}
              className={`px-2.5 py-1 transition-colors ${
                stateFilter === s
                  ? 'bg-accent text-accent-fg'
                  : 'bg-surface-1 text-fg-2 hover:bg-surface-2'
              }`}
            >
              {tr(`workbench.stateFilter.${s}`)}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={tr('workbench.searchPlaceholder')}
          className="flex-1 px-2 py-1 text-xs rounded border border-default bg-surface-1 text-fg-1"
        />
        <button
          onClick={reload}
          disabled={loading}
          className="px-2 py-1 text-xs rounded border border-default bg-surface-1 hover:bg-surface-2 disabled:opacity-40"
        >
          {loading ? 'ג€¦' : tr('common:refresh')}
        </button>
      </div>

      {error && (
        <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {!loading && pulls?.length === 0 && !error && (
        <div className="px-3 py-6 text-center text-xs text-fg-3 border border-dashed border-default rounded">
          {tr('workbench.pulls.empty')}
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {filtered.map((p) => (
          <li key={p.number}>
            <button
              onClick={() => {
                console.info('[glyph github workbench/pulls] open', {
                  number: p.number,
                })
                setSelected(p)
              }}
              className="w-full text-start px-3 py-2.5 rounded border border-default bg-surface-1 hover:bg-surface-2 transition-colors"
            >
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <PrStateBadge pr={p} />
                  <span className="text-sm font-medium text-fg-1 truncate">
                    {p.title}
                  </span>
                </div>
                <span
                  dir="ltr"
                  className="text-[11px] text-fg-3 shrink-0 font-mono"
                >
                  #{p.number}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-fg-3">
                <span dir="ltr">{p.user.login}</span>
                <span>ֲ·</span>
                <span dir="ltr">{timeAgo(p.updatedAt)}</span>
                {p.comments > 0 && (
                  <>
                    <span>ֲ·</span>
                    <span dir="ltr">
                      נ’¬ {p.comments + p.reviewComments}
                    </span>
                  </>
                )}
                {p.draft && (
                  <span className="px-1 rounded bg-surface-2 border border-default">
                    {tr('workbench.pulls.draftBadge')}
                  </span>
                )}
              </div>
            </button>
          </li>
        ))}
      </ul>

      <div className="text-[11px] text-fg-3 text-center pt-1">
        <button
          onClick={() => openUrl(`https://${binding.host}/${owner}/${repo}/pulls`)}
          className="hover:text-fg-1 hover:underline"
        >
          {tr('workbench.viewOnGithub')}
        </button>
      </div>
    </div>
  )
}

function PrStateBadge({ pr }: { pr: GhPullRequest }) {
  if (pr.merged) {
    return <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/40">M</span>
  }
  if (pr.state === 'closed') {
    return <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/40">C</span>
  }
  if (pr.draft) {
    return <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-fg-2 border border-default">D</span>
  }
  return <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/20 text-green-300 border border-green-500/40">O</span>
}

// ---------------------------------------------------------------
// Detail view.
// ---------------------------------------------------------------

interface DetailProps {
  binding: GitHubBinding
  owner: string
  repo: string
  initial: GhPullRequest
  onBack: () => void
  onMutated: (pr: GhPullRequest) => void
}

function PullRequestDetail({
  binding,
  owner,
  repo,
  initial,
  onBack,
  onMutated,
}: DetailProps) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [pr, setPr] = useState<GhPullRequest>(initial)
  const [comments, setComments] = useState<GhComment[]>([])
  const [commentsLoading, setCommentsLoading] = useState(true)
  const [newComment, setNewComment] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState(pr.title)
  const [editBody, setEditBody] = useState(pr.body ?? '')
  const [mergeMethod, setMergeMethod] = useState<MergeMethod>('squash')

  const refreshDetail = useCallback(async () => {
    try {
      const fresh = await invoke<GhPullRequest>('glyph_github_get_pull', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        number: initial.number,
      })
      setPr(fresh)
      onMutated(fresh)
    } catch (e) {
      console.warn('[glyph github workbench/pull-detail] refresh err', String(e))
    }
  }, [binding.host, binding.accountLogin, owner, repo, initial.number, onMutated])

  // Initial load + comments fetch.
  useEffect(() => {
    void refreshDetail()
    void (async () => {
      try {
        const list = await invoke<GhComment[]>(
          'glyph_github_list_issue_comments',
          {
            host: binding.host,
            login: binding.accountLogin,
            owner,
            repo,
            number: initial.number,
          }
        )
        setComments(list)
      } catch (e) {
        console.warn(
          '[glyph github workbench/pull-detail] comments err',
          String(e)
        )
      } finally {
        setCommentsLoading(false)
      }
    })()
  }, [
    binding.host,
    binding.accountLogin,
    owner,
    repo,
    initial.number,
    refreshDetail,
  ])

  const submitComment = useCallback(async () => {
    if (!newComment.trim()) return
    setBusy('comment')
    setError(null)
    try {
      const created = await invoke<GhComment>(
        'glyph_github_create_issue_comment',
        {
          host: binding.host,
          login: binding.accountLogin,
          owner,
          repo,
          number: pr.number,
          body: newComment,
        }
      )
      setComments((prev) => [...prev, created])
      setNewComment('')
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [binding.host, binding.accountLogin, owner, repo, pr.number, newComment])

  const submitReview = useCallback(
    async (event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT') => {
      setBusy(event)
      setError(null)
      try {
        await invoke('glyph_github_submit_pr_review', {
          host: binding.host,
          login: binding.accountLogin,
          owner,
          repo,
          number: pr.number,
          event,
          body: newComment.trim() || (event === 'APPROVE' ? 'LGTM' : ''),
        })
        setNewComment('')
        await refreshDetail()
      } catch (e) {
        setError(String(e))
      } finally {
        setBusy(null)
      }
    },
    [
      binding.host,
      binding.accountLogin,
      owner,
      repo,
      pr.number,
      newComment,
      refreshDetail,
    ]
  )

  const mergePr = useCallback(async () => {
    setBusy('merge')
    setError(null)
    try {
      await invoke('glyph_github_merge_pull', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        number: pr.number,
        method: mergeMethod,
      })
      await refreshDetail()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [
    binding.host,
    binding.accountLogin,
    owner,
    repo,
    pr.number,
    mergeMethod,
    refreshDetail,
  ])

  const toggleState = useCallback(async () => {
    const next = pr.state === 'open' ? 'closed' : 'open'
    setBusy('state')
    setError(null)
    try {
      const updated = await invoke<GhPullRequest>('glyph_github_update_pull', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        number: pr.number,
        title: null,
        body: null,
        state: next,
      })
      setPr(updated)
      onMutated(updated)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [binding.host, binding.accountLogin, owner, repo, pr, onMutated])

  const saveEdit = useCallback(async () => {
    setBusy('edit')
    setError(null)
    try {
      const updated = await invoke<GhPullRequest>('glyph_github_update_pull', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        number: pr.number,
        title: editTitle,
        body: editBody,
        state: null,
      })
      setPr(updated)
      onMutated(updated)
      setEditing(false)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [
    binding.host,
    binding.accountLogin,
    owner,
    repo,
    pr.number,
    editTitle,
    editBody,
    onMutated,
  ])

  return (
    <div className="flex flex-col">
      <div className="px-4 py-2 border-b border-default flex items-center justify-between bg-surface-1 shrink-0">
        <button
          onClick={onBack}
          className="text-xs text-fg-2 hover:text-fg-1 flex items-center gap-1"
        >
          ג€¹ {tr('workbench.back')}
        </button>
        <span dir="ltr" className="text-[11px] text-fg-3 font-mono">
          #{pr.number}
        </span>
      </div>

      <div className="p-4 flex flex-col gap-3">
        {editing ? (
          <div className="flex flex-col gap-2">
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="px-2 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm font-medium"
            />
            <textarea
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              rows={6}
              className="px-2 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-xs font-mono resize-none"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => {
                  setEditTitle(pr.title)
                  setEditBody(pr.body ?? '')
                  setEditing(false)
                }}
                className="px-3 py-1 text-xs rounded border border-default bg-surface-1 hover:bg-surface-2"
              >
                {tr('common:cancel')}
              </button>
              <button
                onClick={saveEdit}
                disabled={busy === 'edit'}
                className="px-3 py-1 text-xs rounded bg-accent text-accent-fg disabled:opacity-40"
              >
                {busy === 'edit' ? 'ג€¦' : tr('common:save')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-base font-semibold text-fg-1 leading-snug">
                {pr.title}
              </h3>
              <button
                onClick={() => setEditing(true)}
                className="text-xs text-fg-3 hover:text-fg-1 shrink-0"
              >
                ג
              </button>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-fg-2">
              <PrStateBadge pr={pr} />
              <span dir="ltr">{pr.user.login}</span>
              <span>ֲ·</span>
              <span dir="ltr">
                {pr.head.ref} ג†’ {pr.base.ref}
              </span>
              <span>ֲ·</span>
              <span dir="ltr" className="text-green-400">+{pr.additions}</span>
              <span dir="ltr" className="text-red-400">-{pr.deletions}</span>
            </div>
            {pr.body && (
              <div className="text-xs text-fg-1 whitespace-pre-wrap break-words leading-relaxed bg-surface-1 rounded border border-default px-3 py-2 max-h-56 overflow-y-auto">
                {pr.body}
              </div>
            )}
          </>
        )}

        {error && (
          <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {/* Comments */}
        <div className="flex flex-col gap-2 pt-2 border-t border-default">
          <div className="text-[11px] text-fg-3 font-semibold">
            {tr('workbench.commentsHeader', {
              count: comments.length,
            })}
          </div>
          {commentsLoading ? (
            <div className="text-xs text-fg-3">{tr('common:loading')}</div>
          ) : (
            <ul className="flex flex-col gap-2">
              {comments.map((c) => (
                <li
                  key={c.id}
                  className="px-3 py-2 rounded bg-surface-1 border border-default"
                >
                  <div className="flex items-center justify-between gap-2 mb-1 text-[11px] text-fg-3">
                    <span dir="ltr">{c.user.login}</span>
                    <span dir="ltr">{timeAgo(c.updatedAt)}</span>
                  </div>
                  <div className="text-xs text-fg-1 whitespace-pre-wrap break-words leading-relaxed">
                    {c.body}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Composer */}
        {pr.state === 'open' && (
          <div className="flex flex-col gap-2 pt-2 border-t border-default">
            <textarea
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              rows={3}
              placeholder={tr('workbench.commentPlaceholder')}
              className="px-2 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-xs resize-none"
            />
            <div className="flex flex-wrap items-center gap-1.5 justify-end">
              <button
                onClick={submitComment}
                disabled={!newComment.trim() || !!busy}
                className="px-3 py-1 text-xs rounded border border-default bg-surface-1 hover:bg-surface-2 disabled:opacity-40"
              >
                {busy === 'comment' ? 'ג€¦' : tr('workbench.comment')}
              </button>
              <button
                onClick={() => submitReview('APPROVE')}
                disabled={!!busy}
                className="px-3 py-1 text-xs rounded bg-green-600/80 text-white hover:bg-green-600 disabled:opacity-40"
              >
                {busy === 'APPROVE' ? 'ג€¦' : tr('workbench.approve')}
              </button>
              <button
                onClick={() => submitReview('REQUEST_CHANGES')}
                disabled={!!busy || !newComment.trim()}
                className="px-3 py-1 text-xs rounded bg-orange-600/80 text-white hover:bg-orange-600 disabled:opacity-40"
              >
                {busy === 'REQUEST_CHANGES' ? 'ג€¦' : tr('workbench.requestChanges')}
              </button>
            </div>
          </div>
        )}

        {/* Merge / close controls */}
        {pr.state === 'open' && !pr.merged && (
          <div className="flex flex-col gap-2 pt-2 border-t border-default">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-fg-3">{tr('workbench.mergeMethodLabel')}</span>
              <select
                value={mergeMethod}
                onChange={(e) => setMergeMethod(e.target.value as MergeMethod)}
                className="px-1.5 py-0.5 rounded border border-default bg-surface-1 text-fg-1"
              >
                <option value="squash">squash</option>
                <option value="merge">merge</option>
                <option value="rebase">rebase</option>
              </select>
              <button
                onClick={mergePr}
                disabled={!!busy}
                className="ms-auto px-3 py-1 text-xs rounded bg-purple-600/80 text-white hover:bg-purple-600 disabled:opacity-40"
              >
                {busy === 'merge' ? 'ג€¦' : tr('workbench.merge')}
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-default text-[11px]">
          <button
            onClick={toggleState}
            disabled={!!busy || !!pr.merged}
            className="text-fg-3 hover:text-fg-1 disabled:opacity-30"
          >
            {pr.state === 'open'
              ? tr('workbench.closePr')
              : tr('workbench.reopenPr')}
          </button>
          <button
            onClick={() => openUrl(pr.htmlUrl)}
            className="text-fg-3 hover:text-fg-1 hover:underline"
          >
            {tr('workbench.viewOnGithub')}
          </button>
        </div>
      </div>
    </div>
  )
}
