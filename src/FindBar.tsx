// In-session find bar. Slim Glyph-styled bar that slides in above the
// transcript when the user hits Ctrl+F. Carries the search input,
// counter, navigation arrows, four toggle pills (case / whole-word /
// regex / nikud-insensitive), an expandable peek dropdown that lists
// every match as a result row, and a close button.
//
// State (query, opts, matches, activeIndex) lives in App.tsx - this
// component is a controlled view that emits events. Keeping the engine
// + state hoisted means switching tabs cleanly resets find without this
// component needing to know about session identity.
//
// Plan: _plans/2026-05-16-in-session-search.md.

import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { Match, ScanStatus, SearchOpts, SearchField } from './searchEngine'
import { buildSnippet } from './searchEngine'

// Helper from App.tsx, mirrored here. Detects per-line direction so
// snippet rendering uses RTL for Hebrew lines and LTR for code/paths,
// per the project's per-line-dir rule.
function detectDir(text: string): 'rtl' | 'ltr' {
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    // Strong RTL: Hebrew (U+0590-05FF), Arabic (U+0600-06FF, U+0750-077F)
    if ((code >= 0x0590 && code <= 0x05ff) || (code >= 0x0600 && code <= 0x06ff)) return 'rtl'
    // Strong LTR: basic Latin letters
    if ((code >= 0x0041 && code <= 0x005a) || (code >= 0x0061 && code <= 0x007a)) return 'ltr'
  }
  return 'ltr'
}

interface FindBarProps {
  query: string
  onQueryChange: (q: string) => void
  opts: SearchOpts
  onOptsChange: (next: SearchOpts) => void
  matches: Match[]
  activeIndex: number
  status: ScanStatus
  error: string | null
  durationMs: number
  peekOpen: boolean
  onPeekToggle: () => void
  onAdvance: (dir: 'next' | 'prev') => void
  onJumpTo: (globalIndex: number) => void
  onClose: () => void
}

// Color strategy (matches index.css's dark-mode approach): neutral gray-*
// utilities auto-flip via CSS variable overrides, but accent palettes
// (blue, sky, amber, etc.) do NOT flip. So a `bg-blue-100` badge with
// `text-blue-700` text reads fine in light mode but loses contrast in
// dark mode because the surrounding chrome is dark and the badge is
// still a pale tint. Each badge below pairs a light-mode tint with an
// explicit dark-mode variant: a translucent dark accent bg + a brighter
// accent text. The /40 alpha lets the dark surface beneath show through
// just enough that adjacent badges of different colors stay visually
// distinct without screaming.
// Visual classes for each search-field badge. Label text is resolved
// via i18n at render time (see fieldBadgeLabel below) so the bar can
// flip languages without rebuilding this table.
const FIELD_BADGE_CLASSES: Record<SearchField, string> = {
  user: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-200',
  // PR1b codemod: bg-gray-100/text-gray-700 + dark variants -> the
  // semantic class layer auto-flips per theme so the dark: override
  // becomes redundant.
  assistant: 'bg-surface-2 text-fg-1',
  thinking:
    'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-200',
  notice: 'bg-surface-2 text-fg-2',
  'tool.name':
    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200',
  'tool.input':
    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200',
  'tool.output':
    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200',
  'diff.command':
    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200',
  'diff.output':
    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200',
  'shell.command':
    'bg-slate-100 text-slate-700 dark:bg-slate-700/60 dark:text-slate-100',
  'shell.stdout':
    'bg-slate-100 text-slate-700 dark:bg-slate-700/60 dark:text-slate-100',
  'shell.stderr':
    'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-200',
  'attachment.name': 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-200',
}

