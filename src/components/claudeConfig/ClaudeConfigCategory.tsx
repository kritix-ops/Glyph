// Top-level "Claude Code" Settings category. See
// `_plans/2026-05-25-claude-code-config-ui.md`.
//
// PR 1 hosts two sub-sections (Permissions, API Key Helper) backed by
// the per-account `accounts/<uuid>/settings.json` that Glyph passes to
// `claude --settings <path>` on every spawn. PR 2 adds Hooks; PR 3
// adds Skills + Agents.
//
// Architecture (matches GitHubAccountsSection's self-contained pattern):
//   • This component owns the account picker state (shared by every
//     per-account sub-section).
//   • Each sub-section owns its own load/save lifecycle via Tauri
//     commands. No prop wiring from SettingsView's app-level state.
//   • Empty state when no accounts exist routes the user to the
//     Accounts category — Permissions / apiKeyHelper / Hooks need a
//     real account to write to.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useTranslation } from 'react-i18next'

import { PermissionsSection } from './PermissionsSection'
import { ApiKeyHelperSection } from './ApiKeyHelperSection'

// Mirror of Rust's `Account` after snake_case -> camelCase. Same shape
// the Accounts section uses (we don't import to keep this component
// self-contained — see GitHubAccountsSection's GhAccountRow comment).
interface AccountRow {
  id: string
  label: string
  color: string
}

interface AccountsFileShape {
  schemaVersion: number
  accounts: AccountRow[]
  defaultAccountId: string | null
}

type SubTab = 'permissions' | 'apiKeyHelper'

const SUB_TABS: ReadonlyArray<SubTab> = ['permissions', 'apiKeyHelper']

export function ClaudeConfigCategory() {
  const { t } = useTranslation('settings')
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<SubTab>('permissions')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refreshAccounts = useCallback(async () => {
    console.info('[glyph claude-config category] refresh accounts')
    setError(null)
    try {
      const file = await invoke<AccountsFileShape>('glyph_list_accounts')
      console.info('[glyph claude-config category] accounts loaded', {
        count: file.accounts.length,
        default: file.defaultAccountId,
      })
      setAccounts(file.accounts)
      // Pick the previously-selected account if still present, else
      // the default, else the first. Stays stable across reloads.
      setActiveAccountId((prev) => {
        if (prev && file.accounts.some((a) => a.id === prev)) return prev
        if (
          file.defaultAccountId &&
          file.accounts.some((a) => a.id === file.defaultAccountId)
        ) {
          return file.defaultAccountId
        }
        return file.accounts[0]?.id ?? null
      })
    } catch (e) {
      console.warn('[glyph claude-config category] accounts load error', String(e))
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshAccounts()
  }, [refreshAccounts])

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) ?? null,
    [accounts, activeAccountId]
  )

  return (
    <section aria-labelledby="settings-claude-config-heading">
      <header className="mb-5">
        <h2
          id="settings-claude-config-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('claudeConfigSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('claudeConfigSection.subtitle')}
        </p>
      </header>

      {/* Sub-tab strip. Plain buttons, no router — each tab swaps the
       *  body below. Keeps the URL / hash off the floor for a settings
       *  panel. */}
      <div
        role="tablist"
        aria-label={t('claudeConfigSection.tabsAria')}
        className="flex gap-1 mb-4 border-b border-default"
      >
        {SUB_TABS.map((tab) => {
          const isActive = tab === activeTab
          return (
            <button
              key={tab}
              role="tab"
              aria-selected={isActive}
              onClick={() => {
                console.info('[glyph claude-config category] tab', {
                  from: activeTab,
                  to: tab,
                })
                setActiveTab(tab)
              }}
              className={
                'px-3 py-1.5 text-sm rounded-t-md transition-colors ' +
                (isActive
                  ? 'bg-surface-1 text-fg-1 border-b-2'
                  : 'text-fg-2 hover:text-fg-1 hover:bg-surface-1 border-b-2 border-transparent')
              }
              style={isActive ? { borderColor: 'var(--glyph-accent)' } : undefined}
            >
              {t(`claudeConfigSection.tabs.${tab}`)}
            </button>
          )
        })}
      </div>

      {/* Account picker. Drives the per-account body below. Both PR-1
       *  sub-sections share the same picker; PR 3's Skills/Agents will
       *  bypass it because they're user-level. */}
      {loading ? (
        <p className="text-sm text-fg-2">{t('common.loading')}</p>
      ) : error ? (
        <div className="rounded-md border border-strong bg-surface-0 p-3 text-sm text-fg-1">
          <p className="font-medium">{t('claudeConfigSection.accountsError')}</p>
          <pre className="mt-2 whitespace-pre-wrap text-xs text-fg-2">{error}</pre>
        </div>
      ) : accounts.length === 0 ? (
        <div className="rounded-md border border-default bg-surface-0 p-4 text-sm text-fg-1">
          <p className="font-medium mb-1">
            {t('claudeConfigSection.noAccountsTitle')}
          </p>
          <p className="text-fg-2">
            {t('claudeConfigSection.noAccountsBody')}
          </p>
        </div>
      ) : (
        <>
          <div className="mb-4 flex items-center gap-2 flex-wrap">
            <label className="text-sm text-fg-2" htmlFor="claude-config-account">
              {t('claudeConfigSection.accountLabel')}
            </label>
            <select
              id="claude-config-account"
              value={activeAccountId ?? ''}
              onChange={(e) => {
                console.info('[glyph claude-config category] account changed', {
                  to: e.target.value,
                })
                setActiveAccountId(e.target.value)
              }}
              className="rounded-md border border-strong bg-surface-0 px-2.5 py-1.5 text-sm focus:outline-none"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label || a.id.slice(0, 8)}
                </option>
              ))}
            </select>
            <span className="text-xs text-fg-3">
              {t('claudeConfigSection.accountScopeHint')}
            </span>
          </div>

          {activeAccount && activeTab === 'permissions' && (
            <PermissionsSection accountId={activeAccount.id} />
          )}
          {activeAccount && activeTab === 'apiKeyHelper' && (
            <ApiKeyHelperSection accountId={activeAccount.id} />
          )}
        </>
      )}
    </section>
  )
}
