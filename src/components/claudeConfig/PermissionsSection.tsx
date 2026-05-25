// Permissions editor for the active account's settings.json.
//
// Three lists (allow / deny / ask) plus a small "Advanced" block for
// `defaultMode`, `disableBypassPermissionsMode`, `disableAutoMode`,
// and `additionalDirectories`. Field set verified 2026-05-25 against
// the schemastore.org schema — see the plan §3.1.
//
// Save model: dirty state is local; the user explicitly clicks Save.
// On save we call `glyph_claude_config_save_permissions` which
// read-modify-writes only the `permissions` slice (other settings.json
// keys survive untouched — see settings.rs::splice_preserves_unknown_fields
// for the test that locks this in).
//
// No validation of rule strings: the CLI owns rule grammar. We
// round-trip whatever the user typed, verbatim.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useTranslation } from 'react-i18next'

interface PermissionsViewShape {
  allow: string[]
  deny: string[]
  ask: string[]
  defaultMode?: string
  disableBypassPermissionsMode?: string
  disableAutoMode?: string
  additionalDirectories: string[]
}

interface SnapshotShape {
  permissions: PermissionsViewShape
  apiKeyHelperPath: string | null
  fileExists: boolean
  absolutePath: string
}

const EMPTY: PermissionsViewShape = {
  allow: [],
  deny: [],
  ask: [],
  additionalDirectories: [],
}

type RuleList = 'allow' | 'deny' | 'ask'

const RULE_LISTS: ReadonlyArray<RuleList> = ['allow', 'deny', 'ask']

// Schema-verified set of `defaultMode` values, plus empty for "use
// claude's built-in default". The CLI may grow this list; we don't
// freeze, we render what we know and let the raw save accept extras
// from a hand-edited file.
const DEFAULT_MODES: ReadonlyArray<string> = [
  '',
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'bypassPermissions',
  'delegate',
  'dontAsk',
]

interface Props {
  accountId: string
}