// Map a SearchField to its localized badge label. 'Claude' / 'diff' /
// 'shell·stdout' / 'shell·stderr' are technical labels with no Hebrew
// translation and stay literal in both locales. `t` is the find-
// namespace useTranslation hook — typed permissively so this helper
// stays a pure function.
type TFind = (key: string) => string
function fieldBadgeLabel(field: SearchField, t: TFind): string {
  switch (field) {
    case 'user': return t('badges.user')
    case 'assistant': return 'Claude'
    case 'thinking': return t('badges.thinking')
    case 'notice': return t('badges.notice')
    case 'tool.name': return t('badges.tool')
    case 'tool.input': return t('badges.toolInput')
    case 'tool.output': return t('badges.toolOutput')
    case 'diff.command': return t('badges.diffCommand')
    case 'diff.output': return 'diff'
    case 'shell.command': return t('badges.shellCommand')
    case 'shell.stdout': return 'shell·stdout'
    case 'shell.stderr': return 'shell·stderr'
    case 'attachment.name': return t('badges.attachmentName')
  }
}

// Toggle-pill colors. Off state uses pure neutrals so the CSS-variable
// flip handles dark mode for free. On state is an accent (sky); add an
// explicit dark variant so the active pill reads as "lit up" against
// the dark surface rather than fading into pale-blue-on-dark.
function togglePillClass(active: boolean): string {
  return active
    ? 'bg-sky-100 text-sky-700 border-sky-300 dark:bg-sky-900/50 dark:text-sky-200 dark:border-sky-700'
    : 'bg-surface-0 text-fg-2 border-default hover:text-fg-1 hover:border-strong'
}

