// Queue inspector popover. Opens above the composer's queue chip when
// the user clicks it. Lets them see every queued message — when it
// was added, what it says, how many attachments ride along — and (in
// later steps) edit, reorder, send-now, or remove individual items.
//
// _plans/2026-05-27-queue-inspector.md.
//
// Step 4 scope (this file): read-only rows + close-on-outside-click +
// close-on-Esc + 30s relative-time refresh. Per-row action buttons
// (send-now, remove) land in step 5, edit-in-place in step 6, drag
// reorder in step 7.
//
// detectDir is intentionally duplicated from App.tsx — the same
// duplication exists in FindBar.tsx and MarkdownReader.tsx ("keep
// in sync"). When you change one, change all of them. Hebrew-bias
// is required (any Hebrew/Arabic char → RTL) per the project's RTL
// per-line rule (see feedback_detectdir_hebrew_bias.md).
//
// Observability: every meaningful event logs `[glyph queue] …` per
// rule 14. Open/close logs are emitted by Composer (the chip owns
// the open toggle); this component logs only the close reasons it
// detects internally (outside-click, esc).

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

export interface QueueInspectorItem {
  id: string
  text: string
  attachmentsCount: number
  queuedAtMs: number
  editedAtMs?: number
}

export type QueueInspectorCloseReason = 'outside-click' | 'esc'

export interface QueueInspectorProps {
  open: boolean
  items: ReadonlyArray<QueueInspectorItem>
  sessionUid: string
  // Ref to the chip button. The outside-click listener excludes both
  // the popover AND the chip so a chip click doesn't toggle-open then
  // immediately fire outside-close in the same gesture.
  chipRef: React.RefObject<HTMLElement | null>
  onClose: (reason: QueueInspectorCloseReason) => void
  // Row actions resolve back through the parent (Composer → App) so
  // queue-state mutations stay in one place. onSendNow jumps the
  // item to the front of the queue; onRemove drops both the queue
  // entry and the matching pending bubble.
  onSendNow: (id: string) => void
  onRemove: (id: string) => void
}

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

// Single-line preview: collapse whitespace and cap at PREVIEW_MAX so
// long prompts don't blow out row height. The full text is exposed
// via the row's `title` attribute as a hover tooltip and (step 6) the
// edit-in-place textarea.
const PREVIEW_MAX = 80

