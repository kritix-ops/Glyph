// Live activity pill — VS Code-style "what is claude doing right now"
// indicator anchored above the composer. Renders the most recent
// in-flight activity (thinking, tool, assistant text, lifecycle
// milestone) as a single-line snippet, ellipsised on overflow. Click
// scrolls to the source card in the chat.
//
// _plans/2026-05-28-live-activity-indicator.md.
//
// Styling uses Tailwind utilities + the existing semantic tokens
// (bg-surface-2, text-fg-1/2, border-default, ring-focus-ring) so the
// pill auto-flips with the active theme and stays consistent with
// the rest of the chat surface — same pattern as the existing
// chip/banner components.
//
// detectDir is intentionally duplicated from App.tsx — the same
// duplication exists in FindBar.tsx, MarkdownReader.tsx, and
// QueueInspector.tsx ("keep in sync"). When you change one, change
// all of them. Hebrew-bias is required (any Hebrew/Arabic char → RTL)
// per the project's RTL per-line rule (see
// feedback_detectdir_hebrew_bias.md).
//
// Observability: click logs `[glyph live-pill click]` with the
// resolved scroll target. Set/clear logs live in App.tsx where the
// state updates happen (rule 14).

import { useTranslation } from 'react-i18next'

import type { LiveActivity, LiveActivityKind } from '../App'

function detectDir(text: string): 'rtl' | 'ltr' {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    // Hebrew (0590-05FF) or Arabic (0600-06FF). Any single char in
    // either range flips the whole line to RTL — no first-strong-char,
    // no majority vote, no thresholds.
    if (
      (code >= 0x0590 && code <= 0x05ff) ||
      (code >= 0x0600 && code <= 0x06ff)
    ) {
      return 'rtl'
    }
  }
  return 'ltr'
}

export interface LiveActivityPillProps {
  activity: LiveActivity | null
  sessionUid: string
  onJump: (sourceMsgId: string) => void
}

// Per-kind dot color (background) + whether the dot pulses. Status
// kind is a quick transient milestone so a pulse on it feels noisy;
// the other three kinds are the actual in-flight states.
const DOT_CLASS: Record<LiveActivityKind, string> = {
  thinking: 'bg-info animate-pulse',
  tool: 'bg-accent animate-pulse',
  text: 'bg-success animate-pulse',
  status: 'bg-warning',
}

export function LiveActivityPill({ activity, sessionUid, onJump }: LiveActivityPillProps) {
  // The pill keys live under the `chat` namespace alongside the other
  // in-chat affordances (thinkingStatus, etc.). Same namespace choice
  // as QueueInspector — keep them grouped so a future namespace audit
  // can move them together.
  const { t } = useTranslation('chat')
  if (!activity) return null

  const { kind, labelKey, snippet, sourceMsgId } = activity
  const label = String(t(`liveActivity.kindLabel.${labelKey}` as never))
  const labelDir = detectDir(label)
  const snippetDir = snippet ? detectDir(snippet) : labelDir
  const clickable = sourceMsgId !== null

  const handleClick = () => {
    if (!sourceMsgId) {
      console.info('[glyph live-pill click]', { sessionUid, kind, sourceMsgId: null, found: false })
      return
    }
    // The find-bar uses the same querySelector + scrollIntoView
    // pattern (see App.tsx around the gap-pill restore path). The
    // jump handler in the parent owns the actual DOM call so the pill
    // stays focused on rendering and reporting; we just route the id.
    const found = typeof document !== 'undefined'
      && document.querySelector(`[data-message-id="${sourceMsgId}"]`) !== null
    console.info('[glyph live-pill click]', { sessionUid, kind, sourceMsgId, found })
    onJump(sourceMsgId)
  }

  // Base chip styling. Sized to content (not full-width) so it reads
  // as a focused status pill instead of a hairline divider; bg-surface-3
  // + border-strong + shadow-sm so it's clearly visible against the
  // chat surface in either theme. Single line, ellipsised on overflow,
  // max-width caps the snippet so a long line doesn't push the pill
  // across the whole pane.
  const baseClass =
    'self-start inline-flex items-center gap-2 max-w-full min-h-8 px-3 py-1.5 my-2 rounded-full border border-strong bg-surface-3 text-fg-1 text-xs leading-none shadow-sm whitespace-nowrap overflow-hidden text-start appearance-none focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring'
  const interactiveClass = clickable
    ? 'cursor-pointer hover:bg-surface-2 hover:border-accent transition-colors'
    : 'cursor-default'

  return (
    <button
      type="button"
      className={`${baseClass} ${interactiveClass}`}
      onClick={handleClick}
      disabled={!clickable}
      title={clickable ? String(t('liveActivity.jumpHint' as never)) : undefined}
      data-testid="live-activity-pill"
    >
      <span
        aria-hidden
        className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${DOT_CLASS[kind]}`}
      />
      <span
        className="flex-shrink-0 font-semibold text-fg-1"
        dir={labelDir}
      >
        {label}
      </span>
      {snippet ? (
        <>
          <span aria-hidden className="flex-shrink-0 text-fg-3">·</span>
          <span
            className="flex-1 min-w-0 truncate font-mono text-fg-2"
            dir={snippetDir}
          >
            {snippet}
          </span>
        </>
      ) : null}
    </button>
  )
}
