// apiKeyHelper editor for the active account's settings.json.
//
// One path field, one "Run it now" diagnostic. The script's stdout is
// masked by default in the UI (press-and-hold to reveal). The actual
// plaintext crosses the IPC boundary — see api_key_helper.rs's security
// note for why this is fine in v1: the renderer is already trusted, and
// stronger isolation can land later if the threat model changes.
//
// Cross-references `_plans/2026-05-24-secrets-vault.md`: that plan owns
// where secrets *live*. This section just exposes the path to whatever
// helper script the user already has.

import { useCallback, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { useTranslation } from 'react-i18next'

interface SnapshotShape {
  permissions: unknown
  apiKeyHelperPath: string | null
  fileExists: boolean
  absolutePath: string
}

interface HelperRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  tookMs: number
  timedOut: boolean
}

interface Props {
  accountId: string
}

export function ApiKeyHelperSection({ accountId }: Props) {
  const { t } = useTranslation('settings')
  const [original, setOriginal] = useState<string>('')
  const [path, setPath] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<HelperRunResult | null>(null)
  // Press-and-hold reveal. Pointer-up / blur / leave clears it so
  // releasing the button hides the value again. Treat as a UX toggle,
  // not a security boundary (see file header).
  const [revealing, setRevealing] = useState(false)

  const load = useCallback(async () => {
    console.info('[glyph claude-config helper] load', { accountId })
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const snap = await invoke<SnapshotShape>('glyph_claude_config_load', {
        accountId,
      })
      const p = snap.apiKeyHelperPath ?? ''
      console.info('[glyph claude-config helper] loaded', {
        accountId,
        hasPath: p.length > 0,
      })
      setOriginal(p)
      setPath(p)
    } catch (e) {
      console.warn('[glyph claude-config helper] load error', String(e))
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    void load()
  }, [load])

  const dirty = path.trim() !== original.trim()

  const save = useCallback(async () => {
    const trimmed = path.trim()
    console.info('[glyph claude-config helper] save', {
      accountId,
      clearing: trimmed.length === 0,
    })
    setSaving(true)
    setError(null)
    try {
      await invoke('glyph_claude_config_save_api_key_helper', {
        accountId,
        path: trimmed.length === 0 ? null : trimmed,
      })
      console.info('[glyph claude-config helper] save ok', { accountId })
      setOriginal(trimmed)
      setPath(trimmed)
    } catch (e) {
      console.warn('[glyph claude-config helper] save error', String(e))
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }, [accountId, path])

  const browse = useCallback(async () => {
    console.info('[glyph claude-config helper] browse')
    try {
      const selected = await openDialog({
        multiple: false,
        title: t('claudeConfigSection.apiKeyHelper.browseTitle'),
      })
      if (typeof selected === 'string' && selected.length > 0) {
        console.info('[glyph claude-config helper] browse picked', {
          length: selected.length,
        })
        setPath(selected)
      }
    } catch (e) {
      console.warn('[glyph claude-config helper] browse error', String(e))
    }
  }, [t])

  const runHelper = useCallback(async () => {
    console.info('[glyph claude-config helper] run begin', { accountId })
    setRunning(true)
    setError(null)
    setResult(null)
    try {
      const r = await invoke<HelperRunResult>(
        'glyph_claude_config_run_api_key_helper',
        { accountId }
      )
      console.info('[glyph claude-config helper] run done', {
        exitCode: r.exitCode,
        tookMs: r.tookMs,
        timedOut: r.timedOut,
        stdoutBytes: r.stdout.length,
        stderrBytes: r.stderr.length,
      })
      setResult(r)
    } catch (e) {
      console.warn('[glyph claude-config helper] run error', String(e))
      setError(String(e))
    } finally {
      setRunning(false)
    }
  }, [accountId])

  if (loading) {
    return <p className="text-sm text-fg-2">{t('common.loading')}</p>
  }

  const maskedStdout = result
    ? revealing
      ? result.stdout
      : maskSecret(result.stdout)
    : ''

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-md border border-strong bg-surface-0 p-3 text-sm text-fg-1">
          <p className="font-medium">
            {t('claudeConfigSection.apiKeyHelper.errorTitle')}
          </p>
          <pre className="mt-2 whitespace-pre-wrap text-xs text-fg-2">{error}</pre>
        </div>
      )}

      <div className="rounded-lg border border-default bg-surface-0 p-4 space-y-3">
        <header>
          <h3 className="text-sm font-semibold text-fg-1">
            {t('claudeConfigSection.apiKeyHelper.title')}
          </h3>
          <p className="text-xs text-fg-2 mt-0.5">
            {t('claudeConfigSection.apiKeyHelper.hint')}
          </p>
        </header>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={t('claudeConfigSection.apiKeyHelper.placeholder')}
            className="flex-1 min-w-0 rounded-md border border-strong bg-surface-0 px-2.5 py-1.5 text-sm font-mono focus:outline-none"
          />
          <button
            type="button"
            onClick={browse}
            className="shrink-0 px-3 py-1.5 rounded-md text-sm border border-default hover:bg-surface-1"
          >
            {t('claudeConfigSection.apiKeyHelper.browse')}
          </button>
        </div>

        <p className="text-xs text-fg-3">
          {t('claudeConfigSection.apiKeyHelper.emptyMeans')}
        </p>

        <div className="flex items-center gap-2 pt-1">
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
            onClick={() => setPath(original)}
            disabled={!dirty || saving}
            className="px-3 py-1.5 rounded-md text-sm border border-default hover:bg-surface-1 disabled:opacity-50"
          >
            {t('claudeConfigSection.revert')}
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-default bg-surface-0 p-4 space-y-3">
        <header>
          <h3 className="text-sm font-semibold text-fg-1">
            {t('claudeConfigSection.apiKeyHelper.runTitle')}
          </h3>
          <p className="text-xs text-fg-2 mt-0.5">
            {t('claudeConfigSection.apiKeyHelper.runHint')}
          </p>
        </header>

        <button
          type="button"
          onClick={runHelper}
          disabled={running || original.trim().length === 0}
          className="px-3 py-1.5 rounded-md text-sm font-medium border border-default hover:bg-surface-1 disabled:opacity-50"
        >
          {running
            ? t('claudeConfigSection.apiKeyHelper.running')
            : t('claudeConfigSection.apiKeyHelper.runNow')}
        </button>

        {original.trim().length === 0 && (
          <p className="text-xs text-fg-3">
            {t('claudeConfigSection.apiKeyHelper.saveFirst')}
          </p>
        )}

        {result && (
          <div className="text-xs space-y-2 mt-2">
            <div className="flex gap-3 text-fg-2">
              <span>
                {t('claudeConfigSection.apiKeyHelper.exitCode')}:{' '}
                <span className="font-mono text-fg-1">
                  {result.exitCode ?? '—'}
                </span>
              </span>
              <span>
                {t('claudeConfigSection.apiKeyHelper.took')}:{' '}
                <span className="font-mono text-fg-1">{result.tookMs}ms</span>
              </span>
              {result.timedOut && (
                <span className="text-fg-1 font-medium">
                  {t('claudeConfigSection.apiKeyHelper.timedOut')}
                </span>
              )}
            </div>

            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-fg-2 font-medium">
                  {t('claudeConfigSection.apiKeyHelper.stdout')}
                </span>
                {result.stdout.length > 0 && (
                  <button
                    type="button"
                    onMouseDown={() => setRevealing(true)}
                    onMouseUp={() => setRevealing(false)}
                    onMouseLeave={() => setRevealing(false)}
                    onTouchStart={() => setRevealing(true)}
                    onTouchEnd={() => setRevealing(false)}
                    onBlur={() => setRevealing(false)}
                    className="px-2 py-0.5 rounded-md text-xs border border-default hover:bg-surface-1 select-none"
                  >
                    {revealing
                      ? t('claudeConfigSection.apiKeyHelper.revealing')
                      : t('claudeConfigSection.apiKeyHelper.holdToReveal')}
                  </button>
                )}
              </div>
              <pre className="whitespace-pre-wrap break-all font-mono text-fg-1 bg-surface-1 rounded-md p-2 max-h-32 overflow-auto">
                {result.stdout.length === 0
                  ? t('claudeConfigSection.apiKeyHelper.stdoutEmpty')
                  : maskedStdout}
              </pre>
            </div>

            {result.stderr.length > 0 && (
              <div>
                <span className="text-fg-2 font-medium">
                  {t('claudeConfigSection.apiKeyHelper.stderr')}
                </span>
                <pre className="whitespace-pre-wrap break-all font-mono text-fg-1 bg-surface-1 rounded-md p-2 max-h-32 overflow-auto mt-1">
                  {result.stderr}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// Mask a secret-ish string for display: keep the first 4 and last 4
// chars, mask the middle. Returns the full string if it's short
// enough that masking would reveal too much by ratio.
function maskSecret(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) return value
  if (trimmed.length <= 12) {
    return '•'.repeat(Math.max(4, trimmed.length))
  }
  const head = trimmed.slice(0, 4)
  const tail = trimmed.slice(-4)
  const middle = '•'.repeat(Math.min(20, Math.max(8, trimmed.length - 8)))
  return `${head}${middle}${tail}`
}
