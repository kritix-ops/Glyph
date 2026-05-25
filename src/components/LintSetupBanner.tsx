// Lint auto-setup banner.
//
// _plans/2026-05-25-lint-autosetup.md.
//
// When the active session's workspace is a JS/TS project with no
// ESLint installed, post-edit code review tools silently skip — which
// is the worst failure mode because the user thinks the code was
// reviewed when it wasn't. This banner offers a one-click install
// targeted at the user's own package manager and framework.
//
// Lives in the same vertical slot as RateLimitBanner (above the
// composer). RateLimit wins priority — when both could show, the
// parent only mounts one. The banner self-hides when:
//   - the project already has ESLint (config or dep present)
//   - the project isn't a JS project (no package.json)
//   - the user dismissed it for this project (suppressed in store)
//   - the user dismissed it for this session (in-memory only)
//   - the global setting is OFF
//
// Every meaningful step emits a `[lint <step>]` console.info — pair
// with the Rust `[glyph lint]` logs for full-stack debugging
// (rule #14, observability-first).

import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

// ───────────────────────── shapes ─────────────────────────

// Mirrors the camelCase Rust shape from lint_setup::LintState. Kept
// narrow on purpose — only the fields the component actually reads.
export interface LintState {
  hasPackageJson: boolean
  hasConfig: boolean
  hasDep: boolean
  framework: string
  packageManager: string
  suppressed: boolean
  packageManagerConflict: string | null
}

export interface LintPreset {
  id: string
  label: string
  packages: string[]
  configContent: string
}

export interface InstallResult {
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
  command: string
}

interface Props {
  /** Active session's workspace path. Null = no workspace bound. */
  cwd: string | null
  /** Master toggle (Settings → Code review tooling). Default true. */
  enabled: boolean
  /** Show eslint.config.js preview in the confirm panel. Default true. */
  previewConfigBeforeInstall: boolean
  /** Translator passthrough — same signature as RateLimitBanner. */
  t: (key: string, opts?: Record<string, unknown>) => string
  /** Fired after each successful detect — Settings reads this for the
   *  diagnostics row. Parent owns the storage. */
  onDetected?: (cwd: string, state: LintState) => void
}

type Mode =
  | { kind: 'hidden' }
  | { kind: 'offer' }
  | { kind: 'confirm' }
  | { kind: 'running' }
  | { kind: 'success' }
  | { kind: 'failed'; result: InstallResult | null; errorText?: string }

// ───────────────────────── component ─────────────────────────

