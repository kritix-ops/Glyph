// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Owns the accounts.json mirror that drives the per-tab indicator
// dot, the window-chrome account switcher chip, the per-empty-tab
// pill, and the bell-icon Account modal.
//
// Single source of truth for "what does this window know about the
// configured Claude accounts." Loads once on mount via
// glyph_list_accounts and refreshes on the backend-emitted
// `glyph:accounts-changed` event (fired after add / remove / recolor
// / set-default / set-window-account).
//
// The `setAccountsFile` exit is still surfaced because the cross-
// account resume flow writes an optimistic update before the
// backend fans out the change event (see App.tsx — the resume
// "Switch and resume" branch in the crossAccountResume modal).

import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'

// Account shape kept in sync with AccountModalAccount in App.tsx
// (which aliases to this type). lastKnown is required so the modal
// can render the email / org / subscription / authMethod cells
// without a null-guard around the parent object — the inner fields
// stay optional because a freshly-added account hasn't been probed
// yet.
export interface Account {
  id: string
  label: string
  color: string
  lastKnown: {
    email?: string | null
    org?: string | null
    subscription?: string | null
    authMethod?: string | null
    loggedIn?: boolean | null
  }
}

export interface AccountsFile {
  accounts: Account[]
  defaultAccountId: string | null
  perWindowAccount: Record<string, string>
}

export interface AccountSyncResult {
  accountsFile: AccountsFile | null
  setAccountsFile: React.Dispatch<React.SetStateAction<AccountsFile | null>>
  accountColorById: Record<string, string>
  currentWindowLabel: string
  currentWindowAccountId: string | null
}

export function useAccountSync(): AccountSyncResult {
  // Phase 0.5 PR4: full accounts.json shape held at App level so the
  // per-tab indicator (chunk 2), window-chrome switcher (chunk 3), and
  // per-empty-tab pill (chunk 4) all consume the same source of truth.
  // Loaded once on mount via glyph_list_accounts and refreshed when the
  // Settings > Accounts pane emits glyph:accounts-changed (after
  // add/remove/recolor/set-default/set-window-account).
  const [accountsFile, setAccountsFile] = useState<AccountsFile | null>(null)
  const accountColorById = useMemo(() => {
    const m: Record<string, string> = {}
    if (accountsFile) for (const a of accountsFile.accounts) m[a.id] = a.color
    return m
  }, [accountsFile])
  // Which account this window has bound as its default (for new-tab
  // inheritance + the window-chrome switcher chip). Derived in render
  // from accountsFile + the current window's label; the actual mutator
  // is glyph_set_window_account, called from the switcher.
  const currentWindowLabel = useMemo(() => getCurrentWebviewWindow().label, [])
  const currentWindowAccountId = useMemo(() => {
    if (!accountsFile) return null
    return (
      accountsFile.perWindowAccount[currentWindowLabel] ??
      accountsFile.defaultAccountId ??
      null
    )
  }, [accountsFile, currentWindowLabel])
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const f = await invoke<AccountsFile | null>('glyph_list_accounts')
        if (cancelled || !f) return
        setAccountsFile(f)
        console.info('[glyph account] accounts loaded', {
          count: f.accounts.length,
          windowDefault:
            f.perWindowAccount[currentWindowLabel] ?? f.defaultAccountId,
        })
      } catch (e) {
        console.warn('[glyph account] accounts load failed', e)
      }
    }
    void load()
    let un: UnlistenFn | null = null
    void listen<unknown>('glyph:accounts-changed', () => {
      void load()
    }).then((u) => {
      if (cancelled) u()
      else un = u
    })
    return () => {
      cancelled = true
      un?.()
    }
  }, [currentWindowLabel])

  return {
    accountsFile,
    setAccountsFile,
    accountColorById,
    currentWindowLabel,
    currentWindowAccountId,
  }
}