export function FindBar({
  query,
  onQueryChange,
  opts,
  onOptsChange,
  matches,
  activeIndex,
  status,
  error,
  durationMs,
  peekOpen,
  onPeekToggle,
  onAdvance,
  onJumpTo,
  onClose,
}: FindBarProps) {
  const { t, i18n: bari18n } = useTranslation('find')
  const inputRef = useRef<HTMLInputElement>(null)

  // Auto-focus the input when the bar mounts. Selecting the existing
  // text means a re-open (Ctrl+F after closing then re-opening) lets
  // the user type a fresh query without clearing first.
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
    console.info('[glyph find] bar mounted, focused input')
  }, [])

  const totalCount = matches.length
  const counterText = useMemo(() => {
    if (!query) return ''
    if (status === 'invalid') return t('counter.invalid')
    if (status === 'too-slow') return t('counter.tooSlow')
    if (status === 'too-many')
      return t('counter.tooMany', {
        count: totalCount.toLocaleString(bari18n.language === 'he' ? 'he-IL' : 'en-US'),
      })
    if (totalCount === 0) return t('counter.empty')
    return `${activeIndex + 1} / ${totalCount}`
  }, [query, status, totalCount, activeIndex, t, bari18n.language])

  // The amber warning ("no results" / "invalid regex" / "too slow")
  // is an accent color that doesn't auto-flip in dark mode - amber-600
  // sits at medium saturation so it reads on a light bg but dims into
  // the surrounding chrome on dark. Bump to amber-400 in dark for
  // parity. Neutral gray-500 auto-flips fine.
  const counterColor =
    status === 'invalid' || status === 'too-slow'
      ? 'text-amber-600 dark:text-amber-400'
      : totalCount === 0 && query
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-fg-2'

  // Keep the peek dropdown's active row in view as the user navigates.
  const peekListRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!peekOpen) return
    const activeRow = peekListRef.current?.querySelector<HTMLElement>(
      `[data-peek-index="${activeIndex}"]`
    )
    activeRow?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [activeIndex, peekOpen])

  const toggle = (key: keyof SearchOpts) => {
    onOptsChange({ ...opts, [key]: !opts[key] })
    console.info('[glyph find] toggle', { name: key, value: !opts[key] })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      // Stop propagation so App's global Esc handlers don't fire on top
      // (would cancel unrelated state).
      e.preventDefault()
      e.stopPropagation()
      console.info('[glyph find] escape inside input', { hadQuery: query.length > 0 })
      onClose()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      onAdvance(e.shiftKey ? 'prev' : 'next')
      return
    }
    // Alt+letter toggles bypass the input's text-handling - but only
    // when Alt is actually held, otherwise users can't type letters in
    // their query.
    if (e.altKey) {
      const k = e.key.toLowerCase()
      if (k === 'c') {
        e.preventDefault()
        toggle('caseSensitive')
      } else if (k === 'w') {
        e.preventDefault()
        toggle('wholeWord')
      } else if (k === 'r') {
        e.preventDefault()
        toggle('regex')
      } else if (k === 'n') {
        e.preventDefault()
        toggle('nikudInsensitive')
      }
    }
  }

  return (
    // Direction inherits from <html dir>: applyLanguage() in App.tsx
    // pins it to 'rtl' for Hebrew, 'ltr' for English. The find bar's
    // layout uses logical CSS sides (start/end) so it flips cleanly.
    // Per-line snippet direction below (line 414) is content-driven
    // (detectDir) regardless of the bar's chrome direction.
    <div
      role="search"
      aria-label={t('ariaBar')}
      className="border-b border-default bg-surface-0 shadow-sm"
    >
      {/* Main bar row. RTL: input on the right (start), arrows + toggles +
          close on the left (end). 44 px height keeps it slim. */}
      <div className="flex items-center gap-2 px-3 py-2">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('placeholder')}
          dir="auto"
          spellCheck={false}
          // Focus ring is sky-200 in light (soft tint on white) and a
          // saturated sky-500/40 in dark so the focused border reads
          // clearly against the dark surface. Without the dark variant,
          // the pale sky-200 ring nearly disappears on a dark page.
          className="flex-1 min-w-0 px-3 py-1.5 text-sm bg-surface-0 border border-default rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-200 dark:focus:ring-sky-500/40 focus:border-sky-400 dark:focus:border-sky-500 placeholder:text-fg-3"
        />

        <button
          type="button"
          onClick={onPeekToggle}
          disabled={totalCount === 0}
          className={`shrink-0 w-7 h-7 inline-flex items-center justify-center rounded-md text-fg-2 hover:bg-surface-2 disabled:opacity-30 disabled:hover:bg-transparent transition-colors`}
          title={peekOpen ? t('peekHide') : t('peekShow')}
          aria-label={t('peekAria')}
          aria-expanded={peekOpen}
        >
          <span className="text-xs">{peekOpen ? '▴' : '▾'}</span>
        </button>

        <span
          className={`shrink-0 min-w-[64px] text-xs font-mono text-center ${counterColor}`}
          aria-live="polite"
          dir="ltr"
          title={
            status === 'invalid' && error
              ? error
              : status === 'ok' && totalCount > 0
              ? t('scannedIn', { ms: durationMs.toFixed(0) })
              : undefined
          }
        >
          {counterText}
        </span>

        <div className="shrink-0 inline-flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onAdvance('prev')}
            disabled={totalCount === 0}
            className="w-7 h-7 inline-flex items-center justify-center rounded-md text-fg-2 hover:bg-surface-2 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
            title={t('prevTitle')}
            aria-label={t('prevAria')}
          >
            <span className="text-xs">▲</span>
          </button>
          <button
            type="button"
            onClick={() => onAdvance('next')}
            disabled={totalCount === 0}
            className="w-7 h-7 inline-flex items-center justify-center rounded-md text-fg-2 hover:bg-surface-2 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
            title={t('nextTitle')}
            aria-label={t('nextAria')}
          >
            <span className="text-xs">▼</span>
          </button>
        </div>

        <div className="shrink-0 inline-flex items-center gap-1 ms-1">
          <button
            type="button"
            onClick={() => toggle('caseSensitive')}
            className={`px-1.5 py-0.5 text-[11px] rounded border font-semibold transition-colors ${togglePillClass(
              opts.caseSensitive
            )}`}
            title={t('caseSensitive')}
            aria-pressed={opts.caseSensitive}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => toggle('wholeWord')}
            className={`px-1.5 py-0.5 text-[11px] rounded border font-semibold transition-colors ${togglePillClass(
              opts.wholeWord
            )}`}
            title={t('wholeWord')}
            aria-pressed={opts.wholeWord}
          >
            אב·
          </button>
          <button
            type="button"
            onClick={() => toggle('regex')}
            className={`px-1.5 py-0.5 text-[11px] rounded border font-mono transition-colors ${togglePillClass(
              opts.regex
            )}`}
            title={t('regex')}
            aria-pressed={opts.regex}
          >
            .*
          </button>
          <button
            type="button"
            onClick={() => toggle('nikudInsensitive')}
            className={`px-1.5 py-0.5 text-[11px] rounded border font-semibold transition-colors ${togglePillClass(
              opts.nikudInsensitive
            )}`}
            title={t('nikud')}
            aria-pressed={opts.nikudInsensitive}
          >
            נ
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="shrink-0 w-7 h-7 inline-flex items-center justify-center rounded-md text-fg-2 hover:bg-surface-2 hover:text-fg-1 transition-colors"
          title={t('closeTitle')}
          aria-label={t('closeAria')}
        >
          <span className="text-base leading-none">×</span>
        </button>
      </div>

      {/* Peek dropdown - list of all matches as result rows. */}
      {peekOpen && totalCount > 0 && (
        <div
          ref={peekListRef}
          className="max-h-[40vh] overflow-y-auto border-t border-default bg-surface-1"
          role="listbox"
          aria-label={t('peekListAria')}
        >
          {matches.map((match) => {
            const isActive = match.globalIndex === activeIndex
            const badgeLabel = fieldBadgeLabel(match.field, t as TFind)
            const badgeClasses = FIELD_BADGE_CLASSES[match.field]
            const snippet = buildSnippet(match.sourceText, match.start, match.end, 40)
            const snippetLine =
              (snippet.truncatedStart ? '…' : '') +
              snippet.before +
              snippet.match +
              snippet.after +
              (snippet.truncatedEnd ? '…' : '')
            const snippetDir = detectDir(snippetLine)
            // The active row uses TWO cues: a 3px sky border on the
            // leading edge (always readable regardless of theme) and a
            // tinted background. The bg is a soft sky in light mode and
            // a translucent darker sky in dark mode so the active state
            // pops against the dark transcript without losing text
            // contrast. Text color inside the active row is explicitly
            // pinned so it doesn't inherit a near-white tone that would
            // disappear on the pale-blue light-mode bg.
            const rowBgClass = isActive
              ? 'bg-sky-50 dark:bg-sky-900/30 hover:bg-sky-100 dark:hover:bg-sky-900/50 border-s-[3px] border-sky-500 dark:border-sky-400'
              : 'border-s-[3px] border-transparent hover:bg-surface-2'
            const snippetTextClass = isActive
              ? 'text-sky-900 dark:text-sky-100'
              : 'text-fg-1'
            return (
              <button
                key={match.globalIndex}
                type="button"
                data-peek-index={match.globalIndex}
                onClick={() => onJumpTo(match.globalIndex)}
                className={`w-full text-right ps-2 pe-3 py-2 text-xs flex items-baseline gap-2 border-b border-default last:border-b-0 transition-colors ${rowBgClass}`}
                role="option"
                aria-selected={isActive}
              >
                <span
                  className={`shrink-0 inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none ${badgeClasses}`}
                  dir="rtl"
                >
                  {badgeLabel}
                </span>
                <span
                  className={`flex-1 min-w-0 truncate font-mono ${snippetTextClass}`}
                  dir={snippetDir}
                  style={{ textAlign: snippetDir === 'rtl' ? 'right' : 'left' }}
                  title={snippetLine}
                >
                  {snippet.truncatedStart && (
                    <span className="text-fg-3">…</span>
                  )}
                  <span>{snippet.before}</span>
                  {/* The match itself: dark text on yellow in BOTH modes.
                   *  Yellow is an accent that doesn't auto-flip, so the
                   *  text color is pinned with an explicit literal
                   *  (#111827, equivalent to old gray-900 in light mode)
                   *  rather than text-fg-1 which would flip to near-white
                   *  in dark mode and disappear on the pale-yellow bg.
                   *  PR1b note: the prior `text-gray-900 dark:text-gray-900`
                   *  was a latent bug - both branches resolved through
                   *  the same overridden var, so dark mode WAS rendering
                   *  white-on-yellow until this fix. Slightly bolder
                   *  weight so the eye finds the match inside the
                   *  snippet at a glance. */}
                  <span className="bg-yellow-200 text-[#111827] dark:bg-amber-300 dark:text-[#111827] rounded-sm px-0.5 font-semibold">
                    {snippet.match}
                  </span>
                  <span>{snippet.after}</span>
                  {snippet.truncatedEnd && (
                    <span className="text-fg-3">…</span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