export function LintSetupBanner({
  cwd,
  enabled,
  previewConfigBeforeInstall,
  t,
  onDetected,
}: Props) {
  // The detection snapshot for the currently-displayed cwd. Cleared
  // whenever cwd or `enabled` changes.
  const [state, setState] = useState<LintState | null>(null)
  const [presets, setPresets] = useState<LintPreset[]>([])
  const [selectedPresetId, setSelectedPresetId] = useState<string>('')
  const [addLintScript, setAddLintScript] = useState(true)
  const [mode, setMode] = useState<Mode>({ kind: 'hidden' })
  const [showOutput, setShowOutput] = useState(false)

  // Per-session in-memory dismissal: a cwd the user x'd this session
  // doesn't re-prompt until they restart Glyph, even though the
  // suppression store is untouched.
  const dismissedSessionCwds = useRef<Set<string>>(new Set())

  // Detect → if missing, fetch presets and offer.
  const runDetect = useCallback(
    async (workdir: string) => {
      console.info('[lint detect] scanning', { cwd: workdir })
      try {
        const detected = await invoke<LintState>('glyph_lint_detect', {
          cwd: workdir,
        })
        console.info('[lint detect] result', {
          cwd: workdir,
          hasPackageJson: detected.hasPackageJson,
          hasConfig: detected.hasConfig,
          hasDep: detected.hasDep,
          framework: detected.framework,
          packageManager: detected.packageManager,
          suppressed: detected.suppressed,
          conflict: detected.packageManagerConflict,
        })
        setState(detected)
        onDetected?.(workdir, detected)

        const shouldOffer =
          detected.hasPackageJson &&
          !detected.hasConfig &&
          !detected.hasDep &&
          !detected.suppressed &&
          !dismissedSessionCwds.current.has(workdir)
        if (!shouldOffer) {
          setMode({ kind: 'hidden' })
          return
        }

        // Fetch presets ranked by framework. The first is the
        // suggested default; the rest go into the picker dropdown.
        const ranked = await invoke<LintPreset[]>('glyph_lint_presets', {
          cwd: workdir,
        })
        setPresets(ranked)
        setSelectedPresetId(ranked[0]?.id ?? '')
        console.info('[lint prompt] showing banner', {
          cwd: workdir,
          defaultPreset: ranked[0]?.id,
        })
        setMode({ kind: 'offer' })
      } catch (err) {
        // Detection failure is non-fatal — log and stay hidden so we
        // don't show a broken banner.
        console.warn('[lint detect] failed', { cwd: workdir, err })
        setMode({ kind: 'hidden' })
      }
    },
    [onDetected],
  )

  // Re-run detection whenever the active cwd changes or the master
  // toggle flips. Bail early if either gate is closed. The setMode/
  // setState calls below mirror props into the local detection state
  // machine — same shape as SettingsView's mount-time RPC effects.
  useEffect(() => {
    if (!enabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mirrors (cwd, enabled) input changes into the displayed banner state. When the master toggle flips off OR the active session loses its workspace, the displayed banner has to clear — no external system to subscribe to. Same shape as the mount-time RPC effects above (e.g. SettingsView line 2670).
      setMode({ kind: 'hidden' })
      return
    }
    if (!cwd) {
      setMode({ kind: 'hidden' })
      setState(null)
      return
    }
    void runDetect(cwd)
  }, [cwd, enabled, runDetect])

  // Auto-dismiss success after 4s so the user isn't left with a green
  // banner forever. Failure stays put — the user needs to act on it.
  useEffect(() => {
    if (mode.kind !== 'success') return
    const id = setTimeout(() => {
      setMode({ kind: 'hidden' })
    }, 4000)
    return () => clearTimeout(id)
  }, [mode])

  // ───────── action handlers ─────────

  const dismissSession = () => {
    if (!cwd) return
    console.info('[lint prompt] user choice', {
      action: 'dismissSession',
      cwd,
    })
    dismissedSessionCwds.current.add(cwd)
    setMode({ kind: 'hidden' })
  }

  const dismissProject = async () => {
    if (!cwd) return
    console.info('[lint prompt] user choice', {
      action: 'dismissProject',
      cwd,
    })
    try {
      await invoke('glyph_lint_suppress', { cwd })
    } catch (err) {
      console.warn('[lint suppress] failed', { cwd, err })
    }
    setMode({ kind: 'hidden' })
  }

  const openConfirm = () => {
    if (!cwd) return
    console.info('[lint prompt] user choice', {
      action: 'setup',
      cwd,
      preset: selectedPresetId,
    })
    setMode({ kind: 'confirm' })
  }

  const runInstall = async () => {
    if (!cwd || !state) return
    const preset = presets.find((p) => p.id === selectedPresetId)
    if (!preset) return
    setMode({ kind: 'running' })
    console.info('[lint install] starting', {
      cwd,
      manager: state.packageManager,
      packages: preset.packages,
    })
    try {
      const result = await invoke<InstallResult>('glyph_lint_install', {
        cwd,
        packageManager: state.packageManager,
        packages: preset.packages,
      })
      console.info('[lint install] done', {
        cwd,
        exit: result.exitCode,
        durationMs: result.durationMs,
        timedOut: result.timedOut,
      })
      if (result.exitCode !== 0 || result.timedOut) {
        setMode({ kind: 'failed', result })
        return
      }
      // Install succeeded; now write the config + maybe the script.
      try {
        await invoke('glyph_lint_write_config', {
          args: {
            cwd,
            configContent: preset.configContent,
            addLintScript,
          },
        })
        console.info('[lint config] wrote eslint.config.js', {
          cwd,
          preset: preset.id,
        })
      } catch (err) {
        const text = typeof err === 'string' ? err : String(err)
        console.warn('[lint config] write failed', { cwd, err: text })
        // Install succeeded but config write didn't — surface so the
        // user can recover.
        setMode({ kind: 'failed', result, errorText: text })
        return
      }
      setMode({ kind: 'success' })
    } catch (err) {
      const text = typeof err === 'string' ? err : String(err)
      console.warn('[lint install] spawn failed', { cwd, err: text })
      setMode({ kind: 'failed', result: null, errorText: text })
    }
  }

  // ───────── render ─────────

  if (mode.kind === 'hidden' || !cwd || !state) {
    return null
  }

  const selectedPreset =
    presets.find((p) => p.id === selectedPresetId) ?? presets[0]

  return (
    <div
      role="region"
      aria-label={t('lintSetupBanner.title', { defaultValue: "ESLint isn't set up" })}
      style={{
        borderTop: '1px solid var(--glyph-lint-border, rgba(59, 130, 246, 0.28))',
        borderBottom: '1px solid var(--glyph-lint-border, rgba(59, 130, 246, 0.28))',
        background:
          mode.kind === 'success'
            ? 'var(--glyph-lint-success-bg, rgba(34, 197, 94, 0.12))'
            : mode.kind === 'failed'
              ? 'var(--glyph-lint-failure-bg, rgba(239, 68, 68, 0.12))'
              : 'var(--glyph-lint-bg, rgba(59, 130, 246, 0.10))',
        color:
          mode.kind === 'success'
            ? 'var(--glyph-lint-success-fg, #15803d)'
            : mode.kind === 'failed'
              ? 'var(--glyph-lint-failure-fg, #b91c1c)'
              : 'var(--glyph-lint-fg, #1e40af)',
        fontSize: 13,
        lineHeight: 1.4,
      }}
    >
      {mode.kind === 'offer' && (
        <OfferRow
          t={t}
          state={state}
          suggestedLabel={selectedPreset?.label ?? ''}
          onSetup={openConfirm}
          onDismissProject={dismissProject}
          onDismissSession={dismissSession}
        />
      )}
      {mode.kind === 'confirm' && selectedPreset && (
        <ConfirmPanel
          t={t}
          state={state}
          presets={presets}
          selectedPresetId={selectedPresetId}
          onPickPreset={setSelectedPresetId}
          previewConfig={previewConfigBeforeInstall}
          addLintScript={addLintScript}
          onToggleAddScript={setAddLintScript}
          onRun={runInstall}
          onBack={() => setMode({ kind: 'offer' })}
        />
      )}
      {mode.kind === 'running' && selectedPreset && (
        <RunningRow t={t} preset={selectedPreset} />
      )}
      {mode.kind === 'success' && (
        <SuccessRow t={t} addedScript={addLintScript} />
      )}
      {mode.kind === 'failed' && (
        <FailureRow
          t={t}
          result={mode.result}
          errorText={mode.errorText}
          showOutput={showOutput}
          onToggleOutput={() => setShowOutput((s) => !s)}
          onRetry={runInstall}
          onDismiss={dismissSession}
        />
      )}
    </div>
  )
}

