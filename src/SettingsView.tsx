// Settings view (PR-1 spine + PR-2 visual sections - see
// _plans/2026-05-16-glyph-settings.md).
//
// Layout: split-pane. Categories list pinned to the right (RTL) at a fixed
// width; settings content fills the remaining space on the left.
//
// PR-1 scope:
//   - Appearance (accent color)
//   - Diagnostics (path, schema version, "Reset all", --reset-settings docs)
//
// PR-2 adds: Presets row in Appearance, Typography section, Layout &
// density section, Composer behavior section. Hebrew Reading Mode +
// four other presets are code-bundled (catalog lives in App.tsx).
//
// PR-3 will add: Defaults for new sessions, Code viewer, Window & startup.
//
// The "live preview" the council called out as load-bearing for
// color/font tuning lives outside this component - the always-visible
// TabStrip above the SettingsView reflects --glyph-accent changes; the
// chat surface behind the SettingsView is dimmed-not-hidden via the
// fixed-position overlay so the user can switch between Settings and
// the chat without losing scroll position.
//
// Every meaningful action emits a namespaced `[glyph settings]` log
// (rule 14). Color values are validated via the same isValidCssColor
// guard used in App.tsx before any DOM write - no untrusted string
// from disk or paste reaches the renderer.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'

// Theme catalog (PR1a of _plans/2026-05-19-custom-themes.md). Imported
// directly because src/themes/registry.ts is a self-contained data
// module - not the kind of App.tsx coupling the decoupling pattern in
// this file is trying to avoid. Keeping the import in SettingsView (vs
// passing themes as a prop) avoids ballooning the prop surface for what
// is effectively a static catalog the renderer can read directly.
import {
  BUNDLED_THEMES,
  DEFAULT_THEME_AUTO_PAIR,
  FALLBACK_THEME_ID,
  resolveThemeFamilyLabel,
  resolveThemeLabel,
} from './themes/registry'

// Phase 2 follow-up of _plans/2026-05-29-cli-version-handling.md.
// Hardcoded repo slug for the probe-failure report URL. Matches the
// Rust-side `GLYPH_REPO_SLUG` constant used by `build_crash_report_issue_url`
// (lib.rs). Kept here as a module-level const so the helper below stays
// pure (no IPC trip for a URL the renderer can build itself).
const GLYPH_PROBE_REPORT_REPO_SLUG = 'kritix-ops/Glyph'

// Build a pre-filled GitHub issue URL the user can review and submit.
// Body includes everything Phase 2 captures about the probe failure so
// the maintainer has full context without follow-up questions. No PII
// is included; the user reviews in their browser before submitting.
function buildProbeFailureReportUrl(
  info: SettingsClaudeVersionInfo
): string {
  const installed = info.installed ?? '(unknown)'
  const detail = info.probeDetail ?? '(no detail)'
  const title = `cli probe failed against claude ${installed}`
  const body = [
    '**Probe verdict**',
    '',
    `- Installed CLI: \`${installed}\``,
    `- Glyph minimum supported: \`${info.floor}\``,
    `- Glyph verified against: \`${info.testedAgainst}\``,
    `- Probe detail: \`${detail}\``,
    '',
    '**Steps to reproduce**',
    '',
    `1. Update Claude CLI to \`${installed}\``,
    '2. Open Glyph',
    '3. Coverage panel reports `probeFailed` with the above detail',
    '',
    '(Auto-generated from Settings → Claude Coverage → Report.)',
  ].join('\n')
  return (
    `https://github.com/${GLYPH_PROBE_REPORT_REPO_SLUG}/issues/new` +
    `?labels=cli-incompat&title=${encodeURIComponent(title)}` +
    `&body=${encodeURIComponent(body)}`
  )
}

// _plans/2026-05-23-github-management.md Phase C: self-contained
// section that owns its account list + sign-in modal. No prop wiring
// needed - the section talks to the backend directly via Tauri commands.
import { GitHubAccountsSection } from './components/GitHubAccountsSection'

// _plans/2026-05-25-claude-code-config-ui.md PR 1: per-account
// settings.json editor. Same self-contained pattern as
// GitHubAccountsSection — owns its account-picker state and talks to
// the backend directly via Tauri commands.
import { ClaudeConfigCategory } from './components/claudeConfig/ClaudeConfigCategory'

// Re-declared here to keep SettingsView self-contained - the App.tsx
// types aren't exported (they're inline in a 16k-line file). The shapes
// are intentionally narrow: SettingsView only reads what it renders.
export interface AppearanceSettingsShape {
  accentColor: string
  // Phase 3 startup-perf (_plans/2026-05-22-startup-performance.md).
  // Optional so older settings files load forward and pick up the
  // default (true) via DEFAULT_APPEARANCE.
  showSplashOnLaunch?: boolean
}
export type SansFontShape = 'heebo' | 'system'
export type MonoFontShape = 'jetbrains-mono' | 'consolas-system'
export interface TypographySettingsShape {
  chatFontSize: number
  monoFontSize: number
  lineHeight: number
  fontFamily: SansFontShape
  monoFontFamily: MonoFontShape
}
export type DensityShape = 'compact' | 'cozy' | 'comfortable'
export interface LayoutSettingsShape {
  density: DensityShape
  composerMinHeight: number
}
export interface ComposerSettingsShape {
  submitOnEnter: boolean
  // _plans/2026-05-28-skills-palette-section.md — when true, the
  // slash-command palette includes every skill found under
  // ~/.claude/skills/ and the installed plugin manifest. Optional so
  // older saved settings files load forward and pick up the default
  // (true) via the deep-merge in App.tsx's load effect.
  includeInstalledSkills?: boolean
}
// PR-3 shapes - kept narrow to match the App-side types without
// importing from App.tsx.
// The model value is an opaque string: 'inherit' = copy from the
// active tab at creation time; '' = let claude pick its built-in
// default; any other value is passed to `claude --model <value>` as
// either a family alias ('opus', 'sonnet', 'haiku') or a pinned id
// ('claude-opus-4-7', 'claude-opus-4-7[1m]', etc.). The catalog of
// selectable models is owned by App.tsx (MODEL_CHOICES) and handed
// to SettingsView via the `modelOptions` prop on DefaultsSection.
export type SessionModelShape = string
export type SessionPermissionShape =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  | 'auto'
  | 'bypassPermissions'
export type SessionEffortShape =
  | 'inherit'
  | 'none'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
export interface SessionDefaultsShape {
  model: SessionModelShape
  permissionMode: SessionPermissionShape
  effort: SessionEffortShape
}
export type CodeViewerThemeShape = 'vscode-light' | 'vscode-dark' | 'auto'
export interface CodeViewerShape {
  theme: CodeViewerThemeShape
  lineNumbers: boolean
  softWrap: boolean
  tabSize: number
  fontSize: number
}
// Phase 1 trust floor. Mirrors the App-side PrivacySettings shape.
// Kept narrow - SettingsView only reads what it renders. Defaults
// come in via the `defaultPrivacy` prop so the section can stay
// decoupled from App.tsx's DEFAULT_PRIVACY constant.
export type AutoUpdateApplyShape = 'never' | 'ask' | 'auto'
export interface PrivacySettingsShape {
  autoUpdateCheck: boolean
  autoUpdateApply: AutoUpdateApplyShape
  sendCrashReports: boolean
  sendAnonymousUsage: boolean
}

// Phase 1 startup-perf (_plans/2026-05-22-startup-performance.md).
// Developer-only toggles. Single field today (showStartupTimeline);
// future debug surfaces (IPC verbose log, drift detector overlay,
// boot-manifest inspector) land in this same shape.
export interface DeveloperSettingsShape {
  showStartupTimeline?: boolean
}
export interface WindowShape {
  alwaysOnTop: boolean
  rememberWindowState: boolean
  restoreLastSessions: boolean
}
// PR-3.5: keybindings are a sparse map of action id -> chord string.
// Action ids are opaque strings here; the App side owns the master
// list (DEFAULT_KEYBINDINGS + KEYBINDING_ACTION_I18N_KEYS) and passes
// already-translated labels alongside the user's overrides and the
// defaults into SettingsView.
export type KeybindingsShape = Record<string, string | undefined>
export interface KeybindingActionShape {
  id: string
  label: string
  defaultChord: string
}
export type LanguageChoiceShape = 'system' | 'he' | 'en'

// PR1a (custom themes): theme axes mirrored from App.tsx's GlyphSettings.
// All three are optional in the shape so SettingsView renders gracefully
// while settings load - the AppearanceSection falls back to FALLBACK_THEME_ID
// and DEFAULT_THEME_AUTO_PAIR when fields are missing.
export interface ThemeAutoPairShape {
  light: string
  dark: string
}
export interface GlyphSettingsShape {
  schemaVersion: number
  themeId?: string
  themeAutoPair?: ThemeAutoPairShape
  themeLightnessOffset?: number
  appearance?: AppearanceSettingsShape
  typography?: TypographySettingsShape
  layout?: LayoutSettingsShape
  composer?: ComposerSettingsShape
  // _plans/2026-05-24-hide-bubbles.md Phase 7. Transcript / hide
  // behavior. Mirrors the App-side ChatSettings.
  chat?: ChatSettingsShape
  defaults?: SessionDefaultsShape
  codeViewer?: CodeViewerShape
  window?: WindowShape
  privacy?: PrivacySettingsShape
  keybindings?: KeybindingsShape
  language?: LanguageChoiceShape
  // Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md.
  // Mirrors the App-side HarnessSettings shape — the SettingsView is
  // decoupled from App.tsx's interface declarations, so the shape gets
  // re-declared minimally here. New keys land alongside the existing one
  // when Phase 4 ships the drift detector.
  harness?: HarnessSettingsShape
  // _plans/2026-05-25-lint-autosetup.md. Mirror of the App-side
  // LintingSettings shape. Both fields default ON (read with `!== false`).
  linting?: LintingSettingsShape
  // Phase 1 startup-perf. Mirror of the App-side DeveloperSettings;
  // single field today. Optional so older saved files merge forward.
  developer?: DeveloperSettingsShape
  // _plans/2026-05-25-legacy-global-sessions-routing.md Option E.
  // Mirror of the App-side SidebarSettings. Default for
  // showLegacyGlobalSessions is FALSE — legacy `~/.claude/projects/`
  // sessions are hidden from the sidebar until the user opts in via a
  // one-time consent dialog. `legacyGlobalAcknowledged` tracks the
  // consent so toggling off-then-on doesn't re-prompt.
  sidebar?: SidebarSettingsShape
  // _plans/2026-05-25-per-tab-github-repo-pin.md. Mirror of the App-
  // side GithubBehaviorSettings. All three fields default ON (read
  // with `!== false`) so a missing or partial entry behaves the same
  // as an explicit `true`.
  github?: GithubBehaviorSettingsShape
}

export interface GithubBehaviorSettingsShape {
  autoBindFromCwd?: boolean
  injectRepoInSystemPrompt?: boolean
  showPinnedChipInTab?: boolean
}

export interface SidebarSettingsShape {
  showLegacyGlobalSessions?: boolean
  legacyGlobalAcknowledged?: boolean
}

// _plans/2026-05-25-lint-autosetup.md. Auto-detect missing ESLint and
// offer a one-click install. Both toggles default ON.
export interface LintingSettingsShape {
  autoSetupEnabled?: boolean
  previewConfigBeforeInstall?: boolean
}

// _plans/2026-05-24-hide-bubbles.md Phase 7. Mirror of the App-side
// ChatSettings / ChatHideSettings. All fields optional so older saved
// files merge forward and pick up the App-side defaults.
export interface ChatHideSettingsShape {
  confirmFirst?: boolean
  undoSeconds?: number
  showHiddenCount?: boolean
  includeToolCards?: boolean
}
// _plans/2026-05-26-bubble-timestamps.md. Mirrors App-side
// ChatTimestampSettings. All fields optional for forward-compat.
export type ChatTimestampFormatShape = 'auto' | '12h' | '24h'
export interface ChatTimestampSettingsShape {
  enabled?: boolean
  dayDividers?: boolean
  format?: ChatTimestampFormatShape
}
// _plans/2026-05-26-todos.md PR5 + _plans/2026-05-27-todos-mcp-only.md.
// Mirrors App-side ChatTodosSettings. All fields optional so older
// saved files merge forward and pick up the App-side defaults (all
// toggles default ON).
export interface ChatTodosSettingsShape {
  enabled?: boolean
  systemPromptNudge?: boolean
  injectCurrentList?: boolean
  missedUsageReminder?: boolean
  autoOpenOnFirstTodo?: boolean
}
// _plans/2026-05-27-queue-inspector.md. Mirrors App-side
// ChatQueueSettings. Single toggle today (tellClaudeWhenQueued);
// future queue knobs (max length, auto-collapse inspector, etc.)
// land alongside it in this same shape.
export interface ChatQueueSettingsShape {
  tellClaudeWhenQueued?: boolean
}
// _plans/2026-05-27-md-reader-overlay.md. Mirrors App-side
// ChatMarkdownReaderSettings. All fields optional for forward-compat
// — older saved files merge forward against the App-side defaults.
export type MdReaderFontSizeShape = 'small' | 'medium' | 'large'
export type MdReaderColumnWidthShape = 'narrow' | 'medium' | 'wide'
export interface ChatMarkdownReaderSettingsShape {
  enabled?: boolean
  plainText?: boolean
  extensions?: readonly string[]
  fontSize?: MdReaderFontSizeShape
  columnWidth?: MdReaderColumnWidthShape
  maxFileSizeMB?: number
}
export interface ChatSettingsShape {
  hide?: ChatHideSettingsShape
  timestamps?: ChatTimestampSettingsShape
  todos?: ChatTodosSettingsShape
  queue?: ChatQueueSettingsShape
  markdownReader?: ChatMarkdownReaderSettingsShape
  // _plans/2026-05-28-live-activity-indicator.md. Mirror of the App-
  // side ChatLiveActivitySettings. Single on/off toggle for v1.
  liveActivity?: ChatLiveActivitySettingsShape
  // _plans/2026-05-29-sticky-prompt-header.md. Mirror of the App-
  // side ChatStickyPromptHeaderSettings.
  stickyPromptHeader?: ChatStickyPromptHeaderSettingsShape
}

export interface ChatLiveActivitySettingsShape {
  enabled?: boolean
}

export interface ChatStickyPromptHeaderSettingsShape {
  enabled?: boolean
}

export interface HarnessSettingsShape {
  useNewPipeline?: boolean
  drift?: HarnessDriftSettingsShape
  // _plans/2026-05-22-claude-coverage-full-handling.md §2.3.
  rateLimit?: HarnessRateLimitShape
  versionMismatch?: HarnessVersionMismatchShape
  // 2026-05-24: load ~/.claude/CLAUDE.md (+ @-imports + rules/*.md)
  // and prepend to every spawn's --append-system-prompt. Default on.
  loadUserMemory?: boolean
  // v0.2 #3 (2026-05-21): observe user-configured hook events. Default off.
  includeHookEvents?: boolean
  // v0.2 #6 (2026-05-21): expose char-by-char message deltas. Default off.
  includePartialMessages?: boolean
  // Phase 6b: send attached images as base64 vision blocks. Default on.
  imageVision?: HarnessImageVisionShape
  fixtureCapture?: HarnessFixtureCaptureShape
  // _plans/2026-05-24-fork-session-handoff.md Phase 6. Fork (briefing)
  // tunables. Mirrors HarnessForkSettings on the App side.
  fork?: HarnessForkSettingsShape
  // Phase 2 of _plans/2026-05-29-cli-version-handling.md. Runtime
  // capability probe gating + per-version probe-failure dismissal.
  probeCompat?: HarnessProbeCompatShape
}

export interface HarnessForkSettingsShape {
  summaryModel?: string
  timeoutSeconds?: number
  promptTemplate?: string
}

export interface HarnessImageVisionShape {
  enabled?: boolean
}

export interface HarnessFixtureCaptureShape {
  enabled?: boolean
}

export interface HarnessDriftSettingsShape {
  enabled?: boolean
  banner?: boolean
}

// _plans/2026-05-22-claude-coverage-full-handling.md §2.3: above-
// composer banner when claude emits rate_limit_event. Default ON.
export interface HarnessRateLimitShape {
  banner?: boolean
}

// Phase 5: re-declaration of the App-side
// HarnessVersionMismatchSettings shape (SettingsView stays decoupled
// from App.tsx). Default warn=true; user can suppress.
export interface HarnessVersionMismatchShape {
  warn?: boolean
}

// Phase 2 of _plans/2026-05-29-cli-version-handling.md. `enabled`
// (default ON via `!== false`) gates the runtime capability probe at
// startup. `dismissedFor` records the CLI version the user clicked
// "Continue anyway" against; while installed === dismissedFor, the
// probeFailed banner is hidden. Cleared automatically when the
// installed CLI version changes.
export interface HarnessProbeCompatShape {
  enabled?: boolean
  dismissedFor?: string
}

// Phase 5 + Phase 2 of _plans/2026-05-29-cli-version-handling.md: claude
// version info shape returned by glyph_get_claude_version. Re-declared
// from App.tsx for the same decoupling reason. The "verified"/"healthy"
// pair both mean OK to use (verified = probe ran and validated this
// exact version, healthy = above floor but probe pending or disabled).
// "probeFailed" and "tooOld" are the actionable warning states.
export type SettingsClaudeVersionStatus =
  | 'verified'
  | 'healthy'
  | 'probeFailed'
  | 'tooOld'
  | 'unknown'

export interface SettingsClaudeVersionInfo {
  installed: string | null
  testedAgainst: string
  floor: string
  status: SettingsClaudeVersionStatus
  probeDetail: string | null
}

// Phase 4 (_plans/2026-05-20-phase4-drift-detector.md). Mirrors the
// FeatureGap shape from src-tauri/src/drift.rs (and App.tsx's FeatureGap
// interface). Re-declared here so SettingsView stays decoupled from
// App.tsx.
export type SettingsGapKind =
  | 'tool'
  | 'slashCommand'
  | 'skill'
  | 'plugin'
  | 'mcpServer'
  | 'agent'
  | 'cliVersion'
  | 'streamEventKey'

export type SettingsGapStatus = 'new' | 'acknowledged' | 'wontDo'

export interface SettingsFeatureGap {
  id: string
  detectedAtMs: number
  kind: SettingsGapKind
  name: string
  status: SettingsGapStatus
}

// Preset shape mirrors the App-side GlyphPreset but stays light - the
// only field SettingsView cares about is the user-visible label/desc
// and the id (used as the click key + the log payload).
export interface SettingsPresetShape {
  id: string
  label: string
  description: string
}

export type SettingsCategoryId =
  | 'language'
  | 'appearance'
  | 'typography'
  | 'layout'
  | 'composer'
  // _plans/2026-05-24-hide-bubbles.md Phase 7. Transcript-display
  // toggles (hide bubbles, undo window, gap trace). Sits next to
  // 'composer' because both are about the chat surface; composer
  // governs input, chat governs how the transcript renders.
  | 'chat'
  | 'defaults'
  | 'codeViewer'
  | 'window'
  | 'keybindings'
  | 'diagnostics'
  // Phase 1 (trust floor, _plans/2026-05-19-glyph-v1-phase1-trust-floor.md):
  // auto-update consent, crash-report send, anonymous-usage opt-in. Sits
  // next to diagnostics (both app-level not preference-level) and before
  // accounts (which is the most app-level pane).
  | 'privacy'
  // _plans/2026-05-25-claude-code-config-ui.md PR 1: per-account
  // settings.json editor (Permissions, apiKeyHelper today; Hooks land
  // in PR 2). Sits before claudeCoverage because it's user-facing
  // claude config (every user touches it), while coverage is
  // experimental harness behavior.
  | 'claudeConfig'
  // Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md.
  // Single toggle today (harness.useNewPipeline); Phase 4 adds drift
  // detector keys (drift.enabled, drift.banner, drift.changelogFetch,
  // recovery.defaultAction, versionMismatch.warn) to the same group.
  | 'claudeCoverage'
  // _plans/2026-05-25-lint-autosetup.md. Sits next to Claude Coverage
  // because both panes are about Claude's runtime behavior in user
  // projects (coverage = events; code-review = lint tooling).
  | 'codeReview'
  | 'accounts'
  // _plans/2026-05-23-github-management.md Phase C: GitHub accounts +
  // sign-in flow. Sits next to (Glyph) accounts because both panels
  // are about identity, but visually distinct enough that the user
  // sees two separate categories (one for Claude billing identity,
  // one for GitHub identity).
  | 'github'
  // Phase 1 startup-perf (_plans/2026-05-22-startup-performance.md).
  // Sits last because it's debug-only and intentionally low-traffic.
  | 'developer'

interface CategoryDef {
  id: SettingsCategoryId
  label: string
  hint: string
  // Hebrew first because Glyph defaults to Hebrew. The hint runs as
  // secondary text under the label so the lazy-user bar (rule 10)
  // gets a one-line answer to "what's in this category?" without
  // clicking.
}
// Category labels/hints come from t() at render time so they flip with
// the active UI language. The IDs stay literal strings (they're route
// keys, not user-visible).
function useCategories(t: (key: string) => string): ReadonlyArray<CategoryDef> {
  return useMemo(
    () => [
      {
        id: 'language',
        label: t('language.title'),
        hint: t('language.hint'),
      },
      {
        id: 'appearance',
        label: t('categories.appearance.label'),
        hint: t('categories.appearance.hint'),
      },
      { id: 'typography', label: t('categories.typography.label'), hint: t('categories.typography.hint') },
      { id: 'layout', label: t('categories.layout.label'), hint: t('categories.layout.hint') },
      { id: 'composer', label: t('categories.composer.label'), hint: t('categories.composer.hint') },
      { id: 'chat', label: t('categories.chat.label'), hint: t('categories.chat.hint') },
      { id: 'defaults', label: t('categories.defaults.label'), hint: t('categories.defaults.hint') },
      { id: 'codeViewer', label: t('categories.codeViewer.label'), hint: t('categories.codeViewer.hint') },
      { id: 'window', label: t('categories.window.label'), hint: t('categories.window.hint') },
      { id: 'keybindings', label: t('categories.keybindings.label'), hint: t('categories.keybindings.hint') },
      {
        id: 'diagnostics',
        label: t('categories.diagnostics.label'),
        hint: t('categories.diagnostics.hint'),
      },
      {
        // Phase 1 (trust floor): auto-update consent + crash-report send +
        // anonymous-usage opt-in. Granular toggles, all off by default
        // except passive update-check. See
        // _plans/2026-05-19-glyph-v1-phase1-trust-floor.md.
        id: 'privacy',
        label: t('categories.privacy.label'),
        hint: t('categories.privacy.hint'),
      },
      {
        // _plans/2026-05-25-claude-code-config-ui.md PR 1. Sits before
        // claudeCoverage because Permissions / apiKeyHelper are
        // user-facing config every user touches; coverage is debug.
        id: 'claudeConfig',
        label: t('categories.claudeConfig.label'),
        hint: t('categories.claudeConfig.hint'),
      },
      {
        // Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md.
        // Sits between privacy and accounts because it's a Claude-platform
        // setting (not a Glyph preference) but not an account-level one.
        id: 'claudeCoverage',
        label: t('categories.claudeCoverage.label'),
        hint: t('categories.claudeCoverage.hint'),
      },
      {
        // _plans/2026-05-25-lint-autosetup.md. Next to claudeCoverage
        // because both panes shape how Claude behaves in user projects;
        // this one controls the ESLint auto-setup banner + the
        // suppressed-projects list.
        id: 'codeReview',
        label: t('categories.codeReview.label'),
        hint: t('categories.codeReview.hint'),
      },
      {
        // Phase 0.5: multi-account. Listed last because it's the most
        // app-level pane (sign-in / sign-out / N accounts) vs the
        // appearance / typography / etc. above which are pure
        // preferences.
        id: 'accounts',
        label: t('categories.accounts.label'),
        hint: t('categories.accounts.hint'),
      },
      {
        // _plans/2026-05-23-github-management.md Phase C: GitHub sign-in
        // and account management. Self-contained section; loads its
        // own state via `glyph_github_list_accounts` and owns its
        // sign-in modal.
        id: 'github',
        label: t('categories.github.label'),
        hint: t('categories.github.hint'),
      },
      {
        // Phase 1 startup-perf (_plans/2026-05-22-startup-performance.md).
        // Debug surface, intentionally last in the list.
        id: 'developer',
        label: t('categories.developer.label'),
        hint: t('categories.developer.hint'),
      },
    ],
    [t]
  )
}

interface SettingsViewProps {
  // Current persisted settings (single source of truth - the app-level
  // updater handles the disk write; SettingsView only describes the
  // user intent via onPatch).
  settings: GlyphSettingsShape
  // Merge a partial patch into settings. App-side computes the merge,
  // applies side effects (CSS vars, theme class), and persists.
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  // Close the view. The host (App.tsx) is responsible for restoring
  // the chat surface; SettingsView just dispatches the intent.
  onClose: () => void
  // Default values for each section - passed in rather than imported
  // so SettingsView stays decoupled from App.tsx's DEFAULT_* constants.
  defaultAppearance: AppearanceSettingsShape
  defaultTypography: TypographySettingsShape
  defaultLayout: LayoutSettingsShape
  defaultComposer: ComposerSettingsShape
  // _plans/2026-05-24-hide-bubbles.md Phase 7. Default chat /
  // transcript settings.
  defaultChat: ChatSettingsShape
  // PR-3 defaults - passed in so SettingsView stays decoupled.
  defaultSessionDefaults: SessionDefaultsShape
  defaultCodeViewer: CodeViewerShape
  defaultWindow: WindowShape
  // Phase 1 trust floor. Passed in so SettingsView stays decoupled from
  // App.tsx's DEFAULT_PRIVACY.
  defaultPrivacy: PrivacySettingsShape
  // PR-3.5: full action catalog for the keybindings editor. Comes
  // from the App side, where DEFAULT_KEYBINDINGS lives, so this file
  // stays decoupled from the rebindable-action enumeration.
  keybindingActions: ReadonlyArray<KeybindingActionShape>
  // Preset catalog + apply callback. Catalog lives in App.tsx because
  // a preset value is a partial GlyphSettings that the app-level
  // updater can consume; SettingsView only renders the metadata.
  presets: ReadonlyArray<SettingsPresetShape>
  onApplyPreset: (presetId: string) => void
  // Model catalog for the Defaults > Model dropdown. Sourced from
  // App.tsx's MODEL_CHOICES (plus the 'inherit' sentinel) so the
  // in-session toolbar and this dropdown can never drift.
  modelOptions: ReadonlyArray<SessionModelOption>
  // PR-4: deep-link bootstrap. When non-null, SettingsView opens at
  // this category on first render. Null/missing = local default
  // ('language'). One-shot - host clears on close.
  initialCategory?: string | null
  // PR-4: when true, DiagnosticsSection's reset-all confirmation is
  // pre-armed (one click destroys settings). Used by Ctrl+Shift+R.
  initialResetArmed?: boolean
  // PR2 (custom themes): user-defined themes loaded from
  // app_local_data_dir/themes/. Rendered alongside BUNDLED_THEMES in
  // the Theme card grid (with a "Yours" header). Empty array on first
  // mount until the App-side hydrate effect completes.
  userThemes: ReadonlyArray<ThemeMetaShape>
  // PR2: id of the currently-active theme. Drives the Edit affordance
  // on user cards (only the active one isn't disabled) and is what the
  // editor's "Start from..." dropdown defaults to.
  activeThemeId: string
  // PR2: open the editor modal. Passing a ThemeMeta loads it for
  // editing; passing undefined opens with the currently-active theme
  // forked as the starting palette.
  onOpenThemeEditor: (initialTheme: ThemeMetaShape | undefined) => void
  // PR2: delete a user theme by slug. Fires confirmation in the host
  // (App-side handler) and updates userThemes once persisted.
  onDeleteUserTheme: (slug: string) => void
  // PR3: import a theme JSON file from disk. Host opens the file
  // dialog, reads + validates the file, persists the result via the
  // existing user-theme save flow, and switches the active theme to
  // the newly-imported one. No-arg trigger - the dialog gathers the
  // path on the host side.
  onImportUserTheme: () => void
  // PR-polish: import a theme JSON file by URL. Host shows a prompt,
  // validates the URL (https-only), fetches with size cap, runs the
  // same parse + save pipeline as the file-import path. Errors
  // surface via alert() on the host side.
  onImportUserThemeFromUrl: () => void
  // Phase 4 (_plans/2026-05-20-phase4-drift-detector.md): drift gap
  // list + mutation callbacks. App.tsx owns the gap state (hydrated
  // from disk on mount, kept current via sdk:feature_gap_added). The
  // section invokes glyph_set_gap_status / glyph_dismiss_all_gaps via
  // these callbacks instead of importing @tauri-apps/api directly —
  // SettingsView stays IPC-agnostic.
  featureGaps: ReadonlyArray<SettingsFeatureGap>
  onSetGapStatus: (gapId: string, status: SettingsGapStatus) => Promise<void>
  onDismissAllGaps: () => Promise<void>
  // Phase 5: read-only version info populated by glyph_get_claude_version.
  // Null while the startup preflight is still in flight (typically <2s).
  claudeVersionInfo: SettingsClaudeVersionInfo | null
  // Phase 1 startup-perf. defaultDeveloper is passed in (same pattern as
  // every other defaultX prop) so SettingsView stays decoupled from
  // App.tsx's DEFAULT_DEVELOPER. onShowStartupTimeline opens the modal
  // owned by App.tsx; the button rendered in DeveloperSection just
  // dispatches the intent.
  defaultDeveloper: DeveloperSettingsShape
  onShowStartupTimeline: () => void
}

