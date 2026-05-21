// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Owns the bypass-permissions confirmation state machine:
//   - `bypassConfirmFor`: the session uid waiting on confirm, or
//     null when no prompt is pending
//   - `handlePermissionChange`: the Toolbar's mode-picker handler;
//     gates "bypassPermissions" behind the confirm flow, every
//     other mode applies directly
//   - `handleConfirmBypass` / `handleCancelBypass`: the modal's
//     two exits
//
// Sibling to BypassConfirmModal in src/PermissionFlow.tsx (split
// across two files because Fast Refresh requires component files
// to export only components).
//
// Why dedicate a hook to one flag: bypassPermissions is the single
// permission mode that grants Claude carte blanche over the user's
// disk. Centralizing the confirm flow keeps that gate visible and
// auditable instead of buried in App's surface (rule 13).

import { useCallback, useState } from 'react'
import type { PermissionMode, Session } from './App'

export interface UsePermissionParams {
  active: Session | undefined
  setSessions: React.Dispatch<React.SetStateAction<Session[]>>
}

export interface PermissionState {
  bypassConfirmFor: string | null
  handlePermissionChange: (value: PermissionMode) => void
  handleConfirmBypass: () => void
  handleCancelBypass: () => void
}

export function usePermission(params: UsePermissionParams): PermissionState {
  const { active, setSessions } = params

  // The session uid waiting on the bypass-confirm gate, or null when
  // no prompt is pending. Set when the toolbar picker lands on
  // "Bypass permissions"; cleared on confirm or cancel.
  const [bypassConfirmFor, setBypassConfirmFor] = useState<string | null>(null)

  const handlePermissionChange = useCallback(
    (value: PermissionMode) => {
      if (!active) return
      if (value === 'bypassPermissions' && active.permissionMode !== 'bypassPermissions') {
        setBypassConfirmFor(active.uid)
        return
      }
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, permissionMode: value } : s))
      )
    },
    [active, setSessions]
  )

  const handleConfirmBypass = useCallback(() => {
    if (!bypassConfirmFor) return
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === bypassConfirmFor ? { ...s, permissionMode: 'bypassPermissions' } : s
      )
    )
    setBypassConfirmFor(null)
  }, [bypassConfirmFor, setSessions])

  const handleCancelBypass = useCallback(() => {
    setBypassConfirmFor(null)
  }, [])

  return {
    bypassConfirmFor,
    handlePermissionChange,
    handleConfirmBypass,
    handleCancelBypass,
  }
}
