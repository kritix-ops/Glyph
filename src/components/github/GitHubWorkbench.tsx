// GitHub workbench - right-side slide-over panel for the session's
// bound repo. Tabs: PRs, Issues, Checks, Notifications.
//
// The shell owns tab state and the close affordance; each tab is its
// own component that loads its own data via Tauri commands. Tabs
// stay mounted across switches so background polls keep ticking
// without restart cost.
//
// _plans/2026-05-23-github-management.md Phase E.

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { GitHubBinding } from '../../App'
import { WorkbenchPullRequests } from './WorkbenchPullRequests'
import { WorkbenchIssues } from './WorkbenchIssues'
import { WorkbenchChecks } from './WorkbenchChecks'
import { WorkbenchNotifications } from './WorkbenchNotifications'

type WorkbenchTab = 'pulls' | 'issues' | 'checks' | 'notifications'

interface Props {
  binding: GitHubBinding
  onClose: () => void
}

// Split "owner/repo" into ["owner", "repo"]. The binding's
// repoNameWithOwner always has this shape (validated server-side
// during the clone flow).
function splitOwnerRepo(nameWithOwner: string): { owner: string; repo: string } {
  const [owner, repo] = nameWithOwner.split('/')
  return { owner: owner ?? '', repo: repo ?? '' }
}

export function GitHubWorkbench({ binding, onClose }: Props) {
  const { t: tr } = useTranslation('github')
  const [tab, setTab] = useState<WorkbenchTab>('pulls')
  const [width] = useState<number>(560)
  const { owner, repo } = splitOwnerRepo(binding.repoNameWithOwner)

  console.info('[glyph github workbench] rendered', {
    tab,
    repo: binding.repoNameWithOwner,
  })

  useEffect(() => {
    console.info('[glyph github workbench] mounted', {
      repo: binding.repoNameWithOwner,
    })
    return () => {
      console.info('[glyph github workbench] unmounted')
    }
  }, [binding.repoNameWithOwner])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const tabs: Array<{ id: WorkbenchTab; label: string }> = [
    { id: 'pulls', label: tr('workbench.tabs.pulls') },
    { id: 'issues', label: tr('workbench.tabs.issues') },
    { id: 'checks', label: tr('workbench.tabs.checks') },
    { id: 'notifications', label: tr('workbench.tabs.notifications') },
  ]

  const switchTab = useCallback((next: WorkbenchTab) => {
    console.info('[glyph github workbench] tab switch', { next })
    setTab(next)
  }, [])

  return (
    <>
      {/* Click-outside backdrop. Translucent rather than opaque because
       *  the user often wants to see the chat that triggered the
       *  workbench (e.g. Claude opened a PR; user wants to merge it
       *  while still glancing at the conversation). */}
      <div
        className="fixed inset-0 z-40 bg-black/20"
        onClick={onClose}
      />
      <aside
        dir="rtl"
        style={{ width: `${width}px` }}
        className="fixed top-0 right-0 bottom-0 z-50 bg-surface-0 border-l border-default shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-5 py-3 border-b border-default flex flex-col gap-1 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-fg-1">
              {tr('workbench.title')}
            </h2>
            <button
              onClick={onClose}
              className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
              aria-label={tr('workbench.closeAria')}
            >
              ֳ—
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs text-fg-2">
            <span dir="ltr" className="font-mono truncate">
              {binding.repoNameWithOwner}
            </span>
            <span className="text-fg-3">ֲ·</span>
            <span dir="ltr" className="font-mono truncate">
              {binding.accountLogin}
            </span>
            {binding.host !== 'github.com' && (
              <>
                <span className="text-fg-3">ֲ·</span>
                <span dir="ltr" className="font-mono text-fg-3 truncate">
                  {binding.host}
                </span>
              </>
            )}
          </div>
        </header>

        <nav className="px-2 pt-2 border-b border-default shrink-0">
          <div className="flex gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => switchTab(t.id)}
                className={`px-3 py-1.5 text-xs rounded-t border-b-2 transition-colors ${
                  tab === t.id
                    ? 'border-accent text-fg-1 bg-surface-1'
                    : 'border-transparent text-fg-3 hover:text-fg-1'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </nav>

        <div className="flex-1 overflow-y-auto">
          {tab === 'pulls' && (
            <WorkbenchPullRequests
              binding={binding}
              owner={owner}
              repo={repo}
            />
          )}
          {tab === 'issues' && (
            <WorkbenchIssues binding={binding} owner={owner} repo={repo} />
          )}
          {tab === 'checks' && (
            <WorkbenchChecks
              binding={binding}
              owner={owner}
              repo={repo}
            />
          )}
          {tab === 'notifications' && (
            <WorkbenchNotifications binding={binding} />
          )}
        </div>
      </aside>
    </>
  )
}
