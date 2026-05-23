// Workbench - Issues tab.
//
// List view: open / closed filter, title search. The shared GitHub
// /issues endpoint includes pull requests; we filter them out
// client-side via the `pullRequest` field so this tab only shows
// actual issues. Detail view exposes comment, edit, close/reopen.
// "New issue" CTA lives at the top of the list.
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

interface GhLabel {
  name: string
  color: string
  description: string | null
}

interface GhIssue {
  number: number
  title: string
  body: string | null
  state: string
  user: GhUser
  createdAt: string
  updatedAt: string
  htmlUrl: string
  comments: number
  labels: GhLabel[]
  assignees: GhUser[]
  pullRequest?: unknown // present when row is a PR; we filter these out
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

export function WorkbenchIssues({ binding, owner, repo }: Props) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [stateFilter, setStateFilter] = useState<StateFilter>('open')
  const [search, setSearch] = useState('')
  const [issues, setIssues] = useState<GhIssue[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<GhIssue | null>(null)
  const [creating, setCreating] = useState(false)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await invoke<GhIssue[]>('glyph_github_list_issues', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        state: stateFilter,
      })
      // GitHub's /issues endpoint returns PRs too; drop them so this
      // tab only shows actual issues. PRs live in the PRs tab.
      setIssues(list.filter((i) => !i.pullRequest))
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [binding.host, binding.accountLogin, owner, repo, stateFilter])

  useEffect(() => {
    void reload()
  }, [reload])

  const filtered = useMemo(() => {
    if (!issues) return []
    const q = search.trim().toLowerCase()
    if (!q) return issues
    return issues.filter(
      (i) => i.title.toLowerCase().includes(q) || String(i.number).includes(q)
    )
  }, [issues, search])

  if (creating) {
    return (
      <NewIssueForm
        binding={binding}
        owner={owner}
        repo={repo}
        onCancel={() => setCreating(false)}
        onCreated={(issue) => {
          setIssues((prev) => (prev ? [issue, ...prev] : [issue]))
          setCreating(false)
          setSelected(issue)
        }}
      />
    )
  }

  if (selected) {
    return (
      <IssueDetail
        binding={binding}
        owner={owner}
        repo={repo}
        initial={selected}
        onBack={() => setSelected(null)}
        onMutated={(updated) => {
          setIssues((prev) =>
            prev
              ? prev.map((i) => (i.number === updated.number ? updated : i))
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

      <button
        onClick={() => setCreating(true)}
        className="px-3 py-1.5 text-xs rounded bg-accent text-accent-fg hover:opacity-90"
      >
        {tr('workbench.issues.newIssue')}
      </button>

      {error && (
        <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {!loading && issues?.length === 0 && !error && (
        <div className="px-3 py-6 text-center text-xs text-fg-3 border border-dashed border-default rounded">
          {tr('workbench.issues.empty')}
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {filtered.map((i) => (
          <li key={i.number}>
            <button
              onClick={() => setSelected(i)}
              className="w-full text-start px-3 py-2.5 rounded border border-default bg-surface-1 hover:bg-surface-2 transition-colors"
            >
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <IssueStateBadge state={i.state} />
                  <span className="text-sm font-medium text-fg-1 truncate">
                    {i.title}
                  </span>
                </div>
                <span
                  dir="ltr"
                  className="text-[11px] text-fg-3 shrink-0 font-mono"
                >
                  #{i.number}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-fg-3 flex-wrap">
                <span dir="ltr">{i.user.login}</span>
                <span>ֲ·</span>
                <span dir="ltr">{timeAgo(i.updatedAt)}</span>
                {i.comments > 0 && (
                  <>
                    <span>ֲ·</span>
                    <span dir="ltr">נ’¬ {i.comments}</span>
                  </>
                )}
                {i.labels.slice(0, 3).map((l) => (
                  <span
                    key={l.name}
                    className="px-1 py-0.5 rounded text-[10px]"
                    style={{
                      backgroundColor: `#${l.color}22`,
                      color: `#${l.color}`,
                      border: `1px solid #${l.color}44`,
                    }}
                  >
                    {l.name}
                  </span>
                ))}
              </div>
            </button>
          </li>
        ))}
      </ul>

      <div className="text-[11px] text-fg-3 text-center pt-1">
        <button
          onClick={() => openUrl(`https://${binding.host}/${owner}/${repo}/issues`)}
          className="hover:text-fg-1 hover:underline"
        >
          {tr('workbench.viewOnGithub')}
        </button>
      </div>
    </div>
  )
}

function IssueStateBadge({ state }: { state: string }) {
  if (state === 'closed') {
    return <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/40">C</span>
  }
  return <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/20 text-green-300 border border-green-500/40">O</span>
}

// ---------------------------------------------------------------
// New-issue form.
// ---------------------------------------------------------------

function NewIssueForm({
  binding,
  owner,
  repo,
  onCancel,
  onCreated,
}: {
  binding: GitHubBinding
  owner: string
  repo: string
  onCancel: () => void
  onCreated: (issue: GhIssue) => void
}) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = useCallback(async () => {
    if (!title.trim()) return
    setBusy(true)
    setError(null)
    try {
      const created = await invoke<GhIssue>('glyph_github_create_issue', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        title,
        body: body.trim() || null,
      })
      onCreated(created)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }, [binding.host, binding.accountLogin, owner, repo, title, body, onCreated])

  return (
    <div className="p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <button onClick={onCancel} className="text-xs text-fg-2 hover:text-fg-1">
          ג€¹ {tr('workbench.back')}
        </button>
        <span className="text-sm font-semibold text-fg-1">
          {tr('workbench.issues.newIssueTitle')}
        </span>
      </div>
      <input
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={tr('workbench.issues.titlePlaceholder')}
        className="px-2 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-sm"
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={8}
        placeholder={tr('workbench.issues.bodyPlaceholder')}
        className="px-2 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-xs resize-none"
      />
      {error && (
        <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button
          onClick={onCancel}
          className="px-3 py-1 text-xs rounded border border-default bg-surface-1 hover:bg-surface-2"
        >
          {tr('common:cancel')}
        </button>
        <button
          onClick={submit}
          disabled={!title.trim() || busy}
          className="px-3 py-1 text-xs rounded bg-accent text-accent-fg disabled:opacity-40"
        >
          {busy ? 'ג€¦' : tr('workbench.issues.createButton')}
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------
// Detail view.
// ---------------------------------------------------------------

function IssueDetail({
  binding,
  owner,
  repo,
  initial,
  onBack,
  onMutated,
}: {
  binding: GitHubBinding
  owner: string
  repo: string
  initial: GhIssue
  onBack: () => void
  onMutated: (i: GhIssue) => void
}) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [issue, setIssue] = useState<GhIssue>(initial)
  const [comments, setComments] = useState<GhComment[]>([])
  const [commentsLoading, setCommentsLoading] = useState(true)
  const [newComment, setNewComment] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState(issue.title)
  const [editBody, setEditBody] = useState(issue.body ?? '')

  useEffect(() => {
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
        console.warn('[glyph github workbench/issue-detail] err', String(e))
      } finally {
        setCommentsLoading(false)
      }
    })()
  }, [binding.host, binding.accountLogin, owner, repo, initial.number])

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
          number: issue.number,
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
  }, [binding.host, binding.accountLogin, owner, repo, issue.number, newComment])

  const toggleState = useCallback(async () => {
    const next = issue.state === 'open' ? 'closed' : 'open'
    setBusy('state')
    setError(null)
    try {
      const updated = await invoke<GhIssue>('glyph_github_update_issue', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        number: issue.number,
        title: null,
        body: null,
        state: next,
      })
      setIssue(updated)
      onMutated(updated)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [binding.host, binding.accountLogin, owner, repo, issue, onMutated])

  const saveEdit = useCallback(async () => {
    setBusy('edit')
    setError(null)
    try {
      const updated = await invoke<GhIssue>('glyph_github_update_issue', {
        host: binding.host,
        login: binding.accountLogin,
        owner,
        repo,
        number: issue.number,
        title: editTitle,
        body: editBody,
        state: null,
      })
      setIssue(updated)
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
    issue.number,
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
          #{issue.number}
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
                  setEditTitle(issue.title)
                  setEditBody(issue.body ?? '')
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
                {issue.title}
              </h3>
              <button
                onClick={() => setEditing(true)}
                className="text-xs text-fg-3 hover:text-fg-1 shrink-0"
              >
                ג
              </button>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-fg-2 flex-wrap">
              <IssueStateBadge state={issue.state} />
              <span dir="ltr">{issue.user.login}</span>
              {issue.labels.map((l) => (
                <span
                  key={l.name}
                  className="px-1 py-0.5 rounded text-[10px]"
                  style={{
                    backgroundColor: `#${l.color}22`,
                    color: `#${l.color}`,
                    border: `1px solid #${l.color}44`,
                  }}
                >
                  {l.name}
                </span>
              ))}
            </div>
            {issue.body && (
              <div className="text-xs text-fg-1 whitespace-pre-wrap break-words leading-relaxed bg-surface-1 rounded border border-default px-3 py-2 max-h-56 overflow-y-auto">
                {issue.body}
              </div>
            )}
          </>
        )}

        {error && (
          <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-2 pt-2 border-t border-default">
          <div className="text-[11px] text-fg-3 font-semibold">
            {tr('workbench.commentsHeader', { count: comments.length })}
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

        {issue.state === 'open' && (
          <div className="flex flex-col gap-2 pt-2 border-t border-default">
            <textarea
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              rows={3}
              placeholder={tr('workbench.commentPlaceholder')}
              className="px-2 py-1.5 rounded border border-default bg-surface-1 text-fg-1 text-xs resize-none"
            />
            <div className="flex justify-end">
              <button
                onClick={submitComment}
                disabled={!newComment.trim() || !!busy}
                className="px-3 py-1 text-xs rounded bg-accent text-accent-fg disabled:opacity-40"
              >
                {busy === 'comment' ? 'ג€¦' : tr('workbench.comment')}
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-default text-[11px]">
          <button
            onClick={toggleState}
            disabled={!!busy}
            className="text-fg-3 hover:text-fg-1 disabled:opacity-30"
          >
            {issue.state === 'open'
              ? tr('workbench.closeIssue')
              : tr('workbench.reopenIssue')}
          </button>
          <button
            onClick={() => openUrl(issue.htmlUrl)}
            className="text-fg-3 hover:text-fg-1 hover:underline"
          >
            {tr('workbench.viewOnGithub')}
          </button>
        </div>
      </div>
    </div>
  )
}