// ───────────────────────── sub-rows ─────────────────────────

function OfferRow({
  t,
  state,
  suggestedLabel,
  onSetup,
  onDismissProject,
  onDismissSession,
}: {
  t: Props['t']
  state: LintState
  suggestedLabel: string
  onSetup: () => void
  onDismissProject: () => void
  onDismissSession: () => void
}) {
  const body = suggestedLabel
    ? t('lintSetupBanner.bodyWithSuggested', {
        defaultValue:
          'Without ESLint, automatic post-edit code review gets skipped silently. Suggested: {{preset}} via {{manager}}.',
        preset: suggestedLabel,
        manager: state.packageManager,
      })
    : t('lintSetupBanner.body', {
        defaultValue:
          'Without ESLint, automatic post-edit code review gets skipped silently. Add it?',
      })

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 10,
        padding: '8px 14px',
      }}
    >
      <div style={{ flex: '1 1 auto', minWidth: 200 }}>
        <div style={{ fontWeight: 600 }}>
          {t('lintSetupBanner.title', { defaultValue: "ESLint isn't set up in this project" })}
        </div>
        <div style={{ opacity: 0.86 }}>{body}</div>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" onClick={onSetup} style={primaryBtnStyle}>
          {t('lintSetupBanner.setupButton', { defaultValue: 'Set up' })}
        </button>
        <button type="button" onClick={onDismissProject} style={ghostBtnStyle}>
          {t('lintSetupBanner.dismissProjectButton', {
            defaultValue: 'Not for this project',
          })}
        </button>
        <button
          type="button"
          onClick={onDismissSession}
          aria-label={t('lintSetupBanner.dismissSessionAria', {
            defaultValue: 'Dismiss for this session',
          })}
          title={t('lintSetupBanner.dismissSessionAria', {
            defaultValue: 'Dismiss for this session',
          })}
          style={xBtnStyle}
        >
          ×
        </button>
      </div>
    </div>
  )
}