export function PermissionsSection({ accountId }: Props) {
  const { t } = useTranslation('settings')
  const [view, setView] = useState<PermissionsViewShape>(EMPTY)
  const [original, setOriginal] = useState<PermissionsViewShape>(EMPTY)
  const [snapshot, setSnapshot] = useState<SnapshotShape | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    console.info('[glyph claude-config permissions] load', { accountId })
    setLoading(true)
    setError(null)
    try {
      const snap = await invoke<SnapshotShape>('glyph_claude_config_load', {
        accountId,
      })
      console.info('[glyph claude-config permissions] loaded', {
        accountId,
        allow: snap.permissions.allow.length,
        deny: snap.permissions.deny.length,
        ask: snap.permissions.ask.length,
        defaultMode: snap.permissions.defaultMode ?? '',
        fileExists: snap.fileExists,
      })
      setSnapshot(snap)
      setView(snap.permissions ?? EMPTY)
      setOriginal(snap.permissions ?? EMPTY)
    } catch (e) {
      console.warn('[glyph claude-config permissions] load error', String(e))
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    void load()
  }, [load])

  const dirty = useMemo(
    () => JSON.stringify(view) !== JSON.stringify(original),
    [view, original]
  )

  const save = useCallback(async () => {
    console.info('[glyph claude-config permissions] save begin', {
      accountId,
      allow: view.allow.length,
      deny: view.deny.length,
      ask: view.ask.length,
      defaultMode: view.defaultMode ?? '',
    })
    setSaving(true)
    setError(null)
    try {
      // Normalize: trim whitespace; empty strings get dropped. Strings
      // are otherwise verbatim — no normalization of rule grammar.
      const normalize = (xs: string[]) =>
        xs.map((s) => s.trim()).filter((s) => s.length > 0)
      const payload: PermissionsViewShape = {
        allow: normalize(view.allow),
        deny: normalize(view.deny),
        ask: normalize(view.ask),
        defaultMode: view.defaultMode || undefined,
        disableBypassPermissionsMode: view.disableBypassPermissionsMode || undefined,
        disableAutoMode: view.disableAutoMode || undefined,
        additionalDirectories: normalize(view.additionalDirectories),
      }
      await invoke('glyph_claude_config_save_permissions', {
        accountId,
        permissions: payload,
      })
      console.info('[glyph claude-config permissions] save ok', { accountId })
      setOriginal(payload)
      setView(payload)
      // Reload the snapshot so file_exists flips from false to true
      // after the first save.
      await load()
    } catch (e) {
      console.warn('[glyph claude-config permissions] save error', String(e))
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }, [accountId, view, load])

  const revert = useCallback(() => {
    console.info('[glyph claude-config permissions] revert', { accountId })
    setView(original)
  }, [accountId, original])

  const addRule = useCallback((list: RuleList) => {
    console.info('[glyph claude-config permissions] add rule', { list })
    setView((v) => ({ ...v, [list]: [...v[list], ''] }))
  }, [])

  const removeRule = useCallback((list: RuleList, index: number) => {
    console.info('[glyph claude-config permissions] remove rule', { list, index })
    setView((v) => ({
      ...v,
      [list]: v[list].filter((_, i) => i !== index),
    }))
  }, [])

  const updateRule = useCallback((list: RuleList, index: number, value: string) => {
    setView((v) => ({
      ...v,
      [list]: v[list].map((r, i) => (i === index ? value : r)),
    }))
  }, [])

  if (loading) {
    return <p className="text-sm text-fg-2">{t('common.loading')}</p>
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-md border border-strong bg-surface-0 p-3 text-sm text-fg-1">
          <p className="font-medium">{t('claudeConfigSection.permissions.errorTitle')}</p>
          <pre className="mt-2 whitespace-pre-wrap text-xs text-fg-2">{error}</pre>
        </div>
      )}

      {snapshot && !snapshot.fileExists && (
        <p className="text-xs text-fg-3">
          {t('claudeConfigSection.permissions.fileWillBeCreated')}
        </p>
      )}

      {RULE_LISTS.map((list) => (
        <div
          key={list}
          className="rounded-lg border border-default bg-surface-0 p-4"
        >
          <header className="mb-3">
            <h3 className="text-sm font-semibold text-fg-1">
              {t(`claudeConfigSection.permissions.list.${list}.label`)}
            </h3>
            <p className="text-xs text-fg-2 mt-0.5">
              {t(`claudeConfigSection.permissions.list.${list}.hint`)}
            </p>
          </header>

          {view[list].length === 0 ? (
            <p className="text-xs text-fg-3 italic mb-2">
              {t('claudeConfigSection.permissions.emptyList')}
            </p>
          ) : (
            <ul className="space-y-1.5 mb-2">
              {view[list].map((rule, index) => (
                <li key={index} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={rule}
                    onChange={(e) => updateRule(list, index, e.target.value)}
                    placeholder={t('claudeConfigSection.permissions.rulePlaceholder')}
                    className="flex-1 min-w-0 rounded-md border border-strong bg-surface-0 px-2.5 py-1 text-sm font-mono focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => removeRule(list, index)}
                    aria-label={t('claudeConfigSection.permissions.removeRuleAria')}
                    className="shrink-0 w-7 h-7 rounded-md text-fg-2 hover:text-fg-1 hover:bg-surface-2 flex items-center justify-center text-sm"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button
            type="button"
            onClick={() => addRule(list)}
            className="text-xs text-fg-1 px-2 py-1 rounded-md border border-default hover:bg-surface-1"
          >
            {t('claudeConfigSection.permissions.addRule')}
          </button>
        </div>
      ))}

      {/* Advanced block: defaultMode + the two disable toggles +
       *  additionalDirectories. Folded into a single card to keep the
       *  visual weight below the three rule lists. */}
      <div className="rounded-lg border border-default bg-surface-0 p-4 space-y-4">
        <header>
          <h3 className="text-sm font-semibold text-fg-1">
            {t('claudeConfigSection.permissions.advancedTitle')}
          </h3>
        </header>

        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-sm text-fg-1" htmlFor="perm-default-mode">
            {t('claudeConfigSection.permissions.defaultMode')}
          </label>
          <select
            id="perm-default-mode"
            value={view.defaultMode ?? ''}
            onChange={(e) => setView((v) => ({ ...v, defaultMode: e.target.value }))}
            className="rounded-md border border-strong bg-surface-0 px-2.5 py-1 text-sm focus:outline-none"
          >
            {DEFAULT_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {mode === ''
                  ? t('claudeConfigSection.permissions.defaultModeUnset')
                  : mode}
              </option>
            ))}
          </select>
        </div>

        <label className="flex items-start gap-2 text-sm text-fg-1">
          <input
            type="checkbox"
            checked={view.disableBypassPermissionsMode === 'disable'}
            onChange={(e) =>
              setView((v) => ({
                ...v,
                disableBypassPermissionsMode: e.target.checked ? 'disable' : undefined,
              }))
            }
            className="mt-0.5"
          />
          <span>
            <span className="font-medium">
              {t('claudeConfigSection.permissions.disableBypass')}
            </span>
            <br />
            <span className="text-xs text-fg-2">
              {t('claudeConfigSection.permissions.disableBypassHint')}
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm text-fg-1">
          <input
            type="checkbox"
            checked={view.disableAutoMode === 'disable'}
            onChange={(e) =>
              setView((v) => ({
                ...v,
                disableAutoMode: e.target.checked ? 'disable' : undefined,
              }))
            }
            className="mt-0.5"
          />
          <span>
            <span className="font-medium">
              {t('claudeConfigSection.permissions.disableAuto')}
            </span>
            <br />
            <span className="text-xs text-fg-2">
              {t('claudeConfigSection.permissions.disableAutoHint')}
            </span>
          </span>
        </label>

        <div>
          <h4 className="text-sm font-medium text-fg-1 mb-1">
            {t('claudeConfigSection.permissions.additionalDirsTitle')}
          </h4>
          <p className="text-xs text-fg-2 mb-2">
            {t('claudeConfigSection.permissions.additionalDirsHint')}
          </p>
          {view.additionalDirectories.length === 0 ? (
            <p className="text-xs text-fg-3 italic mb-2">
              {t('claudeConfigSection.permissions.emptyList')}
            </p>
          ) : (
            <ul className="space-y-1.5 mb-2">
              {view.additionalDirectories.map((dir, index) => (
                <li key={index} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={dir}
                    onChange={(e) =>
                      setView((v) => ({
                        ...v,
                        additionalDirectories: v.additionalDirectories.map((d, i) =>
                          i === index ? e.target.value : d
                        ),
                      }))
                    }
                    placeholder={t('claudeConfigSection.permissions.dirPlaceholder')}
                    className="flex-1 min-w-0 rounded-md border border-strong bg-surface-0 px-2.5 py-1 text-sm font-mono focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setView((v) => ({
                        ...v,
                        additionalDirectories: v.additionalDirectories.filter(
                          (_, i) => i !== index
                        ),
                      }))
                    }
                    aria-label={t('claudeConfigSection.permissions.removeRuleAria')}
                    className="shrink-0 w-7 h-7 rounded-md text-fg-2 hover:text-fg-1 hover:bg-surface-2 flex items-center justify-center text-sm"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() =>
              setView((v) => ({
                ...v,
                additionalDirectories: [...v.additionalDirectories, ''],
              }))
            }
            className="text-xs text-fg-1 px-2 py-1 rounded-md border border-default hover:bg-surface-1"
          >
            {t('claudeConfigSection.permissions.addDir')}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={!dirty || saving}
          className="px-3 py-1.5 rounded-md text-sm font-medium text-bg-0 disabled:opacity-50"
          style={{ background: 'var(--glyph-accent)' }}
        >
          {saving ? t('common.loading') : t('common.save')}
        </button>
        <button
          type="button"
          onClick={revert}
          disabled={!dirty || saving}
          className="px-3 py-1.5 rounded-md text-sm border border-default hover:bg-surface-1 disabled:opacity-50"
        >
          {t('claudeConfigSection.revert')}
        </button>
        {snapshot && (
          <span className="text-xs text-fg-3 ms-auto truncate" title={snapshot.absolutePath}>
            {snapshot.absolutePath}
          </span>
        )}
      </div>
    </div>
  )
}
