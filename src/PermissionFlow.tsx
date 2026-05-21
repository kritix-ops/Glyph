// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Bypass-permissions confirm modal — typed-confirmation gate that
// blocks the user before flipping a session into the
// `bypassPermissions` mode that grants Claude carte blanche over
// the user's disk (rule 13: high-blast-radius). The matching
// state machine lives in src/usePermission.ts so this stays a
// pure render component (Fast Refresh requires component files
// to export ONLY components).

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface BypassConfirmModalProps {
  onConfirm: () => void
  onCancel: () => void
}

export function BypassConfirmModal({ onConfirm, onCancel }: BypassConfirmModalProps) {
  const { t: tr } = useTranslation('modals')
  const [text, setText] = useState('')
  const required = 'ENABLE BYPASS'
  const matches = text === required

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Enter' && matches) onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [matches, onCancel, onConfirm])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        dir="rtl"
        className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border-2 border-red-500 overflow-hidden"
      >
        <div className="bg-red-50 px-6 py-4 border-b border-red-200">
          <h2 className="text-lg font-semibold text-red-700 flex items-center gap-2">
            <span>⚠️</span>
            <span>{tr('bypass.title')}</span>
          </h2>
        </div>
        <div className="px-6 py-4 space-y-3 text-sm text-fg-1">
          <p>
            {tr('bypass.body1')}
          </p>
          <p>{tr('bypass.body2')}</p>
          <div
            dir="ltr"
            className="font-mono bg-fg-1 text-surface-0 px-3 py-2 rounded text-center font-semibold tracking-wider"
          >
            {required}
          </div>
          <input
            type="text"
            dir="ltr"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border-2 border-strong px-3 py-2 font-mono focus:border-red-500 focus:outline-none"
            placeholder={tr('bypass.placeholder')}
            autoFocus
          />
        </div>
        <div className="bg-surface-1 px-6 py-3 flex gap-2 justify-end border-t border-default">
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-fg-1 hover:bg-surface-3"
          >
            {tr('bypass.cancel')}
          </button>
          <button
            onClick={onConfirm}
            disabled={!matches}
            className="px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:bg-border-strong disabled:text-fg-2 disabled:cursor-not-allowed"
          >
            {tr('bypass.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
