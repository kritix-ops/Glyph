// Workbench - Notifications inbox tab.
//
// Reads `/notifications` for the bound account; lists each thread
// with its subject + reason + repo. Mark-read action drops the
// thread out of the inbox. Filter pills narrow by reason (mention /
// review / comment).
//
// Polling is intentionally pull-only: clicking refresh re-fetches.
// Phase G can add a Settings toggle for background polling cadence;
// without explicit user opt-in we do not want to chew rate-limit
// budget on a panel that is open in the background.
//
// _plans/2026-05-23-github-management.md Phase E.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'

import type { GitHubBinding } from '../../App'

interface GhNotification {
  id: string
  unread: boolean
  reason: string
  updatedAt: string
  subject: {
    title: string
    type: string
    url: string | null
  }
  repository: {
    fullName: string
  }
}

type ReasonFilter =
  | 'all'
  | 'mention'
  | 'review_requested'
  | 'comment'
  | 'assign'
  | 'subscribed'

interface Props {
  binding: GitHubBinding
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
    return `${Math.floor(hr / 24)}d`
  } catch {
    return iso
  }
}

function subjectIcon(kind: string): string {
  switch (kind) {
    case 'PullRequest':
      return 'ג‡‹'
    case 'Issue':
      return 'ג—‰'
    case 'Release':
      return 'נ·'
    case 'Discussion':
      return 'נ’­'
    default:
      return 'ֲ·'
  }
}

// Convert a notification subject URL (api.github.com path) into the
// browser-visible html URL. The API does not return html URLs on
// notifications - GitHub assumes the client does this mapping.
function subjectHtmlUrl(
  host: string,
  url: string | null,
  repoFullName: string
): string {
  if (!url) return `https://${host}/${repoFullName}`
  // url shape: https://api.github.com/repos/<owner>/<repo>/<pulls|issues>/<n>
  const m = url.match(/\/repos\/([^/]+)\/([^/]+)\/(pulls|issues)\/(\d+)/)
  if (!m) return `https://${host}/${repoFullName}`
  const [, owner, repo, kind, num] = m
  const visibleKind = kind === 'pulls' ? 'pull' : 'issues'
  return `https://${host}/${owner}/${repo}/${visibleKind}/${num}`
}

export function WorkbenchNotifications({ binding }: Props) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [items, setItems] = useState<GhNotification[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [includeRead, setIncludeRead] = useState(false)
  const [reasonFilter, setReasonFilter] = useState<ReasonFilter>('all')
  const [busyId, setBusyId] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await invoke<GhNotification[]>(
        'glyph_github_list_notifications',
        {
          host: binding.host,
          login: binding.accountLogin,
          all: includeRead,
        }
      )
      setItems(list)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [binding.host, binding.accountLogin, includeRead])

  useEffect(() => {
    void reload()
  }, [reload])

  const filtered = useMemo(() => {
    if (!items) return []
    if (reasonFilter === 'all') return items
    return items.filter((i) => i.reason === reasonFilter)
  }, [items, reasonFilter])

  const markRead = useCallback(
    async (id: string) => {
      setBusyId(id)
      setError(null)
      try {
        await invoke('glyph_github_mark_notification_read', {
          host: binding.host,
          login: binding.accountLogin,
          threadId: id,
        })
        setItems((prev) =>
          prev
            ? prev.map((n) => (n.id === id ? { ...n, unread: false } : n))
            : prev
        )
      } catch (e) {
        setError(String(e))
      } finally {
        setBusyId(null)
      }
    },
    [binding.host, binding.accountLogin]
  )

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2 text-xs flex-wrap">
        {(
          ['all', 'mention', 'review_requested', 'comment', 'assign'] as ReasonFilter[]
        ).map((r) => (
          <button
            key={r}
            onClick={() => setReasonFilter(r)}
            className={`px-2 py-0.5 rounded transition-colors ${
              reasonFilter === r
                ? 'bg-accent text-accent-fg'
                : 'bg-surface-1 text-fg-2 hover:bg-surface-2 border border-default'
            }`}
          >
            {tr(`workbench.notifications.reasons.${r}`)}
          </button>
        ))}
        <label className="flex items-center gap-1.5 cursor-pointer ms-auto">
          <input
            type="checkbox"
            checked={includeRead}
            onChange={(e) => setIncludeRead(e.target.checked)}
          />
          <span className="text-fg-2">
            {tr('workbench.notifications.includeRead')}
          </span>
        </label>
        <button
          onClick={reload}
          disabled={loading}
          className="px-2 py-1 rounded border border-default bg-surface-1 hover:bg-surface-2 disabled:opacity-40"
        >
          {loading ? 'ג€¦' : tr('common:refresh')}
        </button>
      </div>

      {error && (
        <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {!loading && items?.length === 0 && !error && (
        <div className="px-3 py-6 text-center text-xs text-fg-3 border border-dashed border-default rounded">
          {tr('workbench.notifications.empty')}
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {filtered.map((n) => {
          const url = subjectHtmlUrl(binding.host, n.subject.url, n.repository.fullName)
          return (
            <li
              key={n.id}
              className={`px-3 py-2.5 rounded border border-default ${
                n.unread ? 'bg-surface-1' : 'bg-surface-0 opacity-70'
              }`}
            >
              <div className="flex items-start gap-2 mb-1">
                <span className="text-fg-3 text-sm shrink-0 leading-none mt-0.5">
                  {subjectIcon(n.subject.type)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-fg-1 leading-snug">
                    {n.subject.title}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-fg-3 mt-0.5 flex-wrap">
                    <span dir="ltr">{n.repository.fullName}</span>
                    <span>ֲ·</span>
                    <span dir="ltr">{n.reason}</span>
                    <span>ֲ·</span>
                    <span dir="ltr">{timeAgo(n.updatedAt)}</span>
                  </div>
                </div>
                {n.unread && (
                  <span
                    aria-hidden
                    className="w-2 h-2 rounded-full bg-accent shrink-0 mt-1.5"
                  />
                )}
              </div>
              <div className="flex items-center gap-1.5 mt-1.5">
                {n.unread && (
                  <button
                    onClick={() => markRead(n.id)}
                    disabled={busyId === n.id}
                    className="px-2 py-0.5 text-[11px] rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1 disabled:opacity-40"
                  >
                    {busyId === n.id ? 'ג€¦' : tr('workbench.notifications.markRead')}
                  </button>
                )}
                <button
                  onClick={() => openUrl(url)}
                  className="ms-auto text-[11px] text-fg-3 hover:text-fg-1 hover:underline"
                >
                  {tr('workbench.viewOnGithub')}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
