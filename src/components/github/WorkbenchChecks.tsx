// Workbench - Checks tab.
//
// Lists workflow runs for the session's bound repo, defaulting to
// the active branch (best guess: defaultBranch from the binding).
// Per-row Rerun button (full rerun + rerun-failed-only variants).
//
// _plans/2026-05-23-github-management.md Phase E.

import { useCallback, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'

import type { GitHubBinding } from '../../App'

interface GhWorkflowRun {
  id: number
  name: string | null
  headBranch: string | null
  headSha: string
  status: string
  conclusion: string | null
  runNumber: number
  event: string
  htmlUrl: string
  createdAt: string
  updatedAt: string
}

interface GhWorkflowRunsList {
  totalCount: number
  workflowRuns: GhWorkflowRun[]
}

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
    return `${Math.floor(hr / 24)}d`
  } catch {
    return iso
  }
}

function ConclusionBadge({ run }: { run: GhWorkflowRun }) {
  if (run.status === 'in_progress' || run.status === 'queued') {
    return (
      <span className="text-[10px] px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-300 border border-yellow-500/40">
        {run.status === 'queued' ? 'ג›' : 'ג†»'}
      </span>
    )
  }
  switch (run.conclusion) {
    case 'success':
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/20 text-green-300 border border-green-500/40">
          ג“
        </span>
      )
    case 'failure':
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/40">
          ג—
        </span>
      )
    case 'cancelled':
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-fg-3 border border-default">
          ג˜
        </span>
      )
    case 'skipped':
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-fg-3 border border-default">
          -
        </span>
      )
    default:
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-fg-3 border border-default">
          ?
        </span>
      )
  }
}

export function WorkbenchChecks({ binding, owner, repo }: Props) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [runs, setRuns] = useState<GhWorkflowRun[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filterBranch, setFilterBranch] = useState<boolean>(true)
  const [busyRunId, setBusyRunId] = useState<number | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await invoke<GhWorkflowRunsList>(
        'glyph_github_list_workflow_runs',
        {
          host: binding.host,
          login: binding.accountLogin,
          owner,
          repo,
          branch: filterBranch ? binding.defaultBranch : null,
        }
      )
      setRuns(list.workflowRuns)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [binding.host, binding.accountLogin, binding.defaultBranch, owner, repo, filterBranch])

  useEffect(() => {
    void reload()
  }, [reload])

  const rerun = useCallback(
    async (runId: number, failedOnly: boolean) => {
      setBusyRunId(runId)
      setError(null)
      try {
        await invoke('glyph_github_rerun_workflow', {
          host: binding.host,
          login: binding.accountLogin,
          owner,
          repo,
          runId,
          failedOnly,
        })
        // Small delay so GitHub picks up the new run before we re-fetch.
        setTimeout(() => {
          void reload()
        }, 1000)
      } catch (e) {
        setError(String(e))
      } finally {
        setBusyRunId(null)
      }
    },
    [binding.host, binding.accountLogin, owner, repo, reload]
  )

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2 text-xs">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={filterBranch}
            onChange={(e) => setFilterBranch(e.target.checked)}
          />
          <span className="text-fg-2">
            {tr('workbench.checks.filterBranch', {
              branch: binding.defaultBranch,
            })}
          </span>
        </label>
        <button
          onClick={reload}
          disabled={loading}
          className="ms-auto px-2 py-1 text-xs rounded border border-default bg-surface-1 hover:bg-surface-2 disabled:opacity-40"
        >
          {loading ? 'ג€¦' : tr('common:refresh')}
        </button>
      </div>

      {error && (
        <div className="px-3 py-2 text-xs rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {!loading && runs?.length === 0 && !error && (
        <div className="px-3 py-6 text-center text-xs text-fg-3 border border-dashed border-default rounded">
          {tr('workbench.checks.empty')}
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {(runs ?? []).map((r) => {
          const failed = r.conclusion === 'failure'
          return (
            <li
              key={r.id}
              className="px-3 py-2.5 rounded border border-default bg-surface-1"
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <ConclusionBadge run={r} />
                  <span className="text-sm text-fg-1 truncate">
                    {r.name ?? `Run #${r.runNumber}`}
                  </span>
                </div>
                <span dir="ltr" className="text-[11px] text-fg-3 shrink-0 font-mono">
                  #{r.runNumber}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-fg-3 flex-wrap">
                <span dir="ltr">{r.headBranch ?? '?'}</span>
                <span>ֲ·</span>
                <span dir="ltr">{r.event}</span>
                <span>ֲ·</span>
                <span dir="ltr">{timeAgo(r.updatedAt)}</span>
              </div>
              <div className="flex items-center gap-1.5 mt-2">
                <button
                  onClick={() => rerun(r.id, false)}
                  disabled={busyRunId === r.id}
                  className="px-2 py-0.5 text-[11px] rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1 disabled:opacity-40"
                >
                  {busyRunId === r.id
                    ? 'ג€¦'
                    : tr('workbench.checks.rerunAll')}
                </button>
                {failed && (
                  <button
                    onClick={() => rerun(r.id, true)}
                    disabled={busyRunId === r.id}
                    className="px-2 py-0.5 text-[11px] rounded border border-default bg-surface-2 hover:bg-surface-3 text-fg-1 disabled:opacity-40"
                  >
                    {tr('workbench.checks.rerunFailed')}
                  </button>
                )}
                <button
                  onClick={() => openUrl(r.htmlUrl)}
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