function ConfirmPanel({
  t,
  state,
  presets,
  selectedPresetId,
  onPickPreset,
  previewConfig,
  addLintScript,
  onToggleAddScript,
  onRun,
  onBack,
}: {
  t: Props['t']
  state: LintState
  presets: LintPreset[]
  selectedPresetId: string
  onPickPreset: (id: string) => void
  previewConfig: boolean
  addLintScript: boolean
  onToggleAddScript: (next: boolean) => void
  onRun: () => void
  onBack: () => void
}) {
  const preset = presets.find((p) => p.id === selectedPresetId) ?? presets[0]
  const installCmd = buildInstallCommandPreview(state.packageManager, preset.packages)

  return (
    <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontWeight: 600 }}>
        {t('lintSetupBanner.confirmHeading', { defaultValue: 'What Glyph will run' })}
      </div>

      {state.packageManagerConflict && (
        <div
          role="alert"
          style={{
            padding: '6px 10px',
            borderRadius: 4,
            background: 'rgba(245, 158, 11, 0.16)',
            color: '#92400e',
            fontSize: 12,
          }}
        >
          {t('lintSetupBanner.conflictWarning', {
            defaultValue:
              'package.json pins the package manager to {{pinned}} but the lockfile says {{detected}}.',
            pinned: state.packageManagerConflict,
            detected: state.packageManager,
          })}
        </div>
      )}

      <label style={fieldRowStyle}>
        <span style={fieldLabelStyle}>
          {t('lintSetupBanner.presetLabel', { defaultValue: 'Preset' })}
        </span>
        <select
          value={selectedPresetId}
          onChange={(e) => onPickPreset(e.target.value)}
          style={selectStyle}
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>

      <div style={fieldRowStyle}>
        <span style={fieldLabelStyle}>
          {t('lintSetupBanner.managerLabel', { defaultValue: 'Package manager' })}
        </span>
        <code style={codePillStyle}>{state.packageManager}</code>
      </div>

      <div style={fieldRowStyle}>
        <span style={fieldLabelStyle}>
          {t('lintSetupBanner.commandLabel', { defaultValue: 'Command' })}
        </span>
        <code style={{ ...codePillStyle, flex: '1 1 auto' }}>{installCmd}</code>
      </div>

      {previewConfig && (
        <details style={{ marginTop: 2 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12 }}>
            {t('lintSetupBanner.configPreviewLabel', {
              defaultValue: 'eslint.config.js contents',
            })}
          </summary>
          <pre
            style={{
              marginTop: 6,
              padding: '8px 10px',
              background: 'rgba(0,0,0,0.04)',
              borderRadius: 4,
              fontSize: 12,
              maxHeight: 220,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
            }}
          >
            {preset.configContent}
          </pre>
        </details>
      )}

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 12,
          cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={addLintScript}
          onChange={(e) => onToggleAddScript(e.target.checked)}
        />
        <span>
          {t('lintSetupBanner.addLintScriptLabel', {
            defaultValue: 'Also add a "lint": "eslint ." script to package.json',
          })}
        </span>
      </label>

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
        <button type="button" onClick={onBack} style={ghostBtnStyle}>
          {t('lintSetupBanner.backButton', { defaultValue: 'Back' })}
        </button>
        <button type="button" onClick={onRun} style={primaryBtnStyle}>
          {t('lintSetupBanner.runButton', { defaultValue: 'Run now' })}
        </button>
      </div>
    </div>
  )
}