// Shape mirror for the ThemeMeta passed in from App.tsx via userThemes.
// Kept narrow - SettingsView only renders id/label/appearance/swatches.
// Match the ThemeMeta shape in src/themes/registry.ts.
export interface ThemeMetaShape {
  id: string
  labelKey: string
  family: string
  appearance: 'light' | 'dark'
  swatches: readonly [string, string, string, string]
  aaContrastVerified: boolean
}

// Small, distinct hues sampled at the same saturation/value so each is
// visually identifiable at a glance. Mirrors the existing
// ColorPickerModal swatch set (tab colors) for visual consistency.
const ACCENT_SWATCHES: ReadonlyArray<string> = [
  '#3b82f6', // blue (Glyph default)
  '#10b981', // emerald
  '#f59e0b', // amber
  '#ef4444', // red
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#06b6d4', // cyan
  '#6b7280', // slate (monochrome)
]

// Same guard as App.tsx - duplicated here to keep SettingsView self-
// contained and not break if the export surface of App.tsx changes.
function isValidCssColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  if (/[<>{};()]/.test(trimmed)) return false
  try {
    return typeof CSS !== 'undefined' && CSS.supports('color', trimmed)
  } catch {
    return false
  }
}

// User-facing labels for typography enum keys. Translated at render
// time so they flip with the active UI language. The App-side stacks
// (SANS_FONT_STACKS, MONO_FONT_STACKS) keep the raw CSS strings.
type TFn = (key: string, opts?: Record<string, unknown>) => string
const sansLabelsOf = (t: TFn): Record<SansFontShape, string> => ({
  heebo: t('fonts.heebo'),
  system: t('fonts.system'),
})
const monoLabelsOf = (t: TFn): Record<MonoFontShape, string> => ({
  'jetbrains-mono': t('fonts.jetbrainsMono'),
  'consolas-system': t('fonts.consolasSystem'),
})
const densityLabelsOf = (
  t: TFn
): Record<DensityShape, { label: string; hint: string }> => ({
  compact: { label: t('density.compact.label'), hint: t('density.compact.hint') },
  cozy: { label: t('density.cozy.label'), hint: t('density.cozy.hint') },
  comfortable: {
    label: t('density.comfortable.label'),
    hint: t('density.comfortable.hint'),
  },
})

