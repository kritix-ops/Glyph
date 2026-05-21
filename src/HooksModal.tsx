// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Read-mostly /hooks settings inspector. Loads
// ~/.claude/settings.json on mount, groups configured events by
// name with their matchers + commands, and surfaces an
// "Edit JSON" button that pipes back into the host (App opens
// the file in the code viewer / settings editor).
//
// Pure component move: the only outside dependency is the
// invoke('read_file', ...) Tauri call and the host callback for
// the edit-JSON button.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { invoke } from '@tauri-apps/api/core'

interface HooksModalProps {
  claudeHome: string
  onOpenSettings: (path: string) => void
  onClose: () => void
}

interface HookHandler {
  type?: string
  command?: string
  prompt?: string
}
interface HookMatcher {
  matcher?: string
  hooks?: HookHandler[]
}
type HooksMap = Record<string, HookMatcher[] | undefined>

export function HooksModal({ claudeHome, onOpenSettings, onClose }: HooksModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph hooks] HooksModal rendered', { claudeHome })
  const sep = claudeHome.includes('\\') ? '\\' : '/'
  const settingsPath = `${claudeHome}${sep}settings.json`
  const [hooks, setHooks] = useState<HooksMap | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {

    console.info('[glyph hooks] modal mounted - reading settings.json')
    let cancelled = false
    ;(async () => {
      try {

        console.info('[glyph backend] invoke read_file (for /hooks)', { path: settingsPath })
        const raw = await invoke<string>('read_file', { path: settingsPath })
        const parsed = JSON.parse(raw) as { hooks?: HooksMap }

        console.info('[glyph hooks] settings parsed', {
          eventCount: Object.keys(parsed.hooks ?? {}).length,
        })
        if (cancelled) return
        setHooks(parsed.hooks ?? {})
      } catch (e) {

        console.error('[glyph hooks] read_file or parse failed:', e)
        if (cancelled) return
        setLoadError(String(e))
      }
    })()
    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return
      if (ev.key === 'Escape') {
        ev.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)

      console.info('[glyph hooks] modal unmounted')
    }
  }, [settingsPath, onClose])

  // Group events into "configured" (has hooks) and "empty/missing" - we
  // only render the configured group by default to keep the modal short.
  // A toggle could show all 30+ supported events but most users only care
  // about what's actually firing.
  const configured: Array<[string, HookMatcher[]]> = hooks
    ? Object.entries(hooks)
        .filter(([, v]) => Array.isArray(v) && v.length > 0)
        .map(([k, v]) => [k, v as HookMatcher[]])
    : []

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('hooks.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('hooks.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {loadError && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap">
              {loadError}
            </div>
          )}
          {hooks == null && !loadError && (
            <div className="text-sm text-fg-2">{tr('hooks.loading')}</div>
          )}
          {hooks != null && configured.length === 0 && (
            <div className="text-sm text-fg-2">
              <p>{tr('hooks.emptyHeader')}
                <span dir="ltr" className="font-mono text-xs">
                  {settingsPath}
                </span>
                .
              </p>
              <p className="mt-2 text-xs">
                {tr('hooks.emptyBody')}{' '}
                <code dir="ltr">hooks</code> {tr('hooks.emptyBodyAfter')}
              </p>
              <pre dir="ltr" className="text-[11px] font-mono bg-surface-1 border border-default rounded p-2 mt-2 overflow-x-auto">
{`"hooks": {
  "PostToolUse": [{
    "matcher": "Edit",
    "hooks": [{ "type": "command", "command": "npm run lint" }]
  }]
}`}
              </pre>
            </div>
          )}
          {configured.length > 0 && (
            <div className="text-sm space-y-3">
              {configured.map(([event, matchers]) => (
                <section key={event}>
                  <h3 className="text-xs font-semibold text-fg-1 uppercase tracking-wide mb-1" dir="ltr">
                    {event}{' '}
                    <span className="text-fg-3 normal-case font-normal">
                      ({matchers.length} {matchers.length === 1 ? 'matcher' : 'matchers'})
                    </span>
                  </h3>
                  <div className="border border-default rounded">
                    {matchers.map((m, i) => (
                      <div
                        key={i}
                        className="px-3 py-2 border-b border-default last:border-b-0"
                      >
                        <div className="flex items-baseline gap-2">
                          <span className="text-[11px] text-fg-2 shrink-0">matcher:</span>
                          <span
                            dir="ltr"
                            className="font-mono text-xs text-fg-1 truncate"
                          >
                            {m.matcher ?? '*'}
                          </span>
                        </div>
                        <div className="text-[11px] text-fg-2 mt-1" dir="ltr">
                          {(m.hooks ?? []).map((h, j) => (
                            <div key={j} className="truncate">
                              <span className="text-fg-3">{h.type ?? 'command'}:</span>{' '}
                              <span className="font-mono text-fg-1">
                                {h.command ?? h.prompt ?? '(no body)'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
        <div className="px-6 py-2 border-t border-default bg-surface-1 flex items-center justify-between">
          <span className="text-[11px] text-fg-2" dir="ltr">
            {settingsPath}
          </span>
          <button
            type="button"
            onClick={() => {

              console.info('[glyph hooks] opening settings.json for raw edit')
              onOpenSettings(settingsPath)
            }}
            className="text-xs px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700"
          >
            {tr('hooks.editJson')}
          </button>
        </div>
      </div>
    </div>
  )
}