function RunningRow({ t, preset }: { t: Props['t']; preset: LintPreset }) {
  return (
    <div style={{ padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
      <Spinner />
      <span>
        {t('lintSetupBanner.runningLabel', {
          defaultValue: 'Installing… {{packages}}',
          packages: preset.packages.join(', '),
        })}
      </span>
    </div>
  )
}

function SuccessRow({ t, addedScript }: { t: Props['t']; addedScript: boolean }) {
  return (
    <div style={{ padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
      <span aria-hidden="true">✓</span>
      <div>
        <div style={{ fontWeight: 600 }}>
          {t('lintSetupBanner.successTitle', { defaultValue: 'ESLint is set up' })}
        </div>
        <div style={{ opacity: 0.86 }}>
          {addedScript
            ? t('lintSetupBanner.successBody', {
                defaultValue:
                  'The next edit will be reviewed. Added an npm run lint script too.',
              })
            : t('lintSetupBanner.successBodyNoScript', {
                defaultValue: 'The next edit will be reviewed.',
              })}
        </div>
      </div>
    </div>
  )
}

function FailureRow({
  t,
  result,
  errorText,
  showOutput,
  onToggleOutput,
  onRetry,
  onDismiss,
}: {
  t: Props['t']
  result: InstallResult | null
  errorText?: string
  showOutput: boolean
  onToggleOutput: () => void
  onRetry: () => void
  onDismiss: () => void
}) {
  // Prefer the install's stderr when present; fall back to the
  // post-install error text (config write failure, etc.).
  const output = result
    ? `$ ${result.command}\nexit code: ${result.exitCode}\n\n${result.stderr || result.stdout || '(no output)'}`
    : errorText ?? ''
  return (
    <div style={{ padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span aria-hidden="true">✗</span>
        <div style={{ flex: '1 1 auto' }}>
          <div style={{ fontWeight: 600 }}>
            {t('lintSetupBanner.failureTitle', { defaultValue: 'Install failed' })}
          </div>
          <div style={{ opacity: 0.86, fontSize: 12 }}>
            {result?.timedOut
              ? `Timeout (${Math.round(result.durationMs / 1000)}s)`
              : errorText ??
                t('lintSetupBanner.failureBodyNoCode', {
                  defaultValue: "The child process didn't exit cleanly.",
                })}
          </div>
        </div>
        <button type="button" onClick={onRetry} style={primaryBtnStyle}>
          {t('lintSetupBanner.retryButton', { defaultValue: 'Try again' })}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('lintSetupBanner.dismissAria', { defaultValue: 'Dismiss' })}
          title={t('lintSetupBanner.dismissAria', { defaultValue: 'Dismiss' })}
          style={xBtnStyle}
        >
          ×
        </button>
      </div>
      <button
        type="button"
        onClick={onToggleOutput}
        style={{ ...linkBtnStyle, alignSelf: 'flex-start' }}
      >
        {showOutput
          ? t('lintSetupBanner.failureHideOutput', { defaultValue: 'Hide output' })
          : t('lintSetupBanner.failureShowOutput', {
              defaultValue: 'Show full output',
            })}
      </button>
      {showOutput && output && (
        <pre
          style={{
            margin: 0,
            padding: '6px 10px',
            background: 'rgba(0,0,0,0.06)',
            borderRadius: 4,
            fontSize: 12,
            maxHeight: 200,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
          }}
        >
          {output}
        </pre>
      )}
    </div>
  )
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: 12,
        height: 12,
        border: '2px solid currentColor',
        borderRightColor: 'transparent',
        borderRadius: '50%',
        animation: 'lint-banner-spin 0.9s linear infinite',
      }}
    >
      <style>{`@keyframes lint-banner-spin { to { transform: rotate(360deg); } }`}</style>
    </span>
  )
}

// ───────────────────────── helpers ─────────────────────────

// Display-only — never re-executed. The actual install runs through
// the Rust command with literal-arg vector, not a shell string.
function buildInstallCommandPreview(pm: string, packages: string[]): string {
  const flag =
    pm === 'npm'
      ? 'install --save-dev'
      : pm === 'pnpm'
        ? 'add --save-dev'
        : pm === 'yarn'
          ? 'add --dev'
          : pm === 'bun'
            ? 'add -d'
            : 'install --save-dev'
  return `${pm} ${flag} ${packages.join(' ')}`
}

// ───────────────────────── styles ─────────────────────────

const primaryBtnStyle: React.CSSProperties = {
  padding: '5px 12px',
  fontSize: 12,
  fontWeight: 600,
  borderRadius: 4,
  border: '1px solid var(--glyph-accent, #3b82f6)',
  background: 'var(--glyph-accent, #3b82f6)',
  color: 'white',
  cursor: 'pointer',
}

const ghostBtnStyle: React.CSSProperties = {
  padding: '5px 12px',
  fontSize: 12,
  borderRadius: 4,
  border: '1px solid var(--glyph-lint-border, rgba(59, 130, 246, 0.28))',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
}

const linkBtnStyle: React.CSSProperties = {
  padding: 0,
  fontSize: 12,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  textDecoration: 'underline',
  cursor: 'pointer',
}

const xBtnStyle: React.CSSProperties = {
  width: 22,
  height: 22,
  padding: 0,
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: 'inherit',
  fontSize: 16,
  lineHeight: '22px',
  cursor: 'pointer',
}

const fieldRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 12,
}

const fieldLabelStyle: React.CSSProperties = {
  minWidth: 130,
  opacity: 0.78,
}

const selectStyle: React.CSSProperties = {
  padding: '3px 6px',
  fontSize: 12,
  borderRadius: 4,
  border: '1px solid var(--glyph-lint-border, rgba(59, 130, 246, 0.28))',
  background: 'var(--glyph-card-bg, white)',
  color: 'inherit',
}

const codePillStyle: React.CSSProperties = {
  padding: '2px 8px',
  borderRadius: 4,
  background: 'rgba(0,0,0,0.06)',
  fontFamily:
    'var(--glyph-mono-font, ui-monospace, SFMono-Regular, Menlo, monospace)',
  fontSize: 12,
  overflow: 'auto',
  whiteSpace: 'nowrap',
}