export function SettingsView({
  settings,
  onPatch,
  onClose,
  defaultAppearance,
  defaultTypography,
  defaultLayout,
  defaultComposer,
  defaultChat,
  defaultSessionDefaults,
  defaultCodeViewer,
  defaultWindow,
  defaultPrivacy,
  keybindingActions,
  presets,
  onApplyPreset,
  modelOptions,
  initialCategory,
  initialResetArmed,
  userThemes,
  activeThemeId,
  onOpenThemeEditor,
  onDeleteUserTheme,
  onImportUserTheme,
  onImportUserThemeFromUrl,
  featureGaps,
  onSetGapStatus,
  onDismissAllGaps,
  claudeVersionInfo,
  defaultDeveloper,
  onShowStartupTimeline,
}: SettingsViewProps) {
  const { t } = useTranslation(['settings', 'common', 'chrome'])
  const categories = useCategories(t as (key: string) => string)
  // PR-4: open at the host-requested category if provided (Ctrl+Shift+R
  // routes here with 'diagnostics'). Falls back to 'language' which has
  // been the default since i18n landed.
  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>(
    (initialCategory as SettingsCategoryId) ?? 'language'
  )
  // PR-3: free-text search filters the categories list AND injects a
  // "Search results" pseudo-category that flattens matching rows.
  // Ctrl+F focuses the input.
  const [searchQuery, setSearchQuery] = useState('')
  const trimmedQuery = searchQuery.trim().toLowerCase()
  const filteredCategories = useMemo(() => {
    if (!trimmedQuery) return categories
    return categories.filter(
      (c) =>
        c.label.toLowerCase().includes(trimmedQuery) ||
        c.hint.toLowerCase().includes(trimmedQuery)
    )
  }, [categories, trimmedQuery])

  // Esc closes. defaultPrevented check lets nested inputs (color
  // picker, hex field) handle their own Esc semantics first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        console.info('[glyph settings] view closed via Escape')
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Originally a top-level console.info that fired on every render — App
  // re-renders constantly while Settings is open (streaming ticks, drift
  // state updates, etc.), so this drowned the console in identical lines.
  // Yoav flagged the spam 2026-05-21. Now it only logs when the user
  // actually navigates to a different category.
  useEffect(() => {
    console.info('[glyph settings] render category', { category: activeCategory })
  }, [activeCategory])

  return (
    <div
      // Drop hardcoded dir="rtl" — the wrapper inherits from <html dir>
      // which the applyLanguage() effect drives. Hebrew users still get
      // RTL; English users get LTR with sidebars / paddings flipped
      // correctly (logical-side classes inside this file already use
      // me-/ms-/border-l etc. that respect the inherited dir).
      // Plan: _plans/2026-05-17-i18n-english-rtl-preserved.md.
      // PR-3 hotfix: panel mode instead of full-screen overlay. Pinned
      // to the logical "end" edge (left in RTL Hebrew, right in LTR
      // English) so the actual chat surface stays visible on the other
      // half — the council's "live chat preview" arrives by simply not
      // covering the chat. ~640px is wide enough for the section UIs
      // but max-60vw keeps small windows usable.
      className="fixed inset-y-0 end-0 z-30 flex flex-col bg-surface-0 border-s border-default shadow-2xl w-[640px] max-w-[60vw]"
      role="dialog"
      aria-label={t('title')}
    >
      {/* Close button anchored to the outer top corner of the panel —
       *  diagonally opposite the "הגדרות"/"Settings" title that lives in
       *  the nav sidebar. In RTL the panel pins to the screen's left edge
       *  with nav on the right, so end-3 puts X at top-left (away from
       *  title); in LTR it flips to top-right. absolute keeps it out of
       *  the panel's flex flow. */}
      <button
        onClick={() => {
          console.info('[glyph settings] view closed via X button')
          onClose()
        }}
        aria-label={t('closeAria')}
        title={t('closeTitle')}
        className="absolute top-3 end-3 z-10 w-7 h-7 rounded-md text-fg-2 hover:text-fg-1 hover:bg-surface-2 flex items-center justify-center text-sm"
      >
        ×
      </button>
      {/* Horizontal body row: nav sidebar + main content. flex-1 lets it
       *  fill the panel height between the (absolute) close button and
       *  the kritix.io footer below. min-h-0 keeps the overflow-y-auto
       *  children scrollable instead of expanding the row. */}
      <div className="flex flex-1 min-h-0">
        {/* Categories on the side that's start-of-line for the active
         *  language (right in Hebrew, left in English). Fixed width so
         *  the content area flows freely on the other side. */}
        <nav
          aria-label={t('categoriesAria')}
          className="w-64 shrink-0 border-s border-default overflow-y-auto p-3"
        >
          <div className="px-2 pb-3">
            <h1 className="text-base font-semibold text-fg-1">{t('title')}</h1>
          </div>
          {/* PR-3: search box - filters the categories list by label/hint.
           *  When the query is non-empty and nothing matches, the content
           *  area shows an empty-state hint instead of a stale category. */}
          <div className="px-2 pb-3">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('searchPlaceholder')}
              aria-label={t('searchAria')}
              className="w-full rounded-md border border-strong px-2.5 py-1.5 text-sm focus:outline-none focus:border-strong"
            />
          </div>
          <ul className="flex flex-col gap-1">
            {filteredCategories.length === 0 && (
              <li className="px-3 py-2 text-xs text-fg-2">
                {t('common.noResults')}
              </li>
            )}
            {filteredCategories.map((c) => {
              const isActive = c.id === activeCategory
              return (
                <li key={c.id}>
                  <button
                    onClick={() => {
                      console.info('[glyph settings] category selected', {
                        from: activeCategory,
                        to: c.id,
                      })
                      setActiveCategory(c.id)
                    }}
                    aria-current={isActive ? 'page' : undefined}
                    className={
                      'w-full text-right rounded-md px-3 py-2 transition-colors ' +
                      (isActive
                        ? 'bg-surface-2 text-fg-1'
                        : 'text-fg-1 hover:bg-surface-1')
                    }
                    style={
                      isActive
                        ? { boxShadow: 'inset 3px 0 0 0 var(--glyph-accent)' }
                        : undefined
                    }
                  >
                    <div className="text-sm font-medium">{c.label}</div>
                    <div className="text-xs text-fg-2 mt-0.5">{c.hint}</div>
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>

        {/* Content area. The min-width-0 lets the inner column shrink in
         *  narrow windows without breaking the flex layout. */}
        <main className="flex-1 min-w-0 overflow-y-auto">
          <div className="max-w-2xl px-6 py-6 ms-0 me-auto">
            {activeCategory === 'language' && (
              <LanguageSection settings={settings} onPatch={onPatch} />
            )}
            {activeCategory === 'appearance' && (
              <AppearanceSection
                settings={settings}
                onPatch={onPatch}
                defaultAppearance={defaultAppearance}
                presets={presets}
                onApplyPreset={onApplyPreset}
                userThemes={userThemes}
                activeThemeId={activeThemeId}
                onOpenThemeEditor={onOpenThemeEditor}
                onDeleteUserTheme={onDeleteUserTheme}
                onImportUserTheme={onImportUserTheme}
                onImportUserThemeFromUrl={onImportUserThemeFromUrl}
              />
            )}
            {activeCategory === 'typography' && (
              <TypographySection
                settings={settings}
                onPatch={onPatch}
                defaultTypography={defaultTypography}
              />
            )}
            {activeCategory === 'layout' && (
              <LayoutSection
                settings={settings}
                onPatch={onPatch}
                defaultLayout={defaultLayout}
              />
            )}
            {activeCategory === 'composer' && (
              <ComposerSection
                settings={settings}
                onPatch={onPatch}
                defaultComposer={defaultComposer}
              />
            )}
            {activeCategory === 'chat' && (
              <ChatSection
                settings={settings}
                onPatch={onPatch}
                defaultChat={defaultChat}
              />
            )}
            {activeCategory === 'defaults' && (
              <DefaultsSection
                settings={settings}
                onPatch={onPatch}
                defaultSessionDefaults={defaultSessionDefaults}
                modelOptions={modelOptions}
              />
            )}
            {activeCategory === 'codeViewer' && (
              <CodeViewerSection
                settings={settings}
                onPatch={onPatch}
                defaultCodeViewer={defaultCodeViewer}
              />
            )}
            {activeCategory === 'window' && (
              <WindowSection
                settings={settings}
                onPatch={onPatch}
                defaultWindow={defaultWindow}
              />
            )}
            {activeCategory === 'keybindings' && (
              <KeybindingsSection
                actions={keybindingActions}
                keybindings={settings.keybindings}
                onPatch={onPatch}
              />
            )}
            {activeCategory === 'diagnostics' && (
              <DiagnosticsSection
                settings={settings}
                initialResetArmed={initialResetArmed ?? false}
              />
            )}
            {activeCategory === 'privacy' && (
              <PrivacySection
                settings={settings}
                onPatch={onPatch}
                defaultPrivacy={defaultPrivacy}
              />
            )}
            {activeCategory === 'claudeConfig' && <ClaudeConfigCategory />}
            {activeCategory === 'claudeCoverage' && (
              <ClaudeCoverageSection
                settings={settings}
                onPatch={onPatch}
                featureGaps={featureGaps}
                onSetGapStatus={onSetGapStatus}
                onDismissAllGaps={onDismissAllGaps}
                claudeVersionInfo={claudeVersionInfo}
              />
            )}
            {activeCategory === 'codeReview' && (
              <CodeReviewSection settings={settings} onPatch={onPatch} />
            )}
            {activeCategory === 'accounts' && <AccountsSection />}
            {activeCategory === 'github' && (
              <>
                {/* _plans/2026-05-25-per-tab-github-repo-pin.md.
                    Behavior toggles sit above the accounts list so
                    the user finds the per-tab pinning controls and
                    the multi-account management in one place. */}
                <GithubBehaviorSection
                  settings={settings}
                  onPatch={onPatch}
                />
                <GitHubAccountsSection />
              </>
            )}
            {activeCategory === 'developer' && (
              <DeveloperSection
                settings={settings}
                onPatch={onPatch}
                defaultDeveloper={defaultDeveloper}
                onShowStartupTimeline={onShowStartupTimeline}
              />
            )}
          </div>
        </main>
      </div>
      {/* Full-width attribution footer. Sits below both nav and main so
       *  it reads as panel-level chrome instead of a sidebar item, and a
       *  thin border-t separates it from the scrollable content above.
       *  Centered text works for both RTL Hebrew and LTR English without
       *  favoring either edge. */}
      <footer className="shrink-0 border-t border-default py-2.5 text-center">
        <button
          type="button"
          onClick={() => {
            const url = 'https://www.kritix.io'
            console.info('[glyph settings] open kritix', { url })
            void openUrl(url)
          }}
          title={t('chrome:about.madeByTitle')}
          className="text-[11px] text-fg-3 hover:text-fg-1 hover:underline transition-colors"
        >
          {t('chrome:about.madeBy')}
        </button>
      </footer>
    </div>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Shared row component - keeps every "label + control" pair visually
// consistent across sections. Title on top, hint below, control on the
// right. RTL flips it so the control sits on the left.
// ──────────────────────────────────────────────────────────────────────
interface SettingRowProps {
  label: string
  hint?: string
  resetDisabled?: boolean
  onReset?: () => void
  children: React.ReactNode
}
function SettingRow({ label, hint, resetDisabled, onReset, children }: SettingRowProps) {
  const { t } = useTranslation('settings')
  return (
    <div className="px-4 py-4 border-b border-default last:border-b-0">
      <div className="flex items-start justify-between gap-4 mb-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-fg-1">{label}</div>
          {hint && (
            <div className="text-xs text-fg-2 mt-0.5">{hint}</div>
          )}
        </div>
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            disabled={resetDisabled}
            className={
              'text-xs px-2 py-1 rounded-md border transition-colors shrink-0 ' +
              (resetDisabled
                ? 'border-default text-fg-3 cursor-default'
                : 'border-strong text-fg-2 hover:bg-surface-1 hover:text-fg-1')
            }
            title={t('common.resetToDefault')}
          >
            {t('common.reset')}
          </button>
        )}
      </div>
      {children}
    </div>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Language section
//
// First category in the Settings nav. Three radio choices:
//
//   System   — follow OS locale (navigator.language). The default for
//              fresh installs. Falls back to Hebrew when the OS reports
//              an unrecognized locale (e.g. fr-CA).
//   עברית    — pin to Hebrew regardless of OS.
//   English  — pin to English regardless of OS.
//
// Side-effect is centralised in App.tsx's updateGlyphSettings: when
// `language` changes it calls applyLanguage() which flips
// i18n.language + <html lang>/<dir>. This component is presentation-
// only and just dispatches the patch.
// ──────────────────────────────────────────────────────────────────────
interface LanguageSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}

function LanguageSection({ settings, onPatch }: LanguageSectionProps) {
  const { t } = useTranslation('settings')
  const current: LanguageChoiceShape = settings.language ?? 'system'

  const choose = useCallback(
    (next: LanguageChoiceShape) => {
      if (next === current) return
      console.info('[glyph settings] language changed', { from: current, to: next })
      onPatch({ language: next })
    },
    [current, onPatch]
  )

  const options: Array<{
    value: LanguageChoiceShape
    label: string
    hint?: string
  }> = [
    { value: 'system', label: t('language.system'), hint: t('language.systemHint') },
    { value: 'he', label: t('language.he') },
    { value: 'en', label: t('language.en') },
  ]

  return (
    <section aria-labelledby="settings-language-heading">
      <header className="mb-5">
        <h2
          id="settings-language-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('language.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">{t('language.hint')}</p>
      </header>

      <div
        className="rounded-lg border border-default bg-surface-0 overflow-hidden"
        role="radiogroup"
        aria-labelledby="settings-language-heading"
      >
        <ul className="divide-y divide-border-default">
          {options.map((opt) => {
            const isPicked = opt.value === current
            return (
              <li key={opt.value}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={isPicked}
                  onClick={() => choose(opt.value)}
                  className={
                    'w-full text-start ps-4 pe-3 py-3 flex items-start gap-3 transition-colors ' +
                    (isPicked ? 'bg-surface-1' : 'hover:bg-surface-1')
                  }
                >
                  <span
                    aria-hidden
                    className={
                      'mt-1 w-4 h-4 rounded-full shrink-0 border-2 transition-colors ' +
                      (isPicked
                        ? 'border-fg-1 bg-fg-1'
                        : 'border-strong bg-surface-0')
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="text-sm font-medium text-fg-1 block">
                      {opt.label}
                    </span>
                    {opt.hint && (
                      <span className="text-xs text-fg-2 mt-0.5 block">
                        {opt.hint}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Appearance section
// ──────────────────────────────────────────────────────────────────────
interface AppearanceSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultAppearance: AppearanceSettingsShape
  presets: ReadonlyArray<SettingsPresetShape>
  onApplyPreset: (presetId: string) => void
  userThemes: ReadonlyArray<ThemeMetaShape>
  activeThemeId: string
  onOpenThemeEditor: (initialTheme: ThemeMetaShape | undefined) => void
  onDeleteUserTheme: (slug: string) => void
  onImportUserTheme: () => void
  onImportUserThemeFromUrl: () => void
}

function AppearanceSection({
  settings,
  onPatch,
  defaultAppearance,
  presets,
  onApplyPreset,
  userThemes,
  activeThemeId,
  onOpenThemeEditor,
  onDeleteUserTheme,
  onImportUserTheme,
  onImportUserThemeFromUrl,
}: AppearanceSectionProps) {
  const { t } = useTranslation('settings')
  const currentAccent =
    settings.appearance?.accentColor ?? defaultAppearance.accentColor
  const [draftHex, setDraftHex] = useState<string>(currentAccent)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mirrors persisted accent into the local color-picker draft when settings change externally (e.g. reset to default).
    setDraftHex(currentAccent)
  }, [currentAccent])

  const setAccent = useCallback(
    (value: string) => {
      if (!isValidCssColor(value)) {
        console.warn('[glyph settings] accent rejected (invalid)', { value })
        return
      }
      console.info('[glyph settings] accent changed', {
        from: currentAccent,
        to: value,
      })
      onPatch({ appearance: { accentColor: value } })
    },
    [currentAccent, onPatch]
  )

  const isDefault = useMemo(
    () => currentAccent.toLowerCase() === defaultAppearance.accentColor.toLowerCase(),
    [currentAccent, defaultAppearance.accentColor]
  )

  // PR1a: theme state. Falls back to FALLBACK_THEME_ID / DEFAULT_THEME_AUTO_PAIR
  // when settings hasn't loaded yet; mirrors the App-side defaults.
  const currentThemeId = settings.themeId ?? FALLBACK_THEME_ID
  const currentAutoPair = settings.themeAutoPair
  const isFollowingSystem = !!currentAutoPair
  const currentOffset = settings.themeLightnessOffset ?? 0

  const pickTheme = useCallback(
    (id: string) => {
      console.info('[glyph settings] theme picked', {
        id,
        clearsAutoPair: isFollowingSystem,
      })
      onPatch({ themeId: id, themeAutoPair: undefined })
    },
    [onPatch, isFollowingSystem]
  )

  const toggleFollowSystem = useCallback(
    (on: boolean) => {
      console.info('[glyph settings] follow-system toggled', { on })
      if (on) {
        onPatch({
          themeAutoPair: { ...DEFAULT_THEME_AUTO_PAIR },
        })
      } else {
        onPatch({ themeAutoPair: undefined })
      }
    },
    [onPatch]
  )

  const setLightnessOffset = useCallback(
    (next: number) => {
      const clamped = Math.max(-10, Math.min(10, Math.round(next)))
      console.info('[glyph settings] lightness offset', { value: clamped })
      onPatch({ themeLightnessOffset: clamped })
    },
    [onPatch]
  )

  // Phase 3 startup-perf (_plans/2026-05-22-startup-performance.md):
  // splash-on-launch toggle. Read in Rust at next boot via
  // boot::read_show_splash_on_launch_at_boot, so flipping this takes
  // effect on the next launch — same semantic as rememberWindowState.
  const showSplash =
    settings.appearance?.showSplashOnLaunch ??
    defaultAppearance.showSplashOnLaunch ??
    true
  const setShowSplash = useCallback(
    (next: boolean) => {
      console.info('[glyph settings] showSplashOnLaunch', { value: next })
      // accentColor is required on AppearanceSettingsShape so the patch
      // type-checks; the App-side deep-merge would preserve it anyway
      // (see "next.appearance = { ...prev.appearance, ...patch }"),
      // but TypeScript needs the field present in the patch object.
      onPatch({
        appearance: {
          accentColor: currentAccent,
          showSplashOnLaunch: next,
        },
      })
    },
    [currentAccent, onPatch]
  )

  return (
    <section aria-labelledby="settings-appearance-heading">
      <header className="mb-5">
        <h2
          id="settings-appearance-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('appearanceSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('appearanceSection.subtitle')}
        </p>
      </header>

      {/* Theme picker (PR1a of _plans/2026-05-19-custom-themes.md). The
       *  council resolution made Themes the primitive and Presets the
       *  macro bundle on top - so the Theme block renders FIRST, above
       *  Presets, with its own "Follow system" toggle and lightness
       *  slider. Card grid uses BUNDLED_THEMES from src/themes/registry.
       *  Labels are hardcoded English+Hebrew strings here for PR1a; full
       *  i18n keys land alongside the en/he locale updates. */}
      <div className="rounded-lg border border-default bg-surface-0 mb-6">
        <div className="px-4 py-3 border-b border-default">
          <div className="text-sm font-medium text-fg-1">
            {t('appearanceSection.themeTitle', { defaultValue: 'Theme' })}
          </div>
          <div className="text-xs text-fg-2 mt-0.5">
            {t('appearanceSection.themeHint', {
              defaultValue:
                'Re-colors the entire window. Picking a theme clears the "follow system" toggle.',
            })}
          </div>
        </div>

        {/* Follow system row */}
        <div className="px-4 py-3 border-b border-default flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm text-fg-1">
              {t('appearanceSection.followSystem', {
                defaultValue: 'Follow system color scheme',
              })}
            </div>
            <div className="text-xs text-fg-2 mt-0.5">
              {t('appearanceSection.followSystemHint', {
                defaultValue:
                  'When on, the active theme follows your OS color-scheme between Glyph Light and Glyph Dark.',
              })}
            </div>
          </div>
          <ToggleSwitch
            checked={isFollowingSystem}
            onChange={toggleFollowSystem}
            label={
              isFollowingSystem
                ? t('appearanceSection.on', { defaultValue: 'On' })
                : t('appearanceSection.off', { defaultValue: 'Off' })
            }
          />
        </div>

        {/* Card grid - bundled themes */}
        <div className="p-4 grid grid-cols-2 gap-3">
          {BUNDLED_THEMES.map((theme) => {
            const isActive =
              !isFollowingSystem && theme.id === currentThemeId
            // Mirror of App.tsx's pattern: TFunction's narrow key union
            // can't satisfy resolveThemeLabel's (string, opts) parameter
            // by contravariance, so we widen via unknown. Runtime is
            // identical — t resolves the runtime string regardless.
            const tLookup = t as unknown as (
              key: string,
              options?: { defaultValue?: string }
            ) => string
            const familyLabel = resolveThemeFamilyLabel(theme.family, tLookup)
            const displayLabel = resolveThemeLabel(theme, tLookup)
            return (
              <button
                key={theme.id}
                type="button"
                disabled={isFollowingSystem}
                onClick={() => pickTheme(theme.id)}
                aria-pressed={isActive}
                className={
                  'rounded-md border p-3 text-start transition-colors ' +
                  (isActive
                    ? 'border-fg-1 bg-surface-1 ring-2 ring-fg-1'
                    : 'border-default bg-surface-0 hover:bg-surface-1') +
                  (isFollowingSystem ? ' opacity-50 cursor-not-allowed' : '')
                }
              >
                <div className="flex gap-1 mb-2" aria-hidden>
                  {theme.swatches.map((c, i) => (
                    <span
                      key={i}
                      className="w-6 h-6 rounded-sm border border-default"
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
                <div className="text-sm font-medium text-fg-1 truncate">
                  {displayLabel}
                </div>
                <div className="text-xs text-fg-2 mt-0.5 flex items-center gap-1.5">
                  <span aria-hidden>{theme.appearance === 'dark' ? '🌙' : '☀'}</span>
                  <span className="truncate">{familyLabel}</span>
                  {theme.aaContrastVerified && (
                    <span
                      className="ms-auto inline-flex items-center rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-medium px-1.5 py-0.5"
                      title={t('appearanceSection.aaBadge', {
                        defaultValue: 'Passes WCAG AA contrast on primary text/bg pair',
                      })}
                    >
                      AA
                    </span>
                  )}
                </div>
              </button>
            )
          })}
        </div>

        {/* PR2: user themes section. Rendered below bundled with a header
         *  divider when any custom themes exist. Each card has a primary
         *  click target (apply the theme) and a small Edit / Delete pair
         *  on hover. Per the council resolution: bundled themes are
         *  forks-only and immutable; user themes are the editable surface. */}
        {userThemes.length > 0 && (
          <>
            <div className="px-4 pt-2 pb-1 border-t border-default text-xs font-semibold uppercase tracking-wider text-fg-2">
              {t('appearanceSection.userThemes', { defaultValue: 'Your themes' })}
            </div>
            <div className="p-4 pt-2 grid grid-cols-2 gap-3">
              {userThemes.map((theme) => {
                const isActive =
                  !isFollowingSystem && theme.id === activeThemeId
                return (
                  <div key={theme.id} className="relative group">
                    <button
                      type="button"
                      disabled={isFollowingSystem}
                      onClick={() => pickTheme(theme.id)}
                      aria-pressed={isActive}
                      className={
                        'w-full rounded-md border p-3 text-start transition-colors ' +
                        (isActive
                          ? 'border-fg-1 bg-surface-1 ring-2 ring-fg-1'
                          : 'border-default bg-surface-0 hover:bg-surface-1') +
                        (isFollowingSystem ? ' opacity-50 cursor-not-allowed' : '')
                      }
                    >
                      <div className="flex gap-1 mb-2" aria-hidden>
                        {theme.swatches.map((c, i) => (
                          <span
                            key={i}
                            className="w-6 h-6 rounded-sm border border-default"
                            style={{ backgroundColor: c }}
                          />
                        ))}
                      </div>
                      <div className="text-sm font-medium text-fg-1 truncate">
                        {theme.labelKey}
                      </div>
                      <div className="text-xs text-fg-2 mt-0.5 flex items-center gap-1.5">
                        <span aria-hidden>{theme.appearance === 'dark' ? '🌙' : '☀'}</span>
                        <span className="truncate text-fg-3">{theme.id}.json</span>
                      </div>
                    </button>
                    {/* Edit / Delete affordances - always visible to keep
                     *  the lazy-user discovery bar (rule 10) low. */}
                    <div className="absolute top-2 end-2 flex gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          console.info('[glyph settings] edit user theme', {
                            id: theme.id,
                          })
                          onOpenThemeEditor(theme)
                        }}
                        className="w-6 h-6 rounded text-fg-2 bg-surface-0/80 hover:bg-surface-2 hover:text-fg-1 inline-flex items-center justify-center text-xs"
                        title={t('appearanceSection.editTheme', {
                          defaultValue: 'Edit this theme',
                        })}
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          if (
                            confirm(
                              t('appearanceSection.deleteThemeConfirm', {
                                // QA finding: the i18n key uses {{label}}
                                // interpolation - must pass it through the
                                // options object or the translated string
                                // renders with an empty placeholder. The
                                // English defaultValue template-literal
                                // masked this for English (the only locale
                                // that hit defaultValue); Hebrew users were
                                // seeing `Delete theme ""?`.
                                label: theme.labelKey,
                                defaultValue: `Delete theme "${theme.labelKey}"? This cannot be undone.`,
                              })
                            )
                          ) {
                            console.info('[glyph settings] delete user theme', {
                              id: theme.id,
                            })
                            onDeleteUserTheme(theme.id)
                          }
                        }}
                        className="w-6 h-6 rounded text-fg-2 bg-surface-0/80 hover:bg-red-100 hover:text-red-700 inline-flex items-center justify-center text-xs"
                        title={t('appearanceSection.deleteTheme', {
                          defaultValue: 'Delete this theme',
                        })}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {/* PR2: Customize button. Always renders below the grid (not
         *  per-card) so the affordance for "make a new theme" is
         *  predictable - users don't have to hunt across cards.
         *  Always enabled - the editor forks from whichever theme is
         *  resolved at click time (auto-pair-following users get the
         *  current OS-pref sibling). Saving the result clears the
         *  auto-pair via App-side updateGlyphSettings so the click
         *  doesn't fight the toggle. */}
        <div className="px-4 py-3 border-t border-default flex flex-col gap-3">
          <div className="text-xs text-fg-2">
            {t('appearanceSection.customizeHint', {
              defaultValue:
                'Forks the active theme as a starting point. Your changes save to a new theme — bundled themes stay untouched. Import to load a theme JSON shared by someone else.',
            })}
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* PR3: Import button. Triggers the host file-dialog flow
             *  (read -> parseUserTheme -> save via existing CRUD). The
             *  host opens the dialog, surfaces errors via alert(), and
             *  switches to the imported theme on success - no inline
             *  state needed here. */}
            <button
              type="button"
              onClick={() => {
                console.info('[glyph settings] import clicked')
                onImportUserTheme()
              }}
              className="px-3 py-1.5 text-sm rounded border border-default font-medium text-fg-1 hover:bg-surface-2"
              title={t('appearanceSection.importHint', {
                defaultValue: 'Load a theme JSON file shared by someone else',
              })}
            >
              {t('appearanceSection.import', { defaultValue: 'Import…' })}
            </button>
            {/* PR-polish: Import from URL. Sibling to Import... -
             *  same security pipeline, just with a fetch step in
             *  front. Used when someone shares a theme as a
             *  https://raw.githubusercontent.com/... link rather
             *  than a downloaded file. */}
            <button
              type="button"
              onClick={() => {
                console.info('[glyph settings] import-from-url clicked')
                onImportUserThemeFromUrl()
              }}
              className="px-3 py-1.5 text-sm rounded border border-default font-medium text-fg-1 hover:bg-surface-2"
              title={t('appearanceSection.importFromUrlHint', {
                defaultValue:
                  'Fetch and install a theme from an https:// URL (e.g. a raw GitHub link)',
              })}
            >
              {t('appearanceSection.importFromUrl', {
                defaultValue: 'Import from URL…',
              })}
            </button>
            <button
              type="button"
              onClick={() => {
                console.info('[glyph settings] customize clicked', {
                  followSystem: isFollowingSystem,
                  themeId: currentThemeId,
                })
                onOpenThemeEditor(undefined)
              }}
              className="px-3 py-1.5 text-sm rounded border border-default font-medium text-fg-1 hover:bg-surface-2"
            >
              {t('appearanceSection.customize', { defaultValue: 'Customize…' })}
            </button>
          </div>
        </div>

        {/* Lightness offset slider */}
        <div className="px-4 py-3 border-t border-default">
          <div className="flex items-center justify-between gap-3 mb-2">
            <div className="min-w-0 flex-1">
              <div className="text-sm text-fg-1">
                {t('appearanceSection.lightnessOffset', {
                  defaultValue: 'Lightness offset',
                })}
              </div>
              <div className="text-xs text-fg-2 mt-0.5">
                {t('appearanceSection.lightnessOffsetHint', {
                  defaultValue:
                    'Brightens surfaces and darkens text by the same amount, in percentage points. Useful tweak when you want a softer or sharper feel without picking a new theme.',
                })}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLightnessOffset(0)}
              disabled={currentOffset === 0}
              className={
                'text-xs whitespace-nowrap ' +
                (currentOffset === 0
                  ? 'text-fg-3 cursor-default'
                  : 'text-fg-2 hover:text-fg-1')
              }
            >
              {t('appearanceSection.reset', { defaultValue: 'Reset' })}
            </button>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-fg-2 w-14 text-end tabular-nums">
              {currentOffset > 0 ? '+' : ''}
              {currentOffset}%
            </span>
            <input
              type="range"
              min={-10}
              max={10}
              step={1}
              value={currentOffset}
              onChange={(e) => setLightnessOffset(Number(e.target.value))}
              aria-label={t('appearanceSection.lightnessOffset', {
                defaultValue: 'Lightness offset',
              })}
              className="flex-1 accent-fg-1"
            />
          </div>
          <div className="flex justify-between text-[10px] text-fg-3 mt-1 mx-14">
            <span>-10</span>
            <span>0</span>
            <span>+10</span>
          </div>
        </div>
      </div>

      {/* Presets row - one-click multi-knob writes. Each preset triggers
       *  a Partial<GlyphSettings> patch (theme + accent + typography +
       *  layout) through onApplyPreset. */}
      <div className="rounded-lg border border-default bg-surface-0 mb-6">
        <div className="px-4 py-3 border-b border-default">
          <div className="text-sm font-medium text-fg-1">{t('appearanceSection.presetsTitle')}</div>
          <div className="text-xs text-fg-2 mt-0.5">
            {t('appearanceSection.presetsHint')}
          </div>
        </div>
        <ul className="divide-y divide-border-default">
          {presets.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  console.info('[glyph settings] preset clicked', { id: p.id })
                  onApplyPreset(p.id)
                }}
                className="w-full text-right px-4 py-3 hover:bg-surface-1 transition-colors flex items-start gap-3"
              >
                <span
                  aria-hidden
                  className="mt-1 w-3 h-3 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      // Quick visual hint per preset - hardcoded swatch so
                      // SettingsView doesn't need to peek into the preset's
                      // patch. Falls back to the current accent for unknown
                      // ids.
                      p.id === 'glyph-light'
                        ? '#3b82f6'
                        : p.id === 'glyph-dark'
                        ? '#1f2937'
                        : p.id === 'high-contrast'
                        ? '#000000'
                        : p.id === 'catppuccin-mocha'
                        ? '#cba6f7'
                        : p.id === 'hebrew-reading'
                        ? '#0ea5e9'
                        : '#3b82f6',
                  }}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-fg-1">{p.label}</div>
                  <div className="text-xs text-fg-2 mt-0.5">{p.description}</div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Accent color knob - same shape as PR-1. */}
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('appearanceSection.accentColor')}
          hint={t('appearanceSection.accentColorHint')}
          resetDisabled={isDefault}
          onReset={() => setAccent(defaultAppearance.accentColor)}
        >
          <div className="flex flex-wrap items-center gap-2 mb-3">
            {ACCENT_SWATCHES.map((sw) => {
              const isPicked = sw.toLowerCase() === currentAccent.toLowerCase()
              return (
                <button
                  key={sw}
                  type="button"
                  onClick={() => setAccent(sw)}
                  aria-label={t('appearanceSection.accentSwatchAria', { color: sw })}
                  aria-pressed={isPicked}
                  title={sw}
                  className={
                    'w-7 h-7 rounded-full border-2 transition-transform ' +
                    (isPicked
                      ? 'border-fg-1 scale-110'
                      : 'border-default hover:scale-105')
                  }
                  style={{ backgroundColor: sw }}
                />
              )
            })}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="color"
              value={currentAccent}
              onChange={(e) => setAccent(e.target.value)}
              aria-label={t('appearanceSection.colorPickerAria')}
              className="h-9 w-12 rounded-md border border-strong cursor-pointer p-0"
            />
            <input
              type="text"
              value={draftHex}
              dir="ltr"
              onChange={(e) => setDraftHex(e.target.value)}
              onBlur={() => {
                if (
                  draftHex !== currentAccent &&
                  isValidCssColor(draftHex)
                ) {
                  setAccent(draftHex)
                } else if (!isValidCssColor(draftHex)) {
                  console.warn('[glyph settings] hex blur rejected', {
                    value: draftHex,
                  })
                  setDraftHex(currentAccent)
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (isValidCssColor(draftHex)) setAccent(draftHex)
                  else setDraftHex(currentAccent)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setDraftHex(currentAccent)
                }
              }}
              placeholder="#3b82f6"
              className="h-9 flex-1 max-w-[10rem] rounded-md border border-strong px-2 text-sm font-mono focus:outline-none focus:border-strong"
            />
            <span
              aria-hidden
              className="h-9 w-9 rounded-md border border-default"
              style={{ backgroundColor: 'var(--glyph-accent)' }}
              title={t('appearanceSection.livePreviewTitle')}
            />
          </div>
        </SettingRow>
      </div>

      {/* Phase 3 startup-perf: splash-on-launch toggle. Lives at the
       *  bottom of Appearance because it's a launch-time visual choice,
       *  same conceptual category as theme + accent. Restart required —
       *  read in Rust at process start. */}
      <div className="rounded-lg border border-default bg-surface-0 mt-6">
        <SettingRow
          label={t('appearanceSection.showSplashOnLaunch.label')}
          hint={t('appearanceSection.showSplashOnLaunch.hint')}
          resetDisabled={
            showSplash === (defaultAppearance.showSplashOnLaunch ?? true)
          }
          onReset={() =>
            setShowSplash(defaultAppearance.showSplashOnLaunch ?? true)
          }
        >
          <ToggleSwitch
            checked={showSplash}
            onChange={setShowSplash}
            label={showSplash ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>

      <p className="text-xs text-fg-3 mt-3 leading-relaxed">
        {t('appearanceSection.soon')}
      </p>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Typography section
// ──────────────────────────────────────────────────────────────────────
interface TypographySectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultTypography: TypographySettingsShape
}

function TypographySection({
  settings,
  onPatch,
  defaultTypography,
}: TypographySectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.typography ?? defaultTypography
  const SANS_LABELS = sansLabelsOf(t as TFn)
  const MONO_LABELS = monoLabelsOf(t as TFn)

  const patchTypography = useCallback(
    (patch: Partial<TypographySettingsShape>) => {
      console.info('[glyph settings] typography changed', { patch })
      onPatch({ typography: { ...current, ...patch } })
    },
    [current, onPatch]
  )

  return (
    <section aria-labelledby="settings-typography-heading">
      <header className="mb-5">
        <h2
          id="settings-typography-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('typographySection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('typographySection.subtitle')}
        </p>
      </header>

      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('typographySection.chatFont')}
          hint={t('typographySection.chatFontHint')}
          resetDisabled={current.fontFamily === defaultTypography.fontFamily}
          onReset={() =>
            patchTypography({ fontFamily: defaultTypography.fontFamily })
          }
        >
          <FontChoice
            value={current.fontFamily}
            labels={SANS_LABELS}
            onChange={(v) => patchTypography({ fontFamily: v })}
          />
        </SettingRow>

        <SettingRow
          label={t('typographySection.monoFont')}
          hint={t('typographySection.monoFontHint')}
          resetDisabled={
            current.monoFontFamily === defaultTypography.monoFontFamily
          }
          onReset={() =>
            patchTypography({ monoFontFamily: defaultTypography.monoFontFamily })
          }
        >
          <FontChoice
            value={current.monoFontFamily}
            labels={MONO_LABELS}
            onChange={(v) => patchTypography({ monoFontFamily: v })}
          />
        </SettingRow>

        <SettingRow
          label={t('typographySection.chatSize')}
          hint={t('typographySection.chatSizeHint')}
          resetDisabled={current.chatFontSize === defaultTypography.chatFontSize}
          onReset={() =>
            patchTypography({ chatFontSize: defaultTypography.chatFontSize })
          }
        >
          <NumberStepper
            value={current.chatFontSize}
            min={11}
            max={22}
            step={1}
            unit="px"
            onChange={(v) => patchTypography({ chatFontSize: v })}
          />
        </SettingRow>

        <SettingRow
          label={t('typographySection.codeSize')}
          hint={t('typographySection.codeSizeHint')}
          resetDisabled={current.monoFontSize === defaultTypography.monoFontSize}
          onReset={() =>
            patchTypography({ monoFontSize: defaultTypography.monoFontSize })
          }
        >
          <NumberStepper
            value={current.monoFontSize}
            min={9}
            max={20}
            step={1}
            unit="px"
            onChange={(v) => patchTypography({ monoFontSize: v })}
          />
        </SettingRow>

        <SettingRow
          label={t('typographySection.lineHeight')}
          hint={t('typographySection.lineHeightHint')}
          resetDisabled={current.lineHeight === defaultTypography.lineHeight}
          onReset={() =>
            patchTypography({ lineHeight: defaultTypography.lineHeight })
          }
        >
          <NumberStepper
            value={current.lineHeight}
            min={1.2}
            max={2.2}
            step={0.1}
            unit=""
            decimals={1}
            onChange={(v) => patchTypography({ lineHeight: v })}
          />
        </SettingRow>
      </div>

      <p className="text-xs text-fg-3 mt-3 leading-relaxed">
        {t('typographySection.footer')}
      </p>
    </section>
  )
}

// Generic two-option pill picker for font enum choices. Keeps the
// switching surface obvious (visible options vs. dropdown) when there
// are only a handful of values.
interface FontChoiceProps<K extends string> {
  value: K
  labels: Record<K, string>
  onChange: (next: K) => void
}
function FontChoice<K extends string>({
  value,
  labels,
  onChange,
}: FontChoiceProps<K>) {
  const keys = Object.keys(labels) as K[]
  return (
    <div role="radiogroup" className="inline-flex rounded-md border border-strong overflow-hidden">
      {keys.map((k) => {
        const picked = k === value
        return (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={picked}
            onClick={() => onChange(k)}
            className={
              'px-3 py-1.5 text-sm transition-colors ' +
              (picked
                ? 'bg-fg-1 text-white'
                : 'bg-surface-0 text-fg-1 hover:bg-surface-1')
            }
          >
            {labels[k]}
          </button>
        )
      })}
    </div>
  )
}

// Number with explicit ± buttons + direct typing. Stepper feels more
// "lazy-user" than a slider for whole-px values where every step has
// a discrete effect.
interface NumberStepperProps {
  value: number
  min: number
  max: number
  step: number
  unit: string
  decimals?: number
  onChange: (next: number) => void
}
function NumberStepper({
  value,
  min,
  max,
  step,
  unit,
  decimals = 0,
  onChange,
}: NumberStepperProps) {
  const { t } = useTranslation('settings')
  const [draft, setDraft] = useState<string>(value.toFixed(decimals))
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mirrors numeric prop into the editable text buffer; the .toFixed string is stable when value/decimals don't change so React bails out.
    setDraft(value.toFixed(decimals))
  }, [value, decimals])

  const commit = useCallback(
    (raw: string) => {
      const n = parseFloat(raw)
      if (!Number.isFinite(n)) {
        setDraft(value.toFixed(decimals))
        return
      }
      const clamped = Math.min(max, Math.max(min, n))
      const rounded = parseFloat(clamped.toFixed(decimals))
      if (rounded !== value) onChange(rounded)
      else setDraft(value.toFixed(decimals))
    },
    [value, min, max, decimals, onChange]
  )

  return (
    <div className="inline-flex items-stretch rounded-md border border-strong overflow-hidden">
      <button
        type="button"
        onClick={() => commit((value - step).toFixed(decimals))}
        disabled={value <= min}
        className="px-2.5 text-fg-2 hover:bg-surface-1 disabled:text-fg-3 disabled:cursor-default"
        aria-label={t('common.decrease')}
      >
        −
      </button>
      <input
        type="text"
        inputMode="decimal"
        dir="ltr"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit(draft)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setDraft(value.toFixed(decimals))
          }
        }}
        className="w-16 text-center text-sm font-mono border-x border-strong focus:outline-none focus:bg-surface-1"
      />
      <button
        type="button"
        onClick={() => commit((value + step).toFixed(decimals))}
        disabled={value >= max}
        className="px-2.5 text-fg-2 hover:bg-surface-1 disabled:text-fg-3 disabled:cursor-default"
        aria-label={t('common.increase')}
      >
        +
      </button>
      {unit && (
        <span className="px-2 flex items-center text-xs text-fg-2 bg-surface-1 border-r border-strong">
          {unit}
        </span>
      )}
    </div>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Layout & density section
// ──────────────────────────────────────────────────────────────────────
interface LayoutSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultLayout: LayoutSettingsShape
}

function LayoutSection({ settings, onPatch, defaultLayout }: LayoutSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.layout ?? defaultLayout
  const DENSITY_LABELS = densityLabelsOf(t as TFn)

  const patchLayout = useCallback(
    (patch: Partial<LayoutSettingsShape>) => {
      console.info('[glyph settings] layout changed', { patch })
      onPatch({ layout: { ...current, ...patch } })
    },
    [current, onPatch]
  )

  return (
    <section aria-labelledby="settings-layout-heading">
      <header className="mb-5">
        <h2
          id="settings-layout-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('layoutSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('layoutSection.subtitle')}
        </p>
      </header>

      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('layoutSection.density')}
          hint={t('layoutSection.densityHint')}
          resetDisabled={current.density === defaultLayout.density}
          onReset={() => patchLayout({ density: defaultLayout.density })}
        >
          <div role="radiogroup" className="inline-flex rounded-md border border-strong overflow-hidden">
            {(Object.keys(DENSITY_LABELS) as DensityShape[]).map((k) => {
              const picked = k === current.density
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  onClick={() => patchLayout({ density: k })}
                  title={DENSITY_LABELS[k].hint}
                  className={
                    'px-3 py-1.5 text-sm transition-colors ' +
                    (picked
                      ? 'bg-fg-1 text-white'
                      : 'bg-surface-0 text-fg-1 hover:bg-surface-1')
                  }
                >
                  {DENSITY_LABELS[k].label}
                </button>
              )
            })}
          </div>
        </SettingRow>

        <SettingRow
          label={t('layoutSection.composerHeight')}
          hint={t('layoutSection.composerHeightHint')}
          resetDisabled={
            current.composerMinHeight === defaultLayout.composerMinHeight
          }
          onReset={() =>
            patchLayout({ composerMinHeight: defaultLayout.composerMinHeight })
          }
        >
          <NumberStepper
            value={current.composerMinHeight}
            min={36}
            max={600}
            step={4}
            unit="px"
            onChange={(v) => patchLayout({ composerMinHeight: v })}
          />
        </SettingRow>
      </div>

      <p className="text-xs text-fg-3 mt-3 leading-relaxed">
        {t('layoutSection.soon')}
      </p>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Composer behavior section
// ──────────────────────────────────────────────────────────────────────
interface ComposerSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultComposer: ComposerSettingsShape
}

function ComposerSection({ settings, onPatch, defaultComposer }: ComposerSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.composer ?? defaultComposer

  const patchComposer = useCallback(
    (patch: Partial<ComposerSettingsShape>) => {
      console.info('[glyph settings] composer changed', { patch })
      onPatch({ composer: { ...current, ...patch } })
    },
    [current, onPatch]
  )

  return (
    <section aria-labelledby="settings-composer-heading">
      <header className="mb-5">
        <h2
          id="settings-composer-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('composerSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('composerSection.subtitle')}
        </p>
      </header>

      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('composerSection.submitOnEnter')}
          hint={t('composerSection.submitOnEnterHint')}
          resetDisabled={current.submitOnEnter === defaultComposer.submitOnEnter}
          onReset={() =>
            patchComposer({ submitOnEnter: defaultComposer.submitOnEnter })
          }
        >
          <ToggleSwitch
            checked={current.submitOnEnter}
            onChange={(v) => patchComposer({ submitOnEnter: v })}
            label={current.submitOnEnter ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        {/* _plans/2026-05-28-skills-palette-section.md — show / hide
            user-installed and plugin skills in the slash-command palette. */}
        <SettingRow
          label={t('composerSection.includeInstalledSkills')}
          hint={t('composerSection.includeInstalledSkillsHint')}
          resetDisabled={
            (current.includeInstalledSkills ?? true) ===
            (defaultComposer.includeInstalledSkills ?? true)
          }
          onReset={() =>
            patchComposer({
              includeInstalledSkills:
                defaultComposer.includeInstalledSkills ?? true,
            })
          }
        >
          <ToggleSwitch
            checked={current.includeInstalledSkills ?? true}
            onChange={(v) => patchComposer({ includeInstalledSkills: v })}
            label={
              (current.includeInstalledSkills ?? true)
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
      </div>

      <p className="text-xs text-fg-3 mt-3 leading-relaxed">
        {t('composerSection.soon')}
      </p>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Chat transcript section (_plans/2026-05-24-hide-bubbles.md Phase 7)
// ──────────────────────────────────────────────────────────────────────
interface ChatSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultChat: ChatSettingsShape
}

function ChatSection({ settings, onPatch, defaultChat }: ChatSectionProps) {
  const { t } = useTranslation('settings')
  const currentChat = settings.chat ?? defaultChat
  const defaultHide = defaultChat.hide ?? {}
  const currentHide = currentChat.hide ?? defaultHide

  const patchHide = useCallback(
    (patch: Partial<ChatHideSettingsShape>) => {
      console.info('[glyph settings] chat.hide changed', { patch })
      onPatch({
        chat: {
          ...currentChat,
          hide: { ...currentHide, ...patch },
        },
      })
    },
    [currentChat, currentHide, onPatch]
  )

  // Resolve current values with App-side defaults as fallbacks.
  const confirmFirst = currentHide.confirmFirst === true
  const undoSeconds = currentHide.undoSeconds ?? defaultHide.undoSeconds ?? 5
  const showHiddenCount = currentHide.showHiddenCount !== false
  const includeToolCards = currentHide.includeToolCards !== false

  // _plans/2026-05-26-bubble-timestamps.md. Per-bubble HH:MM stamp +
  // floating day pills between days. Defaults mirror App-side
  // DEFAULT_CHAT_TIMESTAMPS — `enabled` and `dayDividers` default ON,
  // `format` defaults to 'auto' (locale-driven).
  const defaultTimestamps = defaultChat.timestamps ?? {}
  const currentTimestamps = currentChat.timestamps ?? defaultTimestamps
  const tsEnabled = currentTimestamps.enabled !== false
  const tsDayDividers = currentTimestamps.dayDividers !== false
  const tsFormat: ChatTimestampFormatShape = currentTimestamps.format ?? 'auto'
  const defaultTsFormat: ChatTimestampFormatShape =
    defaultTimestamps.format ?? 'auto'
  const patchTimestamps = (patch: Partial<ChatTimestampSettingsShape>) => {
    console.info('[glyph settings] chat.timestamps changed', { patch })
    onPatch({
      chat: {
        ...currentChat,
        timestamps: { ...currentTimestamps, ...patch },
      },
    })
  }

  return (
    <section aria-labelledby="settings-chat-heading">
      <header className="mb-5">
        <h2 id="settings-chat-heading" className="text-lg font-semibold text-fg-1">
          {t('chatSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">{t('chatSection.subtitle')}</p>
      </header>

      <h3 className="text-sm font-semibold text-fg-1 mb-2">
        {t('chatSection.hideGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.confirmFirst')}
          hint={t('chatSection.confirmFirstHint')}
          resetDisabled={confirmFirst === (defaultHide.confirmFirst === true)}
          onReset={() =>
            patchHide({ confirmFirst: defaultHide.confirmFirst === true })
          }
        >
          <ToggleSwitch
            checked={confirmFirst}
            onChange={(v) => patchHide({ confirmFirst: v })}
            label={confirmFirst ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>

        <SettingRow
          label={t('chatSection.undoSeconds')}
          hint={t('chatSection.undoSecondsHint')}
          resetDisabled={
            undoSeconds === (defaultHide.undoSeconds ?? 5)
          }
          onReset={() =>
            patchHide({ undoSeconds: defaultHide.undoSeconds ?? 5 })
          }
        >
          <NumberStepper
            value={undoSeconds}
            min={0}
            max={30}
            step={1}
            unit="s"
            onChange={(v) => patchHide({ undoSeconds: v })}
          />
        </SettingRow>

        <SettingRow
          label={t('chatSection.showHiddenCount')}
          hint={t('chatSection.showHiddenCountHint')}
          resetDisabled={
            showHiddenCount === (defaultHide.showHiddenCount !== false)
          }
          onReset={() =>
            patchHide({
              showHiddenCount: defaultHide.showHiddenCount !== false,
            })
          }
        >
          <ToggleSwitch
            checked={showHiddenCount}
            onChange={(v) => patchHide({ showHiddenCount: v })}
            label={showHiddenCount ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>

        <SettingRow
          label={t('chatSection.includeToolCards')}
          hint={t('chatSection.includeToolCardsHint')}
          resetDisabled={
            includeToolCards === (defaultHide.includeToolCards !== false)
          }
          onReset={() =>
            patchHide({
              includeToolCards: defaultHide.includeToolCards !== false,
            })
          }
        >
          <ToggleSwitch
            checked={includeToolCards}
            onChange={(v) => patchHide({ includeToolCards: v })}
            label={includeToolCards ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>

      {/* _plans/2026-05-26-bubble-timestamps.md. Bubble timestamps +
          day-divider pills + 12h/24h override. */}
      <h3 className="text-sm font-semibold text-fg-1 mt-6 mb-2">
        {t('chatSection.timestampsGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.tsEnabled')}
          hint={t('chatSection.tsEnabledHint')}
          resetDisabled={tsEnabled === (defaultTimestamps.enabled !== false)}
          onReset={() =>
            patchTimestamps({
              enabled: defaultTimestamps.enabled !== false,
            })
          }
        >
          <ToggleSwitch
            checked={tsEnabled}
            onChange={(v) => patchTimestamps({ enabled: v })}
            label={tsEnabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>

        <SettingRow
          label={t('chatSection.tsDayDividers')}
          hint={t('chatSection.tsDayDividersHint')}
          resetDisabled={
            tsDayDividers === (defaultTimestamps.dayDividers !== false)
          }
          onReset={() =>
            patchTimestamps({
              dayDividers: defaultTimestamps.dayDividers !== false,
            })
          }
        >
          <ToggleSwitch
            checked={tsDayDividers}
            onChange={(v) => patchTimestamps({ dayDividers: v })}
            label={tsDayDividers ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>

        <SettingRow
          label={t('chatSection.tsFormat')}
          hint={t('chatSection.tsFormatHint')}
          resetDisabled={tsFormat === defaultTsFormat}
          onReset={() => patchTimestamps({ format: defaultTsFormat })}
        >
          {/* Native <select>: matches the existing SessionDefaults
              dropdowns (rounded border, surface-0 bg, dark-mode
              friendly via colorScheme). */}
          <select
            value={tsFormat}
            onChange={(e) =>
              patchTimestamps({
                format: e.target.value as ChatTimestampFormatShape,
              })
            }
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            <option value="auto">{t('chatSection.tsFormatAuto')}</option>
            <option value="12h">{t('chatSection.tsFormat12h')}</option>
            <option value="24h">{t('chatSection.tsFormat24h')}</option>
          </select>
        </SettingRow>
      </div>

      {/* _plans/2026-05-26-todos.md PR5. Per-session todo list. Four
          toggles — master enable, parser fallback, system-prompt
          nudge, auto-open sidebar on first todo. All four default ON
          so the feature is discoverable for a lazy user; flipping any
          off keeps the data intact but stops the visible side-effect. */}
      <TodosGroup
        currentChat={currentChat}
        defaultChat={defaultChat}
        onPatch={onPatch}
      />

      {/* _plans/2026-05-27-queue-inspector.md. Tell Claude when each
          queued message was actually written via a <glyph:queued/>
          tag prepended on drain. Sits next to todos because both
          shape what Claude sees in the prompt (model-context tuning)
          rather than how the transcript renders. */}
      <QueueGroup
        currentChat={currentChat}
        defaultChat={defaultChat}
        onPatch={onPatch}
      />

      {/* _plans/2026-05-27-md-reader-overlay.md. In-app reader for .md
          / .txt / .log mentions in chat. Master toggle + autolink
          behavior + reader display tunables. Sits last because it's
          a presentation/affordance concern, not a transcript-filtering
          one (hide/timestamps) or a persistent feature (todos). */}
      <MarkdownReaderGroup
        currentChat={currentChat}
        defaultChat={defaultChat}
        onPatch={onPatch}
      />

      {/* _plans/2026-05-28-live-activity-indicator.md. Anchored pill
          above the composer that surfaces what Claude is doing right
          now. Single on/off toggle; per-kind opt-out intentionally
          not exposed in v1. */}
      <LiveActivityGroup
        currentChat={currentChat}
        defaultChat={defaultChat}
        onPatch={onPatch}
      />

      {/* _plans/2026-05-29-sticky-prompt-header.md. Pinned header at
          the top of the chat scroll that shows the user prompt for
          the response currently in view. */}
      <StickyPromptHeaderGroup
        currentChat={currentChat}
        defaultChat={defaultChat}
        onPatch={onPatch}
      />
    </section>
  )
}

// _plans/2026-05-29-sticky-prompt-header.md. Mirrors LiveActivityGroup.
interface StickyPromptHeaderGroupProps {
  currentChat: ChatSettingsShape
  defaultChat: ChatSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}
function StickyPromptHeaderGroup({ currentChat, defaultChat, onPatch }: StickyPromptHeaderGroupProps) {
  const { t } = useTranslation('settings')
  const defaultSticky = defaultChat.stickyPromptHeader ?? {}
  const currentSticky = currentChat.stickyPromptHeader ?? defaultSticky
  const enabled = currentSticky.enabled !== false
  const defaultEnabled = defaultSticky.enabled !== false
  const patchSticky = (patch: Partial<ChatStickyPromptHeaderSettingsShape>) => {
    console.info('[glyph settings] chat.stickyPromptHeader changed', { patch })
    onPatch({
      chat: {
        ...currentChat,
        stickyPromptHeader: { ...currentSticky, ...patch },
      },
    })
  }
  return (
    <>
      <h3 className="text-sm font-semibold text-fg-1 mt-6 mb-2">
        {t('chatSection.stickyPromptHeaderGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.stickyPromptHeaderEnabled')}
          hint={t('chatSection.stickyPromptHeaderEnabledHint')}
          resetDisabled={enabled === defaultEnabled}
          onReset={() => patchSticky({ enabled: defaultEnabled })}
        >
          <ToggleSwitch
            checked={enabled}
            onChange={(v) => patchSticky({ enabled: v })}
            label={enabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>
    </>
  )
}

// _plans/2026-05-28-live-activity-indicator.md. Mirrors the
// TodosGroup / QueueGroup pattern: a small subcomponent that patches
// into chat.liveActivity without disturbing the rest of `chat`.
interface LiveActivityGroupProps {
  currentChat: ChatSettingsShape
  defaultChat: ChatSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}
function LiveActivityGroup({ currentChat, defaultChat, onPatch }: LiveActivityGroupProps) {
  const { t } = useTranslation('settings')
  const defaultLive = defaultChat.liveActivity ?? {}
  const currentLive = currentChat.liveActivity ?? defaultLive
  const enabled = currentLive.enabled !== false
  const defaultEnabled = defaultLive.enabled !== false
  const patchLive = (patch: Partial<ChatLiveActivitySettingsShape>) => {
    console.info('[glyph settings] chat.liveActivity changed', { patch })
    onPatch({
      chat: {
        ...currentChat,
        liveActivity: { ...currentLive, ...patch },
      },
    })
  }
  return (
    <>
      <h3 className="text-sm font-semibold text-fg-1 mt-6 mb-2">
        {t('chatSection.liveActivityGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.liveActivityEnabled')}
          hint={t('chatSection.liveActivityEnabledHint')}
          resetDisabled={enabled === defaultEnabled}
          onReset={() => patchLive({ enabled: defaultEnabled })}
        >
          <ToggleSwitch
            checked={enabled}
            onChange={(v) => patchLive({ enabled: v })}
            label={enabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>
    </>
  )
}

// _plans/2026-05-26-todos.md PR5. Standalone subcomponent to keep
// ChatSection from ballooning further. Mirrors the patchHide /
// patchTimestamps pattern: merges into chat.todos sub-tree without
// disturbing the rest of `chat`.
interface TodosGroupProps {
  currentChat: ChatSettingsShape
  defaultChat: ChatSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}
function TodosGroup({ currentChat, defaultChat, onPatch }: TodosGroupProps) {
  const { t } = useTranslation('settings')
  const defaultTodos = defaultChat.todos ?? {}
  const currentTodos = currentChat.todos ?? defaultTodos
  const enabled = currentTodos.enabled !== false
  const systemPromptNudge = currentTodos.systemPromptNudge !== false
  const injectCurrentList = currentTodos.injectCurrentList !== false
  const missedUsageReminder = currentTodos.missedUsageReminder !== false
  const autoOpen = currentTodos.autoOpenOnFirstTodo !== false
  const patchTodos = (patch: Partial<ChatTodosSettingsShape>) => {
    console.info('[glyph settings] chat.todos changed', { patch })
    onPatch({
      chat: {
        ...currentChat,
        todos: { ...currentTodos, ...patch },
      },
    })
  }
  return (
    <>
      <h3 className="text-sm font-semibold text-fg-1 mt-6 mb-2">
        {t('chatSection.todosGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.todosEnabled')}
          hint={t('chatSection.todosEnabledHint')}
          resetDisabled={enabled === (defaultTodos.enabled !== false)}
          onReset={() => patchTodos({ enabled: defaultTodos.enabled !== false })}
        >
          <ToggleSwitch
            checked={enabled}
            onChange={(v) => patchTodos({ enabled: v })}
            label={enabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('chatSection.todosAutoOpen')}
          hint={t('chatSection.todosAutoOpenHint')}
          resetDisabled={
            autoOpen === (defaultTodos.autoOpenOnFirstTodo !== false)
          }
          onReset={() =>
            patchTodos({
              autoOpenOnFirstTodo: defaultTodos.autoOpenOnFirstTodo !== false,
            })
          }
        >
          <ToggleSwitch
            checked={autoOpen}
            onChange={(v) => patchTodos({ autoOpenOnFirstTodo: v })}
            label={autoOpen ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>

      <h4 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mt-5 mb-2">
        {t('chatSection.todosReinforcementGroupTitle')}
      </h4>
      <p className="text-xs text-fg-3 mb-2">
        {t('chatSection.todosReinforcementGroupHint')}
      </p>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.todosSystemPromptNudge')}
          hint={t('chatSection.todosSystemPromptNudgeHint')}
          resetDisabled={
            systemPromptNudge === (defaultTodos.systemPromptNudge !== false)
          }
          onReset={() =>
            patchTodos({
              systemPromptNudge: defaultTodos.systemPromptNudge !== false,
            })
          }
        >
          <ToggleSwitch
            checked={systemPromptNudge}
            onChange={(v) => patchTodos({ systemPromptNudge: v })}
            label={
              systemPromptNudge ? t('common.enabled') : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('chatSection.todosInjectCurrentList')}
          hint={t('chatSection.todosInjectCurrentListHint')}
          resetDisabled={
            injectCurrentList === (defaultTodos.injectCurrentList !== false)
          }
          onReset={() =>
            patchTodos({
              injectCurrentList: defaultTodos.injectCurrentList !== false,
            })
          }
        >
          <ToggleSwitch
            checked={injectCurrentList}
            onChange={(v) => patchTodos({ injectCurrentList: v })}
            label={
              injectCurrentList ? t('common.enabled') : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('chatSection.todosMissedUsageReminder')}
          hint={t('chatSection.todosMissedUsageReminderHint')}
          resetDisabled={
            missedUsageReminder ===
            (defaultTodos.missedUsageReminder !== false)
          }
          onReset={() =>
            patchTodos({
              missedUsageReminder:
                defaultTodos.missedUsageReminder !== false,
            })
          }
        >
          <ToggleSwitch
            checked={missedUsageReminder}
            onChange={(v) => patchTodos({ missedUsageReminder: v })}
            label={
              missedUsageReminder ? t('common.enabled') : t('common.disabled')
            }
          />
        </SettingRow>
      </div>
    </>
  )
}

// _plans/2026-05-27-queue-inspector.md. Single-toggle subcomponent for
// the queue-drain protocol. Mirrors the TodosGroup pattern: merges
// into chat.queue sub-tree without disturbing the rest of `chat`.
// One control — whether the <glyph:queued/> timing tag is prepended
// when a queued message reaches Claude. Default ON; flipping off
// makes queued sends look identical to immediate ones.
interface QueueGroupProps {
  currentChat: ChatSettingsShape
  defaultChat: ChatSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}
function QueueGroup({ currentChat, defaultChat, onPatch }: QueueGroupProps) {
  const { t } = useTranslation('settings')
  const defaultQueue = defaultChat.queue ?? {}
  const currentQueue = currentChat.queue ?? defaultQueue
  const tellClaude = currentQueue.tellClaudeWhenQueued !== false
  const patchQueue = (patch: Partial<ChatQueueSettingsShape>) => {
    console.info('[glyph settings] chat.queue changed', { patch })
    onPatch({
      chat: {
        ...currentChat,
        queue: { ...currentQueue, ...patch },
      },
    })
  }
  return (
    <>
      <h3 className="text-sm font-semibold text-fg-1 mt-6 mb-2">
        {t('chatSection.queueGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.queueTellClaudeWhenQueued')}
          hint={t('chatSection.queueTellClaudeWhenQueuedHint')}
          resetDisabled={
            tellClaude === (defaultQueue.tellClaudeWhenQueued !== false)
          }
          onReset={() =>
            patchQueue({
              tellClaudeWhenQueued: defaultQueue.tellClaudeWhenQueued !== false,
            })
          }
        >
          <ToggleSwitch
            checked={tellClaude}
            onChange={(v) => patchQueue({ tellClaudeWhenQueued: v })}
            label={tellClaude ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>
    </>
  )
}

// _plans/2026-05-27-md-reader-overlay.md. Standalone subcomponent for
// the in-app reader settings. Mirrors the TodosGroup pattern: merges
// into chat.markdownReader sub-tree without disturbing the rest of
// `chat`. Six controls — master toggle, plain-text autolink, allowed
// extensions (comma-separated), font size, column width, max file
// size (MB). Defaults chosen so a lazy user (rule 10) gets the
// obvious behavior without touching anything.
interface MarkdownReaderGroupProps {
  currentChat: ChatSettingsShape
  defaultChat: ChatSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}
function MarkdownReaderGroup({
  currentChat,
  defaultChat,
  onPatch,
}: MarkdownReaderGroupProps) {
  const { t } = useTranslation('settings')
  const defaults = defaultChat.markdownReader ?? {}
  const current = currentChat.markdownReader ?? defaults
  const enabled = current.enabled !== false
  const plainText = current.plainText !== false
  const extensions = current.extensions ?? defaults.extensions ?? ['md', 'txt', 'log']
  const fontSize: MdReaderFontSizeShape =
    current.fontSize ?? defaults.fontSize ?? 'medium'
  const columnWidth: MdReaderColumnWidthShape =
    current.columnWidth ?? defaults.columnWidth ?? 'medium'
  const maxFileSizeMB =
    current.maxFileSizeMB ?? defaults.maxFileSizeMB ?? 5
  const defaultExtensions = defaults.extensions ?? ['md', 'txt', 'log']
  const defaultFontSize = defaults.fontSize ?? 'medium'
  const defaultColumnWidth = defaults.columnWidth ?? 'medium'
  const defaultMaxFileSizeMB = defaults.maxFileSizeMB ?? 5

  const patchMd = (patch: Partial<ChatMarkdownReaderSettingsShape>) => {
    console.info('[glyph settings] chat.markdownReader changed', { patch })
    onPatch({
      chat: {
        ...currentChat,
        markdownReader: { ...current, ...patch },
      },
    })
  }

  // Display the extensions list as a comma-separated string. Parse on
  // change. We lowercase + strip dots + drop empties so a user typing
  // ".MD, .Txt" lands a normalized ['md','txt'].
  const extensionsText = extensions.join(', ')
  const onExtensionsChange = (raw: string) => {
    const parsed = raw
      .split(',')
      .map((e) => e.trim().toLowerCase().replace(/^\./, ''))
      .filter((e) => e.length > 0)
    patchMd({ extensions: parsed.length > 0 ? parsed : defaultExtensions })
  }

  return (
    <>
      <h3 className="text-sm font-semibold text-fg-1 mt-6 mb-2">
        {t('chatSection.mdReaderGroupTitle')}
      </h3>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('chatSection.mdReaderEnabled')}
          hint={t('chatSection.mdReaderEnabledHint')}
          resetDisabled={enabled === (defaults.enabled !== false)}
          onReset={() => patchMd({ enabled: defaults.enabled !== false })}
        >
          <ToggleSwitch
            checked={enabled}
            onChange={(v) => patchMd({ enabled: v })}
            label={enabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('chatSection.mdReaderPlainText')}
          hint={t('chatSection.mdReaderPlainTextHint')}
          resetDisabled={plainText === (defaults.plainText !== false)}
          onReset={() => patchMd({ plainText: defaults.plainText !== false })}
        >
          <ToggleSwitch
            checked={plainText}
            onChange={(v) => patchMd({ plainText: v })}
            label={plainText ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('chatSection.mdReaderExtensions')}
          hint={t('chatSection.mdReaderExtensionsHint')}
          resetDisabled={
            extensions.join(',') === defaultExtensions.join(',')
          }
          onReset={() => patchMd({ extensions: defaultExtensions })}
        >
          <input
            type="text"
            value={extensionsText}
            onChange={(e) => onExtensionsChange(e.target.value)}
            placeholder="md, txt, log"
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm font-mono w-40 focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
            dir="ltr"
          />
        </SettingRow>
        <SettingRow
          label={t('chatSection.mdReaderFontSize')}
          hint={t('chatSection.mdReaderFontSizeHint')}
          resetDisabled={fontSize === defaultFontSize}
          onReset={() => patchMd({ fontSize: defaultFontSize })}
        >
          <select
            value={fontSize}
            onChange={(e) =>
              patchMd({ fontSize: e.target.value as MdReaderFontSizeShape })
            }
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            <option value="small">{t('chatSection.mdReaderFontSmall')}</option>
            <option value="medium">{t('chatSection.mdReaderFontMedium')}</option>
            <option value="large">{t('chatSection.mdReaderFontLarge')}</option>
          </select>
        </SettingRow>
        <SettingRow
          label={t('chatSection.mdReaderColumnWidth')}
          hint={t('chatSection.mdReaderColumnWidthHint')}
          resetDisabled={columnWidth === defaultColumnWidth}
          onReset={() => patchMd({ columnWidth: defaultColumnWidth })}
        >
          <select
            value={columnWidth}
            onChange={(e) =>
              patchMd({
                columnWidth: e.target.value as MdReaderColumnWidthShape,
              })
            }
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            <option value="narrow">{t('chatSection.mdReaderWidthNarrow')}</option>
            <option value="medium">{t('chatSection.mdReaderWidthMedium')}</option>
            <option value="wide">{t('chatSection.mdReaderWidthWide')}</option>
          </select>
        </SettingRow>
        <SettingRow
          label={t('chatSection.mdReaderMaxFileSizeMB')}
          hint={t('chatSection.mdReaderMaxFileSizeMBHint')}
          resetDisabled={maxFileSizeMB === defaultMaxFileSizeMB}
          onReset={() => patchMd({ maxFileSizeMB: defaultMaxFileSizeMB })}
        >
          <NumberStepper
            value={maxFileSizeMB}
            min={1}
            max={50}
            step={1}
            unit="MB"
            onChange={(v) => patchMd({ maxFileSizeMB: v })}
          />
        </SettingRow>
      </div>
    </>
  )
}

// Simple on/off pill toggle. Keeps the affordance obvious - a click on
// the pill flips state; the label inside reads as the current value.
interface ToggleSwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
}
function ToggleSwitch({ checked, onChange, label }: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={
        'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors ' +
        (checked
          ? 'border-fg-1 bg-fg-1 text-white'
          : 'border-strong bg-surface-0 text-fg-1 hover:bg-surface-1')
      }
    >
      <span
        aria-hidden
        className={
          'w-2.5 h-2.5 rounded-full ' + (checked ? 'bg-surface-0' : 'bg-border-strong')
        }
      />
      {label}
    </button>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Diagnostics section (unchanged from PR-1 except for hints)
// ──────────────────────────────────────────────────────────────────────
interface DiagnosticsSectionProps {
  settings: GlyphSettingsShape
  // PR-4: when true, the Reset-all confirmation is pre-armed (one
  // click executes). Set by App's Ctrl+Shift+R safe-mode shortcut so
  // the user lands here ready to commit.
  initialResetArmed?: boolean
}

// Mirrors the Rust BugBundle struct (Day 9-10 trust floor). The `body`
// is already redacted server-side by `redact_bundle`; the URL is the
// pre-filled GitHub issue draft for one-click submission.
interface BugBundleShape {
  body: string
  issueDraftUrl: string
}

function DiagnosticsSection({
  settings,
  initialResetArmed,
}: DiagnosticsSectionProps) {
  const { t } = useTranslation('settings')
  // PR-4: pre-arm the destructive confirmation when entering via
  // Ctrl+Shift+R. One click in that flow executes the reset.
  const [resetPending, setResetPending] = useState(
    initialResetArmed ?? false
  )
  const [lastBackupPath, setLastBackupPath] = useState<string | null>(null)
  const [resetError, setResetError] = useState<string | null>(null)

  // Bug-report bundle (Day 9-10 trust floor). Lazy-built — invoked only
  // when the user clicks "Generate bundle." The redactor strips
  // absolute paths, Anthropic keys, and Authorization: Bearer tokens
  // before the body ever reaches the user's clipboard or browser.
  // Verified by the redact_tests in src-tauri/src/lib.rs.
  const [bundle, setBundle] = useState<BugBundleShape | null>(null)
  const [bundleLoading, setBundleLoading] = useState(false)
  const [bundleError, setBundleError] = useState<string | null>(null)
  const [bundleCopied, setBundleCopied] = useState(false)
  const generateBundle = useCallback(() => {
    console.info('[trust bundle] generate start')
    setBundleLoading(true)
    setBundleError(null)
    setBundleCopied(false)
    invoke<BugBundleShape>('trust_bug_bundle')
      .then((b) => {
        console.info('[trust bundle] generated', {
          bodyLen: b.body.length,
          urlLen: b.issueDraftUrl.length,
        })
        setBundle(b)
      })
      .catch((e) => {
        const msg = typeof e === 'string' ? e : String(e)
        console.info('[trust bundle] generate failed', { error: msg })
        setBundleError(msg)
      })
      .finally(() => setBundleLoading(false))
  }, [])
  const copyBundle = useCallback(async () => {
    if (!bundle) return
    try {
      await navigator.clipboard.writeText(bundle.body)
      console.info('[trust bundle] copied to clipboard')
      setBundleCopied(true)
      window.setTimeout(() => setBundleCopied(false), 2000)
    } catch (e) {
      const msg = typeof e === 'string' ? e : String(e)
      console.info('[trust bundle] copy failed', { error: msg })
      setBundleError(msg)
    }
  }, [bundle])
  const openIssueDraft = useCallback(() => {
    if (!bundle) return
    console.info('[trust bundle] open issue draft', {
      urlLen: bundle.issueDraftUrl.length,
    })
    void openUrl(bundle.issueDraftUrl)
  }, [bundle])

  const handleResetAll = useCallback(async () => {
    if (!resetPending) {
      // Two-click confirm - the first click shows the warning and arms
      // the destructive action; the second click within the same render
      // commits. Avoids a modal for a power-user action while keeping
      // accidental clicks safe.
      setResetPending(true)
      console.info('[glyph settings] reset all - confirm armed')
      return
    }
    try {
      console.info('[glyph backend] invoke glyph_reset_settings_now')
      const backup = await invoke<string>('glyph_reset_settings_now')
      console.info('[glyph settings] reset all - backup written', { backup })
      setLastBackupPath(backup || '(no previous file)')
      setResetError(null)
    } catch (e) {
      console.error('[glyph settings] reset all failed', e)
      setResetError(String(e))
    } finally {
      setResetPending(false)
    }
  }, [resetPending])

  return (
    <section aria-labelledby="settings-diagnostics-heading">
      <header className="mb-5">
        <h2
          id="settings-diagnostics-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('diagnostics.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('diagnostics.subtitle')}
        </p>
      </header>

      <dl className="rounded-lg border border-default bg-surface-0 divide-y divide-border-default">
        <div className="px-4 py-3 flex items-baseline justify-between gap-4">
          <dt className="text-sm text-fg-1">{t('diagnostics.schemaVersion')}</dt>
          <dd className="text-sm font-mono text-fg-1" dir="ltr">
            {settings.schemaVersion}
          </dd>
        </div>
        <div className="px-4 py-3 flex items-baseline justify-between gap-4">
          <dt className="text-sm text-fg-1">{t('diagnostics.settingsFile')}</dt>
          <dd className="text-xs font-mono text-fg-2" dir="ltr">
            glyph-settings.json
            <br />
            <span className="text-fg-3">
              app_local_data_dir
            </span>
          </dd>
        </div>
      </dl>

      <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-4">
        <h3 className="text-sm font-semibold text-amber-900">{t('diagnostics.resetAll')}</h3>
        <p className="text-xs text-amber-800 mt-1 leading-relaxed">
          {t('diagnostics.resetAllBody')}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={handleResetAll}
            className={
              'text-xs px-3 py-1.5 rounded-md border transition-colors ' +
              (resetPending
                ? 'border-red-300 bg-red-100 text-red-900 hover:bg-red-200'
                : 'border-amber-300 bg-surface-0 text-amber-900 hover:bg-amber-100')
            }
          >
            {resetPending ? t('diagnostics.resetConfirm') : t('diagnostics.resetAction')}
          </button>
          {resetPending && (
            <button
              type="button"
              onClick={() => {
                setResetPending(false)
                console.info('[glyph settings] reset all - cancelled')
              }}
              className="text-xs px-2 py-1.5 rounded-md text-amber-900 hover:bg-amber-100"
            >
              {t('diagnostics.cancel')}
            </button>
          )}
        </div>
        {lastBackupPath && (
          <p className="mt-3 text-xs text-amber-900" dir="ltr">
            ✓ Backup: <span className="font-mono">{lastBackupPath}</span>
            <br />
            <span className="text-amber-700">
              Reload Glyph to apply defaults.
            </span>
          </p>
        )}
        {resetError && (
          <p className="mt-3 text-xs text-red-700" dir="ltr">
            ✗ {resetError}
          </p>
        )}
      </div>

      <div className="mt-6 rounded-lg border border-default bg-surface-1 p-4">
        <h3 className="text-sm font-semibold text-fg-1">{t('diagnostics.rescueTitle')}</h3>
        <p className="text-xs text-fg-1 mt-1 leading-relaxed">
          {t('diagnostics.rescueBody')}
        </p>
        <pre
          dir="ltr"
          className="mt-2 text-xs font-mono bg-fg-1 text-surface-0 rounded-md p-3 overflow-x-auto"
        >
{`glyph --reset-settings`}
        </pre>
      </div>

      {/* Bug-report bundle (Day 9-10 trust floor). Lives inside
       *  Diagnostics so it sits next to "Reset all" / rescue — both
       *  are read-the-fine-print actions the lazy-user (rule 10)
       *  rarely sees, but power users open Diagnostics when something
       *  is wrong and expect a one-click handoff to a bug report. */}
      <div className="mt-6 rounded-lg border border-default bg-surface-1 p-4">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('diagnostics.bugBundle.title')}
        </h3>
        <p className="text-xs text-fg-1 mt-1 leading-relaxed">
          {t('diagnostics.bugBundle.body')}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={generateBundle}
            disabled={bundleLoading}
            className="text-xs px-3 py-1.5 rounded-md border border-strong bg-surface-0 text-fg-1 hover:bg-surface-1 disabled:opacity-50"
          >
            {bundleLoading
              ? t('diagnostics.bugBundle.generating')
              : bundle
              ? t('diagnostics.bugBundle.regenerate')
              : t('diagnostics.bugBundle.generate')}
          </button>
          {bundle && (
            <>
              <button
                type="button"
                onClick={copyBundle}
                className="text-xs px-3 py-1.5 rounded-md border border-strong bg-surface-0 text-fg-1 hover:bg-surface-1"
              >
                {bundleCopied
                  ? t('diagnostics.bugBundle.copied')
                  : t('diagnostics.bugBundle.copy')}
              </button>
              <button
                type="button"
                onClick={openIssueDraft}
                className="text-xs px-3 py-1.5 rounded-md bg-fg-1 text-white hover:opacity-90"
              >
                {t('diagnostics.bugBundle.openIssueDraft')}
              </button>
            </>
          )}
        </div>
        {bundleError && (
          <p className="mt-3 text-xs text-red-700" role="alert" dir="ltr">
            ✗ {bundleError}
          </p>
        )}
        {bundle && (
          <pre
            dir="ltr"
            className="mt-3 max-h-64 overflow-auto rounded border border-default bg-bg-2 p-2 text-[11px] leading-snug font-mono text-fg-1 whitespace-pre-wrap break-words"
          >
            {bundle.body}
          </pre>
        )}
      </div>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// PR-3 sections - Defaults for new sessions, Code viewer, Window,
// Keybindings (read-only). All follow the same row pattern as PR-2.
// ──────────────────────────────────────────────────────────────────────

const sessionPermissionLabelsOf = (
  t: TFn
): Record<SessionPermissionShape, string> => ({
  default: t('sessionPermissions.default'),
  acceptEdits: t('sessionPermissions.acceptEdits'),
  plan: t('sessionPermissions.plan'),
  auto: t('sessionPermissions.auto'),
  bypassPermissions: t('sessionPermissions.bypassPermissions'),
})
const sessionEffortLabelsOf = (
  t: TFn
): Record<SessionEffortShape, string> => ({
  inherit: t('sessionEfforts.inherit'),
  none: t('sessionEfforts.none'),
  low: t('sessionEfforts.low'),
  medium: t('sessionEfforts.medium'),
  high: t('sessionEfforts.high'),
  xhigh: t('sessionEfforts.xhigh'),
  max: t('sessionEfforts.max'),
})
const codeViewerThemeLabelsOf = (
  t: TFn
): Record<CodeViewerThemeShape, string> => ({
  'vscode-light': t('codeViewerThemes.vscode-light'),
  'vscode-dark': t('codeViewerThemes.vscode-dark'),
  auto: t('codeViewerThemes.auto'),
})

// ──────────────────────────────────────────────────────────────────────
// AccountsSection — Phase 0.5 multi-account management.
//
// Lists the accounts registered in app_local_data_dir/accounts.json,
// each row showing color dot + label + status + actions. The "Add
// account" button opens an inline modal that creates a new account row
// (via `glyph_add_account`) and immediately spawns `claude auth login`
// against the new account's configDir (via `glyph_login_account`).
//
// First time the user adds a SECOND account, the ToS click-through
// gate fires (per the 2026-05-17 council ruling — see
// _plans/2026-05-17-glyph-multi-account.md). Ack'd once, never shown
// again unless accounts.json is wiped.
//
// PR3 scope: list + add + remove + refresh + set-default. Inline
// rename / color picker are PR4 polish.
// ──────────────────────────────────────────────────────────────────────

interface AccountLastKnownShape {
  email: string | null
  org: string | null
  subscription: string | null
  authMethod: string | null
  loggedIn: boolean | null
  expiresAt: number | null
  checkedAt: number | null
}
interface AccountShape {
  id: string
  label: string
  color: string
  addedAt: number
  lastKnown: AccountLastKnownShape
}
interface AccountsFileShape {
  schemaVersion: number
  accounts: AccountShape[]
  defaultAccountId: string | null
  perWindowAccount: Record<string, string>
  multiAccountToSAcknowledgedAt: number | null
}
interface OpenSessionRefShape {
  uid: string
  title: string
  window_label: string
}
type RemoveAccountResultShape =
  | { kind: 'removed'; remaining: number; new_default: string | null }
  | {
      kind: 'in_use'
      sessions: OpenSessionRefShape[]
      archived_count: number
      window_labels: string[]
    }
type AddMode = 'claudeai' | 'console'
interface LoginInFlight {
  accountId: string
  label: string
  mode: AddMode
  url: string | null
  error: string | null
}
interface RemoveConfirm {
  account: AccountShape
  in_use?: {
    sessions: OpenSessionRefShape[]
    archived_count: number
    window_labels: string[]
  }
}
type AddModalState =
  | { kind: 'closed' }
  | { kind: 'form'; label: string; mode: AddMode }
  | { kind: 'tos'; label: string; mode: AddMode }
type ReLoginModalState =
  | { kind: 'closed' }
  | { kind: 'form'; acct: AccountShape; mode: AddMode }

// Mirror of the backend's ACCOUNT_PALETTE in lib.rs. Kept in sync by
// convention — both lists are the same 12 hex values, in the same
// order, so the picker's swatches match what the backend's auto-
// assign would have picked. If you add a color here, add it in
// src-tauri/src/lib.rs::ACCOUNT_PALETTE too.
const ACCOUNT_PALETTE: ReadonlyArray<string> = [
  '#3b82f6', // blue
  '#10b981', // emerald
  '#f59e0b', // amber
  '#ef4444', // red
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#14b8a6', // teal
  '#f97316', // orange
  '#6366f1', // indigo
  '#84cc16', // lime
  '#06b6d4', // cyan
  '#a855f7', // purple
]

// ──────────────────────────────────────────────────────────────────────
// Privacy & Updates — Phase 1 trust floor. Three opt-in send toggles +
// auto-update behavior. Everything send-side is OFF by default; the
// passive update-check defaults ON because it transmits nothing about
// the user (HEAD on a public manifest). Backend wiring lands in Days 4+
// (crash hook → atomic log; updater plugin → signed manifest). For now
// this section is the consent contract: nothing the later phases add
// can send anything unless one of these flags is true. See
// _plans/2026-05-19-glyph-v1-phase1-trust-floor.md.
// ──────────────────────────────────────────────────────────────────────

interface PrivacySectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultPrivacy: PrivacySettingsShape
}

// Mirrors the Rust CrashEntry struct in src-tauri/src/lib.rs (Day 4
// trust floor). camelCase via #[serde(rename = ...)] on the Rust side.
interface CrashEntryShape {
  filename: string
  timestampMs: number
  sizeBytes: number
}

// Mirrors the Rust UpdateInfo struct (Day 6–8). Tauri's updater plugin
// already returns Some(update) | None, so the Rust side maps that to a
// nullable JSON value — `null` means no update available, an object
// means there's one ready.
interface UpdateInfoShape {
  version: string
  currentVersion: string
  body: string | null
  date: string | null
}

function PrivacySection({
  settings,
  onPatch,
  defaultPrivacy,
}: PrivacySectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.privacy ?? defaultPrivacy
  const patchPrivacy = useCallback(
    (patch: Partial<PrivacySettingsShape>) => {
      console.info('[glyph privacy] changed', { patch })
      onPatch({ privacy: { ...current, ...patch } })
    },
    [current, onPatch]
  )

  // _plans/2026-05-25-legacy-global-sessions-routing.md Option E.
  // Toggle for showing pre-Glyph `~/.claude/projects/` sessions in the
  // right sidebar. Flipping the toggle from OFF → ON the FIRST time
  // (acknowledged !== true) opens a consent modal that explains the
  // isolation tradeoff — confirming the modal persists
  // `legacyGlobalAcknowledged: true` so subsequent flips don't re-prompt.
  const sidebarSettings = settings.sidebar ?? {}
  const showLegacy = sidebarSettings.showLegacyGlobalSessions === true
  const legacyAcknowledged = sidebarSettings.legacyGlobalAcknowledged === true
  const [legacyConsentOpen, setLegacyConsentOpen] = useState(false)
  const patchSidebar = useCallback(
    (patch: Partial<SidebarSettingsShape>) => {
      console.info('[glyph privacy] sidebar changed', { patch })
      onPatch({ sidebar: { ...sidebarSettings, ...patch } })
    },
    [sidebarSettings, onPatch]
  )
  const onLegacyToggleChange = useCallback(
    (next: boolean) => {
      if (next && !legacyAcknowledged) {
        // First time turning it on — gate on consent.
        console.info('[glyph privacy] legacy-global toggle requires consent')
        setLegacyConsentOpen(true)
        return
      }
      // Turning off OR turning on after prior consent — flip directly.
      patchSidebar({ showLegacyGlobalSessions: next })
    },
    [legacyAcknowledged, patchSidebar]
  )
  const onLegacyConsentConfirm = useCallback(() => {
    console.info('[glyph privacy] legacy-global consent granted')
    patchSidebar({
      showLegacyGlobalSessions: true,
      legacyGlobalAcknowledged: true,
    })
    setLegacyConsentOpen(false)
  }, [patchSidebar])
  const onLegacyConsentCancel = useCallback(() => {
    console.info('[glyph privacy] legacy-global consent cancelled')
    setLegacyConsentOpen(false)
  }, [])
  const APPLY_VALUES: ReadonlyArray<AutoUpdateApplyShape> = [
    'never',
    'ask',
    'auto',
  ]

  // Update check (Day 6–8). When Settings opens to this section AND the
  // user has autoUpdateCheck enabled, we run trust_check_for_update once.
  // The result drives both the visible banner below the toggles and the
  // auto-apply path (when autoUpdateApply === 'auto').
  //
  // The app-level passive check at startup is intentionally deferred to
  // Day 11–12 (QA pass). Until then, the user discovers updates when
  // they open Privacy & updates OR by clicking "Check now."
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfoShape | null>(null)
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null)
  const [updateApplying, setUpdateApplying] = useState(false)
  const [updateApplyError, setUpdateApplyError] = useState<string | null>(null)
  const runUpdateCheck = useCallback(() => {
    console.info('[trust updater] check start')
    setUpdateChecking(true)
    setUpdateCheckError(null)
    setUpdateApplyError(null)
    invoke<UpdateInfoShape | null>('trust_check_for_update')
      .then((info) => {
        console.info('[trust updater] check result', { info })
        setUpdateInfo(info)
      })
      .catch((e) => {
        const msg = typeof e === 'string' ? e : String(e)
        console.info('[trust updater] check error', { error: msg })
        setUpdateCheckError(msg)
        setUpdateInfo(null)
      })
      .finally(() => setUpdateChecking(false))
  }, [])
  const runUpdateApply = useCallback(() => {
    console.info('[trust updater] apply start')
    setUpdateApplying(true)
    setUpdateApplyError(null)
    invoke<void>('trust_apply_update')
      .then(() => {
        console.info('[trust updater] apply complete (app should restart)')
      })
      .catch((e) => {
        const msg = typeof e === 'string' ? e : String(e)
        console.info('[trust updater] apply error', { error: msg })
        setUpdateApplyError(msg)
        setUpdateApplying(false)
      })
  }, [])
  useEffect(() => {
    if (!current.autoUpdateCheck) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mount-time background update check; runUpdateCheck stages state from a Tauri RPC response, which is exactly the external-system sync effects are for.
    runUpdateCheck()
    // Intentionally only runs when this section first mounts. Re-checks
    // happen via the manual "Check now" button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Auto-apply branch: if the user has opted into background install
  // and we just got a real update info object, kick off the apply
  // without a click. Errors still surface in the banner; no silent
  // install ever.
  useEffect(() => {
    if (!updateInfo) return
    if (current.autoUpdateApply !== 'auto') return
    if (updateApplying) return
    console.info('[trust updater] auto-apply branch')
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: auto-apply path triggered by an updateInfo arrival; runUpdateApply stages state from a Tauri RPC, gated above so it only fires when a real update appears.
    runUpdateApply()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateInfo])

  // Last-crash review (Day 5). Always show the user their own crash
  // data regardless of consent — viewing your own file is a user
  // right, separate from any send path. Loads on mount, lazy-loads
  // the body when the user clicks "Show details."
  const [crashLoading, setCrashLoading] = useState(true)
  const [crashes, setCrashes] = useState<ReadonlyArray<CrashEntryShape>>([])
  const [crashLoadError, setCrashLoadError] = useState<string | null>(null)
  const [expandedFile, setExpandedFile] = useState<string | null>(null)
  const [expandedBody, setExpandedBody] = useState<string | null>(null)
  const [expandedError, setExpandedError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mount-time crash-log fetch; flips the spinner on before the async RPC and back off in .finally().
    setCrashLoading(true)
    invoke<ReadonlyArray<CrashEntryShape>>('trust_list_crashes')
      .then((list) => {
        if (cancelled) return
        console.info('[glyph privacy] crashes loaded', { count: list.length })
        setCrashes(list)
        setCrashLoadError(null)
      })
      .catch((e) => {
        if (cancelled) return
        const msg = typeof e === 'string' ? e : String(e)
        console.info('[glyph privacy] crashes load failed', { error: msg })
        setCrashLoadError(msg)
      })
      .finally(() => {
        if (!cancelled) setCrashLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const showCrash = useCallback((filename: string) => {
    console.info('[glyph privacy] show crash', { filename })
    setExpandedFile(filename)
    setExpandedBody(null)
    setExpandedError(null)
    invoke<string>('trust_read_crash', { filename })
      .then((body) => setExpandedBody(body))
      .catch((e) => {
        const msg = typeof e === 'string' ? e : String(e)
        console.info('[glyph privacy] read crash failed', { error: msg })
        setExpandedError(msg)
      })
  }, [])
  const hideCrash = useCallback(() => {
    setExpandedFile(null)
    setExpandedBody(null)
    setExpandedError(null)
  }, [])
  // Day 11–12 trust floor: "Report this crash" wires the crash log into
  // the same pre-filled-GitHub-issue draft flow the bug-bundler uses.
  // Body is redacted server-side via the same `redact_bundle` (proven
  // by the 11 redact_tests in src-tauri/src/lib.rs). Nothing is sent
  // until the user clicks Submit in their own browser.
  const [reporting, setReporting] = useState<string | null>(null)
  const [reportError, setReportError] = useState<string | null>(null)
  const reportCrash = useCallback((filename: string) => {
    console.info('[trust crash] report start', { filename })
    setReporting(filename)
    setReportError(null)
    invoke<{ body: string; issueDraftUrl: string }>(
      'trust_crash_report_url',
      { filename }
    )
      .then((bundle) => {
        console.info('[trust crash] report url ready', {
          urlLen: bundle.issueDraftUrl.length,
        })
        return openUrl(bundle.issueDraftUrl)
      })
      .catch((e) => {
        const msg = typeof e === 'string' ? e : String(e)
        console.info('[trust crash] report failed', { error: msg })
        setReportError(msg)
      })
      .finally(() => setReporting(null))
  }, [])
  const formatCrashTimestamp = (ms: number): string => {
    try {
      return new Date(ms).toLocaleString()
    } catch {
      return String(ms)
    }
  }
  const formatCrashSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  }
  const newestCrash = crashes[0] ?? null
  return (
    <section aria-labelledby="settings-privacy-heading">
      <header className="mb-5">
        <h2
          id="settings-privacy-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('privacySection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('privacySection.subtitle')}
        </p>
      </header>

      {/* Update banner (Day 6–8). Renders only when there is a real
       *  update OR an apply error to surface; silent in the empty/check
       *  states so it never adds noise. The "Check now" button is in
       *  the header line of the toggle group below so users can always
       *  trigger a manual check regardless of the auto-check toggle. */}
      {(updateInfo || updateApplyError) && (
        <div
          className={
            'mb-4 rounded-lg border px-3 py-3 ' +
            (updateApplyError
              ? 'border-red-500/40 bg-red-500/5'
              : 'border-fg-1/20 bg-surface-0')
          }
          role={updateApplyError ? 'alert' : undefined}
        >
          {updateInfo && (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg-1">
                  {t('privacySection.updateBanner.title', {
                    version: updateInfo.version,
                  })}
                </div>
                <div className="text-[12px] text-fg-2 mt-0.5">
                  {t('privacySection.updateBanner.current', {
                    current: updateInfo.currentVersion,
                  })}
                  {updateInfo.date ? ` · ${updateInfo.date}` : ''}
                </div>
                {updateInfo.body && (
                  <pre
                    dir="ltr"
                    className="mt-2 max-h-40 overflow-auto rounded border border-default bg-bg-2 p-2 text-[11px] leading-snug font-mono text-fg-1 whitespace-pre-wrap break-words"
                  >
                    {updateInfo.body}
                  </pre>
                )}
              </div>
              <div className="shrink-0 flex flex-col gap-1 items-end">
                {current.autoUpdateApply === 'never' ? (
                  <span className="text-[11px] text-fg-3">
                    {t('privacySection.updateBanner.disabledByPolicy')}
                  </span>
                ) : current.autoUpdateApply === 'auto' || updateApplying ? (
                  <span className="text-[12px] text-fg-2">
                    {t('privacySection.updateBanner.installing')}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={runUpdateApply}
                    className="text-[12px] px-2 py-1 rounded bg-fg-1 text-white hover:opacity-90"
                  >
                    {t('privacySection.updateBanner.installNow')}
                  </button>
                )}
              </div>
            </div>
          )}
          {updateApplyError && (
            <div
              className={
                'text-[12px] text-fg-1 ' + (updateInfo ? 'mt-2' : '')
              }
            >
              {t('privacySection.updateBanner.applyError', {
                error: updateApplyError,
              })}
            </div>
          )}
        </div>
      )}

      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('privacySection.controlsHeading')}
        </h3>
        <button
          type="button"
          onClick={runUpdateCheck}
          disabled={updateChecking}
          className="text-[12px] text-fg-2 hover:text-fg-1 underline disabled:opacity-50"
        >
          {updateChecking
            ? t('privacySection.checkNow.busy')
            : t('privacySection.checkNow.idle')}
        </button>
      </div>
      {updateCheckError && (
        <p className="mb-2 text-[12px] text-fg-3">
          {t('privacySection.checkNow.error', { error: updateCheckError })}
        </p>
      )}

      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('privacySection.autoUpdateCheck')}
          hint={t('privacySection.autoUpdateCheckHint')}
          resetDisabled={
            current.autoUpdateCheck === defaultPrivacy.autoUpdateCheck
          }
          onReset={() =>
            patchPrivacy({ autoUpdateCheck: defaultPrivacy.autoUpdateCheck })
          }
        >
          <ToggleSwitch
            checked={current.autoUpdateCheck}
            onChange={(v) => patchPrivacy({ autoUpdateCheck: v })}
            label={
              current.autoUpdateCheck
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('privacySection.autoUpdateApply')}
          hint={t('privacySection.autoUpdateApplyHint')}
          resetDisabled={
            current.autoUpdateApply === defaultPrivacy.autoUpdateApply
          }
          onReset={() =>
            patchPrivacy({ autoUpdateApply: defaultPrivacy.autoUpdateApply })
          }
        >
          <div
            role="radiogroup"
            aria-label={t('privacySection.autoUpdateApply')}
            className="inline-flex rounded-md border border-strong overflow-hidden"
          >
            {APPLY_VALUES.map((v) => {
              const picked = v === current.autoUpdateApply
              return (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  onClick={() => patchPrivacy({ autoUpdateApply: v })}
                  title={t(`privacySection.autoUpdateApplyOptions.${v}.hint`)}
                  className={
                    'px-3 py-1.5 text-sm transition-colors ' +
                    (picked
                      ? 'bg-fg-1 text-white'
                      : 'bg-surface-0 text-fg-1 hover:bg-surface-1')
                  }
                >
                  {t(`privacySection.autoUpdateApplyOptions.${v}.label`)}
                </button>
              )
            })}
          </div>
        </SettingRow>
        <SettingRow
          label={t('privacySection.sendCrashReports')}
          hint={t('privacySection.sendCrashReportsHint')}
          resetDisabled={
            current.sendCrashReports === defaultPrivacy.sendCrashReports
          }
          onReset={() =>
            patchPrivacy({ sendCrashReports: defaultPrivacy.sendCrashReports })
          }
        >
          <ToggleSwitch
            checked={current.sendCrashReports}
            onChange={(v) => patchPrivacy({ sendCrashReports: v })}
            label={
              current.sendCrashReports
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('privacySection.sendAnonymousUsage')}
          hint={t('privacySection.sendAnonymousUsageHint')}
          resetDisabled={
            current.sendAnonymousUsage === defaultPrivacy.sendAnonymousUsage
          }
          onReset={() =>
            patchPrivacy({
              sendAnonymousUsage: defaultPrivacy.sendAnonymousUsage,
            })
          }
        >
          <ToggleSwitch
            checked={current.sendAnonymousUsage}
            onChange={(v) => patchPrivacy({ sendAnonymousUsage: v })}
            label={
              current.sendAnonymousUsage
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
      </div>

      {/* Last crash review (Day 5 trust floor). Card sits below the
       *  consent toggles because it's a data-viewer, not a setting,
       *  and visually separating it makes the section's mental model
       *  clearer: "what we collect" (toggles) → "what we already have"
       *  (this card). */}
      <div className="mt-6">
        <h3 className="text-sm font-semibold text-fg-1 mb-2">
          {t('privacySection.lastCrash.title')}
        </h3>
        <div className="rounded-lg border border-default bg-surface-0 p-3 space-y-2">
          {crashLoading ? (
            <p className="text-[13px] text-fg-3">
              {t('privacySection.lastCrash.loading')}
            </p>
          ) : crashLoadError ? (
            <p className="text-[13px] text-fg-3" role="alert">
              {t('privacySection.lastCrash.loadError', { error: crashLoadError })}
            </p>
          ) : !newestCrash ? (
            <p className="text-[13px] text-fg-2">
              {t('privacySection.lastCrash.empty')}
            </p>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <div className="text-[13px] text-fg-1">
                  <span className="font-mono text-fg-2 me-2">
                    {formatCrashTimestamp(newestCrash.timestampMs)}
                  </span>
                  <span className="text-fg-3">
                    {formatCrashSize(newestCrash.sizeBytes)} · {newestCrash.filename}
                  </span>
                </div>
                <div className="shrink-0 flex items-center gap-3">
                  {expandedFile === newestCrash.filename ? (
                    <button
                      type="button"
                      onClick={hideCrash}
                      className="text-[12px] text-fg-2 hover:text-fg-1 underline"
                    >
                      {t('privacySection.lastCrash.hide')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => showCrash(newestCrash.filename)}
                      className="text-[12px] text-fg-2 hover:text-fg-1 underline"
                    >
                      {t('privacySection.lastCrash.show')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => reportCrash(newestCrash.filename)}
                    disabled={reporting === newestCrash.filename}
                    className="text-[12px] px-2 py-1 rounded bg-fg-1 text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {reporting === newestCrash.filename
                      ? t('privacySection.lastCrash.reporting')
                      : t('privacySection.lastCrash.report')}
                  </button>
                </div>
              </div>
              {reportError && (
                <p className="text-[12px] text-fg-3" role="alert" dir="ltr">
                  ✗ {reportError}
                </p>
              )}
              {expandedFile === newestCrash.filename && (
                <div>
                  {expandedError ? (
                    <p className="text-[12px] text-fg-3" role="alert">
                      {t('privacySection.lastCrash.readError', { error: expandedError })}
                    </p>
                  ) : expandedBody === null ? (
                    <p className="text-[12px] text-fg-3">
                      {t('privacySection.lastCrash.loading')}
                    </p>
                  ) : (
                    <pre
                      dir="ltr"
                      className="mt-1 max-h-80 overflow-auto rounded border border-default bg-bg-2 p-2 text-[11px] leading-snug font-mono text-fg-1 whitespace-pre-wrap break-all"
                    >
                      {expandedBody}
                    </pre>
                  )}
                </div>
              )}
              {crashes.length > 1 && (
                <p className="text-[11px] text-fg-3">
                  {t('privacySection.lastCrash.olderCount', { count: crashes.length - 1 })}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {/* _plans/2026-05-25-legacy-global-sessions-routing.md Option E.
       *  Sidebar visibility for pre-Glyph terminal sessions. Lives in
       *  Privacy because turning it ON is a credential-isolation
       *  tradeoff (the resulting spawns don't use the bound account's
       *  CLAUDE_CONFIG_DIR). Default OFF; first-time enable opens
       *  LegacyGlobalConsentModal so the tradeoff is explicit. */}
      <div className="mt-6 mb-2">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('privacySection.legacyGlobalHeading')}
        </h3>
      </div>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('privacySection.legacyGlobalToggle')}
          hint={t('privacySection.legacyGlobalToggleHint')}
        >
          <ToggleSwitch
            checked={showLegacy}
            onChange={onLegacyToggleChange}
            label={showLegacy ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>

      {legacyConsentOpen && (
        <LegacyGlobalConsentModal
          onConfirm={onLegacyConsentConfirm}
          onCancel={onLegacyConsentCancel}
        />
      )}
    </section>
  )
}

// _plans/2026-05-25-legacy-global-sessions-routing.md Option E.
// Inline consent modal for the legacy-global sessions toggle. Modelled
// on BypassConfirmModal (PermissionFlow.tsx) but without typed
// confirmation — the tradeoff is real but lower-blast-radius than
// permission bypass (the user can still cancel any session that
// surfaces; nothing irreversible happens at toggle time).
//
// The copy spells out the isolation tradeoff in plain language:
// claude reads `~/.claude/`, not the selected account dir, when
// resuming a legacy session. The user names the file path so they
// know exactly which credential is in play.
function LegacyGlobalConsentModal({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useTranslation('settings')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Enter') onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onConfirm, onCancel])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden">
        <div className="px-6 py-4 border-b border-default">
          <h2 className="text-lg font-semibold text-fg-1">
            {t('privacySection.legacyGlobalConsent.title')}
          </h2>
        </div>
        <div className="px-6 py-4 space-y-3 text-sm text-fg-1">
          <p>{t('privacySection.legacyGlobalConsent.body1')}</p>
          <p>{t('privacySection.legacyGlobalConsent.body2')}</p>
          <p className="text-fg-2 text-[12px]">
            {t('privacySection.legacyGlobalConsent.body3')}
          </p>
        </div>
        <div className="bg-surface-1 px-6 py-3 flex gap-2 justify-end border-t border-default">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-fg-1 hover:bg-surface-3"
          >
            {t('privacySection.legacyGlobalConsent.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            autoFocus
            className="px-4 py-2 rounded-lg bg-fg-1 text-white hover:opacity-90"
          >
            {t('privacySection.legacyGlobalConsent.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md
// (single toggle); Phase 4 added the drift toggles + "מה חדש ב-Claude"
// gap list. Sections nest under one header so the user has a single
// "Claude platform stuff" pane rather than three settings categories.
interface ClaudeCoverageSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  featureGaps: ReadonlyArray<SettingsFeatureGap>
  onSetGapStatus: (gapId: string, status: SettingsGapStatus) => Promise<void>
  onDismissAllGaps: () => Promise<void>
  // Phase 5: version info displayed at the top of this section.
  claudeVersionInfo: SettingsClaudeVersionInfo | null
}

// User-facing label per kind. Order matters for the grouped render
// (most-impactful first: tools, then commands, then everything else).
const GAP_KIND_ORDER: ReadonlyArray<SettingsGapKind> = [
  'tool',
  'slashCommand',
  'skill',
  'plugin',
  'mcpServer',
  'agent',
  'cliVersion',
  'streamEventKey',
]

function ClaudeCoverageSection({
  settings,
  onPatch,
  featureGaps,
  onSetGapStatus,
  onDismissAllGaps,
  claudeVersionInfo: claudeVersionInfoProp,
}: ClaudeCoverageSectionProps) {
  const { t } = useTranslation('settings')
  const useNewPipeline = Boolean(settings.harness?.useNewPipeline)
  // Defaults: undefined → true. Both `drift.enabled` and `drift.banner`
  // default-on; the user only sets `false` to opt out.
  const driftEnabled = settings.harness?.drift?.enabled !== false
  const driftBanner = settings.harness?.drift?.banner !== false
  // _plans/2026-05-22-claude-coverage-full-handling.md §2.3: same
  // default-on pattern as the drift banner.
  const rateLimitBannerOn = settings.harness?.rateLimit?.banner !== false
  // Phase 5: same default-on pattern for the version-mismatch warning.
  const versionMismatchWarn =
    settings.harness?.versionMismatch?.warn !== false
  // Items 1-3 follow-up: runtime probe gate + per-version dismissal.
  // Both default-on / not-dismissed; only explicit user action sets
  // them to false / non-null.
  const probeCompatEnabled =
    settings.harness?.probeCompat?.enabled !== false
  const probeDismissedFor = settings.harness?.probeCompat?.dismissedFor

  // Phase 5 final fix (2026-05-21): the App-level claudeVersionInfo
  // hydration kept getting stuck on "Loading…" across restarts because
  // HMR doesn't re-run effects with [] deps and the initial mount
  // sometimes raced the startup preflight. Rather than keep debugging
  // upstream wiring, the section now fetches its own copy every time
  // it mounts. The prop is used as the initial value (so we render
  // something immediately when App did succeed), and the local fetch
  // overwrites it when complete. Polling continues until installed is
  // non-null OR we hit the timeout.
  const [localVersion, setLocalVersion] =
    useState<SettingsClaudeVersionInfo | null>(claudeVersionInfoProp)
  // Phase 2: ephemeral "copied" feedback for the manual-update
  // `claude update` copy-button. Resets after 2s.
  const [manualUpdateCopied, setManualUpdateCopied] = useState(false)
  // Items 1-3 follow-up: manual "Run check" button state. Disabled
  // + label flips to "Running…" while the probe runs. Errors surface
  // as a small inline message under the button.
  const [probeRechecking, setProbeRechecking] = useState(false)
  const [probeRecheckError, setProbeRecheckError] = useState<string | null>(
    null
  )
  const runProbeRecheck = useCallback(async () => {
    if (probeRechecking) return
    console.info('[cli compat] manual recheck dispatched from settings')
    setProbeRechecking(true)
    setProbeRecheckError(null)
    try {
      await invoke('glyph_recheck_cli_probe')
      // The backend command writes the verdict into Tauri state, but
      // glyph_get_claude_version reads from the same Mutex, so we have
      // to re-invoke it to pick up the new value. Single round-trip.
      const info = await invoke<SettingsClaudeVersionInfo>(
        'glyph_get_claude_version'
      )
      setLocalVersion(info)
      console.info('[cli compat] manual recheck completed', {
        status: info.status,
        probeDetail: info.probeDetail,
      })
    } catch (e) {
      const msg = typeof e === 'string' ? e : String(e)
      console.warn('[cli compat] manual recheck failed', { error: msg })
      setProbeRecheckError(msg)
    } finally {
      setProbeRechecking(false)
    }
  }, [probeRechecking])
  useEffect(() => {
    console.info('[settings claude-coverage] mounted — fetching version')
    let cancelled = false
    let attempts = 0
    const MAX_ATTEMPTS = 10
    const POLL_MS = 1000
    const FALLBACK: SettingsClaudeVersionInfo = {
      installed: null,
      testedAgainst: '?',
      floor: '?',
      status: 'unknown',
      probeDetail: null,
    }
    const tryFetch = async (): Promise<boolean> => {
      attempts += 1
      try {
        const info = await invoke<SettingsClaudeVersionInfo>(
          'glyph_get_claude_version'
        )
        if (cancelled) return true
        setLocalVersion(info)
        if (info.installed == null) {
          console.info('[settings claude-coverage] version pending', {
            attempt: attempts,
            info,
          })
          return false
        }
        console.info('[settings claude-coverage] version ready', {
          attempt: attempts,
          info,
        })
        return true
      } catch (e) {
        console.warn('[settings claude-coverage] version fetch failed', {
          attempt: attempts,
          error: e,
        })
        return false
      }
    }
    void tryFetch().then((done) => {
      if (cancelled || done) return
      const id = setInterval(() => {
        if (cancelled) {
          clearInterval(id)
          return
        }
        if (attempts >= MAX_ATTEMPTS) {
          console.warn(
            '[settings claude-coverage] version fetch gave up — using fallback',
            { attempts }
          )
          clearInterval(id)
          setLocalVersion(FALLBACK)
          return
        }
        void tryFetch().then((d) => {
          if (d) clearInterval(id)
        })
      }, POLL_MS)
    })
    return () => {
      cancelled = true
    }
  }, [])
  // Effective value: local fetch wins (always populated within ~10s);
  // falls back to the prop if for some reason local hasn't landed yet.
  const claudeVersionInfo = localVersion ?? claudeVersionInfoProp

  // v0.2 #4 (2026-05-21): manual changelog probe. Opt-in only — the user
  // clicks the button. Best-effort HTML scrape against code.claude.com;
  // explicitly flagged as fragile in the UI copy because the page shape
  // is not contract-stable.
  //
  // _plans/2026-05-22-claude-coverage-full-handling.md Phase 1: the
  // original implementation called `fetch()` directly from the renderer
  // and surfaced "Failed to fetch" on every click. Two reasons it was
  // broken: (1) CSP `connect-src` in tauri.conf.json doesn't list
  // code.claude.com, (2) even with CSP loosened, the docs site doesn't
  // return CORS headers for the `tauri://localhost` origin. Both walls
  // are bypassed by moving the request to the Rust side
  // (`glyph_probe_changelog`); body cap + timeout + redirect policy
  // live there now.
  type ChangelogState =
    | { kind: 'idle' }
    | { kind: 'fetching' }
    | { kind: 'error'; error: string }
    | { kind: 'success'; headlines: string[] }
  const [changelogState, setChangelogState] = useState<ChangelogState>({
    kind: 'idle',
  })
  const fetchChangelog = useCallback(async () => {
    console.info('[drift changelog] probe begin')
    setChangelogState({ kind: 'fetching' })
    try {
      const body = await invoke<string>('glyph_probe_changelog')
      // Naïve extraction. Looks for markdown ##/### headers AND HTML
      // <h2>/<h3> tags. The page shape is documented to be fragile —
      // we cap output at 20 entries and trim weird characters.
      const headlines: string[] = []
      const lines = body.split(/\r?\n/)
      for (const raw of lines) {
        if (headlines.length >= 20) break
        const line = raw.trim()
        if (!line) continue
        let h: string | null = null
        if (line.startsWith('## ')) h = line.slice(3)
        else if (line.startsWith('### ')) h = line.slice(4)
        else {
          const m = line.match(/<h[23][^>]*>(.*?)<\/h[23]>/i)
          if (m) h = m[1]
        }
        if (h) {
          const cleaned = h
            .replace(/<[^>]+>/g, '')
            .replace(/\p{Cc}/gu, '')
            .trim()
          if (cleaned && cleaned.length < 200) {
            headlines.push(cleaned)
          }
        }
      }
      console.info('[drift changelog] probe ok', {
        bytes: body.length,
        headlines: headlines.length,
      })
      setChangelogState({ kind: 'success', headlines })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.warn('[drift changelog] probe failed', { error: message })
      setChangelogState({ kind: 'error', error: message })
    }
  }, [])

  const gapKindLabel = (kind: SettingsGapKind) =>
    t(
      `claudeCoverageSection.gapKind${kind.charAt(0).toUpperCase()}${kind.slice(1)}`,
      kind
    )

  // Phase 5 + Phase 2 of CLI-version-handling: pill style + label per
  // compat status. Verified + Healthy both render green (the CLI is
  // fine, no action needed). ProbeFailed = red (a contract break was
  // detected, the user needs to know). TooOld = amber (works but
  // missing features). Unknown = gray (haven't determined yet).
  const versionStatusStyles: Record<
    SettingsClaudeVersionStatus,
    { pillBg: string; pillText: string; iconBg: string }
  > = {
    verified: {
      pillBg: 'bg-emerald-50 border-emerald-200',
      pillText: 'text-emerald-800',
      iconBg: 'bg-emerald-500',
    },
    healthy: {
      pillBg: 'bg-emerald-50 border-emerald-200',
      pillText: 'text-emerald-800',
      iconBg: 'bg-emerald-500',
    },
    probeFailed: {
      pillBg: 'bg-red-50 border-red-200',
      pillText: 'text-red-800',
      iconBg: 'bg-red-500',
    },
    tooOld: {
      pillBg: 'bg-amber-50 border-amber-200',
      pillText: 'text-amber-800',
      iconBg: 'bg-amber-500',
    },
    unknown: {
      pillBg: 'bg-slate-50 border-slate-200',
      pillText: 'text-slate-700',
      iconBg: 'bg-slate-400',
    },
  }
  const versionStatusLabel = (s: SettingsClaudeVersionStatus) =>
    t(
      `claudeCoverageSection.versionStatus${s.charAt(0).toUpperCase()}${s.slice(1)}`,
      s
    )

  const newCount = featureGaps.filter((g) => g.status === 'new').length

  return (
    <section
      aria-labelledby="settings-claude-coverage"
      className="space-y-6"
    >
      <header className="space-y-1">
        <h2
          id="settings-claude-coverage"
          className="text-base font-semibold text-fg-1"
        >
          {t('claudeCoverageSection.title')}
        </h2>
        <p className="text-xs text-fg-2 leading-relaxed">
          {t('claudeCoverageSection.subtitle')}
        </p>
      </header>
      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('claudeCoverageSection.versionHeading')}
        </h3>
        {claudeVersionInfo ? (
          (() => {
            // Items 1-3 follow-up: while the user has "Continue anyway"
            // dismissed the probeFailed verdict for the currently
            // installed version, render the pill as if it were Healthy.
            // The original probeFailed verdict is still in
            // claudeVersionInfo.status; isDismissed is the gate.
            const isDismissed =
              claudeVersionInfo.status === 'probeFailed' &&
              probeDismissedFor != null &&
              probeDismissedFor === claudeVersionInfo.installed
            const effectiveStatus: SettingsClaudeVersionStatus = isDismissed
              ? 'healthy'
              : claudeVersionInfo.status
            return (
              <div
                className={
                  'rounded-lg border px-3 py-2.5 flex items-start gap-3 ' +
                  versionStatusStyles[effectiveStatus].pillBg
                }
              >
                <span
                  aria-hidden
                  className={
                    'w-2 h-2 rounded-full shrink-0 mt-1.5 ' +
                    versionStatusStyles[effectiveStatus].iconBg
                  }
                />
                <div className="flex-1 min-w-0 text-[12.5px] leading-snug space-y-0.5">
                  <div
                    className={versionStatusStyles[effectiveStatus].pillText}
                  >
                    {versionStatusLabel(effectiveStatus)}
                    {isDismissed && (
                      <span className="opacity-70 font-normal">
                        {' · '}
                        {t('claudeCoverageSection.probeDismissedHint')}
                      </span>
                    )}
                  </div>
                  <div className="text-fg-2 font-mono" dir="ltr">
                    {t('claudeCoverageSection.versionInstalled')}:{' '}
                    {claudeVersionInfo.installed ??
                      t('claudeCoverageSection.versionUnknown')}
                    {' · '}
                    {t('claudeCoverageSection.versionFloor')}:{' '}
                    {claudeVersionInfo.floor}
                    {' · '}
                    {t('claudeCoverageSection.versionTestedAgainst')}:{' '}
                    {claudeVersionInfo.testedAgainst}
                  </div>
                  {/* Phase 2: surface the probe's missing-field detail
                      directly in the pill. Hidden while dismissed; the
                      user already acknowledged this specific verdict. */}
                  {!isDismissed &&
                    claudeVersionInfo.status === 'probeFailed' &&
                    claudeVersionInfo.probeDetail && (
                      <div
                        className={
                          'pt-1 font-mono ' +
                          versionStatusStyles[effectiveStatus].pillText
                        }
                        dir="ltr"
                      >
                        {t('claudeCoverageSection.probeFailedDetail')}:{' '}
                        {claudeVersionInfo.probeDetail}
                      </div>
                    )}
                  {/* Items 1-3 follow-up: when a real probeFailed verdict
                      is live (not dismissed), surface two actions inline:
                      Report (opens a pre-filled GitHub issue) and
                      Continue anyway (writes dismissedFor=installed and
                      flips the pill to Healthy for this version). */}
                  {!isDismissed &&
                    claudeVersionInfo.status === 'probeFailed' && (
                      <div className="pt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const url =
                              buildProbeFailureReportUrl(claudeVersionInfo)
                            console.info('[cli compat] open report draft', {
                              urlLen: url.length,
                            })
                            void openUrl(url)
                          }}
                          className="text-[12px] px-2.5 py-1 rounded-md bg-fg-1 text-white hover:opacity-90"
                        >
                          {t('claudeCoverageSection.reportProbeFailure')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const installed = claudeVersionInfo.installed
                            if (installed == null) return
                            console.info(
                              '[cli compat] dismiss probeFailure for installed version',
                              { installed }
                            )
                            onPatch({
                              harness: {
                                ...(settings.harness ?? {}),
                                probeCompat: {
                                  ...(settings.harness?.probeCompat ?? {}),
                                  dismissedFor: installed,
                                },
                              },
                            })
                          }}
                          className="text-[12px] px-2.5 py-1 rounded-md border border-strong bg-surface-0 text-fg-1 hover:bg-surface-1"
                        >
                          {t('claudeCoverageSection.dismissProbeFailure')}
                        </button>
                      </div>
                    )}
                </div>
              </div>
            )
          })()
        ) : (
          <p className="text-xs text-fg-3">{t('common.loading')}</p>
        )}
        {/* Items 1-3 follow-up: manual probe re-run trigger. Calls the
            backend command directly (bypassing the cache-freshness gate
            startup flow uses), refreshes the local version info, and
            surfaces any error inline. Auto-probe still runs on launch
            when the CLI version changes; this button is for the rare
            "I want to verify right now" flow. */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={probeRechecking}
            onClick={() => {
              void runProbeRecheck()
            }}
            className="text-[12px] px-2.5 py-1 rounded-md border border-strong bg-surface-0 text-fg-1 hover:bg-surface-1 disabled:opacity-50"
          >
            {probeRechecking
              ? t('claudeCoverageSection.runProbeRunning')
              : t('claudeCoverageSection.runProbe')}
          </button>
          {probeRecheckError && (
            <span className="text-[12px] text-red-700" dir="ltr">
              {probeRecheckError}
            </span>
          )}
        </div>
        {/* Phase 2: manual-update affordance. The CLI auto-updates itself in
            the background, so this is rarely needed. When a user wants
            to force an update right now (e.g. to clear a probeFailed
            verdict), the path is `claude update` in a terminal. Copy-button
            avoids retyping. No subprocess spawn from Glyph itself, by
            design: the CLI owns its own install path, signing, and lock
            handling. */}
        <div className="rounded-lg border border-strong bg-surface-0 px-3 py-2.5 space-y-1.5">
          <p className="text-[12.5px] text-fg-2 leading-snug">
            {t('claudeCoverageSection.manualUpdateHint')}
          </p>
          <div className="flex items-center gap-2">
            <code
              className="text-[12px] font-mono px-2 py-1 rounded bg-surface-1 text-fg-1 border border-strong/60 select-all"
              dir="ltr"
            >
              claude update
            </code>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    await navigator.clipboard.writeText('claude update')
                    console.info('[cli compat] manual-update command copied')
                    setManualUpdateCopied(true)
                    window.setTimeout(
                      () => setManualUpdateCopied(false),
                      2000
                    )
                  } catch (e) {
                    console.warn('[cli compat] copy failed', { error: e })
                  }
                })()
              }}
              className="text-[12px] px-2.5 py-1 rounded-md border border-strong bg-surface-0 text-fg-1 hover:bg-surface-1"
            >
              {manualUpdateCopied
                ? t('claudeCoverageSection.manualUpdateCopied')
                : t('claudeCoverageSection.manualUpdateCopy')}
            </button>
          </div>
        </div>
        <SettingRow
          label={t('claudeCoverageSection.versionMismatchWarn')}
          hint={t('claudeCoverageSection.versionMismatchWarnHint')}
        >
          <ToggleSwitch
            checked={versionMismatchWarn}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle versionMismatch.warn',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  versionMismatch: {
                    ...(settings.harness?.versionMismatch ?? {}),
                    warn: next,
                  },
                },
              })
            }}
            label={
              versionMismatchWarn
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        {/* Items 1-3 follow-up: gate the runtime capability probe. When
            disabled, the cache is still hydrated at startup but no new
            subprocess fires when the CLI version changes; status falls
            back to Healthy. Manual "Run check" button above ignores
            this gate by design. */}
        <SettingRow
          label={t('claudeCoverageSection.probeCompatEnabled')}
          hint={t('claudeCoverageSection.probeCompatEnabledHint')}
        >
          <ToggleSwitch
            checked={probeCompatEnabled}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle probeCompat.enabled',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  probeCompat: {
                    ...(settings.harness?.probeCompat ?? {}),
                    enabled: next,
                  },
                },
              })
            }}
            label={
              probeCompatEnabled
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
      </div>
      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('claudeCoverageSection.controlsHeading')}
        </h3>
        <SettingRow
          label={t('claudeCoverageSection.loadUserMemory')}
          hint={t('claudeCoverageSection.loadUserMemoryHint')}
        >
          <ToggleSwitch
            checked={settings.harness?.loadUserMemory !== false}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle loadUserMemory',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  loadUserMemory: next,
                },
              })
            }}
            label={
              settings.harness?.loadUserMemory !== false
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.includeHookEvents')}
          hint={t('claudeCoverageSection.includeHookEventsHint')}
        >
          <ToggleSwitch
            checked={Boolean(settings.harness?.includeHookEvents)}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle includeHookEvents',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  includeHookEvents: next,
                },
              })
            }}
            label={
              settings.harness?.includeHookEvents
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.includePartialMessages')}
          hint={t('claudeCoverageSection.includePartialMessagesHint')}
        >
          <ToggleSwitch
            checked={Boolean(settings.harness?.includePartialMessages)}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle includePartialMessages',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  includePartialMessages: next,
                },
              })
            }}
            label={
              settings.harness?.includePartialMessages
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.imageVisionEnabled')}
          hint={t('claudeCoverageSection.imageVisionEnabledHint')}
        >
          <ToggleSwitch
            checked={settings.harness?.imageVision?.enabled !== false}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle imageVision.enabled',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  imageVision: {
                    ...(settings.harness?.imageVision ?? {}),
                    enabled: next,
                  },
                },
              })
            }}
            label={
              settings.harness?.imageVision?.enabled !== false
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.fixtureCaptureEnabled')}
          hint={t('claudeCoverageSection.fixtureCaptureEnabledHint')}
        >
          <ToggleSwitch
            checked={Boolean(settings.harness?.fixtureCapture?.enabled)}
            onChange={(next) => {
              console.info(
                '[settings claude-coverage] toggle fixtureCapture.enabled',
                { next }
              )
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  fixtureCapture: {
                    ...(settings.harness?.fixtureCapture ?? {}),
                    enabled: next,
                  },
                },
              })
            }}
            label={
              settings.harness?.fixtureCapture?.enabled
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.useNewPipeline')}
          hint={t('claudeCoverageSection.useNewPipelineHint')}
        >
          <ToggleSwitch
            checked={useNewPipeline}
            onChange={(next) => {
              console.info('[settings claude-coverage] toggle useNewPipeline', {
                next,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  useNewPipeline: next,
                },
              })
            }}
            label={
              useNewPipeline ? t('common.enabled') : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.driftEnabled')}
          hint={t('claudeCoverageSection.driftEnabledHint')}
        >
          <ToggleSwitch
            checked={driftEnabled}
            onChange={(next) => {
              console.info('[settings claude-coverage] toggle drift.enabled', {
                next,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  drift: {
                    ...(settings.harness?.drift ?? {}),
                    enabled: next,
                  },
                },
              })
            }}
            label={driftEnabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.driftBanner')}
          hint={t('claudeCoverageSection.driftBannerHint')}
        >
          <ToggleSwitch
            checked={driftBanner}
            onChange={(next) => {
              console.info('[settings claude-coverage] toggle drift.banner', {
                next,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  drift: {
                    ...(settings.harness?.drift ?? {}),
                    banner: next,
                  },
                },
              })
            }}
            label={driftBanner ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        {/* _plans/2026-05-22-claude-coverage-full-handling.md §2.3:
            rate-limit banner toggle. Default ON. Read with `!== false`
            so legacy settings files keep the banner visible. */}
        <SettingRow
          label={t('claudeCoverageSection.rateLimitBanner')}
          hint={t('claudeCoverageSection.rateLimitBannerHint')}
        >
          <ToggleSwitch
            checked={rateLimitBannerOn}
            onChange={(next) => {
              console.info('[settings claude-coverage] toggle rateLimit.banner', {
                next,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  rateLimit: {
                    ...(settings.harness?.rateLimit ?? {}),
                    banner: next,
                  },
                },
              })
            }}
            label={rateLimitBannerOn ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <p className="text-xs text-fg-2 leading-relaxed">
          {t('claudeCoverageSection.restartNote')}
        </p>
      </div>
      {/* _plans/2026-05-24-fork-session-handoff.md Phase 6. Fork (briefing)
          tunables. All three are optional overrides — handlers fall back
          to sensible defaults baked into App.tsx. */}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-fg-1">
            {t('claudeCoverageSection.forkHeading')}
          </h3>
        </div>
        <p className="text-xs text-fg-2 leading-relaxed">
          {t('claudeCoverageSection.forkSubtitle')}
        </p>
        <SettingRow
          label={t('claudeCoverageSection.forkSummaryModel')}
          hint={t('claudeCoverageSection.forkSummaryModelHint')}
        >
          <input
            type="text"
            dir="ltr"
            value={settings.harness?.fork?.summaryModel ?? ''}
            placeholder="claude-haiku-4-5-20251001"
            onChange={(e) => {
              const next = e.target.value
              console.info('[settings claude-coverage] set fork.summaryModel', {
                next,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  fork: {
                    ...(settings.harness?.fork ?? {}),
                    summaryModel: next,
                  },
                },
              })
            }}
            className="h-9 w-full max-w-[18rem] rounded-md border border-strong px-2 text-sm font-mono focus:outline-none focus:border-strong"
          />
        </SettingRow>
        <SettingRow
          label={t('claudeCoverageSection.forkTimeoutSeconds')}
          hint={t('claudeCoverageSection.forkTimeoutSecondsHint')}
        >
          <input
            type="text"
            inputMode="numeric"
            dir="ltr"
            value={settings.harness?.fork?.timeoutSeconds ?? ''}
            placeholder="60"
            onChange={(e) => {
              const raw = e.target.value.trim()
              const parsed = raw === '' ? undefined : Number(raw)
              if (parsed !== undefined && (!Number.isFinite(parsed) || parsed < 5 || parsed > 600)) {
                // Invalid input: keep the raw text in the field but
                // don't push a bad number into settings. The backend
                // clamps to [5, 600] but it's nicer to reject early.
                console.warn('[settings claude-coverage] fork.timeoutSeconds out of range', {
                  raw,
                })
                return
              }
              console.info('[settings claude-coverage] set fork.timeoutSeconds', {
                next: parsed,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  fork: {
                    ...(settings.harness?.fork ?? {}),
                    timeoutSeconds: parsed,
                  },
                },
              })
            }}
            className="h-9 w-24 rounded-md border border-strong px-2 text-sm font-mono text-center focus:outline-none focus:border-strong"
          />
        </SettingRow>
        <details className="rounded-md border border-default bg-surface-0 p-3">
          <summary className="text-sm font-medium text-fg-1 cursor-pointer select-none">
            {t('claudeCoverageSection.forkPromptTemplateSummary')}
          </summary>
          <p className="text-xs text-fg-2 leading-relaxed mt-2 mb-2">
            {t('claudeCoverageSection.forkPromptTemplateHint')}
          </p>
          <textarea
            value={settings.harness?.fork?.promptTemplate ?? ''}
            placeholder={t('claudeCoverageSection.forkPromptTemplatePlaceholder')}
            rows={10}
            dir="auto"
            onChange={(e) => {
              const next = e.target.value
              console.info('[settings claude-coverage] set fork.promptTemplate', {
                length: next.length,
              })
              onPatch({
                harness: {
                  ...(settings.harness ?? {}),
                  fork: {
                    ...(settings.harness?.fork ?? {}),
                    promptTemplate: next,
                  },
                },
              })
            }}
            className="w-full rounded-md border border-strong bg-surface-1 p-2 text-xs font-mono focus:outline-none focus:border-strong"
          />
          {settings.harness?.fork?.promptTemplate && (
            <button
              type="button"
              onClick={() => {
                console.info('[settings claude-coverage] reset fork.promptTemplate')
                onPatch({
                  harness: {
                    ...(settings.harness ?? {}),
                    fork: {
                      ...(settings.harness?.fork ?? {}),
                      promptTemplate: undefined,
                    },
                  },
                })
              }}
              className="mt-2 text-xs underline text-fg-2 hover:text-fg-1"
            >
              {t('claudeCoverageSection.forkPromptTemplateReset')}
            </button>
          )}
        </details>
      </div>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-fg-1">
            {t('claudeCoverageSection.whatsNewHeading')}
          </h3>
          {newCount > 0 && (
            <button
              type="button"
              onClick={async () => {
                console.info('[settings claude-coverage] dismiss_all', {
                  newCount,
                })
                try {
                  await onDismissAllGaps()
                } catch (e) {
                  console.error('[settings claude-coverage] dismiss_all failed', e)
                }
              }}
              className="text-xs rounded-full border border-strong px-3 py-1 text-fg-1 hover:bg-surface-1 transition-colors"
            >
              {t('claudeCoverageSection.whatsNewDismissAll')}
            </button>
          )}
        </div>
        {featureGaps.length === 0 ? (
          <p className="text-xs text-fg-2 leading-relaxed">
            {t('claudeCoverageSection.whatsNewEmpty')}
          </p>
        ) : (
          <div className="space-y-4">
            {GAP_KIND_ORDER.map((kind) => {
              const rows = featureGaps.filter((g) => g.kind === kind)
              if (rows.length === 0) return null
              return (
                <div key={kind} className="space-y-2">
                  <div className="text-[11px] font-medium text-fg-2 uppercase tracking-wide">
                    {gapKindLabel(kind)}
                    <span className="ms-2 text-fg-3 normal-case font-normal">
                      ({rows.length})
                    </span>
                  </div>
                  <ul className="space-y-1.5">
                    {rows.map((gap) => (
                      <li
                        key={gap.id}
                        className="flex items-center gap-3 rounded-md border border-default bg-surface-0 px-3 py-2"
                      >
                        <span
                          dir="auto"
                          className="flex-1 text-sm font-mono text-fg-1 truncate"
                          title={gap.name}
                        >
                          {gap.name}
                        </span>
                        <select
                          value={gap.status}
                          onChange={(e) => {
                            const next = e.target.value as SettingsGapStatus
                            console.info(
                              '[settings claude-coverage] set_status',
                              { id: gap.id, status: next }
                            )
                            void onSetGapStatus(gap.id, next)
                          }}
                          className="text-xs rounded-md border border-strong bg-surface-0 px-2 py-1 text-fg-1"
                        >
                          <option value="new">
                            {t('claudeCoverageSection.gapStatusNew')}
                          </option>
                          <option value="acknowledged">
                            {t('claudeCoverageSection.gapStatusAcknowledged')}
                          </option>
                          <option value="wontDo">
                            {t('claudeCoverageSection.gapStatusWontDo')}
                          </option>
                        </select>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        )}
      </div>
      {/* v0.2 #4: manual changelog probe. Sits below the auto-detected
          gap list as a fallback / sanity check. Explicitly fragile in
          the copy so the user doesn't take headlines as gospel. */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('claudeCoverageSection.changelogHeading')}
        </h3>
        <p className="text-xs text-fg-2 leading-relaxed">
          {t('claudeCoverageSection.changelogIntro')}
        </p>
        <button
          type="button"
          onClick={() => void fetchChangelog()}
          disabled={changelogState.kind === 'fetching'}
          className={
            'text-xs rounded-full border border-strong px-3 py-1 transition-colors ' +
            (changelogState.kind === 'fetching'
              ? 'text-fg-3 cursor-not-allowed'
              : 'text-fg-1 hover:bg-surface-1 cursor-pointer')
          }
        >
          {changelogState.kind === 'fetching'
            ? t('claudeCoverageSection.changelogFetching')
            : t('claudeCoverageSection.changelogCheck')}
        </button>
        {changelogState.kind === 'error' && (
          <p
            dir="ltr"
            className="text-xs text-amber-700 dark:text-amber-300 font-mono"
          >
            {t('claudeCoverageSection.changelogError', {
              error: changelogState.error,
            })}
          </p>
        )}
        {changelogState.kind === 'success' && (
          changelogState.headlines.length === 0 ? (
            <p className="text-xs text-fg-3">
              {t('claudeCoverageSection.changelogEmpty')}
            </p>
          ) : (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-fg-2 uppercase tracking-wide">
                {t('claudeCoverageSection.changelogResultsHeading', {
                  count: changelogState.headlines.length,
                })}
              </div>
              <ul className="space-y-1.5">
                {changelogState.headlines.map((h, i) => (
                  <li
                    key={i}
                    className="rounded-md border border-default bg-surface-0 px-3 py-1.5 text-sm text-fg-1"
                    dir="auto"
                  >
                    {h}
                  </li>
                ))}
              </ul>
            </div>
          )
        )}
      </div>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// Code review tooling section.
//
// _plans/2026-05-25-lint-autosetup.md.
//
// Two toggles plus a managed list of "projects you dismissed". The
// list loads on demand (only when the user opens this section) so
// users with empty stores pay nothing.
// ──────────────────────────────────────────────────────────────────────
interface CodeReviewSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}

function CodeReviewSection({ settings, onPatch }: CodeReviewSectionProps) {
  const { t } = useTranslation('settings')
  const autoSetupEnabled = settings.linting?.autoSetupEnabled !== false
  const previewConfig = settings.linting?.previewConfigBeforeInstall !== false

  const [suppressed, setSuppressed] = useState<string[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<string[]>('glyph_lint_list_suppressed')
      console.info('[settings code-review] list suppressed', {
        count: list.length,
      })
      setSuppressed(list)
      setLoadError(null)
    } catch (err) {
      const text = typeof err === 'string' ? err : String(err)
      console.warn('[settings code-review] list suppressed failed', { err: text })
      setLoadError(text)
      setSuppressed([])
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mount-time RPC fetch for the suppression list; same pattern as the update-check and crash-log effects above (lines 2638, 2670). The list is owned by the Rust suppression store, this effect mirrors it into local state.
    void refresh()
  }, [refresh])

  const unsuppress = useCallback(
    async (cwd: string) => {
      console.info('[settings code-review] unsuppress', { cwd })
      try {
        await invoke('glyph_lint_unsuppress', { cwd })
        await refresh()
      } catch (err) {
        console.warn('[settings code-review] unsuppress failed', { cwd, err })
      }
    },
    [refresh],
  )

  return (
    <section
      aria-labelledby="settings-code-review"
      className="space-y-6"
    >
      <header className="space-y-1">
        <h2
          id="settings-code-review"
          className="text-base font-semibold text-fg-1"
        >
          {t('codeReviewSection.title')}
        </h2>
        <p className="text-xs text-fg-2 leading-relaxed">
          {t('codeReviewSection.subtitle')}
        </p>
      </header>

      <div className="space-y-4">
        <SettingRow
          label={t('codeReviewSection.autoSetupEnabled')}
          hint={t('codeReviewSection.autoSetupEnabledHint')}
        >
          <ToggleSwitch
            checked={autoSetupEnabled}
            onChange={(next) => {
              console.info('[settings code-review] toggle autoSetupEnabled', {
                next,
              })
              onPatch({
                linting: {
                  ...(settings.linting ?? {}),
                  autoSetupEnabled: next,
                },
              })
            }}
            label={autoSetupEnabled ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('codeReviewSection.previewConfig')}
          hint={t('codeReviewSection.previewConfigHint')}
        >
          <ToggleSwitch
            checked={previewConfig}
            onChange={(next) => {
              console.info('[settings code-review] toggle previewConfig', {
                next,
              })
              onPatch({
                linting: {
                  ...(settings.linting ?? {}),
                  previewConfigBeforeInstall: next,
                },
              })
            }}
            label={previewConfig ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('codeReviewSection.suppressedHeading')}
        </h3>
        {loadError && (
          <p className="text-xs text-red-600 dark:text-red-400">{loadError}</p>
        )}
        {suppressed === null ? (
          <p className="text-xs text-fg-3">{t('common.loading')}</p>
        ) : suppressed.length === 0 ? (
          <p className="text-xs text-fg-3">
            {t('codeReviewSection.suppressedEmpty')}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {suppressed.map((cwd) => (
              <li
                key={cwd}
                className="flex items-center justify-between gap-3 rounded-md border border-default px-3 py-2"
              >
                <code
                  dir="ltr"
                  className="text-[12px] font-mono text-fg-2 truncate"
                  title={cwd}
                >
                  {cwd}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void unsuppress(cwd)
                  }}
                  title={t('codeReviewSection.suppressedRemoveTitle')}
                  className="shrink-0 text-[12px] text-fg-1 hover:underline"
                >
                  {t('codeReviewSection.suppressedRemoveButton')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

// ──────────────────────────────────────────────────────────────────────
// GitHub behavior section
//
// _plans/2026-05-25-per-tab-github-repo-pin.md. Three toggles that
// gate the per-tab pinning UX, all default ON. Rendered ABOVE the
// existing GitHubAccountsSection so the binding-behavior controls
// sit next to the account-management ones — the user finds both
// pieces of the GitHub story in one place.
// ──────────────────────────────────────────────────────────────────────
interface GithubBehaviorSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}

function GithubBehaviorSection({
  settings,
  onPatch,
}: GithubBehaviorSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.github ?? {}
  const autoBind = current.autoBindFromCwd !== false
  const inject = current.injectRepoInSystemPrompt !== false
  const chip = current.showPinnedChipInTab !== false
  return (
    <section
      aria-labelledby="settings-github-behavior"
      className="space-y-6 mb-8"
    >
      <header className="space-y-1">
        <h2
          id="settings-github-behavior"
          className="text-base font-semibold text-fg-1"
        >
          {t('githubBehaviorSection.title')}
        </h2>
        <p className="text-xs text-fg-2 leading-relaxed">
          {t('githubBehaviorSection.subtitle')}
        </p>
      </header>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('githubBehaviorSection.autoBindFromCwd')}
          hint={t('githubBehaviorSection.autoBindFromCwdHint')}
        >
          <ToggleSwitch
            checked={autoBind}
            onChange={(next) => {
              console.info('[settings github] toggle autoBindFromCwd', { next })
              onPatch({
                github: { ...current, autoBindFromCwd: next },
              })
            }}
            label={autoBind ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('githubBehaviorSection.injectRepoInSystemPrompt')}
          hint={t('githubBehaviorSection.injectRepoInSystemPromptHint')}
        >
          <ToggleSwitch
            checked={inject}
            onChange={(next) => {
              console.info(
                '[settings github] toggle injectRepoInSystemPrompt',
                { next },
              )
              onPatch({
                github: { ...current, injectRepoInSystemPrompt: next },
              })
            }}
            label={inject ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('githubBehaviorSection.showPinnedChipInTab')}
          hint={t('githubBehaviorSection.showPinnedChipInTabHint')}
        >
          <ToggleSwitch
            checked={chip}
            onChange={(next) => {
              console.info('[settings github] toggle showPinnedChipInTab', {
                next,
              })
              onPatch({
                github: { ...current, showPinnedChipInTab: next },
              })
            }}
            label={chip ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
      </div>
    </section>
  )
}

function AccountsSection() {
  const { t } = useTranslation('settings')
  const [file, setFile] = useState<AccountsFileShape | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [add, setAdd] = useState<AddModalState>({ kind: 'closed' })
  const [reLogin, setReLogin] = useState<ReLoginModalState>({ kind: 'closed' })
  const [login, setLogin] = useState<LoginInFlight | null>(null)
  const [remove, setRemove] = useState<RemoveConfirm | null>(null)
  // Inline-rename state: the account being edited + the in-flight label.
  // Null when no row is being renamed. Esc cancels, Enter commits.
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null)
  // Open-popover state for the color picker: the account whose color
  // swatch is currently expanded into the 12-color palette. Click
  // outside or pick a color to close.
  const [colorPickingId, setColorPickingId] = useState<string | null>(null)
  const commitColor = async (accountId: string, color: string) => {
    try {
      await invoke('glyph_set_account_color', { accountId, color })
      console.info('[glyph account] recolor ok', { id: accountId, color })
      setColorPickingId(null)
      await reload()
    } catch (e) {
      console.error('[glyph account] recolor failed', e)
    }
  }

  const commitRename = async () => {
    if (!renaming) return
    const trimmed = renaming.label.trim()
    if (!trimmed) {
      setRenaming(null)
      return
    }
    try {
      await invoke('glyph_set_account_label', {
        accountId: renaming.id,
        label: trimmed,
      })
      console.info('[glyph account] rename ok', { id: renaming.id, label: trimmed })
      setRenaming(null)
      await reload()
    } catch (e) {
      console.error('[glyph account] rename failed', e)
      // Keep the editor open so the user can fix and retry.
    }
  }

  // Refs hold the current in-flight login + accounts file so event
  // listeners (mounted once) always see fresh values without re-binding.
  // Same pattern RightSidebar uses for its drag-out closures.
  const loginRef = useRef<LoginInFlight | null>(null)
  useEffect(() => {
    loginRef.current = login
  })

  const reload = useCallback(async () => {
    try {
      const f = await invoke<AccountsFileShape>('glyph_list_accounts')
      setFile(f)
      setLoadError(null)
      console.info('[glyph account] list', {
        count: f.accounts.length,
        defaultId: f.defaultAccountId,
      })
      // PR4: tell every window's App.tsx to refresh its accountColorById
      // map so the per-tab stripe + dot indicator picks up new accounts
      // and color changes immediately. Fire-and-forget; listeners no-op
      // if no accounts.json content changed.
      void emit('glyph:accounts-changed', {})
    } catch (e) {
      console.error('[glyph account] list failed', e)
      setLoadError(String(e))
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  // Refresh every account's status snapshot on mount. Fire-and-forget
  // per account so a single CLI hang doesn't block the whole pane.
  // Each successful refresh persists into accounts.json server-side
  // and we re-read to pick up the lastKnown updates.
  useEffect(() => {
    if (!file) return
    let cancelled = false
    void (async () => {
      for (const acct of file.accounts) {
        if (cancelled) return
        try {
          await invoke<AccountLastKnownShape>('glyph_refresh_account_status', {
            accountId: acct.id,
          })
        } catch (e) {
          console.warn('[glyph account] refresh on mount failed', {
            id: acct.id,
            err: String(e),
          })
        }
      }
      if (!cancelled) await reload()
    })()
    return () => {
      cancelled = true
    }
    // Intentionally only run when file count changes — not on every
    // re-render (the inner `reload()` would loop otherwise).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.accounts.length])

  // Listen to the SHARED login event stream (used by both
  // glyph_auth_login and glyph_login_account on the Rust side). The
  // existing AccountModal also listens to these — both can coexist;
  // each callback gates on its own loginRef so it ignores events
  // intended for the other surface.
  useEffect(() => {
    let cancelled = false
    let unUrl: UnlistenFn | null = null
    let unDone: UnlistenFn | null = null
    void listen<{ url: string }>('glyph:auth:login:url', (e) => {
      const cur = loginRef.current
      if (!cur) return
      console.info('[glyph account] login url received', { account: cur.accountId })
      setLogin({ ...cur, url: e.payload.url })
    }).then((u) => {
      if (cancelled) u()
      else unUrl = u
    })
    void listen<{ ok: boolean; code: number | null; reason: string }>(
      'glyph:auth:login:done',
      (e) => {
        const cur = loginRef.current
        if (!cur) return
        console.info('[glyph account] login done', {
          account: cur.accountId,
          ok: e.payload.ok,
          reason: e.payload.reason,
        })
        if (e.payload.ok) {
          setLogin(null)
          void (async () => {
            try {
              await invoke('glyph_refresh_account_status', {
                accountId: cur.accountId,
              })
            } catch (err) {
              console.warn('[glyph account] post-login refresh failed', err)
            }
            await reload()
          })()
        } else if (e.payload.reason === 'cancelled' || e.payload.reason === 'timeout') {
          setLogin(null)
        } else {
          setLogin({ ...cur, error: e.payload.reason })
        }
      },
    ).then((u) => {
      if (cancelled) u()
      else unDone = u
    })
    return () => {
      cancelled = true
      unUrl?.()
      unDone?.()
    }
  }, [reload])

  const startAdd = () => {
    const needsTos =
      (file?.accounts.length ?? 0) >= 1 &&
      !file?.multiAccountToSAcknowledgedAt
    console.info('[glyph account] dispatch add', { needsTos })
    setAdd({ kind: 'form', label: '', mode: 'claudeai' })
  }

  // Called when the user clicks "Sign in" inside the add modal. Decides
  // whether to gate on the ToS click-through first (only for the
  // SECOND+ account, and only if not yet acknowledged).
  const submitAdd = async () => {
    if (add.kind !== 'form') return
    const needsTos =
      (file?.accounts.length ?? 0) >= 1 &&
      !file?.multiAccountToSAcknowledgedAt
    if (needsTos) {
      setAdd({ kind: 'tos', label: add.label, mode: add.mode })
      return
    }
    await doAdd(add.label, add.mode)
  }

  const acceptTosAndAdd = async () => {
    if (add.kind !== 'tos') return
    try {
      await invoke('glyph_ack_multi_account_tos')
    } catch (e) {
      console.error('[glyph account] tos ack failed', e)
    }
    await doAdd(add.label, add.mode)
  }

  const doAdd = async (label: string, mode: AddMode) => {
    try {
      const newId = await invoke<string>('glyph_add_account', {
        label: label.trim() || null,
        color: null,
      })
      console.info('[glyph account] added', { id: newId, label, mode })
      setAdd({ kind: 'closed' })
      const labelForUi =
        label.trim() || `Account ${(file?.accounts.length ?? 0) + 1}`
      setLogin({ accountId: newId, label: labelForUi, mode, url: null, error: null })
      await reload()
      try {
        await invoke('glyph_login_account', { accountId: newId, mode })
      } catch (e) {
        console.error('[glyph account] login_account dispatch failed', e)
        setLogin({
          accountId: newId,
          label: labelForUi,
          mode,
          url: null,
          error: String(e),
        })
      }
    } catch (e) {
      console.error('[glyph account] add failed', e)
      setAdd({ kind: 'form', label, mode })
      setLoadError(String(e))
    }
  }

  const cancelLogin = async () => {
    console.info('[glyph account] cancel login dispatch')
    try {
      await invoke('glyph_auth_cancel_login')
    } catch (e) {
      console.warn('[glyph account] cancel login failed', e)
    }
    setLogin(null)
  }

  const refresh = async (acct: AccountShape) => {
    setRefreshingId(acct.id)
    try {
      await invoke<AccountLastKnownShape>('glyph_refresh_account_status', {
        accountId: acct.id,
      })
      await reload()
    } catch (e) {
      console.error('[glyph account] refresh failed', e)
    } finally {
      setRefreshingId(null)
    }
  }

  const setDefault = async (acct: AccountShape) => {
    try {
      await invoke('glyph_set_default_account', { accountId: acct.id })
      await reload()
    } catch (e) {
      console.error('[glyph account] set_default failed', e)
    }
  }

  // Re-login rotates credentials inside the existing per-account configDir
  // (accounts/<uuid>/), so a 401 caused by an expired token is fixed
  // without losing the account's session history or its per-account
  // settings.json. The standalone `claude /login` CLI command writes to
  // ~/.claude/ instead — that path does NOT reach this account's spawn.
  //
  // Pre-selects the mode that was last recorded on the account so the
  // common case is one click. Falls back to claudeai for accounts that
  // were added before authMethod was tracked, or that the CLI hasn't
  // refreshed yet.
  const startReLogin = (acct: AccountShape) => {
    // The CLI's `authMethod` field is opaque text — we don't pin the
    // exact strings here. Substring-matching on "console" or "api"
    // catches the developer-Console / API-key family across CLI
    // versions; everything else defaults to claudeai (the common case).
    // Worst case the heuristic guesses wrong, the user flips the other
    // radio in the modal — that's exactly what the modal is for.
    const lastRaw = acct.lastKnown.authMethod ?? ''
    const last = lastRaw.toLowerCase()
    const mode: AddMode =
      last.includes('console') || last.includes('api') ? 'console' : 'claudeai'
    console.info('[glyph account] relogin open', {
      id: acct.id,
      label: acct.label,
      currentAuthMethod: lastRaw || null,
      preselectedMode: mode,
    })
    setReLogin({ kind: 'form', acct, mode })
  }

  const submitReLogin = async () => {
    if (reLogin.kind !== 'form') return
    const { acct, mode } = reLogin
    console.info('[glyph account] relogin dispatch', { id: acct.id, mode })
    setReLogin({ kind: 'closed' })
    setLogin({
      accountId: acct.id,
      label: acct.label,
      mode,
      url: null,
      error: null,
    })
    try {
      await invoke('glyph_login_account', { accountId: acct.id, mode })
    } catch (e) {
      console.error('[glyph account] relogin failed', e)
      setLogin({
        accountId: acct.id,
        label: acct.label,
        mode,
        url: null,
        error: String(e),
      })
    }
  }

  const startRemove = async (acct: AccountShape) => {
    // Pre-check by attempting remove; if in-use, surface the list. If
    // empty, show the confirm UI without auto-removing.
    console.info('[glyph account] dispatch remove preflight', { id: acct.id })
    setRemove({ account: acct })
  }

  const confirmRemove = async () => {
    if (!remove) return
    try {
      const result = await invoke<RemoveAccountResultShape>('glyph_remove_account', {
        accountId: remove.account.id,
      })
      if (result.kind === 'removed') {
        console.info('[glyph account] removed', { id: remove.account.id, remaining: result.remaining })
        setRemove(null)
        await reload()
      } else {
        console.info('[glyph account] remove blocked in_use', {
          id: remove.account.id,
          open: result.sessions.length,
          archived: result.archived_count,
        })
        setRemove({
          account: remove.account,
          in_use: {
            sessions: result.sessions,
            archived_count: result.archived_count,
            window_labels: result.window_labels,
          },
        })
      }
    } catch (e) {
      console.error('[glyph account] remove failed', e)
    }
  }

  // Re-check the in-use list (without attempting actual removal).
  // Used after close-session actions to refresh the modal's contents.
  const recheckRemove = async () => {
    if (!remove) return
    try {
      const result = await invoke<RemoveAccountResultShape>('glyph_remove_account', {
        accountId: remove.account.id,
      })
      if (result.kind === 'removed') {
        // Race: all sessions closed AND backend already cleaned up.
        // Treat the same as a normal removal.
        console.info('[glyph account] recheck found removed', { id: remove.account.id })
        setRemove(null)
        await reload()
      } else {
        setRemove({
          account: remove.account,
          in_use: {
            sessions: result.sessions,
            archived_count: result.archived_count,
            window_labels: result.window_labels,
          },
        })
      }
    } catch (e) {
      console.warn('[glyph account] recheck failed', e)
    }
  }

  // Asks the owning window (main or popout) to close a specific session.
  // The frontend's handleCloseSession archives + saves, which fires
  // save_sessions, which re-stamps the remaining sessions. After a brief
  // settle delay (so save_sessions has flushed to disk) we re-check the
  // in-use list.
  const requestCloseOne = async (windowLabel: string, uid: string) => {
    // Optimistic UI: remove the row from the modal immediately so the
    // user sees the click registered. The recheck below is the source
    // of truth; if the close failed, the row reappears.
    setRemove((cur) =>
      cur && cur.in_use
        ? {
            ...cur,
            in_use: {
              ...cur.in_use,
              sessions: cur.in_use.sessions.filter(
                (s) => !(s.uid === uid && s.window_label === windowLabel),
              ),
            },
          }
        : cur,
    )
    try {
      await invoke('glyph_request_close_session', { windowLabel, uid })
    } catch (e) {
      console.error('[glyph account] request_close_session failed', e)
    }
    // Wait for the save_sessions debounce on the receiving window.
    // 400ms is generous — save is debounced at 200ms in App.tsx.
    window.setTimeout(() => void recheckRemove(), 400)
  }

  // Close every listed open conversation. Fires close requests in a
  // loop with a small stagger so the receiving window can process them
  // sequentially (handleCloseSession picks a new active tab after each
  // close — racing them would confuse that logic).
  const requestCloseAll = async () => {
    if (!remove || !remove.in_use) return
    const toClose = [...remove.in_use.sessions]
    console.info('[glyph account] close-all dispatch', { count: toClose.length })
    setRemove((cur) =>
      cur && cur.in_use
        ? { ...cur, in_use: { ...cur.in_use, sessions: [] } }
        : cur,
    )
    for (const s of toClose) {
      try {
        await invoke('glyph_request_close_session', {
          windowLabel: s.window_label,
          uid: s.uid,
        })
      } catch (e) {
        console.error('[glyph account] close-all one failed', { uid: s.uid, e })
      }
      // Small stagger between closes so the target window can settle.
      await new Promise((r) => window.setTimeout(r, 80))
    }
    // After the burst, give save_sessions one more debounce window then
    // recheck (which may transition to the "ready to remove" empty state).
    window.setTimeout(() => void recheckRemove(), 500)
  }

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      console.info('[glyph account] login url copied')
    } catch (e) {
      console.warn('[glyph account] copy failed', e)
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-base font-semibold text-fg-1">{t('accounts.title')}</h2>
        <p className="mt-1 text-xs text-fg-2">{t('accounts.subtitle')}</p>
      </header>

      {loadError && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {loadError}
        </div>
      )}

      {file && file.accounts.length === 0 && (
        <p className="text-sm text-fg-2">{t('accounts.empty')}</p>
      )}

      {file && file.accounts.length > 0 && (
        <ul className="flex flex-col gap-2">
          {file.accounts.map((acct) => {
            const isDefault = file.defaultAccountId === acct.id
            const status = acct.lastKnown.loggedIn
            const statusLabel =
              status === true
                ? t('accounts.statusLoggedIn')
                : status === false
                  ? t('accounts.statusLoggedOut')
                  : t('accounts.statusUnknown')
            const statusColor =
              status === true ? 'text-emerald-600' : status === false ? 'text-amber-600' : 'text-fg-2'
            // Identity tagline: prefer email (ground truth from the CLI),
            // fall back to label if we haven't refreshed yet. The label
            // alone wasn't enough — auto-named "Account 1" tells the user
            // nothing about WHICH account this is.
            const tagline = acct.lastKnown.email ?? ''
            const subBadge = acct.lastKnown.subscription
            return (
              <li
                key={acct.id}
                // Stripe on the inline-start edge keyed off the account
                // color makes "which account is this" answerable at a
                // glance — no squinting at a tiny 3px dot. Matches the
                // PR4 per-tab indicator visual language so the stripe
                // here is a preview of what the tab will look like.
                className="rounded-lg border border-default bg-surface-0 shadow-sm overflow-hidden relative"
                style={{ borderInlineStart: `4px solid ${acct.color}` }}
              >
                {/* Identity row: label (never truncates), DEFAULT pill,
                 *  status, then on a second line the email + subscription
                 *  (the ground-truth identifier). Email always renders
                 *  LTR even in Hebrew context — wrapped with dir="ltr". */}
                <div className="px-3 pt-2.5 pb-1.5 flex flex-col gap-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Color swatch — click opens the palette popover.
                     *  The 4px inline-start stripe already shows the
                     *  color at the row scale, but a clickable swatch
                     *  is the explicit affordance for "change color". */}
                    <button
                      type="button"
                      onClick={() =>
                        setColorPickingId(
                          colorPickingId === acct.id ? null : acct.id,
                        )
                      }
                      className="w-5 h-5 rounded-full border border-strong hover:border-strong shrink-0"
                      style={{ backgroundColor: acct.color }}
                      title={t('accounts.colorTitle')}
                      aria-label={t('accounts.colorTitle')}
                      aria-expanded={colorPickingId === acct.id}
                    />
                    {renaming?.id === acct.id ? (
                      <input
                        type="text"
                        value={renaming.label}
                        onChange={(e) =>
                          setRenaming({ id: acct.id, label: e.target.value })
                        }
                        onBlur={() => void commitRename()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void commitRename()
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            setRenaming(null)
                          }
                        }}
                        dir="auto"
                        autoFocus
                        className="text-sm font-semibold text-fg-1 bg-surface-0 border border-strong rounded px-1.5 py-0.5 focus:outline-none focus:border-strong"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setRenaming({ id: acct.id, label: acct.label })
                        }
                        className="text-sm font-semibold text-fg-1 hover:bg-surface-2 rounded px-1.5 py-0.5 -mx-1.5 -my-0.5"
                        title={t('accounts.renameTitle')}
                        dir="auto"
                      >
                        {acct.label}
                      </button>
                    )}
                    {isDefault && (
                      <span className="text-[10px] uppercase tracking-wider rounded bg-fg-1 text-white px-1.5 py-0.5">
                        {t('accounts.defaultBadge')}
                      </span>
                    )}
                    <span className={`text-xs ${statusColor} ms-auto whitespace-nowrap`}>
                      ● {statusLabel}
                    </span>
                  </div>
                  {tagline && (
                    <div className="text-xs text-fg-2 flex items-baseline gap-1.5 flex-wrap" dir="ltr">
                      <span className="break-all">{tagline}</span>
                      {subBadge && (
                        <>
                          <span className="text-fg-3">·</span>
                          <span className="text-fg-2">{subBadge}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {/* Actions row: smaller, right-aligned, with a divider
                 *  above so they read as secondary chrome and don't
                 *  compete with the identity above. */}
                <div className="px-3 py-2 border-t border-default flex items-center justify-end gap-1 flex-wrap">
                  {!isDefault && (
                    <button
                      type="button"
                      onClick={() => void setDefault(acct)}
                      className="text-xs px-2 py-1 rounded text-fg-1 hover:bg-surface-2 whitespace-nowrap"
                      title={t('accounts.setDefault')}
                    >
                      {t('accounts.setDefault')}
                    </button>
                  )}
                  {/* Re-login dispatches glyph_login_account against the
                   *  existing accountId, so credentials land in the
                   *  account's pinned configDir (accounts/<uuid>/) rather
                   *  than in the global ~/.claude/. Amber accent when the
                   *  account is in a logged-out state so the fix is
                   *  visually obvious; neutral otherwise. */}
                  <button
                    type="button"
                    onClick={() => startReLogin(acct)}
                    disabled={login !== null}
                    className={
                      'text-xs px-2 py-1 rounded whitespace-nowrap disabled:opacity-50 ' +
                      (status === false
                        ? 'text-amber-700 bg-amber-50 hover:bg-amber-100'
                        : 'text-fg-1 hover:bg-surface-2')
                    }
                    title={t('accounts.reLoginTitle')}
                  >
                    {t('accounts.reLogin')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void refresh(acct)}
                    disabled={refreshingId === acct.id}
                    className="text-xs px-2 py-1 rounded text-fg-1 hover:bg-surface-2 disabled:opacity-50 whitespace-nowrap"
                    title={t('accounts.refresh')}
                  >
                    {refreshingId === acct.id ? '…' : t('accounts.refresh')}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const path = await invoke<string>(
                          'glyph_open_account_settings_file',
                          { accountId: acct.id },
                        )
                        console.info('[glyph account] open_settings_file ok', {
                          id: acct.id,
                          path,
                        })
                      } catch (e) {
                        console.error('[glyph account] open_settings_file failed', e)
                      }
                    }}
                    className="text-xs px-2 py-1 rounded text-fg-1 hover:bg-surface-2 whitespace-nowrap"
                    title={t('accounts.editSettingsTitle')}
                  >
                    {t('accounts.editSettings')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void startRemove(acct)}
                    className="text-xs px-2 py-1 rounded text-red-600 hover:bg-red-50 whitespace-nowrap"
                    title={t('accounts.remove')}
                  >
                    {t('accounts.remove')}
                  </button>
                </div>
                {colorPickingId === acct.id && (
                  <div className="px-3 py-3 border-t border-default bg-surface-1">
                    <div className="text-[11px] text-fg-2 mb-2">
                      {t('accounts.colorPickerHint')}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {ACCOUNT_PALETTE.map((c) => {
                        const isCurrent = c.toLowerCase() === acct.color.toLowerCase()
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() => void commitColor(acct.id, c)}
                            disabled={isCurrent}
                            className={
                              'w-6 h-6 rounded-full border transition-transform ' +
                              (isCurrent
                                ? 'border-fg-1 ring-2 ring-offset-1 ring-fg-1 cursor-default'
                                : 'border-strong hover:border-strong hover:scale-110')
                            }
                            style={{ backgroundColor: c }}
                            title={c}
                            aria-label={c}
                            aria-pressed={isCurrent}
                          />
                        )
                      })}
                      <button
                        type="button"
                        onClick={() => setColorPickingId(null)}
                        className="ms-auto text-xs px-2 py-1 rounded text-fg-2 hover:bg-surface-2"
                      >
                        {t('accounts.cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <div>
        <button
          type="button"
          onClick={startAdd}
          className="px-3 py-1.5 rounded bg-fg-1 text-white text-sm hover:bg-fg-1"
        >
          + {t('accounts.addButton')}
        </button>
      </div>

      {/* ── Add account modal ── */}
      {add.kind === 'form' && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-surface-0 rounded-lg shadow-xl max-w-md w-full p-5 flex flex-col gap-4">
            <h3 className="text-base font-semibold text-fg-1">{t('accounts.addTitle')}</h3>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-fg-1">{t('accounts.labelField')}</span>
              <input
                type="text"
                value={add.label}
                onChange={(e) => setAdd({ ...add, label: e.target.value })}
                placeholder={t('accounts.labelPlaceholder')}
                dir="auto"
                className="rounded border border-strong px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
                autoFocus
              />
            </label>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setAdd({ ...add, mode: 'claudeai' })}
                className={
                  'text-start rounded border px-3 py-2 ' +
                  (add.mode === 'claudeai'
                    ? 'border-fg-1 bg-surface-1'
                    : 'border-default hover:bg-surface-1')
                }
              >
                <div className="text-sm font-medium">{t('accounts.modeClaudeai')}</div>
                <div className="text-xs text-fg-2 mt-0.5">{t('accounts.modeClaudeaiHint')}</div>
              </button>
              <button
                type="button"
                onClick={() => setAdd({ ...add, mode: 'console' })}
                className={
                  'text-start rounded border px-3 py-2 ' +
                  (add.mode === 'console'
                    ? 'border-fg-1 bg-surface-1'
                    : 'border-default hover:bg-surface-1')
                }
              >
                <div className="text-sm font-medium">{t('accounts.modeConsole')}</div>
                <div className="text-xs text-fg-2 mt-0.5">{t('accounts.modeConsoleHint')}</div>
              </button>
            </div>
            <div className="flex items-center justify-end gap-2 mt-2">
              <button
                type="button"
                onClick={() => setAdd({ kind: 'closed' })}
                className="px-3 py-1.5 text-sm text-fg-1 hover:bg-surface-2 rounded"
              >
                {t('accounts.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void submitAdd()}
                className="px-3 py-1.5 text-sm rounded bg-fg-1 text-white hover:bg-fg-1"
              >
                {t('accounts.addContinue')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── ToS click-through (second-account gate) ── */}
      {add.kind === 'tos' && (
        <AccountsToSGate
          onCancel={() => setAdd({ kind: 'closed' })}
          onAccept={() => void acceptTosAndAdd()}
        />
      )}

      {/* ── Re-login mode picker: same shape as add modal but no label
       *  field (the account already has one). Submitting rotates into
       *  the shared LoginInFlight stream below. */}
      {reLogin.kind === 'form' && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-surface-0 rounded-lg shadow-xl max-w-md w-full p-5 flex flex-col gap-4">
            <h3 className="text-base font-semibold text-fg-1">
              {t('accounts.reLoginModalTitle')}
              <span dir="auto"> {reLogin.acct.label}</span>
            </h3>
            <p className="text-xs text-fg-2">{t('accounts.reLoginModalBody')}</p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setReLogin({ ...reLogin, mode: 'claudeai' })}
                className={
                  'text-start rounded border px-3 py-2 ' +
                  (reLogin.mode === 'claudeai'
                    ? 'border-fg-1 bg-surface-1'
                    : 'border-default hover:bg-surface-1')
                }
              >
                <div className="text-sm font-medium">{t('accounts.modeClaudeai')}</div>
                <div className="text-xs text-fg-2 mt-0.5">{t('accounts.modeClaudeaiHint')}</div>
              </button>
              <button
                type="button"
                onClick={() => setReLogin({ ...reLogin, mode: 'console' })}
                className={
                  'text-start rounded border px-3 py-2 ' +
                  (reLogin.mode === 'console'
                    ? 'border-fg-1 bg-surface-1'
                    : 'border-default hover:bg-surface-1')
                }
              >
                <div className="text-sm font-medium">{t('accounts.modeConsole')}</div>
                <div className="text-xs text-fg-2 mt-0.5">{t('accounts.modeConsoleHint')}</div>
              </button>
            </div>
            <div className="flex items-center justify-end gap-2 mt-2">
              <button
                type="button"
                onClick={() => setReLogin({ kind: 'closed' })}
                className="px-3 py-1.5 text-sm text-fg-1 hover:bg-surface-2 rounded"
              >
                {t('accounts.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void submitReLogin()}
                className="px-3 py-1.5 text-sm rounded bg-fg-1 text-white hover:bg-fg-1"
              >
                {t('accounts.addContinue')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Login in flight: shows OAuth URL + cancel ── */}
      {login && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-surface-0 rounded-lg shadow-xl max-w-lg w-full p-5 flex flex-col gap-4">
            <h3 className="text-base font-semibold text-fg-1">
              {login.label}
            </h3>
            {login.error ? (
              <p className="text-sm text-red-600">{t('accounts.loginFail')}{login.error}</p>
            ) : login.url ? (
              <>
                <p className="text-sm text-fg-1">{t('accounts.loginUrlPrompt')}</p>
                <code className="text-xs bg-surface-2 rounded p-2 break-all" dir="ltr">
                  {login.url}
                </code>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void copyUrl(login.url!)}
                    className="px-3 py-1.5 text-sm rounded border border-strong hover:bg-surface-1"
                  >
                    {t('accounts.copyUrl')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void cancelLogin()}
                    className="px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 rounded"
                  >
                    {t('accounts.cancelLogin')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-fg-1">{t('accounts.loginOpening')}</p>
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => void cancelLogin()}
                    className="px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 rounded"
                  >
                    {t('accounts.cancelLogin')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Remove confirm modal ── */}
      {remove && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-surface-0 rounded-lg shadow-xl max-w-md w-full p-5 flex flex-col gap-3">
            <h3 className="text-base font-semibold text-fg-1">
              {t('accounts.removeConfirmTitle')}<span dir="auto">{remove.account.label}</span>?
            </h3>
            {remove.in_use ? (
              <>
                <p className="text-sm text-fg-1">{t('accounts.removeConfirmBodyInUse')}</p>
                <ul className="text-sm text-fg-1 max-h-48 overflow-y-auto rounded border border-default divide-y divide-border-default">
                  {remove.in_use.sessions.slice(0, 30).map((s) => (
                    <li
                      key={`${s.window_label}:${s.uid}`}
                      className="px-3 py-1.5 flex items-baseline gap-2"
                    >
                      <span className="truncate flex-1" dir="auto">
                        {s.title}
                      </span>
                      <span
                        className="text-[10px] text-fg-3 whitespace-nowrap"
                        dir="ltr"
                      >
                        {s.window_label === 'main' ? t('accounts.windowMain') : t('accounts.windowPopout')}
                      </span>
                      <button
                        type="button"
                        onClick={() => void requestCloseOne(s.window_label, s.uid)}
                        className="w-5 h-5 flex items-center justify-center rounded text-fg-3 hover:text-red-600 hover:bg-red-50"
                        title={t('accounts.closeOne')}
                        aria-label={t('accounts.closeOne')}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                  {remove.in_use.sessions.length > 30 && (
                    <li className="px-3 py-1.5 text-xs text-fg-2">
                      + {remove.in_use.sessions.length - 30} {t('accounts.moreSessions')}
                    </li>
                  )}
                </ul>
                {remove.in_use.archived_count > 0 && (
                  <p className="text-xs text-fg-2">
                    {t('accounts.archivedNote', { count: remove.in_use.archived_count })}
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-fg-1">{t('accounts.removeConfirmBodyEmpty')}</p>
            )}
            <div className="flex items-center justify-end gap-2 mt-2">
              {remove.in_use && remove.in_use.sessions.length > 1 && (
                <button
                  type="button"
                  onClick={() => void requestCloseAll()}
                  className="px-3 py-1.5 text-sm rounded text-red-600 hover:bg-red-50 me-auto"
                >
                  {t('accounts.closeAll')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setRemove(null)}
                className="px-3 py-1.5 text-sm text-fg-1 hover:bg-surface-2 rounded"
                autoFocus
              >
                {t('accounts.cancel')}
              </button>
              {!remove.in_use && (
                <button
                  type="button"
                  onClick={() => void confirmRemove()}
                  className="px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700"
                >
                  {t('accounts.removeConfirmAction')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

function AccountsToSGate({ onCancel, onAccept }: { onCancel: () => void; onAccept: () => void }) {
  const { t } = useTranslation('settings')
  const [okHuman, setOkHuman] = useState(false)
  const [okAuth, setOkAuth] = useState(false)
  const ready = okHuman && okAuth
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-surface-0 rounded-lg shadow-xl max-w-md w-full p-5 flex flex-col gap-4">
        <h3 className="text-base font-semibold text-fg-1">{t('accounts.tosTitle')}</h3>
        <p className="text-sm text-fg-1">{t('accounts.tosBody1')}</p>
        <label className="flex items-start gap-2 text-sm text-fg-1">
          <input
            type="checkbox"
            checked={okHuman}
            onChange={(e) => setOkHuman(e.target.checked)}
            className="mt-1"
          />
          <span>{t('accounts.tosCheckHuman')}</span>
        </label>
        <label className="flex items-start gap-2 text-sm text-fg-1">
          <input
            type="checkbox"
            checked={okAuth}
            onChange={(e) => setOkAuth(e.target.checked)}
            className="mt-1"
          />
          <span>{t('accounts.tosCheckAuthorized')}</span>
        </label>
        <p className="text-xs text-fg-2">{t('accounts.tosFoot')}</p>
        <div className="flex items-center justify-end gap-2 mt-2">
          <button
            type="button"
            onClick={onCancel}
            autoFocus
            className="px-3 py-1.5 text-sm text-fg-1 hover:bg-surface-2 rounded"
          >
            {t('accounts.tosCancel')}
          </button>
          <button
            type="button"
            onClick={onAccept}
            disabled={!ready}
            className="px-3 py-1.5 text-sm rounded bg-fg-1 text-white hover:bg-fg-1 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('accounts.tosConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Each entry is rendered as one <option>. `value` is what we persist
// in glyph-settings.json; `label` is the localized display string.
// App.tsx owns the catalog so the in-session toolbar and this
// dropdown can't drift out of sync (see MODEL_CHOICES in App.tsx).
export interface SessionModelOption {
  value: SessionModelShape
  label: string
}
interface DefaultsSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultSessionDefaults: SessionDefaultsShape
  modelOptions: ReadonlyArray<SessionModelOption>
}
function DefaultsSection({
  settings,
  onPatch,
  defaultSessionDefaults,
  modelOptions,
}: DefaultsSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.defaults ?? defaultSessionDefaults
  const SESSION_PERMISSION_LABELS = sessionPermissionLabelsOf(t as TFn)
  const SESSION_EFFORT_LABELS = sessionEffortLabelsOf(t as TFn)
  const patchDefaults = useCallback(
    (patch: Partial<SessionDefaultsShape>) => {
      console.info('[glyph settings] defaults changed', { patch })
      onPatch({ defaults: { ...current, ...patch } })
    },
    [current, onPatch]
  )
  return (
    <section aria-labelledby="settings-defaults-heading">
      <header className="mb-5">
        <h2
          id="settings-defaults-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('defaultsSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('defaultsSection.subtitle')}
        </p>
      </header>

      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('defaultsSection.model')}
          hint={t('defaultsSection.modelHint')}
          resetDisabled={current.model === defaultSessionDefaults.model}
          onReset={() =>
            patchDefaults({ model: defaultSessionDefaults.model })
          }
        >
          <select
            value={current.model}
            onChange={(e) =>
              patchDefaults({ model: e.target.value as SessionModelShape })
            }
            // PR-3 hotfix: native <option> children don't pick up
            // Tailwind dark-mode CSS variables - WebView2 renders them
            // via the OS dropdown widget. colorScheme: 'light dark'
            // tells the browser to use proper system rendering in both
            // modes, fixing the gray-on-near-black unreadable state.
            // bg-surface-0/text-fg-1 on the select itself flips via
            // index.css's .dark var override.
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            {modelOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
            {/* If the persisted value isn't in the catalog (e.g. a
             *  pinned model id from an older Glyph release that we no
             *  longer surface, or one the user typed via CLI flag),
             *  render it as a one-off so the dropdown still reflects
             *  reality instead of silently snapping to the first row. */}
            {modelOptions.every((o) => o.value !== current.model) && (
              <option value={current.model}>{current.model}</option>
            )}
          </select>
        </SettingRow>
        <SettingRow
          label={t('defaultsSection.permissionMode')}
          hint={t('defaultsSection.permissionModeHint')}
          resetDisabled={
            current.permissionMode === defaultSessionDefaults.permissionMode
          }
          onReset={() =>
            patchDefaults({
              permissionMode: defaultSessionDefaults.permissionMode,
            })
          }
        >
          <select
            value={current.permissionMode}
            onChange={(e) =>
              patchDefaults({
                permissionMode: e.target.value as SessionPermissionShape,
              })
            }
            // PR-3 hotfix: native <option> children don't pick up
            // Tailwind dark-mode CSS variables - WebView2 renders them
            // via the OS dropdown widget. colorScheme: 'light dark'
            // tells the browser to use proper system rendering in both
            // modes, fixing the gray-on-near-black unreadable state.
            // bg-surface-0/text-fg-1 on the select itself flips via
            // index.css's .dark var override.
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            {(Object.keys(SESSION_PERMISSION_LABELS) as SessionPermissionShape[]).map(
              (k) => (
                <option key={k} value={k}>
                  {SESSION_PERMISSION_LABELS[k]}
                </option>
              )
            )}
          </select>
        </SettingRow>
        <SettingRow
          label={t('defaultsSection.effort')}
          hint={t('defaultsSection.effortHint')}
          resetDisabled={current.effort === defaultSessionDefaults.effort}
          onReset={() =>
            patchDefaults({ effort: defaultSessionDefaults.effort })
          }
        >
          <select
            value={current.effort}
            onChange={(e) =>
              patchDefaults({ effort: e.target.value as SessionEffortShape })
            }
            // PR-3 hotfix: native <option> children don't pick up
            // Tailwind dark-mode CSS variables - WebView2 renders them
            // via the OS dropdown widget. colorScheme: 'light dark'
            // tells the browser to use proper system rendering in both
            // modes, fixing the gray-on-near-black unreadable state.
            // bg-surface-0/text-fg-1 on the select itself flips via
            // index.css's .dark var override.
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            {(Object.keys(SESSION_EFFORT_LABELS) as SessionEffortShape[]).map(
              (k) => (
                <option key={k} value={k}>
                  {SESSION_EFFORT_LABELS[k]}
                </option>
              )
            )}
          </select>
        </SettingRow>
      </div>
    </section>
  )
}

interface CodeViewerSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultCodeViewer: CodeViewerShape
}
function CodeViewerSection({
  settings,
  onPatch,
  defaultCodeViewer,
}: CodeViewerSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.codeViewer ?? defaultCodeViewer
  const CODE_VIEWER_THEME_LABELS = codeViewerThemeLabelsOf(t as TFn)
  const patchCv = useCallback(
    (patch: Partial<CodeViewerShape>) => {
      console.info('[glyph settings] codeViewer changed', { patch })
      onPatch({ codeViewer: { ...current, ...patch } })
    },
    [current, onPatch]
  )
  return (
    <section aria-labelledby="settings-codeviewer-heading">
      <header className="mb-5">
        <h2
          id="settings-codeviewer-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('codeViewerSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('codeViewerSection.subtitle')}
        </p>
      </header>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('codeViewerSection.theme')}
          hint={t('codeViewerSection.themeHint')}
          resetDisabled={current.theme === defaultCodeViewer.theme}
          onReset={() => patchCv({ theme: defaultCodeViewer.theme })}
        >
          <select
            value={current.theme}
            onChange={(e) =>
              patchCv({ theme: e.target.value as CodeViewerThemeShape })
            }
            // PR-3 hotfix: native <option> children don't pick up
            // Tailwind dark-mode CSS variables - WebView2 renders them
            // via the OS dropdown widget. colorScheme: 'light dark'
            // tells the browser to use proper system rendering in both
            // modes, fixing the gray-on-near-black unreadable state.
            // bg-surface-0/text-fg-1 on the select itself flips via
            // index.css's .dark var override.
            className="rounded-md border border-strong bg-surface-0 text-fg-1 px-2 py-1.5 text-sm focus:outline-none focus:border-strong"
            style={{ colorScheme: 'light dark' }}
          >
            {(Object.keys(CODE_VIEWER_THEME_LABELS) as CodeViewerThemeShape[]).map(
              (k) => (
                <option key={k} value={k}>
                  {CODE_VIEWER_THEME_LABELS[k]}
                </option>
              )
            )}
          </select>
        </SettingRow>
        <SettingRow
          label={t('codeViewerSection.lineNumbers')}
          hint={t('codeViewerSection.lineNumbersHint')}
          resetDisabled={current.lineNumbers === defaultCodeViewer.lineNumbers}
          onReset={() =>
            patchCv({ lineNumbers: defaultCodeViewer.lineNumbers })
          }
        >
          <ToggleSwitch
            checked={current.lineNumbers}
            onChange={(v) => patchCv({ lineNumbers: v })}
            label={current.lineNumbers ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('codeViewerSection.softWrap')}
          hint={t('codeViewerSection.softWrapHint')}
          resetDisabled={current.softWrap === defaultCodeViewer.softWrap}
          onReset={() => patchCv({ softWrap: defaultCodeViewer.softWrap })}
        >
          <ToggleSwitch
            checked={current.softWrap}
            onChange={(v) => patchCv({ softWrap: v })}
            label={current.softWrap ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('codeViewerSection.tabSize')}
          hint={t('codeViewerSection.tabSizeHint')}
          resetDisabled={current.tabSize === defaultCodeViewer.tabSize}
          onReset={() => patchCv({ tabSize: defaultCodeViewer.tabSize })}
        >
          <NumberStepper
            value={current.tabSize}
            min={1}
            max={16}
            step={1}
            unit=""
            onChange={(v) => patchCv({ tabSize: v })}
          />
        </SettingRow>
        <SettingRow
          label={t('codeViewerSection.fontSize')}
          hint={t('codeViewerSection.fontSizeHint')}
          resetDisabled={current.fontSize === defaultCodeViewer.fontSize}
          onReset={() => patchCv({ fontSize: defaultCodeViewer.fontSize })}
        >
          <NumberStepper
            value={current.fontSize}
            min={10}
            max={22}
            step={1}
            unit="px"
            onChange={(v) => patchCv({ fontSize: v })}
          />
        </SettingRow>
      </div>
    </section>
  )
}

interface WindowSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultWindow: WindowShape
}
function WindowSection({
  settings,
  onPatch,
  defaultWindow,
}: WindowSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.window ?? defaultWindow
  const patchWin = useCallback(
    (patch: Partial<WindowShape>) => {
      console.info('[glyph settings] window changed', { patch })
      onPatch({ window: { ...current, ...patch } })
    },
    [current, onPatch]
  )
  return (
    <section aria-labelledby="settings-window-heading">
      <header className="mb-5">
        <h2
          id="settings-window-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('windowSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('windowSection.subtitle')}
        </p>
      </header>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('windowSection.alwaysOnTop')}
          hint={t('windowSection.alwaysOnTopHint')}
          resetDisabled={current.alwaysOnTop === defaultWindow.alwaysOnTop}
          onReset={() =>
            patchWin({ alwaysOnTop: defaultWindow.alwaysOnTop })
          }
        >
          <ToggleSwitch
            checked={current.alwaysOnTop}
            onChange={(v) => patchWin({ alwaysOnTop: v })}
            label={current.alwaysOnTop ? t('common.enabled') : t('common.disabled')}
          />
        </SettingRow>
        <SettingRow
          label={t('windowSection.rememberState')}
          hint={t('windowSection.rememberStateHint')}
          resetDisabled={
            current.rememberWindowState === defaultWindow.rememberWindowState
          }
          onReset={() =>
            patchWin({ rememberWindowState: defaultWindow.rememberWindowState })
          }
        >
          <ToggleSwitch
            checked={current.rememberWindowState}
            onChange={(v) => patchWin({ rememberWindowState: v })}
            label={
              current.rememberWindowState
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
        <SettingRow
          label={t('windowSection.restoreSessions')}
          hint={t('windowSection.restoreSessionsHint')}
          resetDisabled={
            current.restoreLastSessions === defaultWindow.restoreLastSessions
          }
          onReset={() =>
            patchWin({
              restoreLastSessions: defaultWindow.restoreLastSessions,
            })
          }
        >
          <ToggleSwitch
            checked={current.restoreLastSessions}
            onChange={(v) => patchWin({ restoreLastSessions: v })}
            label={
              current.restoreLastSessions
                ? t('common.enabled')
                : t('common.disabled')
            }
          />
        </SettingRow>
      </div>
    </section>
  )
}

// Read-only keybindings reference. Not customizable in PR-3 (rebind +
// conflict detection is its own week of work - council's PR-3 scope
// cut). Mirrors the existing /keybindings modal's content so users get
// the same info from a discoverable location.
// PR-3.5 editable keybindings. Local computeChord/effective helpers
// duplicate the App-side functions so SettingsView stays self-contained.
// They MUST produce strings that match App's DEFAULT_KEYBINDINGS format
// exactly - if you change one, change both.
function computeChordLocal(e: React.KeyboardEvent): string | null {
  const k = e.key
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return null
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.shiftKey) parts.push('Shift')
  if (e.altKey) parts.push('Alt')
  if (e.metaKey) parts.push('Meta')
  let keyPart = k
  if (k.length === 1 && /[a-z]/i.test(k)) keyPart = k.toUpperCase()
  parts.push(keyPart)
  return parts.join('+')
}

function effectiveChordLocal(
  actionId: string,
  bindings: KeybindingsShape | undefined,
  defaultChord: string
): string {
  const override = bindings?.[actionId]
  return override ?? defaultChord
}

interface KeybindingsSectionProps {
  actions: ReadonlyArray<KeybindingActionShape>
  keybindings: KeybindingsShape | undefined
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
}

function KeybindingsSection({
  actions,
  keybindings,
  onPatch,
}: KeybindingsSectionProps) {
  const { t } = useTranslation('settings')
  // Action whose row is currently capturing the next chord. Only one
  // row can be in capture mode at a time. null = nothing capturing.
  const [capturingId, setCapturingId] = useState<string | null>(null)
  // Fixed (non-rebindable) shortcut reference, computed at render so
  // the action/group labels flip with the active UI language. The key
  // combos themselves stay literal.
  const fixedGroups: ReadonlyArray<{
    title: string
    items: ReadonlyArray<{ action: string; keys: string }>
  }> = [
    {
      title: t('keybindingsSection.navGroup'),
      items: [
        { action: t('keybindingsSection.navReopenFromArchive'), keys: 'Ctrl+Shift+T' },
        { action: t('keybindingsSection.navByNumber'), keys: t('keybindingsSection.navByNumberKey') },
      ],
    },
    {
      title: t('keybindingsSection.globalGroup'),
      items: [
        { action: t('keybindingsSection.globalFindNext'), keys: 'Ctrl+G' },
        { action: t('keybindingsSection.globalFindPrev'), keys: 'Ctrl+Shift+G' },
      ],
    },
    {
      title: t('keybindingsSection.composerGroup'),
      items: [
        { action: t('keybindingsSection.composerSend'), keys: 'Enter' },
        { action: t('keybindingsSection.composerNewline'), keys: 'Shift+Enter' },
        { action: t('keybindingsSection.composerInterrupt'), keys: 'Ctrl+Enter' },
        { action: t('keybindingsSection.composerHistoryBack'), keys: t('keybindingsSection.composerKeyOnEmpty') },
        { action: t('keybindingsSection.composerHistoryForward'), keys: t('keybindingsSection.composerKeyAfterNav') },
        { action: t('keybindingsSection.composerHistorySearch'), keys: 'Ctrl+R' },
      ],
    },
  ]

  const patchBinding = useCallback(
    (actionId: string, chord: string | undefined) => {
      // Build the patch as a sparse object so the existing keybindings
      // entries we don't touch are preserved by the App-side merge.
      const patch: KeybindingsShape = { [actionId]: chord }
      console.info('[glyph settings] keybinding patch', { actionId, chord })
      onPatch({ keybindings: patch })
    },
    [onPatch]
  )

  const handleResetAll = useCallback(() => {
    // Build a patch that explicitly clears every override. The App-side
    // merger preserves keys it doesn't see, so we must enumerate.
    const patch: KeybindingsShape = {}
    for (const a of actions) patch[a.id] = undefined
    console.info('[glyph settings] keybindings reset all', {
      cleared: actions.length,
    })
    onPatch({ keybindings: patch })
  }, [actions, onPatch])

  const handleResetOne = useCallback(
    (actionId: string) => {
      console.info('[glyph settings] keybinding reset', { actionId })
      patchBinding(actionId, undefined)
    },
    [patchBinding]
  )

  const handleCapture = useCallback(
    (actionId: string, e: React.KeyboardEvent) => {
      // Esc cancels capture mode without saving.
      if (e.key === 'Escape') {
        e.preventDefault()
        console.info('[glyph settings] keybinding capture cancelled', {
          actionId,
        })
        setCapturingId(null)
        return
      }
      const chord = computeChordLocal(e)
      if (!chord) {
        // Modifier-only press - keep waiting. The Capture button is
        // still focused; user will press the "real" key next.
        return
      }
      e.preventDefault()
      console.info('[glyph settings] keybinding captured', {
        actionId,
        chord,
      })
      patchBinding(actionId, chord)
      setCapturingId(null)
    },
    [patchBinding]
  )

  // Are any user overrides set? Drives the visibility of the
  // "Reset all keybindings" button.
  const hasAnyOverride = useMemo(() => {
    if (!keybindings) return false
    return actions.some((a) => {
      const v = keybindings[a.id]
      return v !== undefined && v !== a.defaultChord
    })
  }, [actions, keybindings])

  return (
    <section aria-labelledby="settings-keybindings-heading">
      <header className="mb-5 flex items-start justify-between gap-3">
        <div>
          <h2
            id="settings-keybindings-heading"
            className="text-lg font-semibold text-fg-1"
          >
            {t('keybindingsSection.title')}
          </h2>
          <p className="text-sm text-fg-2 mt-1">
            {t('keybindingsSection.subtitle')}
          </p>
        </div>
        <button
          type="button"
          onClick={handleResetAll}
          disabled={!hasAnyOverride}
          className={
            'text-xs px-3 py-1.5 rounded-md border transition-colors shrink-0 ' +
            (hasAnyOverride
              ? 'border-strong text-fg-1 hover:bg-surface-1 hover:text-fg-1'
              : 'border-default text-fg-3 cursor-default')
          }
          title={t('keybindingsSection.resetAllTitle')}
        >
          {t('keybindingsSection.resetAll')}
        </button>
      </header>

      <div className="rounded-lg border border-default bg-surface-0 divide-y divide-border-default">
        {actions.map((a) => {
          const current = effectiveChordLocal(a.id, keybindings, a.defaultChord)
          const isCustom = current !== a.defaultChord
          const isCapturing = capturingId === a.id
          // Conflict detection: if some OTHER action has the same
          // current chord, surface a warning. Soft conflict - the
          // save already happened (auto-save on capture), so the warn
          // is informational; on save we automatically unbound the
          // conflict by patching its entry to undefined.
          let conflictAction: KeybindingActionShape | null = null
          for (const other of actions) {
            if (other.id === a.id) continue
            const otherChord = effectiveChordLocal(
              other.id,
              keybindings,
              other.defaultChord
            )
            if (otherChord === current) {
              conflictAction = other
              break
            }
          }
          return (
            <div key={a.id} className="px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="text-sm text-fg-1 min-w-0">{a.label}</div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (isCapturing) {
                        setCapturingId(null)
                      } else {
                        console.info('[glyph settings] keybinding capture start', {
                          actionId: a.id,
                          current,
                        })
                        setCapturingId(a.id)
                      }
                    }}
                    onKeyDown={(e) => {
                      if (!isCapturing) return
                      handleCapture(a.id, e)
                    }}
                    aria-pressed={isCapturing}
                    dir="ltr"
                    className={
                      'text-xs font-mono px-2 py-1 rounded border transition-colors min-w-[7rem] text-center ' +
                      (isCapturing
                        ? 'bg-amber-100 border-amber-400 text-amber-900 animate-pulse'
                        : isCustom
                        ? 'bg-blue-50 border-blue-300 text-blue-900 hover:bg-blue-100'
                        : 'bg-surface-2 border-default text-fg-1 hover:bg-surface-3')
                    }
                    title={
                      isCapturing
                        ? t('keybindingsSection.capturePrompt')
                        : t('keybindingsSection.captureClickHint')
                    }
                  >
                    {isCapturing ? t('keybindingsSection.capturePlaceholder') : current}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleResetOne(a.id)}
                    disabled={!isCustom}
                    className={
                      'text-xs px-2 py-1 rounded-md border transition-colors ' +
                      (isCustom
                        ? 'border-strong text-fg-2 hover:bg-surface-1 hover:text-fg-1'
                        : 'border-default text-fg-3 cursor-default')
                    }
                    title={t('keybindingsSection.defaultTitle')}
                  >
                    {t('common.reset')}
                  </button>
                </div>
              </div>
              {conflictAction && !isCapturing && (
                <p className="mt-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                  {t('keybindingsSection.conflictWarn', { action: conflictAction.label })}
                </p>
              )}
            </div>
          )
        })}
      </div>

      {/* Fixed shortcuts - shown read-only so users learn they exist
       *  even though the editor doesn't support rebinding them. The
       *  groups mirror the section structure of the original
       *  read-only KeybindingsModal. Reason each is fixed:
       *    - tab-jump pattern: nine chords, one shape - rebinding
       *      individually isn't worth a UI.
       *    - Ctrl+Shift+T: niche action with no current global
       *      callers; trivial to add to the rebindable set later.
       *    - Ctrl+F / Ctrl+L: live in separate handlers with sibling
       *      logic (Ctrl+G next/prev, composer-local undo). Future
       *      PR moves them into the central dispatcher.
       *    - Composer-local Enter / Shift+Enter / Ctrl+Enter / arrows:
       *      depend on cursor position semantics inside the textarea.
       *      Enter behavior is toggleable via Settings > תיבת כתיבה. */}
      <header className="mt-8 mb-3">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('keybindingsSection.fixedTitle')}
        </h3>
        <p className="text-xs text-fg-2 mt-1">
          {t('keybindingsSection.fixedIntro')}
        </p>
      </header>
      <div className="rounded-lg border border-default bg-surface-1 divide-y divide-border-default">
        {fixedGroups.map((group) => (
          <div key={group.title} className="px-4 py-3">
            <h4 className="text-xs font-semibold text-fg-1 mb-2">
              {group.title}
            </h4>
            <dl className="space-y-1.5">
              {group.items.map((it) => (
                <div
                  key={`${group.title}-${it.action}-${it.keys}`}
                  className="flex items-baseline justify-between gap-3"
                >
                  <dt className="text-sm text-fg-1">{it.action}</dt>
                  <dd
                    dir="ltr"
                    className="text-xs font-mono bg-surface-0 border border-default rounded px-1.5 py-0.5 text-fg-1 shrink-0"
                  >
                    {it.keys}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  )
}

// (FIXED_KEYBINDING_GROUPS was inlined into KeybindingsSection as the
// `fixedGroups` const so the action labels can be translated via t() at
// render time. Source of truth for each chord: see the matching handler
// in App.tsx / Composer / FindBar.)

// Phase 1 startup-perf (_plans/2026-05-22-startup-performance.md).
// Developer-only section. Single toggle today (showStartupTimeline) +
// the button that opens the timeline modal when the toggle is on. The
// button is rendered inline with the toggle row rather than as a
// separate row so the dependency (toggle gates button) is visually
// obvious — turning the toggle off hides the button.
//
// Why a section instead of a single inline toggle elsewhere: the plan's
// rule 15 audit. Future debug surfaces (verbose IPC log, drift overlay,
// boot-manifest inspector) need a home that's discoverable but does not
// pollute the main settings groups. Keeping them grouped under
// "Developer" matches how VS Code, Slack, and other apps surface dev
// affordances — opt-in, isolated, off by default.
interface DeveloperSectionProps {
  settings: GlyphSettingsShape
  onPatch: (patch: Partial<GlyphSettingsShape>) => void
  defaultDeveloper: DeveloperSettingsShape
  onShowStartupTimeline: () => void
}
function DeveloperSection({
  settings,
  onPatch,
  defaultDeveloper,
  onShowStartupTimeline,
}: DeveloperSectionProps) {
  const { t } = useTranslation('settings')
  const current = settings.developer ?? defaultDeveloper
  const patchDeveloper = useCallback(
    (patch: Partial<DeveloperSettingsShape>) => {
      console.info('[glyph developer] changed', { patch })
      onPatch({ developer: { ...current, ...patch } })
    },
    [current, onPatch]
  )
  const showTimelineOn = current.showStartupTimeline === true
  return (
    <section aria-labelledby="settings-developer-heading">
      <header className="mb-5">
        <h2
          id="settings-developer-heading"
          className="text-lg font-semibold text-fg-1"
        >
          {t('developerSection.title')}
        </h2>
        <p className="text-sm text-fg-2 mt-1">
          {t('developerSection.subtitle')}
        </p>
      </header>
      <div className="rounded-lg border border-default bg-surface-0">
        <SettingRow
          label={t('developerSection.showStartupTimeline.label')}
          hint={t('developerSection.showStartupTimeline.hint')}
          resetDisabled={
            (current.showStartupTimeline ?? false) ===
            (defaultDeveloper.showStartupTimeline ?? false)
          }
          onReset={() =>
            patchDeveloper({
              showStartupTimeline: defaultDeveloper.showStartupTimeline,
            })
          }
        >
          <div className="flex items-center gap-3">
            {showTimelineOn && (
              <button
                type="button"
                onClick={() => {
                  console.info('[glyph developer] open startup timeline')
                  onShowStartupTimeline()
                }}
                className="text-xs px-2.5 py-1 rounded border border-default text-fg-1 hover:bg-surface-2"
              >
                {t('developerSection.showStartupTimeline.action')}
              </button>
            )}
            <ToggleSwitch
              checked={showTimelineOn}
              onChange={(v) =>
                patchDeveloper({ showStartupTimeline: v })
              }
              label={showTimelineOn ? t('common.enabled') : t('common.disabled')}
            />
          </div>
        </SettingRow>
      </div>
    </section>
  )
}