export function QueueInspector({
  open,
  items,
  sessionUid,
  chipRef,
  onClose,
  onSendNow,
  onRemove,
}: QueueInspectorProps) {
  const { t } = useTranslation(['chat', 'common'])
  const popoverRef = useRef<HTMLDivElement | null>(null)

  // `now` lives in state so the render path stays pure (no Date.now()
  // call during render). The effect below refreshes it immediately on
  // open and every 30s while the popover stays open, which keeps
  // relative-time labels current without paying a per-second tick.
  const [now, setNow] = useState<number>(() => Date.now())
  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: the popover may have been closed for hours since `now` was last set at mount, so we refresh on open to keep the first render's relative-time labels accurate. The 30s interval continues from there. Matches App.tsx's set-state-in-effect call sites (composer height seed, attachment intake).
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(id)
  }, [open])

  // Relative-time formatter closes over `t` so we don't have to thread
  // the typed i18next TFunction through a free helper signature. Tiny
  // vocabulary, no Intl.RelativeTimeFormat — that would force a per-
  // render locale resolution AND a numeric "1 דקות" pluralisation bug
  // in Hebrew where 1/many use different word forms.
  const formatRelative = useCallback(
    (ms: number, now: number): string => {
      const diffSec = Math.max(0, Math.floor((now - ms) / 1000))
      if (diffSec < 30) return t('chat:queue.inspector.justNow')
      if (diffSec < 60) return t('chat:queue.inspector.lessThanMinute')
      const diffMin = Math.floor(diffSec / 60)
      if (diffMin < 60) {
        return diffMin === 1
          ? t('chat:queue.inspector.minuteAgo')
          : t('chat:queue.inspector.minutesAgo', { count: diffMin })
      }
      const diffHour = Math.floor(diffMin / 60)
      return diffHour === 1
        ? t('chat:queue.inspector.hourAgo')
        : t('chat:queue.inspector.hoursAgo', { count: diffHour })
    },
    [t],
  )

  // Esc closes the popover. Listener attaches only while open so the
  // global key handler is dormant the rest of the time.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        console.info('[glyph queue] inspector close', {
          sessionUid,
          queueLength: items.length,
          reason: 'esc',
        })
        onClose('esc')
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, sessionUid, items.length])

  // Click outside closes. Excludes both the popover and the chip; a
  // chip click is handled by the chip's own onClick which toggles the
  // open flag, so re-firing the outside-click path would cause a
  // race where the popover opens-then-closes in a single gesture.
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const tgt = e.target as Node | null
      if (!tgt) return
      if (popoverRef.current && popoverRef.current.contains(tgt)) return
      if (chipRef.current && chipRef.current.contains(tgt)) return
      console.info('[glyph queue] inspector close', {
        sessionUid,
        queueLength: items.length,
        reason: 'outside-click',
      })
      onClose('outside-click')
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open, onClose, chipRef, sessionUid, items.length])

  if (!open) return null

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={t('chat:queue.inspector.title')}
      className="absolute bottom-full left-0 mb-2 w-80 max-w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-amber-200 bg-surface-0 shadow-lg z-50"
    >
      <div className="px-3 py-2 border-b border-amber-100">
        <h3 className="text-sm font-semibold text-fg-1">
          {t('chat:queue.inspector.title')}
        </h3>
      </div>
      <ul className="max-h-80 overflow-y-auto divide-y divide-amber-100">
        {items.length === 0 ? (
          <li className="px-3 py-3 text-xs text-fg-3">
            {t('chat:queue.inspector.empty')}
          </li>
        ) : (
          items.map((item) => {
            const collapsed = item.text.replace(/\s+/g, ' ').trim()
            const dir = detectDir(collapsed)
            const truncated =
              collapsed.length > PREVIEW_MAX
                ? collapsed.slice(0, PREVIEW_MAX) + '…'
                : collapsed
            return (
              <li key={item.id} className="px-3 py-2 flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs text-amber-700 mb-1 flex-wrap">
                    <span aria-hidden>⏳</span>
                    <span>
                      {t('chat:queue.inspector.added', {
                        relative: formatRelative(item.queuedAtMs, now),
                      })}
                    </span>
                    {item.editedAtMs !== undefined && (
                      <span>
                        ·{' '}
                        {t('chat:queue.inspector.edited', {
                          relative: formatRelative(item.editedAtMs, now),
                        })}
                      </span>
                    )}
                    {item.attachmentsCount > 0 && (
                      <span>
                        ·{' '}
                        {item.attachmentsCount === 1
                          ? t('chat:queue.inspector.attachments_one')
                          : t('chat:queue.inspector.attachments_many', {
                              count: item.attachmentsCount,
                            })}
                      </span>
                    )}
                  </div>
                  <div
                    dir={dir}
                    className="text-sm text-fg-1 truncate"
                    title={collapsed}
                  >
                    {truncated || ' '}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSendNow(item.id)}
                    aria-label={t('chat:queue.inspector.sendNow')}
                    title={t('chat:queue.inspector.sendNow')}
                    className="text-xs px-2 py-1 rounded-md text-amber-800 hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-300"
                  >
                    {/* Right-pointing triangle reads as "play / fire" in both LTR
                        and RTL contexts because the symbol itself is direction-
                        agnostic to most users. Aria label disambiguates. */}
                    <span aria-hidden>▶</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(item.id)}
                    aria-label={t('chat:queue.inspector.remove')}
                    title={t('chat:queue.inspector.remove')}
                    className="text-xs px-2 py-1 rounded-md text-fg-2 hover:bg-red-50 hover:text-red-700 focus:outline-none focus:ring-2 focus:ring-red-300"
                  >
                    <span aria-hidden>×</span>
                  </button>
                </div>
              </li>
            )
          })
        )}
      </ul>
    </div>
  )
}
